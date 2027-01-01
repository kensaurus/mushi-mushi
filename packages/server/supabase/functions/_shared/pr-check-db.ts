/**
 * FILE: packages/server/supabase/functions/_shared/pr-check-db.ts
 * PURPOSE: "Mushi check" on every pull request (ADR 0116), the database and
 *          GitHub side:
 *            startPrCheck     a PR opened / got a commit / left draft (webhook),
 *                             or a person or GitHub asked to check again
 *            sweepPrChecks    a step of the ci-sync pass: finish checks whose
 *                             screens came back, end the ones no worker took
 *                             in 3 hours, do the parts of a large one
 *            overridePrCheck  an owner or admin lets one head merge, with a reason
 *          Each reads the PR's files (and the head's screen files), runs the
 *          pure rules (pr-check.ts), stores one row per head in pr_checks and
 *          posts the GitHub check run "Mushi check".
 *
 * One worker checks a pull request at a time (ci-step-marks.ts), and a large change is read in parts,
 * each in a worker of its own, with what each part found kept in between (ADR 0157).
 *
 * GitHub is injected (PrCheckGithub), so tests run without a token. Never
 * throws to the webhook: a failure is stored on the row and said in words.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { loadQualityPolicy } from './quality-gate-db.ts'
import { isUiPath, type QualityPolicy } from './quality-gate.ts'
import { carriedOverrideReason, checkRunOutput, evaluatePrCheck, overrideCarries, PR_CHECK_NAME, waitingOutput, type FoldedFix, type PrCheckInput, type PrCheckItem, type PrCheckOutcome, type PrScreens } from './pr-check.ts'
import { mushiReportIds } from './release-ship.ts'
import { carriesEveryChange, holdState, isHeldVerdict, notInBatchNumbers, repoOfPullUrl, UNLISTED_CANDIDATES_MAX, UNLISTED_CLOSED_WINDOW_MS, UNLISTED_FILE_READS_MAX } from './fold-holds.ts'
import { readHoldDecisions } from './hold-decisions-db.ts'
import { batchMemberNeed, diffReadNeed, needFromExpectation, type DiffReadNeed } from './diff-read-gate.ts'
import { readDiffReadEvidence, REVIEW_RECHECK_MS } from './diff-read-db.ts'
import { isScreenCode, prRuleHits, type PrCheckFile, type PrRulesResult } from './pr-check-rules.ts'
import { claimMark, endMark, type StepMark } from './ci-step-marks.ts'
import { askForChecks } from './ci-pass.ts'
import { prScreenPairFor, screenPairFor } from './screen-pair-db.ts'
import { pairVerdict } from './screen-pair.ts'
import { pagesAwaitingLook, PAIRWISE_WAIT_MS } from './screen-pairwise.ts'
import { queueBranchCapture, queuePrBranchCapture } from './branch-capture-queue.ts'
import { BRANCH_CAPTURE_QUEUED_MS, BRANCH_CAPTURE_TAKE } from './branch-capture.ts'
import { releaseRunBudget } from './llm-reservations.ts'
import { log } from './logger.ts'
import { errorForLog } from './log-error.ts'
import { PR_CHECK_COLUMNS, type PrCheckRow } from './pr-check-read.ts'
import { releaseFlagOn } from './rollout.ts'
import { privilegeChanges, type PolicyRef, type PolicyScan } from './rls-blast-radius.ts'
import { diffIsWhole } from './sql-reader.ts'
import { fixAboutAreas } from './fix-about-db.ts'
import { computeExpectation, withExpectationBlock, type Expectation } from './expectation-contract.ts'
import { isApiPath, SPEC_CHECK_WINDOW_DAYS, type ApiContractState, type ApiFinding } from './api-contract-item.ts'
import { isAgentPr } from './bug-guards.ts'
import { BUG_GUARD_FLAGS, loadLiveGuards } from './bug-guards-db.ts'

const plog = log.child('pr-check')

/** At most this many screen files are read whole at the head (the rest use the patch's new side). */
export const PR_CHECK_HEAD_FILES = 40
/**
 * Items stored per check (pr_checks.checks). Seven always, plus Policies,
 * Migrations, Tests, Bug guards (ADR 0129) and API contract when their release
 * flags are on: twelve at most.
 */
const PR_CHECK_MAX_ITEMS = 12
/** Changed SQL files read whole at the head: a block's statements need the lines around the diff (sql-reader.ts). */
const PR_CHECK_SQL_FILES = 20
/** A file larger than this is not read whole. */
const PR_CHECK_HEAD_BYTES = 300_000
/** Added files whose diff GitHub left out or sent short, read whole at the head commit instead. */
const PR_CHECK_FILL_FILES = 20
/**
 * Files with no text to read: pictures, fonts, sound, video, archives and PDF. An SVG is text. By name,
 * because `changes: 0` does not tell: GitHub also sends it for text whose diff it left out (#1411).
 */
const NO_TEXT_FILE = /\.(png|jpe?g|gif|webp|avif|heic|ico|icns|bmp|tiff?|psd|pdf|woff2?|ttf|otf|eot|mp3|m4a|aac|ogg|flac|wav|mp4|m4v|mov|webm|avi|mkv|zip|gz|tgz|bz2|xz|7z|rar|tar|jar|aar)$/i
/**
 * Characters of changes read per check. Past it a file counts by its name only and the check says it
 * was not read in full, so a check stays well inside the 2 seconds an edge function may compute.
 * @internal Exported for tests.
 */
export const PR_CHECK_PATCH_CHARS = 2_000_000

/** Pure: the diff of a new file, built from its text (every line added). @internal Exported for tests. */
export function addedFilePatch(text: string): string {
  const lines = text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n')
  return [`@@ -0,0 +1,${lines.length} @@`, ...lines.map((l) => `+${l}`)].join('\n')
}
/** A check still "running" after this with no mark (a server without them started it) is started again. */
const RUNNING_STALE_MS = 15 * 60_000
/**
 * A change with more characters or more files than this is read in parts (ADR 0157): one worker has 2
 * seconds of computing time, and a change of 280 files came to about 1.1 (measured 2026-12-24).
 */
const PARTS_FROM_CHARS = 200_000
const PARTS_FROM_FILES = 120
/** Folded fixes whose read by a person is looked up per part, and per part once one was cut. */
const MEMBERS_PER_PART = 10
const MEMBERS_AFTER_CUT = 3
/** Files the text rules read per part, and per part once one was cut. */
const RULE_FILES_PER_PART = 150
const RULE_FILES_AFTER_CUT = 40
/** A part cut this often in a row ends the check as Not checked. */
const CUTS_MAX = 2
/** An error in good order (GitHub refused, the database did not answer) is tried again after this, for this long. */
const FAILED_PAUSE_MS = 5 * 60_000
const FAILING_MAX_MS = 3 * 60 * 60_000
const FAILING_WHY = 'This check failed at every try for 3 hours (GitHub or Mushi Mushi did not answer as expected), so Mushi Mushi stopped trying.'
const CUT_WHY = 'This check needed more computing time than one step gets, twice in a row, so Mushi Mushi could not finish it.'

interface ListedFile { filename: string; status: string; patch: string | null; previous_filename?: string | null; changes?: number | null }

export interface PrCheckGithub {
  /** A token for this repo, and whether it may post check runs (the App's Checks: write). */
  access(installationId: number, repo: string): Promise<{ token: string; canPostChecks: boolean }>
  /**
   * The PR's changed files. With `range`, from the merge-base of the base branch's CURRENT tip and
   * the head (GitHub compare base...head): the pull request's own files list diffs from its stored
   * base sha, which stays old after the base branch moves, so a merge of main into the PR made main's
   * own changes look like the PR's (hhtp #433, 2026-12-05).
   */
  listFiles(
    token: string,
    repo: string,
    prNumber: number,
    range?: { baseRef: string; headSha: string },
  ): Promise<{ files: ListedFile[]; complete: boolean; headDate?: string; baseSha?: string } | null>
  readFile(token: string, repo: string, path: string, sha: string): Promise<string | null>
  /** The PR as it is now (for "Check this pull request now"); null when it is gone. */
  readPull(token: string, repo: string, prNumber: number): Promise<Omit<PrEvent, 'installationId' | 'repo' | 'prNumber'> & { open: boolean; body: string | null } | null>
  createCheck(token: string, repo: string, body: Record<string, unknown>): Promise<{ id: number } | { error: string }>
  updateCheck(token: string, repo: string, id: number, body: Record<string, unknown>): Promise<{ ok: true } | { error: string }>
  /**
   * Rewrite a Mushi fix PR's body with `edit` (null = leave it). Only for PRs a
   * Mushi fix attempt owns, with a token scoped to that (fix_pr_body). Absent
   * in tests that do not exercise it. ADR 0124.
   */
  writeFixPrBody?(installationId: number, repo: string, prNumber: number, edit: (body: string | null) => string | null): Promise<'written' | 'unchanged' | 'refused'>
}

export interface PrEvent {
  installationId: number
  /** owner/name as GitHub sends it; stored lower-case. */
  repo: string
  prNumber: number
  headSha: string
  headRef: string | null
  baseRef: string | null
  title: string | null
  author: string | null
  draft: boolean
  /** The head lives in another repository (a fork): its code never runs on the app's worker. */
  fromFork: boolean
}

const SHA_RE = /^[0-9a-f]{40}$/
const REPO_RE = /^[A-Za-z0-9._-]{1,100}\/[A-Za-z0-9._-]{1,100}$/

/** The console page that shows this check (GitHub's "Details"). */
export type DetailsUrlFn = (projectId: string, checkId: string) => string

export interface PrCheckDeps {
  gh: PrCheckGithub
  detailsUrl: DetailsUrlFn
  now: Date
}

/** The apps that bind this repo to this installation and have Mushi check on, first by when the repo was connected. */
export async function prCheckProjects(db: SupabaseClient, repo: string, installationId: number, foreign: ReadonlySet<string> = new Set()): Promise<Array<{ projectId: string; policy: QualityPolicy }>> {
  const { data, error } = await db
    .from('project_repos')
    .select('project_id, created_at')
    .ilike('repo_url', `https://github.com/${repo.replace(/[%_\\]/g, (c) => `\\${c}`)}`)
    .eq('github_app_installation_id', installationId)
    .order('created_at', { ascending: true })
    .limit(10)
  if (error) throw new Error(`pr check: project_repos read failed: ${error.message}`)
  const out: Array<{ projectId: string; policy: QualityPolicy }> = []
  for (const id of [...new Set(((data ?? []) as Array<{ project_id: string }>).map((r) => r.project_id))]) {
    if (foreign.has(id)) continue
    const policy = await loadQualityPolicy(db, id)
    if (policy && policy.prCheckMode !== 'off') out.push({ projectId: id, policy })
  }
  return out
}

