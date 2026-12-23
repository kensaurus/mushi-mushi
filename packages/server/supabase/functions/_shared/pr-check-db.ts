/**
 * FILE: packages/server/supabase/functions/_shared/pr-check-db.ts
 * PURPOSE: "Mushi check" on every pull request (ADR 0116), the database and
 *          GitHub side:
 *            startPrCheck     a PR opened / got a commit / left draft (webhook),
 *                             or a person or GitHub asked to check again
 *            sweepPrChecks    ci-sync: finish checks whose screens came back,
 *                             end the ones no worker took in 3 hours
 *            overridePrCheck  an owner or admin lets one head merge, with a reason
 *          Each reads the PR's files (and the head's screen files), runs the
 *          pure rules (pr-check.ts), stores one row per head in pr_checks and
 *          posts the GitHub check run "Mushi check".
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
import { isScreenCode, type PrCheckFile } from './pr-check-rules.ts'
import { prScreenPairFor, screenPairFor } from './screen-pair-db.ts'
import { pairVerdict } from './screen-pair.ts'
import { pagesAwaitingLook, PAIRWISE_WAIT_MS } from './screen-pairwise.ts'
import { queueBranchCapture, queuePrBranchCapture } from './branch-capture-queue.ts'
import { BRANCH_CAPTURE_QUEUED_MS, BRANCH_CAPTURE_TAKE } from './branch-capture.ts'
import { releaseRunBudget } from './llm-reservations.ts'
import { log } from './logger.ts'
import { PR_CHECK_COLUMNS, type PrCheckRow } from './pr-check-read.ts'
import { releaseFlagOn } from './rollout.ts'
import { privilegeChanges, type PolicyRef, type PolicyScan } from './rls-blast-radius.ts'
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
/** A file larger than this is not read whole. */
const PR_CHECK_HEAD_BYTES = 300_000
/** Added files whose diff GitHub left out, read whole at the head commit instead. */
const PR_CHECK_FILL_FILES = 20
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
/** A check still "running" after this (the function died mid-way) is started again by the sweep. */
const RUNNING_STALE_MS = 15 * 60_000
/** On a check the sweep has started again. One that stops a second time ends as Not checked. */
const RESTARTED_NOTE = 'This check stopped before it could finish, so Mushi Mushi started it again.'
const STOPPED_TWICE = 'This check stopped twice before it could finish, so nothing in this pull request was checked. Very large pull requests can do this. Look at it yourself, split it, or press Check again.'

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
  ): Promise<{ files: Array<{ filename: string; status: string; patch: string | null; previous_filename?: string | null; changes?: number | null }>; complete: boolean; headDate?: string } | null>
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
export async function prCheckProjects(db: SupabaseClient, repo: string, installationId: number): Promise<Array<{ projectId: string; policy: QualityPolicy }>> {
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
 * Start (or restart) the check of one PR head for each app that has it on.
 * Returns the rows it touched. Drafts are not checked (ADR 0047).
 */
export async function startPrCheck(db: SupabaseClient, deps: PrCheckDeps, ev: PrEvent, opts: { force?: boolean } = {}): Promise<PrCheckRow[]> {
  if (ev.draft) return []
  const repo = ev.repo.toLowerCase()
  if (!REPO_RE.test(repo) || !SHA_RE.test(ev.headSha) || !Number.isInteger(ev.prNumber) || ev.prNumber <= 0) return []
  const projects = await prCheckProjects(db, repo, ev.installationId)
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
  if (opts.force) await patchRow(db, row.id, { status: 'running', reasons: [] }, deps.now)
  await runCheck(db, deps, { ...row, status: 'running' }, first.policy, ev.installationId, ev.headRef, opts.force === true)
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
): Promise<FoldedFix[]> {
  const pull = await gh.readPull(token, row.repo, row.pr_number).catch(() => null)
  const body = pull?.body ?? ''
  const ids = mushiReportIds(body).slice(0, 60)
  const ctx: HeldCtx = { batchNeed: batch ? diffReadNeed(batch.files, batch.complete) : null, decideUrl: (id) => (detailsUrl ? decideUrlOf(detailsUrl, id) : undefined) }
  // Each file with its patch: a lockfile carries a held fix only with the same lines (fold-holds.ts).
  const batchFiles = batch ? new Map(batch.files.map((f) => [f.filename, f.patch] as const)) : undefined
  if (ids.length === 0) return unlistedHeldFixes(db, gh, token, row, body, batchFiles, new Set(), now, ctx)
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
  const quality = await foldQualityOf(db, row.project_id, allAttempts)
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
    // The report's newest attempt the quality gate checked (S-D); absent while the flag is off.
    if (quality) fix.quality = list.map((a) => quality.get(a.id)).find((q) => q != null) ?? null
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
  for (const { fix, shipped } of out) {
    if (!shipped) continue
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
  return [...out.map((o) => o.fix), ...(await unlistedHeldFixes(db, gh, token, row, text, batchFiles, new Set(ids), now, ctx))]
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
 * Release flag pr_check_fold_quality (S-D, audit-pipeline Critical #1): each folded attempt's newest
 * stored quality verdict (ADR 0102), and whether an owner approved it. Undefined = the flag is off.
 * An unreadable table reads as no verdict (the item then says what the AI review said, as before).
 */
async function foldQualityOf(db: SupabaseClient, projectId: string, attemptIds: readonly string[]): Promise<Map<string, { verdict: 'ship' | 'hold' | 'needs_you'; approved: boolean }> | undefined> {
  if (!(await releaseFlagOn(db, projectId, 'pr_check_fold_quality').catch(() => false))) return undefined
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

async function runCheck(db: SupabaseClient, deps: PrCheckDeps, row: PrCheckRow, policy: QualityPolicy, installationId: number, headRef: string | null, force = false): Promise<void> {
  const { gh, now } = deps
  let access: { token: string; canPostChecks: boolean }
  try {
    access = await gh.access(installationId, row.repo)
  } catch (err) {
    const why = `Mushi Mushi could not read this repo with its GitHub App: ${String((err as Error)?.message ?? err).slice(0, 200)}`
    await finish(db, deps, row, policy, null, { outcome: 'not_checked', checks: [], reasons: [why], uiTouched: false })
    return
  }
  // A restarted run (the sweep found it stale) has no event branch: read it, as the sweep does (ADR 0129).
  if (headRef === null) headRef = (await branchOf(gh, access.token, row)) ?? null
  const detailsUrl = deps.detailsUrl(row.project_id, row.id)
  let checkRunId = row.check_run_id
  let postError: string | null = access.canPostChecks ? null : postErrorWords('the installation has no Checks: write')
  if (access.canPostChecks) {
    const body = { name: PR_CHECK_NAME, head_sha: row.head_sha, status: 'in_progress', details_url: detailsUrl, external_id: row.id, output: { title: 'Checking this pull request', summary: 'Mushi Mushi is reading the change.' } }
    const r = checkRunId ? await gh.updateCheck(access.token, row.repo, checkRunId, body) : await gh.createCheck(access.token, row.repo, body)
    if ('error' in r) postError = postErrorWords(r.error)
    else if ('id' in r) checkRunId = r.id
  }
  await patchRow(db, row.id, { check_run_id: checkRunId, post_error: postError }, now)
  row = { ...row, check_run_id: checkRunId, post_error: postError }

  const files = await readFiles(gh, access.token, row)
  if (!files) {
    await finish(db, deps, row, policy, access, { outcome: 'not_checked', checks: [], reasons: ['GitHub did not return the pull request\'s files (it may be closed or gone).'], uiTouched: false })
    return
  }
  const uiTouched = !files.complete || files.files.some((f) => isUiPath(f.filename))
  const folded = await foldedFixes(db, gh, access.token, row, files, now, detailsUrl)
  let screens: PrScreens = { state: 'none', why: '' }
  if (uiTouched && files.complete && row.from_fork) {
    screens = { state: 'none', why: FORK_SCREENS_WHY }
  } else if (uiTouched && files.complete) {
    // A Mushi fix's PR: its quality gate captures the same head (ADR 0112). Share that one capture,
    // so a fix PR never costs two worker runs and two AI reservations.
    const fix = await fixOfPr(db, row)
    const common = { projectId: row.project_id, headSha: row.head_sha, baseRef: row.base_ref, files: files.files.map((f) => f.filename), requestedBy: null, now }
    const q = fix
      ? await queueBranchCapture(db as never, { ...common, attempt: fix })
      : await queuePrBranchCapture(db as never, {
        ...common,
        prCheckId: row.id,
        repo: row.repo,
        branch: headRef,
        // "Check again" never waits on a capture that already failed for this head.
        retryFailed: force,
      })
    if (q.ok || q.code === 'ALREADY_CAPTURED') {
      const online = await branchWorkerOnline(db, row.project_id, now)
      const note = online
        ? 'A worker of this app is capturing the screens of its base and head to compare them.'
        : 'Waiting for a worker of this app that serves branches (mushi work 0.46.0 or newer, with the sandbox). It waits up to 3 hours.'
      const policyScan = await policyScanFor(db, row.project_id, files.files, detailsUrl)
      const partial = evaluatePrCheck({ files: files.files, filesComplete: true, headDate: await stampDate(db, row.project_id, files.headDate), screens: { state: 'waiting', note }, policy, folded, policyScan, ...(await ruleItemsFor(db, row, files.files, headRef)), pairwise: await releaseFlagOn(db, row.project_id, 'pairwise_screen_hold'), now })
      await patchRow(db, row.id, { status: 'waiting', outcome: 'not_checked', checks: partial.checks, reasons: partial.reasons, ui_touched: true, ...(q.ok ? { screens_run_id: q.uxRunId } : {}) }, now)
      if (access.canPostChecks && checkRunId) {
        const out = waitingOutput(note)
        const r = await gh.updateCheck(access.token, row.repo, checkRunId, { status: 'in_progress', details_url: detailsUrl, output: out })
        if ('error' in r) await patchRow(db, row.id, { post_error: postErrorWords(r.error) }, now)
      }
      return
    }
    // Release flag setup_gap_off_pr (ADR 0122, ADR 0116 Block promotion): an app with no serve command
    // has one setup step. The screens item is an advisory Not checked that says so and links to it.
    screens = q.code === 'NO_SERVE_COMMAND' && (await releaseFlagOn(db, row.project_id, 'setup_gap_off_pr').catch(() => false))
      ? { state: 'setup', why: SERVE_SETUP_WHY, settingsUrl: setupUrlOf(detailsUrl, 'serve_command') }
      : { state: 'none', why: q.message }
  }
  const policyScan = await policyScanFor(db, row.project_id, files.files, detailsUrl)
  const result = evaluatePrCheck({ files: files.files, filesComplete: files.complete, headDate: await stampDate(db, row.project_id, files.headDate), screens, policy, folded, policyScan, ...(await ruleItemsFor(db, row, files.files, headRef)), pairwise: await releaseFlagOn(db, row.project_id, 'pairwise_screen_hold'), now })
  await finish(db, deps, row, policy, access, result, files)
}

/**
 * Release flags pr_check_migration_safety and pr_check_test_weakening (ADR 0122):
 * which of the Migrations and Tests items this app's check has. A flag that
 * cannot be read is off (today's behaviour). The Tests item holds only on a
 * pull request a Mushi fix opened.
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
): Promise<Pick<PrCheckInput, 'migrationSafety' | 'testWeakening' | 'apiContract' | 'rulesAdvisory' | 'deletedCopyNote' | 'guards'>> {
  const [migrationSafety, tests, api, rulesAdvisory, deletedCopyNote, guards] = await Promise.all([
    releaseFlagOn(db, row.project_id, 'pr_check_migration_safety').catch(() => false),
    releaseFlagOn(db, row.project_id, 'pr_check_test_weakening').catch(() => false),
    releaseFlagOn(db, row.project_id, 'pr_check_api_contract').catch(() => false),
    releaseFlagOn(db, row.project_id, 'pr_check_rules_advisory').catch(() => false),
    releaseFlagOn(db, row.project_id, 'pr_check_deleted_copy_note').catch(() => false),
    releaseFlagOn(db, row.project_id, BUG_GUARD_FLAGS.prCheck).catch(() => false),
  ])
  const out: Pick<PrCheckInput, 'migrationSafety' | 'testWeakening' | 'apiContract' | 'rulesAdvisory' | 'deletedCopyNote' | 'guards'> = { migrationSafety, rulesAdvisory, deletedCopyNote }
  const fix = tests || guards ? await fixOfPr(db, row).catch(() => null) : null
  if (tests) out.testWeakening = { agentPr: fix !== null }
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
 * Release flag rls_blast_radius (ADR 0122): the app's last finished Security
 * scan's policy list, read only when the flag is on for this app and a SQL
 * file changes a permission. Undefined = the flag is off (no Policies item).
 * With release flag setup_gap_off_pr, a missing or old scan is a setup gap (setupUrl, the
 * Security page); a scan Mushi could not read is not, so it stays a blocking Not checked.
 */
async function policyScanFor(db: SupabaseClient, projectId: string, files: readonly PrCheckFile[], detailsUrl: string): Promise<{ scan: PolicyScan | null; scanWithoutRefsAt?: string | null; setupUrl?: string } | undefined> {
  if (!(await releaseFlagOn(db, projectId, 'rls_blast_radius'))) return undefined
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
  const setup = async () => ((await releaseFlagOn(db, projectId, 'setup_gap_off_pr').catch(() => false)) ? { setupUrl: setupUrlOf(detailsUrl, 'security_scan') } : {})
  if (!data) return { scan: null, ...(await setup()) }
  const run = data as { finished_at: string | null; summary: { policyRefs?: unknown } | null }
  const refs = run.summary?.policyRefs
  if (!run.finished_at) return { scan: null, ...(await setup()) }
  // A scan made before policy references were recorded: say so, not "no scan" (sieve S-r8-5).
  if (!Array.isArray(refs)) return { scan: null, scanWithoutRefsAt: run.finished_at, ...(await setup()) }
  return { scan: { refs: refs as PolicyRef[], scannedAt: run.finished_at }, ...(await setup()) }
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

async function readFiles(gh: PrCheckGithub, token: string, row: PrCheckRow): Promise<{ files: PrCheckFile[]; complete: boolean; headDate: string | null } | null> {
  const listed = await gh.listFiles(token, row.repo, row.pr_number, row.base_ref ? { baseRef: row.base_ref, headSha: row.head_sha } : undefined)
  if (!listed) return null
  let read = 0
  let filled = 0
  let chars = 0
  let cut = false
  const files: PrCheckFile[] = []
  for (const f of listed.files) {
    chars += f.patch?.length ?? 0
    if (chars > PR_CHECK_PATCH_CHARS) {
      cut = true
      files.push({ ...f, patch: null, head: null })
      continue
    }
    let head: string | null = null
    // GitHub leaves the diff out of a large change's listing. A file the change adds is all new, so
    // its diff is the file itself, read at the head commit (#1411: two new migrations went unchecked).
    if (f.patch === null && f.status === 'added' && filled < PR_CHECK_FILL_FILES) {
      filled++
      const text = await gh.readFile(token, row.repo, f.filename, row.head_sha).catch(() => null)
      if (text !== null && text.length <= PR_CHECK_HEAD_BYTES) {
        chars += text.length
        files.push({ filename: f.filename, status: f.status, patch: addedFilePatch(text), head: isScreenCode(f.filename) ? text : null })
        continue
      }
    }
    if (f.patch !== null && f.status !== 'removed' && isScreenCode(f.filename) && read < PR_CHECK_HEAD_FILES) {
      read++
      head = await gh.readFile(token, row.repo, f.filename, row.head_sha).catch(() => null)
      if (head !== null && head.length > PR_CHECK_HEAD_BYTES) head = null
    }
    files.push({ filename: f.filename, status: f.status, patch: f.patch, head, ...(f.previous_filename ? { previous_filename: f.previous_filename } : {}), ...(typeof f.changes === 'number' ? { changes: f.changes } : {}) })
  }
  return { files, complete: listed.complete && !cut, headDate: listed.headDate ?? null }
}

/**
 * The head commit's date for Content facts, only for an app in the date_stamp_autopass ring
 * (ADR 0122). Without it every date change holds, as before the flag.
 */
async function stampDate(db: SupabaseClient, projectId: string, headDate: string | null): Promise<string | null> {
  if (!headDate) return null
  return (await releaseFlagOn(db, projectId, 'date_stamp_autopass')) ? headDate : null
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
  // On GitHub (the PR body and the check summary) only where the release flag is on (ADR 0122/0124);
  // the console shows the stored contract to everyone.
  const onGithub = expectation ? await expectationOnGithub(db, row.project_id) : false
  if (expectation && onGithub) await writeExpectationToBody(db, deps, row, expectation)
  if (!access?.canPostChecks) return
  const override = row.override_reason ? { by: await overriderName(db, row.override_by), reason: row.override_reason } : null
  const out = checkRunOutput(result, { mode: policy.prCheckMode, override, detailsUrl: deps.detailsUrl(row.project_id, row.id), expectation: onGithub ? expectation : null })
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
  // Release flag override_carry_forward (ADR 0122): off, every new head is checked afresh, as before.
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

/** Release flag fix_pr_expectation_contract: is the contract shown on GitHub for this app? Never throws. */
async function expectationOnGithub(db: SupabaseClient, projectId: string): Promise<boolean> {
  return await releaseFlagOn(db, projectId, 'fix_pr_expectation_contract').catch(() => false)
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
    plog.warn('expectation not written to the PR body', { checkId: row.id, err: String(err).slice(0, 200) })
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
    if (a.error || b.error) plog.warn('expectation not stored', { checkId: row.id, err: String(a.error?.message ?? b.error?.message ?? '').slice(0, 200) })
    return e
  } catch (err) {
    plog.warn('expectation not computed', { checkId: row.id, err: String(err).slice(0, 200) })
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
  await patchRow(db, row.id, { status: 'running', reasons: [] }, deps.now)
  await runCheck(db, deps, { ...row, status: 'running' }, policy, installationId, null, true)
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
        const out = checkRunOutput({ outcome: row.outcome, checks: row.checks, reasons: row.reasons }, { mode: policy.prCheckMode, override: { by, reason }, detailsUrl: deps.detailsUrl(row.project_id, row.id), expectation: (await expectationOnGithub(db, row.project_id)) ? await storedExpectation(db, row.id) : null })
        const body = { name: PR_CHECK_NAME, head_sha: row.head_sha, status: 'completed', conclusion: out.conclusion, completed_at: at, details_url: deps.detailsUrl(row.project_id, row.id), external_id: row.id, output: { title: out.title, summary: out.summary } }
        const r = row.check_run_id ? await deps.gh.updateCheck(access.token, row.repo, row.check_run_id, body) : await deps.gh.createCheck(access.token, row.repo, body)
        if ('error' in r) await patchRow(db, row.id, { post_error: postErrorWords(r.error) }, deps.now)
        else if ('id' in r) await patchRow(db, row.id, { check_run_id: r.id, post_error: null }, deps.now)
      }
    } catch (err) {
      plog.warn('override not posted', { checkId: row.id, err: String(err) })
    }
  }
  return { ok: true, row: (await readRow(db, { id: row.id })) ?? next }
}

/**
 * ci-sync's tick: finish checks whose screens came back (or failed), end the
 * ones no worker took within 3 hours, restart the ones that died running.
 */
export async function sweepPrChecks(db: SupabaseClient, deps: PrCheckDeps, opts: { limit?: number } = {}): Promise<{ finished: number; expired: number; restarted: number }> {
  const now = deps.now
  const { data, error } = await db
    .from('pr_checks')
    .select(PR_CHECK_COLUMNS)
    .neq('status', 'done')
    .lt('updated_at', new Date(now.getTime() - 60_000).toISOString())
    .order('updated_at', { ascending: true })
    .limit(opts.limit ?? 15)
  if (error) throw new Error(`pr check sweep read failed: ${error.message}`)
  let finished = 0
  let expired = 0
  let restarted = 0
  for (const row of (data ?? []) as PrCheckRow[]) {
    try {
      const installationId = await installationFor(db, row.project_id, row.repo)
      const policy = await loadQualityPolicy(db, row.project_id)
      if (!installationId || !policy) {
        await patchRow(db, row.id, { status: 'done', outcome: 'not_checked', reasons: ['This repo is no longer connected through the Mushi Mushi GitHub App.'], completed_at: now.toISOString() }, now)
        continue
      }
      if (row.status === 'running') {
        if (now.getTime() - Date.parse(row.updated_at) < RUNNING_STALE_MS) continue
        if (row.reasons?.includes(RESTARTED_NOTE)) {
          const access = await deps.gh.access(installationId, row.repo).catch(() => null)
          await finish(db, deps, row, policy, access, { outcome: 'not_checked', checks: [], reasons: [STOPPED_TWICE], uiTouched: row.ui_touched })
          finished++
          continue
        }
        await patchRow(db, row.id, { reasons: [RESTARTED_NOTE] }, now)
        await runCheck(db, deps, row, policy, installationId, null)
        restarted++
        continue
      }
      // waiting: what happened to the capture?
      const run = row.screens_run_id
        ? ((await db.from('ux_runs').select('id, status, started_at, finished_at, detail').eq('id', row.screens_run_id).maybeSingle()).data as { id: string; status: string; started_at: string; finished_at?: string | null; detail: string | null } | null)
        : null
      let screens: PrScreens | null = null
      const pairwise = await releaseFlagOn(db, row.project_id, 'pairwise_screen_hold')
      let waitForLook = false
      let pairwiseTimedOut = false
      // A fix PR shares its fix's capture: read the pair by the run's own subject.
      const fixId = run ? (((await db.from('ux_runs').select('current_progress').eq('id', run.id).maybeSingle()).data as { current_progress?: { fix_attempt_id?: string | null } } | null)?.current_progress?.fix_attempt_id ?? null) : null
      if (!run) screens = { state: 'none', why: 'The screen capture of this pull request is gone.' }
      else if (run.status === 'failed' || run.status === 'stopped') screens = { state: 'none', why: run.detail ?? 'The screen capture failed.' }
      else if (run.status === 'done') {
        const pair = fixId ? await screenPairFor(db, row.project_id, fixId, row.head_sha) : await prScreenPairFor(db, row.project_id, row.id, row.head_sha)
        screens = pair ? { state: 'pair', pair } : { state: 'none', why: 'The capture finished but its pages could not be read.' }
        // ADR 0122: a confirmed drop waits for its side-by-side look, which the same ci-sync tick asks
        // after this phase. The check stays in progress (up to PAIRWISE_WAIT_MS after the capture) and
        // a later tick finishes it; GitHub is told once, later ticks only touch the row. Past the wait,
        // a look that never came finishes neutral: "Screens not compared (timed out)", never a stop.
        if (pair && pairwise && pairVerdict(pair, { scoreDrop: policy.scoreDrop, floor: policy.screensFloor, pairwise: true }).needsPairwise.length > 0) {
          if (now.getTime() - Date.parse(run.finished_at ?? run.started_at) >= PAIRWISE_WAIT_MS) pairwiseTimedOut = true
          else if (pagesAwaitingLook(row.checks).length > 0) {
            await patchRow(db, row.id, {}, now)
            continue
          } else waitForLook = true
        }
      } else if (now.getTime() - Date.parse(run.started_at) > BRANCH_CAPTURE_QUEUED_MS && run.status === 'queued') {
        const why = 'No worker of this app took the screen capture within 3 hours. Start one (mushi work 0.46.0 or newer, with the sandbox), then press Check again.'
        await db.from('ux_runs').update({ status: 'failed', detail: why, finished_at: now.toISOString(), updated_at: now.toISOString() }).eq('id', run.id).eq('status', 'queued')
        await releaseRunBudget(db, run.id).catch(() => null)
        screens = { state: 'none', why }
        expired++
      }
      if (!screens) continue
      const access = await deps.gh.access(installationId, row.repo)
      const files = await readFiles(deps.gh, access.token, row)
      if (!files) {
        await finish(db, deps, row, policy, access, { outcome: 'not_checked', checks: row.checks, reasons: ['GitHub did not return the pull request\'s files (it may be closed or gone).'], uiTouched: row.ui_touched })
        continue
      }
      const folded = await foldedFixes(db, deps.gh, access.token, row, files, deps.now, deps.detailsUrl(row.project_id, row.id))
      const policyScan = await policyScanFor(db, row.project_id, files.files, deps.detailsUrl(row.project_id, row.id))
      // ADR 0129: the sweep has no GitHub event, so it reads the branch, or an agent's branch under a
      // person's login would read as a person's pull request (r13, pipeline-rethink review 1).
      const result = evaluatePrCheck({ files: files.files, filesComplete: files.complete, headDate: await stampDate(db, row.project_id, files.headDate), screens, policy, folded, policyScan, ...(await ruleItemsFor(db, row, files.files, await branchOf(deps.gh, access.token, row))), pairwise, pairwiseTimedOut, now })
      if (waitForLook) {
        await patchRow(db, row.id, { status: 'waiting', outcome: 'not_checked', checks: result.checks, reasons: result.reasons }, now)
        if (access.canPostChecks && row.check_run_id) {
          const out = waitingOutput(
            'A screen seems worse; Mushi Mushi is comparing its old and new picture side by side.',
            'The result replaces this when the comparison is done. If it is not done within 3 hours, the screen says Not checked.',
          )
          const r = await deps.gh.updateCheck(access.token, row.repo, row.check_run_id, { status: 'in_progress', details_url: deps.detailsUrl(row.project_id, row.id), output: out })
          if ('error' in r) await patchRow(db, row.id, { post_error: postErrorWords(r.error) }, now)
        }
        continue
      }
      await finish(db, deps, row, policy, access, result, files)
      finished++
    } catch (err) {
      plog.warn('pr check sweep row failed', { checkId: row.id, err: String(err) })
    }
  }
  return { finished, expired, restarted }
}