async function readRow(db: SupabaseClient, filter: { id: string } | { projectId: string; repo: string; prNumber: number; headSha: string }): Promise<PrCheckRow | null> {
  let q = db.from('pr_checks').select(PR_CHECK_COLUMNS)
  q = 'id' in filter
    ? q.eq('id', filter.id)
    : q.eq('project_id', filter.projectId).eq('repo', filter.repo).eq('pr_number', filter.prNumber).eq('head_sha', filter.headSha)
  const { data, error } = await q.maybeSingle()
  if (error) throw new Error(`pr check read failed: ${error.message}`)
  return (data ?? null) as PrCheckRow | null
}

async function patchRow(db: SupabaseClient, id: string, patch: Record<string, unknown>, now: Date): Promise<void> {
  const { error } = await db.from('pr_checks').update({ ...patch, updated_at: now.toISOString() }).eq('id', id)
  if (error) throw new Error(`pr check write failed: ${error.message}`)
}

/** Words for a GitHub refusal to post a check run. */
function postErrorWords(status: string): string {
  return `GitHub refused to post the check (${status}). The Mushi Mushi GitHub App needs "Checks: Read and write": accept the new permission on GitHub (Settings, Applications, Mushi Mushi), then press Check again.`
}

/**
 * The claim of a check a person asked for. Null while another worker has it: noted, and done once more
 * after it. Then, and when the claim itself failed, the row reads "running": the console says so, and a
 * later pass does the check (at once for a noted one, after RUNNING_STALE_MS for a failed claim).
 */
async function claimForPerson(db: SupabaseClient, checkId: string, now: Date): Promise<StepMark | null> {
  let mark: StepMark | null = null
  try {
    mark = await claimMark(db, markKey(checkId), { step: false, force: true, prCheckId: checkId })
    return mark
  } finally {
    if (!mark) await patchRow(db, checkId, { status: 'running', reasons: [] }, now).catch(() => undefined)
  }
}

/**
 * Start (or restart) the check of one PR head for each app that has it on.
 * Returns the rows it touched. Drafts are not checked (ADR 0047).
 */
export async function startPrCheck(db: SupabaseClient, deps: PrCheckDeps, ev: PrEvent, opts: { force?: boolean; foreign?: ReadonlySet<string> } = {}): Promise<PrCheckRow[]> {
  if (ev.draft) return []
  const repo = ev.repo.toLowerCase()
  if (!REPO_RE.test(repo) || !SHA_RE.test(ev.headSha) || !Number.isInteger(ev.prNumber) || ev.prNumber <= 0) return []
  const projects = await prCheckProjects(db, repo, ev.installationId, opts.foreign)
  // Several apps on one repo would post several runs with one name: the first app that connected it checks.
  const first = projects[0]
  if (!first) return []
  const at = deps.now.toISOString()
  const { error: insErr } = await db.from('pr_checks').upsert(
    {
      project_id: first.projectId,
      repo,
      pr_number: ev.prNumber,
      head_sha: ev.headSha,
      base_ref: ev.baseRef?.slice(0, 200) ?? null,
      title: ev.title?.slice(0, 300) ?? null,
      author: ev.author?.slice(0, 100) ?? null,
      from_fork: ev.fromFork,
      status: 'running',
      outcome: 'not_checked',
      created_at: at,
      updated_at: at,
    },
    { onConflict: 'project_id,repo,pr_number,head_sha', ignoreDuplicates: true },
  )
  if (insErr) throw new Error(`pr check insert failed: ${insErr.message}`)
  const row = await readRow(db, { projectId: first.projectId, repo, prNumber: ev.prNumber, headSha: ev.headSha })
  if (!row) return []
  // A redelivered webhook for a head already checked changes nothing; "Check again" forces.
  if (row.status !== 'running' && !opts.force) return [row]
  // Claimed before the row is touched: while another worker checks this head, a forced start is noted
  // and done after it, so a person's decision made meanwhile is read.
  const mark = opts.force ? await claimForPerson(db, row.id, deps.now) : await claimMark(db, markKey(row.id), { step: false, prCheckId: row.id })
  if (!mark) return [opts.force ? ((await readRow(db, { id: row.id })) ?? row) : row]
  const end = await underMark(db, mark, deps.now, opts.force === true, async () => {
    if (opts.force) await patchRow(db, row.id, { status: 'running', reasons: [] }, deps.now)
    return await runCheck(db, deps, { ...row, status: 'running' }, first.policy, ev.installationId, ev.headRef, opts.force === true)
  })
  if (end === 'more') askForChecks()
  return [(await readRow(db, { id: row.id })) ?? row]
}

/**
 * The fixes a fold or release PR carries ("Mushi report: <id>" lines in its description), each with its
 * report's latest finished AI review, and whether the PR says how a held review was resolved
 * (a line naming the report, or its first 8 characters, with "resolved" / "resolution" / "addressed").
 * A PR that GitHub cannot read lists none (its own rules still run).
 *
 * With `batch`, also the held fixes it carries without listing them (fold-holds.ts: #1418
 * changed every file of held #1414 and listed nothing).
 *
 * With `portion`, the part of one worker (ADR 0157): the reads of `max` members after the first
 * `portion.from`, whose own are taken from `portion.done`; the unlisted ones come in a part of their own.
 * `next`: where the next part goes on, null when all is read.
 *
 * A held member (hold or fix first) carries where it stands with a person (fix_hold_decisions, on
 * its own head; D22 as changed 2026-12-10). Every member carries its ADR 0132 read
 * (diff-read-gate.ts batchMemberNeed): the check's contract, else its own file list's risk (fixRisk),
 * a fix with no file list counting as high, else the batch's diff. Every one of the 202 held ships
 * to 2026-12-10 had no contract, so the check never asked for a read.
 */
async function foldedFixes(
  db: SupabaseClient,
  gh: PrCheckGithub,
  token: string,
  row: Pick<PrCheckRow, 'project_id' | 'repo' | 'pr_number'>,
  batch?: { files: readonly PrCheckFile[]; complete: boolean },
  now: Date = new Date(),
  detailsUrl?: string,
  portion?: { from: number; done: readonly FoldedFix[]; max: number },
): Promise<{ fixes: FoldedFix[]; next: number | null }> {
  const pull = await gh.readPull(token, row.repo, row.pr_number).catch(() => null)
  const body = pull?.body ?? ''
  const ids = mushiReportIds(body).slice(0, 60)
  const ctx: HeldCtx = { batchNeed: batch ? diffReadNeed(batch.files, batch.complete) : null, decideUrl: (id) => (detailsUrl ? decideUrlOf(detailsUrl, id) : undefined) }
  // Each file with its patch: a lockfile carries a held fix only with the same lines (fold-holds.ts).
  const batchFiles = batch ? new Map(batch.files.map((f) => [f.filename, f.patch] as const)) : undefined
  if (ids.length === 0) return { fixes: await unlistedHeldFixes(db, gh, token, row, body, batchFiles, new Set(), now, ctx), next: null }
  const { data: attempts } = await db
    .from('fix_attempts')
    .select('id, report_id, created_at, pr_number, commit_sha, expectation, files_changed')
    .eq('project_id', row.project_id)
    .in('report_id', ids)
    .order('created_at', { ascending: false })
    .limit(300)
  type Member = { id: string; pr: number | null; head: string | null; expectation: unknown; files: string[] | null }
  const attemptsOf = new Map<string, Member[]>()
  for (const a of (attempts ?? []) as Array<{ id: string; report_id: string; pr_number?: number | null; commit_sha?: string | null; expectation?: unknown; files_changed?: unknown }>) {
    const files = Array.isArray(a.files_changed) ? a.files_changed.filter((f): f is string => typeof f === 'string') : null
    attemptsOf.set(a.report_id, [...(attemptsOf.get(a.report_id) ?? []), { id: a.id, pr: a.pr_number ?? null, head: a.commit_sha ?? null, expectation: a.expectation ?? null, files }])
  }
  const allAttempts = [...attemptsOf.values()].flat().map((a) => a.id)
  const { data: reviews } = allAttempts.length
    ? await db.from('fix_reviews').select('fix_attempt_id, verdict, completed_at').in('fix_attempt_id', allAttempts).eq('status', 'completed').not('verdict', 'is', null).order('completed_at', { ascending: false }).limit(600)
    : { data: [] }
  const latest = new Map<string, string>()
  for (const r of (reviews ?? []) as Array<{ fix_attempt_id: string; verdict: string }>) if (!latest.has(r.fix_attempt_id)) latest.set(r.fix_attempt_id, r.verdict)
  // A draft or earlier fold this description points to ("Everything from draft #1709 … See #1709")
  // carries the per-member resolutions: read its description too (glot.it #1710).
  const linked = [...new Set([...body.matchAll(LINKED_FOLD)].map((m) => Number(m[1])).filter((n) => n !== row.pr_number))].slice(0, LINKED_FOLD_MAX)
  const linkedBodies = (await Promise.all(linked.map((n) => gh.readPull(token, row.repo, n).then((p) => p?.body ?? '').catch(() => '')))).join('\n')
  const text = `${body}\n${linkedBodies}`
  // The pull request numbers the description names (#495): which of a report's attempts this PR ships.
  const named = new Set([...text.matchAll(PR_REF)].map((m) => Number(m[1])))
  const all = text.split('\n').filter((l) => !/^\s*(?:[-*+]\s+)?`?\s*Mushi report:/i.test(l))
  const lines = all.filter((l) => /resolv|resolution|addressed/i.test(l))
  // A member's resolution named by its pull request ("#495 … (Mushi review: Hold)", "#340 … Addresses
  // Mushi review must-fix 1 and 2", a "#431 change | Verdict" table): explained, not only "Resolved <id>:".
  const reviewed = all.filter((l) => REVIEW_WORDS.test(l))
  const quality = await foldQualityOf(db, allAttempts)
  const out = ids.map((id) => {
    // The attempt this pull request ships: its own, one it names, else the report's newest. A hold on an
    // older attempt of the same report is not this change's (the-wanting-mind #505).
    const list = attemptsOf.get(id) ?? []
    const shipped = list.find((a) => a.pr === row.pr_number) ?? list.find((a) => a.pr !== null && named.has(a.pr)) ?? list[0] ?? null
    const verdict = shipped ? latest.get(shipped.id) ?? null : null
    const memberPr = shipped?.pr ?? null
    const explained = lines.some((l) => l.toLowerCase().includes(id) || l.toLowerCase().includes(id.slice(0, 8)))
      || (memberPr !== null && memberPr !== row.pr_number && reviewed.some((l) => [...l.matchAll(PR_REF)].some((m) => Number(m[1]) === memberPr)))
    const fix: FoldedFix = { reportId: id, verdict: verdict === 'merge' || verdict === 'hold' || verdict === 'fix_first' ? verdict : null, explained }
    if (shipped) fix.attemptId = shipped.id
    // The report's newest attempt the quality gate checked (S-D).
    fix.quality = list.map((a) => quality.get(a.id)).find((q) => q != null) ?? null
    return { fix, shipped }
  })
  // D22: where each held member stands with a person, on its own head. Unreadable = undecided.
  const heldOut = out.filter((o) => o.shipped && isHeldVerdict(o.fix.verdict))
  const decisions = await readHoldDecisions(db, heldOut.map((o) => o.shipped!.id))
  for (const { fix, shipped } of heldOut) {
    fix.person = holdState(decisions.get(shipped!.id), shipped!.head)
    const url = ctx.decideUrl(shipped!.id)
    if (url) fix.decideUrl = url
  }
  // ADR 0132: each high-risk member needs a person's read of its own head (table, then its PR's GitHub reviews).
  const readTo = portion ? portion.from + portion.max : out.length
  for (const [i, { fix, shipped }] of out.entries()) {
    if (portion && i < portion.from) {
      const before = portion.done.find((f) => f.reportId === fix.reportId)?.diffRead
      if (before) fix.diffRead = before
      continue
    }
    if (!shipped || i >= readTo) continue
    const need = batchMemberNeed(shipped.expectation as { risk?: unknown; riskAreas?: unknown; from?: unknown } | null, shipped.files, ctx.batchNeed)
    if (!need.required) continue
    const evidence = await readDiffReadEvidence(db, {
      projectId: row.project_id,
      attemptIds: [shipped.id],
      headSha: shipped.head,
      ...(shipped.pr ? { github: { token, repo: row.repo, prNumber: shipped.pr, recheckMs: REVIEW_RECHECK_MS } } : {}),
    })
    fix.diffRead = { need, status: evidence.status }
  }
  const fixes = out.map((o) => o.fix)
  if (portion && portion.from < out.length) return { fixes, next: Math.min(readTo, out.length) }
  return { fixes: [...fixes, ...(await unlistedHeldFixes(db, gh, token, row, text, batchFiles, new Set(ids), now, ctx))], next: null }
}

interface HeldCtx {
  /** The batch's whole diff, as ADR 0132 reads it; null without the batch's files. */
  batchNeed: DiffReadNeed | null
  /** The console page where a person decides one held fix. */
  decideUrl: (attemptId: string) => string | undefined
}

/**
 * Mushi fix PRs of this repo whose latest AI review said hold or fix first, open or closed in the
 * last week without shipping, that this PR does not list but whose every file it changes
 * (fold-holds.ts). "Not in this batch: #N" in the description sets one aside. Empty without the
 * batch's files or on any read error: the listed members still hold as before.
 */
async function unlistedHeldFixes(
  db: SupabaseClient,
  gh: PrCheckGithub,
  token: string,
  row: Pick<PrCheckRow, 'project_id' | 'repo' | 'pr_number'>,
  text: string,
  batchFiles: ReadonlyMap<string, string | null> | undefined,
  listed: ReadonlySet<string>,
  now: Date,
  ctx?: HeldCtx,
): Promise<FoldedFix[]> {
  if (!batchFiles || batchFiles.size === 0) return []
  // A Mushi fix's own pull request is no batch: a held fix next to it that touches the same files is
  // another attempt, not a member.
  if (await fixOfPr(db, row)) return []
  const { data, error } = await db
    .from('fix_attempts')
    .select('id, report_id, pr_number, pr_url, pr_state, merged_at, shipped_at, updated_at, commit_sha, expectation')
    .eq('project_id', row.project_id)
    .in('pr_state', ['open', 'closed'])
    .is('shipped_at', null)
    .order('created_at', { ascending: false })
    .limit(UNLISTED_CANDIDATES_MAX * 4)
  if (error) return []
  const repo = row.repo.toLowerCase()
  const setAside = notInBatchNumbers(text)
  const since = now.getTime() - UNLISTED_CLOSED_WINDOW_MS
  const seen = new Set<number>()
  const candidates: Array<{ id: string; reportId: string; pr: number; head: string | null; expectation: unknown }> = []
  for (const a of (data ?? []) as Array<{ id: string; report_id?: unknown; pr_number?: unknown; pr_url?: string | null; pr_state?: string | null; merged_at?: string | null; shipped_at?: string | null; updated_at?: string | null; commit_sha?: string | null; expectation?: unknown }>) {
    if (typeof a.report_id !== 'string' || typeof a.pr_number !== 'number') continue
    if (a.pr_number === row.pr_number || seen.has(a.pr_number) || setAside.has(a.pr_number)) continue
    if (a.merged_at || a.shipped_at || repoOfPullUrl(a.pr_url) !== repo || listed.has(a.report_id.toLowerCase())) continue
    if (a.pr_state !== 'open' && !(a.pr_state === 'closed' && Date.parse(a.updated_at ?? '') >= since)) continue
    seen.add(a.pr_number)
    candidates.push({ id: a.id, reportId: a.report_id.toLowerCase(), pr: a.pr_number, head: a.commit_sha ?? null, expectation: a.expectation ?? null })
    if (candidates.length >= UNLISTED_CANDIDATES_MAX) break
  }
  if (candidates.length === 0) return []
  const { data: reviews, error: reviewErr } = await db
    .from('fix_reviews')
    .select('fix_attempt_id, verdict, completed_at')
    .in('fix_attempt_id', candidates.map((c) => c.id))
    .eq('status', 'completed')
    .not('verdict', 'is', null)
    .order('completed_at', { ascending: false })
    .limit(200)
  if (reviewErr) return []
  const latest = new Map<string, string>()
  for (const r of (reviews ?? []) as Array<{ fix_attempt_id: string; verdict: string }>) if (!latest.has(r.fix_attempt_id)) latest.set(r.fix_attempt_id, r.verdict)
  const held = candidates.filter((c) => isHeldVerdict(latest.get(c.id))).slice(0, UNLISTED_FILE_READS_MAX)
  const resolution = text.split('\n').filter((l) => /resolv|resolution|addressed/i.test(l)).map((l) => l.toLowerCase())
  const out: FoldedFix[] = []
  const carried: Array<{ fix: FoldedFix; c: (typeof held)[number]; files: Array<{ filename: string; patch: string | null }>; complete: boolean }> = []
  for (const c of held) {
    const files = await gh.listFiles(token, row.repo, c.pr).catch(() => null)
    if (!files?.complete || !carriesEveryChange(files.files, batchFiles)) continue
    const verdict = latest.get(c.id) as 'hold' | 'fix_first'
    const explained = resolution.some((l) => l.includes(c.reportId) || l.includes(c.reportId.slice(0, 8)))
    const fix: FoldedFix = { reportId: c.reportId, verdict, explained, unlistedPr: c.pr, attemptId: c.id }
    const url = ctx?.decideUrl(c.id)
    if (url) fix.decideUrl = url
    out.push(fix)
    carried.push({ fix, c, files: files.files, complete: files.complete })
  }
  if (carried.length === 0) return out
  const decisions = await readHoldDecisions(db, carried.map((x) => x.c.id))
  for (const { fix, c, files, complete } of carried) {
    fix.person = holdState(decisions.get(c.id), c.head)
    // ADR 0132 for a member nobody listed: its stored expectation, else its own live diff.
    const need = needFromExpectation(c.expectation as { risk?: unknown; riskAreas?: unknown } | null) ?? diffReadNeed(files, complete)
    if (!need.required) continue
    const evidence = await readDiffReadEvidence(db, {
      projectId: row.project_id,
      attemptIds: [c.id],
      headSha: c.head,
      github: { token, repo: row.repo, prNumber: c.pr, recheckMs: REVIEW_RECHECK_MS },
    })
    fix.diffRead = { need, status: evidence.status }
  }
  return out
}

/** A line pointing at another fold or draft: "draft #1709", "See #1709", "Everything from #1709", "folds #1705". */
const LINKED_FOLD = /\b(?:draft|fold(?:s|ed)?|see|from|supersed(?:es|ed)|replac(?:es|ed))\b[^\n#]{0,40}#(\d{1,6})\b/gi
const LINKED_FOLD_MAX = 3
/** `#495` as a pull request number (not `&#123;` or a URL fragment). */
const PR_REF = /(?<![\w/&])#(\d{1,6})\b/g
/** A line that speaks to a member's review: its verdict, a hold, must-fix items, corrections, resolution. */
const REVIEW_WORDS = /\b(?:hold|held|review|must-fix|addresse[sd]|resolv\w*|correction|verdict)\b/i

/**
 * S-D (audit-pipeline Critical #1): each folded attempt's newest stored quality verdict (ADR 0102),
 * and whether an owner approved it.
 * An unreadable table reads as no verdict (the item then says what the AI review said, as before).
 */
async function foldQualityOf(db: SupabaseClient, attemptIds: readonly string[]): Promise<Map<string, { verdict: 'ship' | 'hold' | 'needs_you'; approved: boolean }>> {
  const out = new Map<string, { verdict: 'ship' | 'hold' | 'needs_you'; approved: boolean }>()
  if (attemptIds.length === 0) return out
  const { data, error } = await db
    .from('fix_quality_checks')
    .select('fix_attempt_id, verdict, approved_at, evaluated_at')
    .in('fix_attempt_id', [...attemptIds])
    .order('evaluated_at', { ascending: false })
    .limit(600)
  if (error) return out
  for (const r of (data ?? []) as Array<{ fix_attempt_id: string; verdict: string; approved_at: string | null }>) {
    if (out.has(r.fix_attempt_id)) continue
    if (r.verdict !== 'ship' && r.verdict !== 'hold' && r.verdict !== 'needs_you') continue
    out.set(r.fix_attempt_id, { verdict: r.verdict, approved: r.approved_at != null })
  }
  return out
}

/** The Mushi fix whose pull request this is (the lead of a combined fix), or null. */
async function fixOfPr(db: SupabaseClient, row: Pick<PrCheckRow, 'project_id' | 'repo' | 'pr_number'>): Promise<{ id: string; branch: string | null; pr_url: string | null } | null> {
  const url = `https://github.com/${row.repo}/pull/${row.pr_number}`
  const { data } = await db
    .from('fix_attempts')
    .select('id, branch, pr_url')
    .eq('project_id', row.project_id)
    .ilike('pr_url', url.replace(/[%_\\]/g, (c) => `\\${c}`))
    .is('combined_into', null)
    .order('created_at', { ascending: false })
    .limit(1)
  const f = ((data ?? []) as Array<{ id: string; branch: string | null; pr_url: string | null }>)[0]
  return f ?? null
}

/** Is a worker of this app online that serves branches in its sandbox? */
export async function branchWorkerOnline(db: SupabaseClient, projectId: string, now: Date): Promise<boolean> {
  const { data: lanes } = await db.from('work_lanes').select('host_id, paused, drain, stop_at').eq('project_id', projectId).limit(50)
  // A lane that is paused, draining or past its stop time takes no capture, even while its
  // computer still says hello (yen-yen 2026-12-06: stop_at 04:00, three captures timed out).
  const runnable = ((lanes ?? []) as Array<{ host_id: string; paused?: boolean | null; drain?: boolean | null; stop_at?: string | null }>)
    .filter((l) => !l.paused && !l.drain && !(l.stop_at && Date.parse(l.stop_at) <= now.getTime()))
  const hostIds = [...new Set(runnable.map((l) => l.host_id))]
  if (hostIds.length === 0) return false
  const since = new Date(now.getTime() - 10 * 60_000).toISOString()
  const { data: hosts } = await db.from('work_hosts').select('id, takes').in('id', hostIds).is('revoked_at', null).gte('last_heartbeat_at', since)
  return ((hosts ?? []) as Array<{ takes: string[] | null }>).some((h) => (h.takes ?? []).includes(BRANCH_CAPTURE_TAKE))
}

/** The screens item of an app that has not said how it is served (one setup step, not a PR problem). */
export const SERVE_SETUP_WHY = "Screens are not compared on this app yet: set how it is served locally (Fixes, All attempts, Fix screens). That is one setup step for the app, shown in its Mushi check settings, not something this pull request can fix."

/** Read the change, decide what the screens need, store and post. */
/** Why a fork's screens are not captured (ADR 0116): its code is nobody's we know. */
export const FORK_SCREENS_WHY = "This pull request comes from a fork, so Mushi Mushi does not run its code on your worker. A person looks at its screens."

/**
 * The pull request's branch, read from GitHub, for a run that has no event to take it from (the sweep,
 * a restarted run). Undefined when GitHub cannot say: ruleItemsFor then keeps the answer the first run
 * stored. ADR 0129 needs it to tell an agent's branch (cursor/, claude/, …/MUSHI-) from a person's.
 */
async function branchOf(gh: PrCheckGithub, token: string, row: Pick<PrCheckRow, 'repo' | 'pr_number'>): Promise<string | undefined> {
  const pull = await gh.readPull(token, row.repo, row.pr_number).catch(() => null)
  return typeof pull?.headRef === 'string' && pull.headRef ? pull.headRef : undefined
}

async function runCheck(db: SupabaseClient, deps: PrCheckDeps, row: PrCheckRow, policy: QualityPolicy, installationId: number, headRef: string | null, force = false, work: PartWork = HAND_OVER): Promise<Parts | null> {
  const { gh, now } = deps
  let access: { token: string; canPostChecks: boolean }
  try {
    access = await gh.access(installationId, row.repo)
  } catch (err) {
    const why = `Mushi Mushi could not read this repo with its GitHub App: ${String((err as Error)?.message ?? err).slice(0, 200)}`
    await finish(db, deps, row, policy, null, { outcome: 'not_checked', checks: [], reasons: [why], uiTouched: false })
    return null
  }
  const detailsUrl = deps.detailsUrl(row.project_id, row.id)
  let checkRunId = row.check_run_id
  let postError: string | null = access.canPostChecks ? null : postErrorWords('the installation has no Checks: write')
  // Its first part said so already.
  if (access.canPostChecks && !work.parts) {
    const body = { name: PR_CHECK_NAME, head_sha: row.head_sha, status: 'in_progress', details_url: detailsUrl, external_id: row.id, output: { title: 'Checking this pull request', summary: 'Mushi Mushi is reading the change.' } }
    const r = checkRunId ? await gh.updateCheck(access.token, row.repo, checkRunId, body) : await gh.createCheck(access.token, row.repo, body)
    if ('error' in r) postError = postErrorWords(r.error)
    else if ('id' in r) checkRunId = r.id
  }
  if (!work.parts) {
    await patchRow(db, row.id, { check_run_id: checkRunId, post_error: postError }, now)
    row = { ...row, check_run_id: checkRunId, post_error: postError }
  }

  const change = await readChange(db, deps, row, access.token, detailsUrl, work)
  if (!change) {
    await finish(db, deps, row, policy, access, { outcome: 'not_checked', checks: [], reasons: ['GitHub did not return the pull request\'s files (it may be closed or gone).'], uiTouched: false })
    return null
  }
  if ('more' in change) return change.more
  const { files, folded, rules } = change
  // A restarted run (the sweep found it stale) has no event branch: read it, as the sweep does (ADR 0129).
  if (headRef === null) headRef = (await branchOf(gh, access.token, row)) ?? null
  const uiTouched = !files.complete || files.files.some((f) => isUiPath(f.filename))
  let screens: PrScreens = { state: 'none', why: '' }
  if (uiTouched && files.complete && row.from_fork) {
    screens = { state: 'none', why: FORK_SCREENS_WHY }
  } else if (uiTouched && files.complete) {
    // A Mushi fix's PR: its quality gate captures the same head (ADR 0112). Share that one capture,
    // so a fix PR never costs two worker runs and two AI reservations.
    const fix = await fixOfPr(db, row)
    // "Check again" (force) never waits on a capture that already failed for this head.
    const common = { projectId: row.project_id, headSha: row.head_sha, baseRef: row.base_ref, files: files.files.map((f) => f.filename), requestedBy: null, now, retryFailed: force }
    const q = fix
      ? await queueBranchCapture(db as never, { ...common, attempt: fix })
      : await queuePrBranchCapture(db as never, {
        ...common,
        prCheckId: row.id,
        repo: row.repo,
        branch: headRef,
      })
    if (q.ok || q.code === 'ALREADY_CAPTURED') {
      const online = await branchWorkerOnline(db, row.project_id, now)
      const note = online
        ? 'A worker of this app is capturing the screens of its base and head to compare them.'
        : 'Waiting for a worker of this app that serves branches (mushi work 0.46.0 or newer, with the sandbox). It waits up to 3 hours.'
      const policyScan = await policyScanFor(db, row.project_id, files.files, detailsUrl)
      const partial = evaluatePrCheck({ files: files.files, rules, filesComplete: true, headDate: files.headDate, screens: { state: 'waiting', note }, policy, folded, policyScan, ...(await ruleItemsFor(db, row, files.files, headRef)), pairwise: await releaseFlagOn(db, row.project_id, 'pairwise_screen_hold'), now })
      await patchRow(db, row.id, { status: 'waiting', outcome: 'not_checked', checks: partial.checks, reasons: partial.reasons, ui_touched: true, ...(q.ok ? { screens_run_id: q.uxRunId } : {}) }, now)
      if (access.canPostChecks && checkRunId) {
        const out = waitingOutput(note)
        const r = await gh.updateCheck(access.token, row.repo, checkRunId, { status: 'in_progress', details_url: detailsUrl, output: out })
        if ('error' in r) await patchRow(db, row.id, { post_error: postErrorWords(r.error) }, now)
      }
      return null
    }
    // ADR 0116 Block promotion: an app with no serve command has one setup step. The screens item is
    // an advisory Not checked that says so and links to it.
    screens = q.code === 'NO_SERVE_COMMAND'
      ? { state: 'setup', why: SERVE_SETUP_WHY, settingsUrl: setupUrlOf(detailsUrl, 'serve_command') }
      : { state: 'none', why: q.message }
  }
  const policyScan = await policyScanFor(db, row.project_id, files.files, detailsUrl)
  const result = evaluatePrCheck({ files: files.files, rules, filesComplete: files.complete, headDate: files.headDate, screens, policy, folded, policyScan, ...(await ruleItemsFor(db, row, files.files, headRef)), pairwise: await releaseFlagOn(db, row.project_id, 'pairwise_screen_hold'), now })
  await finish(db, deps, row, policy, access, result, files)
  return null
}

/**
 * What the rule items read besides the files: whether a Mushi fix opened this pull request (the
 * Tests item holds only then), and the two items that stay with the operators for now, bug guards
 * and the API contract (operator-flags.ts, ADR 0122). A switch that cannot be read is off.
 */
async function ruleItemsFor(
  db: SupabaseClient,
  row: Pick<PrCheckRow, 'project_id' | 'repo' | 'pr_number' | 'head_sha'> & Partial<Pick<PrCheckRow, 'author' | 'checks'>>,
  files: readonly PrCheckFile[],
  /**
   * The pull request's branch, from the GitHub event (runCheck). A later re-check that has no event
   * (the sweep) passes nothing and keeps the agent-or-person answer its first run stored.
   */
  headRef?: string | null,
): Promise<Pick<PrCheckInput, 'mushiFix' | 'apiContract' | 'guards'>> {
  const [api, guards, fix] = await Promise.all([
    releaseFlagOn(db, row.project_id, 'pr_check_api_contract').catch(() => false),
    releaseFlagOn(db, row.project_id, BUG_GUARD_FLAGS.prCheck).catch(() => false),
    fixOfPr(db, row).catch(() => null),
  ])
  const out: Pick<PrCheckInput, 'mushiFix' | 'apiContract' | 'guards'> = { mushiFix: fix !== null }
  // ADR 0129 §2: an agent's or Mushi's pull request holds on a weakened guard; a person's gets a note.
  if (guards) {
    // An agent's branch under a person's login (Cursor, Claude, Codex, MUSHI-) is still an agent's
    // change: the event's branch counts, not only a Mushi fix's (pipeline-rethink review).
    const stored = (row.checks ?? []).find((c) => c?.id === 'guards')?.evidence as { agentPr?: unknown } | undefined
    const agentPr = isAgentPr({ mushiFix: fix !== null, author: row.author ?? null, headRef: headRef ?? fix?.branch ?? null }) || (headRef === undefined && stored?.agentPr === true)
    out.guards = { agentPr, live: await loadLiveGuards(db, row.project_id, row.repo).catch(() => []) }
  }
  if (api) out.apiContract = await apiContractFor(db, row, files)
  return out
}

/**
 * The app's spec-drift result for exactly this head (gate_runs.commit_sha), or why
 * there is none. A run for an older commit of the same pull request is never used:
 * it says nothing about this one. Reads nothing when no API file changed.
 */
async function apiContractFor(db: SupabaseClient, row: Pick<PrCheckRow, 'project_id' | 'head_sha'>, files: readonly PrCheckFile[]): Promise<ApiContractState> {
  if (!files.some((f) => isApiPath(f.filename))) return { state: 'no_spec' }
  const since = new Date(Date.now() - SPEC_CHECK_WINDOW_DAYS * 24 * 3600_000).toISOString()
  const { data: runs, error } = await db
    .from('gate_runs')
    .select('id, commit_sha, status, started_at')
    .eq('project_id', row.project_id)
    .eq('gate', 'spec_drift')
    .gte('started_at', since)
    .order('started_at', { ascending: false })
    .limit(50)
  if (error) return { state: 'missing', why: 'Mushi Mushi could not read the spec check results.' }
  const list = (runs ?? []) as Array<{ id: string; commit_sha: string | null; status: string }>
  if (list.length === 0) return { state: 'no_spec' }
  const mine = list.find((r) => r.commit_sha === row.head_sha)
  if (!mine) return { state: 'missing', why: 'The spec check in CI has not posted a result for this commit yet. It compares when CI runs on it.' }
  if (mine.status === 'running') return { state: 'missing', why: 'The spec check for this commit is still running.' }
  if (mine.status === 'error') return { state: 'missing', why: 'The spec check for this commit failed to run.' }
  const { data: found, error: fErr } = await db
    .from('gate_findings')
    .select('rule_id, message, file_path, suggested_fix')
    .eq('gate_run_id', mine.id)
    .eq('severity', 'error')
    .limit(40)
  if (fErr) return { state: 'missing', why: 'Mushi Mushi could not read the spec check findings.' }
  const breaking: ApiFinding[] = ((found ?? []) as Array<{ rule_id: string | null; message: string; file_path: string | null; suggested_fix: { method?: string; path?: string } | null }>).map((f) => ({
    rule: f.rule_id ?? 'spec-drift',
    message: f.message,
    where: f.suggested_fix?.path ? `${(f.suggested_fix.method ?? '').toUpperCase()} ${f.suggested_fix.path}`.trim() : f.file_path,
  }))
  return { state: 'result', breaking }
}

/**
 * The app's last finished Security scan's policy list (ADR 0122 decision 8), read only when a SQL
 * file changes a permission. A missing or old scan is a setup gap (setupUrl, the Security page);
 * a scan Mushi could not read is not, so it stays a blocking Not checked.
 */
async function policyScanFor(db: SupabaseClient, projectId: string, files: readonly PrCheckFile[], detailsUrl: string): Promise<{ scan: PolicyScan | null; scanWithoutRefsAt?: string | null; setupUrl?: string }> {
  if (privilegeChanges(files).length === 0) return { scan: null }
  const { data, error } = await db
    .from('security_check_runs')
    .select('finished_at, summary')
    .eq('project_id', projectId)
    .eq('status', 'done')
    // A fix_live re-test reads one report's finding only: not a scan of the app's policies.
    .neq('trigger', 'fix_live')
    .order('finished_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (error) return { scan: null }
  const setupUrl = setupUrlOf(detailsUrl, 'security_scan')
  if (!data) return { scan: null, setupUrl }
  const run = data as { finished_at: string | null; summary: { policyRefs?: unknown } | null }
  const refs = run.summary?.policyRefs
  if (!run.finished_at) return { scan: null, setupUrl }
  // A scan made before policy references were recorded: say so, not "no scan" (sieve S-r8-5).
  if (!Array.isArray(refs)) return { scan: null, scanWithoutRefsAt: run.finished_at, setupUrl }
  return { scan: { refs: refs as PolicyRef[], scannedAt: run.finished_at }, setupUrl }
}

/**
 * The console page of an app setup step, from the check's details link (same console, same app):
 * the serve command lives in Fixes, All attempts (Fix screens); the Security scan on Security.
 */
function setupUrlOf(detailsUrl: string, step: 'serve_command' | 'security_scan'): string {
  try {
    const u = new URL(detailsUrl)
    const project = u.searchParams.get('project') ?? ''
    const base = u.pathname.replace(/fixes\/?$/, '')
    const q = `project=${encodeURIComponent(project)}`
    return step === 'serve_command' ? `${u.origin}${base}fixes?view=attempts&${q}#quality-gate` : `${u.origin}${base}security?${q}`
  } catch {
    return detailsUrl
  }
}

/**
 * The console page where a person decides one held fix (D22): Fixes, Shipped past a hold, with that
 * fix open. Same console and app as the check's details link.
 */
function decideUrlOf(detailsUrl: string, attemptId: string): string {
  try {
    const u = new URL(detailsUrl)
    const project = u.searchParams.get('project') ?? ''
    const base = u.pathname.replace(/fixes\/?$/, '')
    return `${u.origin}${base}fixes?view=holds&project=${encodeURIComponent(project)}&held=${encodeURIComponent(attemptId)}`
  } catch {
    return detailsUrl
  }
}

/** The change with every diff the rules read, and which screen and SQL files they also read whole at the head. */
interface ReadFiles { files: PrCheckFile[]; complete: boolean; headDate: string | null; wantHead: number[]; wantSql: number[]; chars: number }

async function readFiles(gh: PrCheckGithub, token: string, row: PrCheckRow, listed: NonNullable<Awaited<ReturnType<PrCheckGithub['listFiles']>>>): Promise<ReadFiles> {
  let filled = 0
  let chars = 0
  let cut = false
  const files: PrCheckFile[] = []
  const wantHead: number[] = []
  const wantSql: number[] = []
  for (const f of listed.files) {
    chars += f.patch?.length ?? 0
    if (chars > PR_CHECK_PATCH_CHARS) {
      cut = true
      files.push({ ...f, patch: null, head: null })
      continue
    }
    // GitHub leaves the diff out of a large change's listing. A file the change adds is all new, so
    // its diff is the file itself, read at the head commit (#1411: two new migrations went unchecked).
    // A picture has no diff either; read as text, twenty of them used up the characters of the whole check.
    if (f.status === 'added' && !diffIsWhole(f) && !NO_TEXT_FILE.test(f.filename) && filled < PR_CHECK_FILL_FILES) {
      filled++
      const text = await gh.readFile(token, row.repo, f.filename, row.head_sha).catch(() => null)
      if (text !== null && text.length <= PR_CHECK_HEAD_BYTES) {
        chars += text.length
        files.push({ filename: f.filename, status: f.status, patch: addedFilePatch(text), head: isScreenCode(f.filename) ? text : null })
        continue
      }
    }
    if (f.patch !== null && f.status !== 'removed' && isScreenCode(f.filename) && wantHead.length < PR_CHECK_HEAD_FILES) wantHead.push(files.length)
    if (f.patch !== null && f.status !== 'removed' && f.status !== 'added' && /\.sql$/i.test(f.filename) && wantSql.length < PR_CHECK_SQL_FILES) wantSql.push(files.length)
    files.push({ filename: f.filename, status: f.status, patch: f.patch, head: null, ...(f.previous_filename ? { previous_filename: f.previous_filename } : {}), ...(typeof f.changes === 'number' ? { changes: f.changes } : {}) })
  }
  return { files, complete: listed.complete && !cut, headDate: listed.headDate ?? null, wantHead, wantSql, chars }
}

/** Fill in the whole text of the wanted files between `from` and `to`. */
async function readHeads(gh: PrCheckGithub, token: string, row: PrCheckRow, read: ReadFiles, want: readonly number[], from = 0, to = read.files.length): Promise<void> {
  for (const i of want) {
    if (i < from || i >= to) continue
    const f = read.files[i]!
    const head = await gh.readFile(token, row.repo, f.filename, row.head_sha).catch(() => null)
    if (head !== null && head.length <= PR_CHECK_HEAD_BYTES) f.head = head
  }
}

/** What the parts already done found: items and names only, never a diff or a file's text. */
interface Parts {
  /** The commit the change is compared with, so every part reads the same change while the base branch moves on. */
  base: string | null
  /** The change those parts read. Another one (GitHub's list changed) starts over. */
  digest: string
  /** `next`: the first member still to read; null when all are. */
  folded?: { fixes: FoldedFix[]; next: number | null }
  rules?: PrRulesResult & { next: number }
}

/** What the mark of a check keeps between two workers. */
interface Kept {
  parts: Parts | null
  /** A person or GitHub asked for it: a failed capture is made again. */
  force?: boolean
  /** Tries that ended in an error, in good order: since when, and the last one. */
  failing?: { since: string; at: string }
}

/** How this worker takes a large change. */
interface PartWork {
  /** The parts already done, or null. */
  parts: Parts | null
  /** A step of the pass does one part; the webhook and the console hand a large change over to it. */
  step: boolean
  /** A step of this check was cut: also a small change goes in parts, and the parts are smaller. */
  cut: boolean
}
const HAND_OVER: PartWork = { parts: null, step: false, cut: false }
/** A large change whose first part is still to do. */
const NOTHING_YET: Parts = { base: null, digest: '' }

const keptIn = (payload: unknown): Kept => {
  const k = (payload ?? {}) as Partial<Kept>
  return { ...k, parts: k.parts?.digest ? k.parts : null }
}

async function digestOf(files: readonly ListedFile[]): Promise<string> {
  const text = files.map((f) => `${f.status}\u0000${f.filename}\u0000${f.patch ?? ''}`).join('\u0001')
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/**
 * The change, its folded fixes and what the text rules find. In one go for most pull requests. A large
 * one goes in parts, one per worker: the folded fixes, then the text rules by files; `more` is what to
 * keep until the next part. The last part gets everything, so its result is the one a single go gives.
 * Null: GitHub did not return the files.
 */
async function readChange(
  db: SupabaseClient,
  deps: PrCheckDeps,
  row: PrCheckRow,
  token: string,
  detailsUrl: string,
  work: PartWork,
): Promise<{ files: ReadFiles; folded: FoldedFix[]; rules?: PrRulesResult } | { more: Parts } | null> {
  const { gh, now } = deps
  const baseRef = work.parts?.base ?? row.base_ref
  const listed = await gh.listFiles(token, row.repo, row.pr_number, baseRef ? { baseRef, headSha: row.head_sha } : undefined)
  if (!listed) return null
  const large = work.cut || work.parts !== null || listed.files.length > PARTS_FROM_FILES || listed.files.reduce((n, f) => n + (f.patch?.length ?? 0), 0) > PARTS_FROM_CHARS
  if (large && !work.step) return { more: NOTHING_YET }
  const read = await readFiles(gh, token, row, listed)
  const foldedNow = (portion?: Parameters<typeof foldedFixes>[7]) => foldedFixes(db, gh, token, row, read, now, detailsUrl, portion)
  if (!large) {
    await readHeads(gh, token, row, read, [...read.wantHead, ...read.wantSql])
    return { files: read, folded: (await foldedNow()).fixes }
  }
  const digest = await digestOf(listed.files)
  const parts = work.parts?.digest === digest ? work.parts : null
  if (!parts?.folded || parts.folded.next !== null) {
    const folded = await foldedNow({ from: parts?.folded?.next ?? 0, done: parts?.folded?.fixes ?? [], max: work.cut ? MEMBERS_AFTER_CUT : MEMBERS_PER_PART })
    return { more: { base: parts?.base ?? listed.baseSha ?? null, digest, folded } }
  }
  const from = parts.rules?.next ?? 0
  if (from < read.files.length) {
    const next = Math.min(read.files.length, from + (work.cut ? RULE_FILES_AFTER_CUT : RULE_FILES_PER_PART))
    await readHeads(gh, token, row, read, read.wantHead, from, next)
    const found = prRuleHits(read.files.slice(from, next))
    const before = parts.rules ?? { hits: [], unread: [], unbalanced: [] }
    return { more: { ...parts, rules: { hits: [...before.hits, ...found.hits], unread: [...before.unread, ...found.unread], unbalanced: [...before.unbalanced, ...found.unbalanced], next } } }
  }
  await readHeads(gh, token, row, read, read.wantSql)
  return { files: read, folded: parts.folded.fixes, ...(parts.rules ? { rules: parts.rules } : {}) }
}

const markKey = (checkId: string) => `pr-check:${checkId}`

/**
 * Do `work` as the holder of this check and end the mark, after an error too: only a worker that never
 * came back counts as cut. `work` answers the parts to keep, or null when the check is done. After an
 * error the parts before it stay, and a later pass tries again.
 */
async function underMark(db: SupabaseClient, mark: StepMark, now: Date, force: boolean, work: () => Promise<Parts | null>): Promise<'more' | 'done'> {
  let parts: Parts | null
  try {
    parts = await work()
  } catch (err) {
    const before = keptIn(mark.payload)
    const at = now.toISOString()
    await endMark(db, mark, { parts: before.parts, force, failing: { since: before.failing?.since ?? at, at } } satisfies Kept)
    throw err
  }
  const end = await endMark(db, mark, parts ? ({ parts, force } satisfies Kept) : null)
  return parts || end === 'again' ? 'more' : 'done'
}

/** Store the outcome and complete the check run. */
async function finish(
  db: SupabaseClient,
  deps: PrCheckDeps,
  row: PrCheckRow,
  policy: QualityPolicy,
  access: { token: string; canPostChecks: boolean } | null,
  result: { outcome: PrCheckOutcome; checks: PrCheckItem[]; reasons: string[]; uiTouched: boolean },
  /** The files the result was computed from; the expectation contract needs them (absent = none). */
  files: { files: PrCheckFile[]; complete: boolean } | null = null,
): Promise<void> {
  const now = deps.now
  const carried = await carriedOverride(db, row, result, files)
  if (carried) row = { ...row, ...carried }
  await patchRow(db, row.id, {
    status: 'done',
    outcome: result.outcome,
    checks: result.checks.slice(0, PR_CHECK_MAX_ITEMS),
    reasons: result.reasons.slice(0, 30),
    ui_touched: result.uiTouched,
    completed_at: now.toISOString(),
    ...(carried ?? {}),
  }, now)
  if (carried) plog.info('override carried to a new head', { checkId: row.id, from: carried.override_reason.slice(13, 20) })
  const expectation = files ? await recordExpectation(db, row, files, result) : null
  if (expectation) await writeExpectationToBody(db, deps, row, expectation)
  await postResult(db, deps, row, policy, access, result, expectation)
}

/** Complete the check run on GitHub with this result (and an owner's override, when it has one). */
async function postResult(
  db: SupabaseClient,
  deps: PrCheckDeps,
  row: PrCheckRow,
  policy: QualityPolicy,
  access: { token: string; canPostChecks: boolean } | null,
  result: { outcome: PrCheckOutcome; checks: PrCheckItem[]; reasons: string[] },
  expectation: Expectation | null,
): Promise<void> {
  if (!access?.canPostChecks) return
  const now = deps.now
  const override = row.override_reason ? { by: await overriderName(db, row.override_by), reason: row.override_reason } : null
  const out = checkRunOutput(result, { mode: policy.prCheckMode, override, detailsUrl: deps.detailsUrl(row.project_id, row.id), expectation })
  const body = {
    name: PR_CHECK_NAME,
    head_sha: row.head_sha,
    status: 'completed',
    conclusion: out.conclusion,
    completed_at: now.toISOString(),
    details_url: deps.detailsUrl(row.project_id, row.id),
    external_id: row.id,
    output: { title: out.title, summary: out.summary, ...(out.text ? { text: out.text } : {}) },
  }
  const r = row.check_run_id ? await deps.gh.updateCheck(access.token, row.repo, row.check_run_id, body) : await deps.gh.createCheck(access.token, row.repo, body)
  if ('error' in r) await patchRow(db, row.id, { post_error: postErrorWords(r.error) }, now)
  else if ('id' in r) await patchRow(db, row.id, { check_run_id: r.id, post_error: null }, now)
  else if (row.post_error) await patchRow(db, row.id, { post_error: null }, now)
}

/**
 * An override of an earlier head of this PR whose flagged lines this head repeats byte for byte
 * (overrideCarries): the columns to store, or null, for an app in the override_carry_forward ring.
 * Only a hold or Not checked computed from a full file list carries; a row that already has its own override keeps it. Never throws.
 */
async function carriedOverride(
  db: SupabaseClient,
  row: PrCheckRow,
  result: { outcome: PrCheckOutcome; checks: PrCheckItem[] },
  files: { complete: boolean } | null,
): Promise<{ override_by: string | null; override_reason: string; overridden_at: string } | null> {
  if (row.override_reason || result.outcome === 'pass' || !files?.complete) return null
  // operator-flags.ts override_carry_forward: off, every new head is checked afresh, as before.
  if (!(await releaseFlagOn(db, row.project_id, 'override_carry_forward').catch(() => false))) return null
  const { data, error } = await db
    .from('pr_checks')
    .select('head_sha, checks, override_by, override_reason, overridden_at')
    .eq('project_id', row.project_id)
    .eq('repo', row.repo)
    .eq('pr_number', row.pr_number)
    .neq('head_sha', row.head_sha)
    .not('override_reason', 'is', null)
    .order('overridden_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  const prior = (error ? null : data) as Pick<PrCheckRow, 'head_sha' | 'checks' | 'override_by' | 'override_reason' | 'overridden_at'> | null
  if (!prior?.override_reason || prior.head_sha === row.head_sha) return null
  if (!overrideCarries(prior.checks ?? [], result.checks)) return null
  return { override_by: prior.override_by, override_reason: carriedOverrideReason(prior.head_sha, prior.override_reason), overridden_at: prior.overridden_at ?? new Date().toISOString() }
}

/** Append (or refresh) the contract block in the fix PR's body. Never throws. */
async function writeExpectationToBody(db: SupabaseClient, deps: PrCheckDeps, row: PrCheckRow, e: Expectation): Promise<void> {
  if (!deps.gh.writeFixPrBody) return
  try {
    const installationId = await installationFor(db, row.project_id, row.repo)
    if (!installationId) return
    const wrote = await deps.gh.writeFixPrBody(installationId, row.repo, row.pr_number, (body) => withExpectationBlock(body, e)).catch(() => 'refused' as const)
    if (wrote === 'refused') plog.info('expectation not written to the PR body', { checkId: row.id })
  } catch (err) {
    plog.warn('expectation not written to the PR body', { checkId: row.id, err: errorForLog(err) })
  }
}

/**
 * The expectation contract (ADR 0124, phase 1) of a Mushi fix PR's head, stored
 * on the check and the fix. Only PRs a fix attempt owns get one; a person's PR
 * never does. Show only, and never throws: each write stands alone, so a
 * database without the column (code deployed before its migration) changes
 * nothing else.
 */
async function recordExpectation(
  db: SupabaseClient,
  row: PrCheckRow,
  files: { files: PrCheckFile[]; complete: boolean },
  result: { outcome: PrCheckOutcome; checks: PrCheckItem[] },
): Promise<Expectation | null> {
  try {
    const fix = await fixOfPr(db, row)
    if (!fix) return null
    const e = computeExpectation({ files: files.files, filesComplete: files.complete, checks: result.checks, outcome: result.outcome, about: await fixAboutAreas(db, [fix.id]) })
    const a = await db.from('pr_checks').update({ expectation: e }).eq('id', row.id)
    const b = await db.from('fix_attempts').update({ expectation: e }).eq('id', fix.id)
    if (a.error || b.error) plog.warn('expectation not stored', { checkId: row.id, err: errorForLog(a.error ?? b.error) })
    return e
  } catch (err) {
    plog.warn('expectation not computed', { checkId: row.id, err: errorForLog(err) })
    return null
  }
}

/** The stored contract of a check, or null (none, or a database without the column). */
async function storedExpectation(db: SupabaseClient, checkId: string): Promise<Expectation | null> {
  const { data, error } = await db.from('pr_checks').select('expectation').eq('id', checkId).maybeSingle()
  if (error) return null
  const e = (data as { expectation?: unknown } | null)?.expectation
  return e && typeof e === 'object' && (e as { version?: unknown }).version === 1 ? (e as Expectation) : null
}

/** The overrider's name as GitHub will show it: their account name, or the part of their email before the @. */
async function overriderName(db: SupabaseClient, userId: string | null): Promise<string> {
  if (!userId) return 'an owner'
  try {
    const { data } = await db.auth.admin.getUserById(userId)
    const u = data?.user
    const meta = (u?.user_metadata ?? {}) as { full_name?: unknown; name?: unknown; user_name?: unknown }
    const name = [meta.full_name, meta.name, meta.user_name].find((v): v is string => typeof v === 'string' && v.trim().length > 0)
    return (name ?? u?.email?.split('@')[0] ?? 'an owner').slice(0, 60)
  } catch {
    return 'an owner'
  }
}

/** The installation that binds this app to this repo. */
async function installationFor(db: SupabaseClient, projectId: string, repo: string): Promise<number | null> {
  const { data } = await db
    .from('project_repos')
    .select('github_app_installation_id')
    .eq('project_id', projectId)
    .ilike('repo_url', `https://github.com/${repo.replace(/[%_\\]/g, (c) => `\\${c}`)}`)
    .not('github_app_installation_id', 'is', null)
    .limit(1)
    .maybeSingle()
  const id = (data as { github_app_installation_id?: number | null } | null)?.github_app_installation_id
  return typeof id === 'number' ? id : null
}

/** "Check again" (console) or GitHub's Re-run: the same head, from the start. */
export async function recheckPrCheck(db: SupabaseClient, deps: PrCheckDeps, checkId: string): Promise<PrCheckRow | null> {
  const row = await readRow(db, { id: checkId })
  if (!row) return null
  const installationId = await installationFor(db, row.project_id, row.repo)
  const policy = await loadQualityPolicy(db, row.project_id)
  if (!installationId || !policy) return row
  const mark = await claimForPerson(db, row.id, deps.now)
  if (!mark) return readRow(db, { id: row.id })
  const end = await underMark(db, mark, deps.now, true, async () => {
    await patchRow(db, row.id, { status: 'running', reasons: [] }, deps.now)
    return await runCheck(db, deps, { ...row, status: 'running' }, policy, installationId, null, true)
  })
  if (end === 'more') askForChecks()
  return readRow(db, { id: row.id })
}

/**
 * "Check this pull request now" (console): a PR that was open before Mushi check was turned on has no
 * row until its next commit. Read its head from GitHub and check it, as the webhook would.
 */
export async function checkPullNow(
  db: SupabaseClient,
  deps: PrCheckDeps,
  input: { projectId: string; repo: string; prNumber: number },
): Promise<{ ok: true; row: PrCheckRow } | { ok: false; code: 'OFF' | 'NO_APP' | 'NOT_FOUND' | 'NOT_OPEN' | 'DRAFT'; message: string }> {
  const repo = input.repo.toLowerCase()
  const policy = await loadQualityPolicy(db, input.projectId)
  if (!policy || policy.prCheckMode === 'off') return { ok: false, code: 'OFF', message: 'Mushi check is off for this app. Turn it on first (Fixes, Automation).' }
  const installationId = await installationFor(db, input.projectId, repo)
  if (!installationId) return { ok: false, code: 'NO_APP', message: `${repo} is not connected through the Mushi Mushi GitHub App, so Mushi Mushi cannot read or check its pull requests.` }
  const access = await deps.gh.access(installationId, repo)
  const pull = await deps.gh.readPull(access.token, repo, input.prNumber)
  if (!pull) return { ok: false, code: 'NOT_FOUND', message: `Pull request #${input.prNumber} was not found in ${repo}.` }
  if (!pull.open) return { ok: false, code: 'NOT_OPEN', message: `Pull request #${input.prNumber} is not open.` }
  if (pull.draft) return { ok: false, code: 'DRAFT', message: 'This pull request is a draft. Mushi Mushi checks it when it is ready for review.' }
  const rows = await startPrCheck(db, deps, { ...pull, installationId, repo, prNumber: input.prNumber }, { force: true })
  const row = rows.find((r) => r.project_id === input.projectId)
  if (!row) return { ok: false, code: 'OFF', message: 'Another app connected this repo first, and Mushi Mushi checks it there.' }
  return { ok: true, row }
}

/**
 * An owner or admin lets this one head merge, with a reason (3-500 characters).
 * The check run reads success with who and why; a new commit is checked again.
 */
export async function overridePrCheck(
  db: SupabaseClient,
  deps: PrCheckDeps,
  input: { checkId: string; userId: string; reason: string },
): Promise<{ ok: true; row: PrCheckRow } | { ok: false; code: 'NOT_FOUND' | 'NOTHING_TO_OVERRIDE' | 'VALIDATION_ERROR'; message: string }> {
  const reason = input.reason.trim()
  if (reason.length < 3 || reason.length > 500) return { ok: false, code: 'VALIDATION_ERROR', message: 'Say why this head may merge (3 to 500 characters). It goes to the audit log and onto the check.' }
  const row = await readRow(db, { id: input.checkId })
  if (!row) return { ok: false, code: 'NOT_FOUND', message: 'No such check.' }
  if (row.outcome === 'pass' && row.status === 'done') return { ok: false, code: 'NOTHING_TO_OVERRIDE', message: 'This head passed: there is nothing to override.' }
  const at = deps.now.toISOString()
  await patchRow(db, row.id, { override_by: input.userId, override_reason: reason, overridden_at: at }, deps.now)
  const next = { ...row, override_by: input.userId, override_reason: reason, overridden_at: at }
  const installationId = await installationFor(db, row.project_id, row.repo)
  const policy = await loadQualityPolicy(db, row.project_id)
  if (installationId && policy) {
    try {
      const access = await deps.gh.access(installationId, row.repo)
      if (access.canPostChecks) {
        const by = await overriderName(db, input.userId)
        const out = checkRunOutput({ outcome: row.outcome, checks: row.checks, reasons: row.reasons }, { mode: policy.prCheckMode, override: { by, reason }, detailsUrl: deps.detailsUrl(row.project_id, row.id), expectation: await storedExpectation(db, row.id) })
        const body = { name: PR_CHECK_NAME, head_sha: row.head_sha, status: 'completed', conclusion: out.conclusion, completed_at: at, details_url: deps.detailsUrl(row.project_id, row.id), external_id: row.id, output: { title: out.title, summary: out.summary } }
        const r = row.check_run_id ? await deps.gh.updateCheck(access.token, row.repo, row.check_run_id, body) : await deps.gh.createCheck(access.token, row.repo, body)
        if ('error' in r) await patchRow(db, row.id, { post_error: postErrorWords(r.error) }, deps.now)
        else if ('id' in r) await patchRow(db, row.id, { check_run_id: r.id, post_error: null }, deps.now)
      }
    } catch (err) {
      plog.warn('override not posted', { checkId: row.id, err: errorForLog(err) })
    }
  }
  return { ok: true, row: (await readRow(db, { id: row.id })) ?? next }
}

/**
 * A check whose steps were cut twice in a row, or failed for hours: Not checked, with the reason, on
 * the console and on GitHub. What it had found stays: a hold among it still holds.
 */
async function finishUnread(db: SupabaseClient, deps: PrCheckDeps, row: PrCheckRow, policy: QualityPolicy, installationId: number, parts: Parts | null, why: string): Promise<void> {
  const access = await deps.gh.access(installationId, row.repo).catch(() => null)
  const kept = (row.checks ?? []).map((c): PrCheckItem => (c.id === 'screens' && c.status === 'not_checked' ? { ...c, label: 'Screens: not compared', detail: why } : c))
  if (kept.length === 0 && parts?.folded) {
    kept.push(...evaluatePrCheck({ files: [], filesComplete: true, screens: { state: 'none', why: '' }, policy, folded: parts.folded.fixes, now: deps.now }).checks.filter((c) => c.id === 'folded_fixes'))
  }
  const holds = kept.filter((c) => c.status === 'fail' && !c.advisory)
  const next = kept.length > 0 ? 'What it had found until then is listed.' : 'Nothing in this pull request was checked.'
  await finish(db, deps, row, policy, access, {
    outcome: holds.length > 0 ? 'hold' : 'not_checked',
    checks: kept,
    reasons: [...holds.map((c) => c.detail), `${why} ${next} Look at it yourself, split it, or press Check again.`],
    uiTouched: row.ui_touched,
  })
}

type CaptureRun = { id: string; status: string; started_at: string; finished_at?: string | null; detail: string | null; current_progress?: { fix_attempt_id?: string | null } | null }

const queueOver = (run: CaptureRun, now: Date) => run.status === 'queued' && now.getTime() - Date.parse(run.started_at) > BRANCH_CAPTURE_QUEUED_MS

/**
 * The open checks with something to do now: first those with parts to do or a worker that never came
 * back, then the oldest. One that still waits for its screens is not among them.
 */
async function dueChecks(db: SupabaseClient, now: Date, limit: number): Promise<Array<{ row: PrCheckRow; run: CaptureRun | null }>> {
  const { data: marks, error: markErr } = await db.from('ci_step_marks').select('pr_check_id, lease_until, failed_at:payload->failing->>at').not('pr_check_id', 'is', null).order('updated_at', { ascending: true }).limit(200)
  if (markErr) throw new Error(`pr check sweep read failed: ${markErr.message}`)
  const held = new Set<string>()
  const free: string[] = []
  // The claim decides on the database's clock; this only leaves out what is plainly at work, or failed a moment ago.
  for (const m of (marks ?? []) as Array<{ pr_check_id: string; lease_until: string | null; failed_at?: string | null }>) {
    const later = (m.lease_until && Date.parse(m.lease_until) > Date.now()) || (m.failed_at && now.getTime() - Date.parse(m.failed_at) < FAILED_PAUSE_MS)
    if (later) held.add(m.pr_check_id)
    else free.push(m.pr_check_id)
  }
  const [open, marked] = await Promise.all([
    db
      .from('pr_checks')
      .select(PR_CHECK_COLUMNS)
      .neq('status', 'done')
      .lt('updated_at', new Date(now.getTime() - 60_000).toISOString())
      .order('updated_at', { ascending: true })
      .limit(limit),
    free.length > 0 ? db.from('pr_checks').select(PR_CHECK_COLUMNS).in('id', free.slice(0, limit)).limit(limit) : { data: [], error: null },
  ])
  const error = open.error ?? marked.error
  if (error) throw new Error(`pr check sweep read failed: ${error.message}`)
  const first = (marked.data ?? []) as PrCheckRow[]
  const rows = [...first, ...((open.data ?? []) as PrCheckRow[]).filter((r) => !held.has(r.id) && !first.some((f) => f.id === r.id))]
  const runIds = rows.filter((r) => r.status === 'waiting' && r.screens_run_id).map((r) => r.screens_run_id!)
  const { data: runs, error: runErr } = runIds.length > 0 ? await db.from('ux_runs').select('id, status, started_at, finished_at, detail, current_progress').in('id', runIds) : { data: [], error: null }
  if (runErr) throw new Error(`pr check sweep read failed: ${runErr.message}`)
  const runOf = new Map(((runs ?? []) as CaptureRun[]).map((r) => [r.id, r]))
  return rows
    .map((row) => ({ row, run: (row.screens_run_id && runOf.get(row.screens_run_id)) || null }))
    .filter(({ row, run }) => {
      if (free.includes(row.id)) return true
      if (row.status === 'running') return now.getTime() - Date.parse(row.updated_at) >= RUNNING_STALE_MS
      return !run || ['failed', 'stopped', 'done'].includes(run.status) || queueOver(run, now)
    })
}

export interface PrCheckSweep {
  finished: number
  expired: number
  restarted: number
  /** Parts of large checks done. */
  parts: number
  failed: number
  /** Something is left to do: another worker goes on. */
  more: boolean
}

/**
 * One step of the ci-sync pass: finish checks whose screens came back (or failed), end the ones no
 * worker took within 3 hours, start the ones again whose worker was cut, and do the parts of large
 * ones. It stops after the first change it read, so one worker never reads two.
 */
export async function sweepPrChecks(db: SupabaseClient, deps: PrCheckDeps, opts: { limit?: number; run?: string } = {}): Promise<PrCheckSweep> {
  const out: PrCheckSweep = { finished: 0, expired: 0, restarted: 0, parts: 0, failed: 0, more: false }
  const due = await dueChecks(db, deps.now, opts.limit ?? 15)
  for (const [i, { row, run }] of due.entries()) {
    try {
      const mark = await claimMark(db, markKey(row.id), { step: true, run: opts.run, prCheckId: row.id })
      if (!mark) continue
      let read = false
      const kept = keptIn(mark.payload)
      const end = await underMark(db, mark, deps.now, mark.again || kept.force === true, async () => {
        // What it was before the claim may be old: another worker can have finished it in between.
        const fresh = await readRow(db, { id: row.id })
        if (!fresh || (fresh.status === 'done' && !mark.takenOver && !mark.again)) return null
        const r = await stepCheck(db, deps, fresh, run, mark, kept, out)
        read = r.read
        return r.parts
      })
      if (!read) continue
      out.more = end === 'more' || i < due.length - 1
      return out
    } catch (err) {
      plog.warn('pr check sweep row failed', { checkId: row.id, err: errorForLog(err) })
      out.failed++
      // The others get their turn in the next worker; the next pass tries this one again.
      await patchRow(db, row.id, {}, deps.now).catch(() => undefined)
      out.more = i < due.length - 1
      return out
    }
  }
  return out
}

/** What one check needs now. `read`: its change was read, which is all one worker does. */
async function stepCheck(db: SupabaseClient, deps: PrCheckDeps, row: PrCheckRow, run: CaptureRun | null, mark: StepMark, kept: Kept, out: PrCheckSweep): Promise<{ read: boolean; parts: Parts | null }> {
  const now = deps.now
  const done = { read: true, parts: null }
  const installationId = await installationFor(db, row.project_id, row.repo)
  const policy = await loadQualityPolicy(db, row.project_id)
  if (!installationId || !policy) {
    await patchRow(db, row.id, { status: 'done', outcome: 'not_checked', reasons: ['This repo is no longer connected through the Mushi Mushi GitHub App.'], completed_at: now.toISOString() }, now)
    return { read: false, parts: null }
  }
  // Cut after the result was stored and before GitHub had it: post what is stored.
  if (row.status === 'done' && !mark.again) {
    const access = await deps.gh.access(installationId, row.repo)
    await postResult(db, deps, row, policy, access, row, await storedExpectation(db, row.id))
    out.finished++
    return done
  }
  const work: PartWork = { parts: kept.parts, step: true, cut: mark.cuts > 0 || mark.takenOver }
  const failedOut = kept.failing !== undefined && now.getTime() - Date.parse(kept.failing.since) >= FAILING_MAX_MS
  if (mark.cuts >= CUTS_MAX || failedOut) {
    plog.error('pr check given up', { checkId: row.id, cuts: mark.cuts, failingSince: kept.failing?.since ?? null })
    await finishUnread(db, deps, row, policy, installationId, work.parts, failedOut ? FAILING_WHY : CUT_WHY)
    out.finished++
    return done
  }
  const partOrEnd = (parts: Parts | null) => {
    if (parts) out.parts++
    return { read: true, parts }
  }
  if (row.status === 'running' || mark.again) {
    if (mark.again) await patchRow(db, row.id, { status: 'running', reasons: [] }, now)
    if (!work.parts) out.restarted++
    return partOrEnd(await runCheck(db, deps, { ...row, status: 'running' }, policy, installationId, null, mark.again || kept.force === true, work))
  }
  // waiting: what happened to the capture?
  let screens: PrScreens | null = null
  const pairwise = await releaseFlagOn(db, row.project_id, 'pairwise_screen_hold')
  let waitForLook = false
  let pairwiseTimedOut = false
  // A fix PR shares its fix's capture: read the pair by the run's own subject.
  const fixId = run?.current_progress?.fix_attempt_id ?? null
  if (!run) screens = { state: 'none', why: 'The screen capture of this pull request is gone.' }
  else if (run.status === 'failed' || run.status === 'stopped') screens = { state: 'none', why: run.detail ?? 'The screen capture failed.' }
  else if (run.status === 'done') {
    const pair = fixId ? await screenPairFor(db, row.project_id, fixId, row.head_sha) : await prScreenPairFor(db, row.project_id, row.id, row.head_sha)
    screens = pair ? { state: 'pair', pair } : { state: 'none', why: 'The capture finished but its pages could not be read.' }
    // ADR 0122: a confirmed drop waits for its side-by-side look, which the same ci-sync pass asks
    // after this step. The check stays in progress (up to PAIRWISE_WAIT_MS after the capture) and
    // a later pass finishes it; GitHub is told once, later passes only touch the row. Past the wait,
    // a look that never came finishes neutral: "Screens not compared (timed out)", never a stop.
    if (pair && pairwise && pairVerdict(pair, { scoreDrop: policy.scoreDrop, floor: policy.screensFloor, pairwise: true }).needsPairwise.length > 0) {
      if (now.getTime() - Date.parse(run.finished_at ?? run.started_at) >= PAIRWISE_WAIT_MS) pairwiseTimedOut = true
      else if (pagesAwaitingLook(row.checks).length > 0) {
        await patchRow(db, row.id, {}, now)
        return { read: false, parts: null }
      } else waitForLook = true
    }
  } else if (queueOver(run, now)) {
    const why = 'No worker of this app took the screen capture within 3 hours. Start one (mushi work 0.46.0 or newer, with the sandbox), then press Check again.'
    await db.from('ux_runs').update({ status: 'failed', detail: why, finished_at: now.toISOString(), updated_at: now.toISOString() }).eq('id', run.id).eq('status', 'queued')
    await releaseRunBudget(db, run.id).catch(() => null)
    screens = { state: 'none', why }
    out.expired++
  }
  if (!screens) return { read: false, parts: null }
  const access = await deps.gh.access(installationId, row.repo)
  const detailsUrl = deps.detailsUrl(row.project_id, row.id)
  const change = await readChange(db, deps, row, access.token, detailsUrl, work)
  if (!change) {
    await finish(db, deps, row, policy, access, { outcome: 'not_checked', checks: row.checks, reasons: ['GitHub did not return the pull request\'s files (it may be closed or gone).'], uiTouched: row.ui_touched })
    return done
  }
  if ('more' in change) return partOrEnd(change.more)
  const { files, folded, rules } = change
  const policyScan = await policyScanFor(db, row.project_id, files.files, detailsUrl)
  // ADR 0129: the sweep has no GitHub event, so it reads the branch, or an agent's branch under a
  // person's login would read as a person's pull request (r13, pipeline-rethink review 1).
  const result = evaluatePrCheck({ files: files.files, rules, filesComplete: files.complete, headDate: files.headDate, screens, policy, folded, policyScan, ...(await ruleItemsFor(db, row, files.files, await branchOf(deps.gh, access.token, row))), pairwise, pairwiseTimedOut, now })
  if (waitForLook) {
    await patchRow(db, row.id, { status: 'waiting', outcome: 'not_checked', checks: result.checks, reasons: result.reasons }, now)
    if (access.canPostChecks && row.check_run_id) {
      const o = waitingOutput(
        'A screen seems worse; Mushi Mushi is comparing its old and new picture side by side.',
        'The result replaces this when the comparison is done. If it is not done within 3 hours, the screen says Not checked.',
      )
      const r = await deps.gh.updateCheck(access.token, row.repo, row.check_run_id, { status: 'in_progress', details_url: detailsUrl, output: o })
      if ('error' in r) await patchRow(db, row.id, { post_error: postErrorWords(r.error) }, now)
    }
    return done
  }
  await finish(db, deps, row, policy, access, result, files)
  out.finished++
  return done
}
