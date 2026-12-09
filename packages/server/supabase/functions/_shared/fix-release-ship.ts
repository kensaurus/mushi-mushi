/**
 * FILE: packages/server/supabase/functions/_shared/fix-release-ship.ts
 * PURPOSE: A fix PR closed without merging whose change shipped inside a
 *          merged release PR is a merged fix (live walk 2026-12-01: #1214 was
 *          closed, its change shipped in #1217, and Mushi said "closed without
 *          merging", kept the bug open and offered the branch for clean-up).
 *
 * Three ways in, one decision (release-ship.ts findShippingRelease):
 *   - a fix PR just closed unmerged (ci-sync, the pull_request.closed webhook):
 *     shipCheckClosedFix checks a batch the report already records, by number
 *     and by its shipping evidence, before the paginated list of PRs merged
 *     into the default branch in the last 30 days;
 *   - a PR merged into the default branch (webhook): shipScanMergedPr checks
 *     fix PRs still open whose report the batch lists or that record a fold
 *     into it (the batch often merges first, and the body can omit the id),
 *     then the closed fixes it lists or whose commit it carries;
 *   - ci-sync's sweep, every tick: reconcileReleaseShips revisits closed
 *     fixes of the last 30 days, oldest visit first, every 6 hours, because
 *     the release usually merges after the fix PRs close and PR webhooks do
 *     not reach Mushi today. Its 60-day backfill is a dry run unless asked.
 * Merged-PR scans keyset-page those open attempts, a page of report ids at a
 * time, and read them before closed fixes spend the shared GitHub budget.
 * Calls are held for a closed fix only when one qualifies for a read. A
 * squash keeps its pull, its diff and the batch diff, and that diff is read
 * only while a candidate needs content. A commit match keeps its pull.
 *
 * A match runs finalizeFixMerge with source 'release_train': the attempt is
 * shipped (shipped_at = the release's merge time, merged_via_pr_*; its own
 * closed PR stays closed, merged_at null, since 2026-12-05), the bug
 * goes to Fixed, fixes_succeeded is metered once. Content-only evidence never
 * promotes a second attempt of a report that already has a merged one.
 */

import type { getServiceClient } from './db.ts'
import { finalizeFixMerge, type FixAttemptMergeRow } from './fix-merge.ts'
import { foldedIntoOf } from './fix-loop-status.ts'
import { recordMergedHead } from './fix-verify-db.ts'
import { parseGithubRepoUrl } from './github.ts'
import { log as rootLog } from './logger.ts'
import { CONTENT_ONLY_RATIO, contentOverlap, fileOverlap, findShippingRelease, foldedIntoFromComments, isRevertTitle, LISTED_CONTENT_RATIO, listsMushiReport, looksLikeRelease, mushiReportIds, prReference, type AddedLines, type MergedPrFacts, type ShipMatch } from './release-ship.ts'
import { ShipGithub, toMerged, type FetchLike, type PullFacts } from './release-ship-github.ts'

type Db = ReturnType<typeof getServiceClient>
const log = rootLog.child('fix-release-ship')

const DAY_MS = 24 * 3600_000
/** How far back a release may have merged, for the live checks and the sweep. */
export const SHIP_WINDOW_DAYS = 30
/** The one-off backfill's window. */
export const BACKFILL_WINDOW_DAYS = 60
/** The sweep revisits one closed fix at most this often. */
export const SHIP_REVISIT_MS = 6 * 3600_000
/**
 * Of each sweep's rows, at most this many are fixes opened in the last
 * RECENT_FIX_MS, visited first. The rest go oldest visit first, so none
 * starves. A release usually ships fixes opened a day or two before it: on
 * 2026-12-03, 823 closed fixes took about 14 h a round at 10 a tick, and 22
 * fixes shipped in #1346 waited behind 434 older ones.
 */
export const RECENT_FIX_SHARE = 6
export const RECENT_FIX_MS = 48 * 3600_000
/** Merged PRs read closely (commits, then files) per fix. */
const MAX_RELEASES_READ = 6
/** Closed fixes the merged-PR scan reads from GitHub. */
const MAX_FIX_READS = 20
/**
 * Calls reserved for one eligible closed fix, so an open fix stops early.
 * A commit match needs its pull. A squash needs its pull and its own diff.
 * The batch diff is one more call, read only while a candidate that needs
 * content is checked, so it cannot spend the pull a commit match still needs.
 * A closed row that does not qualify reserves nothing.
 */
const CLOSED_COMMIT_READS = 1
const CLOSED_CONTENT_READS = 2
const BATCH_DIFF_READS = 1

export const SHIP_ATTEMPT_COLUMNS = 'id, project_id, report_id, agent, branch, commit_sha, pr_url, pr_number, merged_at, shipped_at, pr_state, repo_id, created_at, updated_at'

export interface ShipAttemptRow extends FixAttemptMergeRow {
  pr_state?: string | null
  shipped_at?: string | null
  repo_id?: string | null
  created_at?: string | null
  updated_at?: string | null
}

/** owner/name, lower case, of a PR URL. */
export function repoOfPrUrl(prUrl: string | null | undefined): string | null {
  const ref = prUrl ? parseGithubRepoUrl(prUrl.split('/pull/')[0]) : null
  return ref ? `${ref.owner}/${ref.repo}`.toLowerCase() : null
}

export function prNumberOfAttempt(a: { pr_url: string | null; pr_number: number | null }): number | null {
  if (typeof a.pr_number === 'number' && a.pr_number > 0) return a.pr_number
  const n = Number(/\/pull\/(\d+)/.exec(a.pr_url ?? '')?.[1])
  return Number.isFinite(n) && n > 0 ? n : null
}

/** Commit, line, or at-merge evidence that `release` shipped `fix`. `named` is a fold or a listing. */
async function matchFixInRelease(
  gh: ShipGithub,
  repo: string,
  fix: Pick<PullFacts, 'number' | 'headSha' | 'createdAt'> & { reportId?: string | null },
  release: MergedPrFacts,
  base: string,
  named: boolean,
  fixLinesBox: { value: AddedLines | null | undefined },
): Promise<ShipMatch | null> {
  const facts: MergedPrFacts = { ...release, commitShas: await gh.commitShas(repo, release.number) }
  const byCommit = findShippingRelease(fix, [facts], { defaultBranch: base })
  if (byCommit) return byCommit
  if (fixLinesBox.value === undefined) fixLinesBox.value = await gh.addedLines(repo, fix.number)
  const fixLines = fixLinesBox.value
  if (!fixLines) return null
  const byLines = findShippingRelease({ ...fix, addedLines: fixLines }, [{ ...facts, addedLines: await gh.addedLines(repo, release.number) }], { defaultBranch: base })
  if (byLines) return byLines
  // A PR that names the fix: its diff may be cut off (GitHub lists 300 files at most here) or the
  // fix was re-applied by hand, so read the fix's own files as they are at the merge commit.
  if (named && release.mergeSha) {
    const ov = await overlapAtMerge(gh, repo, fixLines, release.mergeSha)
    if (ov && ov.total > 0 && ov.ratio >= LISTED_CONTENT_RATIO) return { release, evidence: 'listed_content', overlap: ov.ratio }
  }
  return null
}

/** The merged PR that shipped one closed fix PR, from the PRs merged into the default branch since `windowDays`. */
export async function findReleaseForClosedFix(
  gh: ShipGithub,
  repo: string,
  fix: Pick<PullFacts, 'number' | 'headSha' | 'createdAt'> & { reportId?: string | null },
  now: Date,
  windowDays = SHIP_WINDOW_DAYS,
  /** The PR the report records as its fold (reports.custom_metadata.folded_into, same repo). */
  recordedFold: number | null = null,
): Promise<ShipMatch | null> {
  const base = await gh.defaultBranch(repo)
  if (!base) return null
  const windowStart = now.getTime() - windowDays * DAY_MS
  const created = fix.createdAt ? Date.parse(fix.createdAt) : NaN
  const since = Math.max(windowStart, Number.isFinite(created) ? created : 0)
  const fixLinesBox: { value: AddedLines | null | undefined } = { value: undefined }
  const qualifies = (p: { merged: boolean; mergedAt: string | null; fromFork?: boolean; baseRef: string }) => {
    const mergedAt = p.mergedAt ? Date.parse(p.mergedAt) : NaN
    return p.merged && !!p.mergedAt && !p.fromFork && p.baseRef === base && mergedAt >= since
  }
  // The report already names this batch. Read it, and whether it carried the fix, before the
  // paginated merged-PR list. That list is up to three calls, and a spent budget must not hide
  // a batch whose number is already known.
  if (recordedFold != null && recordedFold !== fix.number) {
    const direct = await gh.pull(repo, recordedFold)
    if (direct && qualifies(direct)) {
      const early = await matchFixInRelease(gh, repo, fix, toMerged(direct), base, true, fixLinesBox)
      if (early) return early
    }
  }
  // A failed list is empty here: a comment fold is still read by number below.
  const merged = (await gh.mergedInto(repo, base, new Date(windowStart).toISOString())) ?? []
  // Read the trusted fold comment before direct lookups. The target may be absent from the
  // bounded closed-PR list, just like a fold recorded on the report.
  const foldedInto = foldedIntoFromComments((await gh.comments(repo, fix.number)) ?? [])
  // Fork PRs never ship a fix (R11, lead 2026-12-07); findShippingRelease refuses them too.
  // The closed-PR list is three pages. A batch that merged seconds ago, or that
  // fell off those pages, is still the fold the report or fix comment recorded: read it directly.
  let pool = merged.filter((r) => r.number !== fix.number && !r.fromFork && r.baseRef === base && !!r.mergedAt && Date.parse(r.mergedAt) >= since)
  for (const foldNumber of new Set([recordedFold, foldedInto].filter((n): n is number => n != null && n !== fix.number))) {
    if (pool.some((r) => r.number === foldNumber)) continue
    const direct = await gh.pull(repo, foldNumber)
    if (direct && qualifies(direct)) pool = [toMerged(direct), ...pool]
  }
  const refOf = (r: (typeof pool)[number]) => prReference(r.title, r.body, fix.number, fix.reportId)
  const listed = pool.filter((r) => r.number === foldedInto || r.number === recordedFold || refOf(r) === 'listed')
  // "Closes #N": read it, but only its commit or 90% of the fix's lines ship the fix (findShippingRelease).
  const closing = pool.filter((r) => !listed.includes(r) && refOf(r) === 'closed')
  const releaseLike = pool.filter((r) => !listed.includes(r) && !closing.includes(r) && looksLikeRelease(r) && refOf(r) !== 'replaced')
  const pick = [...listed, ...closing, ...releaseLike].slice(0, MAX_RELEASES_READ)
  for (const r of pick) {
    const match = await matchFixInRelease(gh, repo, fix, r, base, listed.includes(r), fixLinesBox)
    if (match) return match
  }
  // A PR named on purpose (the recorded fold, a "Mushi report:" line) still needs the fix's content:
  // a reworked fix waits for a person ("It shipped in PR #N", linkShippedIn). Lead, R11 2026-12-07.
  return null
}

/** Files of a fix read at a merge commit, at most this many. */
const MAX_FILES_AT_MERGE = 8

/** The share of a fix's added lines in its files as they are at `sha`; null when no file could be read. */
async function overlapAtMerge(gh: ShipGithub, repo: string, fixLines: AddedLines, sha: string): Promise<{ total: number; ratio: number } | null> {
  const paths = Object.keys(fixLines).slice(0, MAX_FILES_AT_MERGE)
  const files: Record<string, string | null> = {}
  for (const p of paths) files[p] = await gh.fileAt(repo, p, sha)
  if (paths.every((p) => files[p] === null)) return null
  const only: AddedLines = Object.fromEntries(paths.map((p) => [p, fixLines[p]!]))
  return fileOverlap(only, files)
}

/** Why a person's "it shipped in #N" was not recorded. */
export type ShippedInRefusal = 'unreadable' | 'not_merged' | 'not_default_branch' | 'merged_before_fix' | 'revert' | 'same_pr' | 'not_named' | 'already_merged' | 'sibling_merged' | 'fork_needs_owner'

/**
 * A person says in the console that a closed fix shipped in merged PR #n
 * (F1, 2026-12-04: a fix reworked while folding into a batch shares too few
 * lines with it for the automatic check). Recorded only when #n is in the
 * same repo, merged into its default branch after the fix opened, not a
 * revert, and names the fix: its body lists the report (`Mushi report:
 * <id>`), it refers to the fix PR, or the fix PR says "Folded into #n".
 * Evidence 'confirmed'; never a second merged fix for one report.
 *
 * A PR from a fork (a contributor's) is linked only when `allowFork`: the route sets it for an
 * owner or admin and audits who vouched (R11, lead 2026-12-07). The automatic paths never ship one.
 */
export async function linkShippedIn(
  db: Db,
  gh: ShipGithub,
  attempt: ShipAttemptRow,
  n: number,
  opts: { allowFork?: boolean } = {},
): Promise<{ linked: true; fromFork?: true; release: { number: number; url: string } } | { linked: false; reason: ShippedInRefusal }> {
  const repo = repoOfPrUrl(attempt.pr_url)
  const fixNumber = prNumberOfAttempt(attempt)
  if (!repo || !fixNumber) return { linked: false, reason: 'unreadable' }
  if (attempt.merged_at || attempt.shipped_at) return { linked: false, reason: 'already_merged' }
  if (n === fixNumber) return { linked: false, reason: 'same_pr' }
  const [pull, base] = await Promise.all([gh.pull(repo, n), gh.defaultBranch(repo)])
  if (!pull || !base) return { linked: false, reason: 'unreadable' }
  if (!pull.merged || !pull.mergedAt) return { linked: false, reason: 'not_merged' }
  if (pull.baseRef !== base) return { linked: false, reason: 'not_default_branch' }
  if (pull.fromFork && !opts.allowFork) return { linked: false, reason: 'fork_needs_owner' }
  if (isRevertTitle(pull.title)) return { linked: false, reason: 'revert' }
  const created = attempt.created_at ? Date.parse(attempt.created_at) : NaN
  if (Number.isFinite(created) && Date.parse(pull.mergedAt) < created) return { linked: false, reason: 'merged_before_fix' }
  const named = prReference(pull.title, pull.body, fixNumber, attempt.report_id) !== null || foldedIntoFromComments((await gh.comments(repo, fixNumber)) ?? []) === n
  if (!named) return { linked: false, reason: 'not_named' }
  const release = toMerged(pull)
  const { promoted, reason } = await promoteShippedFix(db, attempt, { release, evidence: 'confirmed', overlap: null }, repo)
  if (!promoted) return { linked: false, reason: reason === 'sibling_merged' ? 'sibling_merged' : 'already_merged' }
  return { linked: true, ...(pull.fromFork ? { fromFork: true as const } : {}), release: { number: release.number, url: release.url } }
}

/** The batch PR a closed fix PR was folded into. */
export interface FoldTarget {
  number: number
  url: string
}

/**
 * Was this closed fix PR folded into another PR (F8, 2026-12-02)? A person
 * folds reviewed fix PRs into one batch PR and closes them; the batch body
 * lists each folded report as a `Mushi report: <uuid>` line. Looks at the
 * repo's open PRs, then at PRs merged into the default branch since the fix
 * opened. The fix PR itself never counts. Null when nothing lists the report
 * or GitHub could not be read; never throws.
 */
export async function findFoldingPr(
  gh: ShipGithub,
  attempt: Pick<ShipAttemptRow, 'report_id' | 'pr_url' | 'pr_number' | 'created_at'>,
  now: Date,
): Promise<FoldTarget | null> {
  try {
    const repo = repoOfPrUrl(attempt.pr_url)
    const n = prNumberOfAttempt(attempt)
    if (!repo || !attempt.report_id) return null
    const foldedInto = n ? foldedIntoFromComments((await gh.comments(repo, n)) ?? []) : null
    // A fork PR never holds a bug in Fixing as its fold (R11, lead 2026-12-07).
    const lists = (p: { number: number; body: string | null; fromFork?: boolean }) => p.number !== n && !p.fromFork && (p.number === foldedInto || listsMushiReport(p.body, attempt.report_id))
    const open = (await gh.openPulls(repo)) ?? []
    const hit = open.find(lists)
    if (hit) return { number: hit.number, url: hit.url }
    const base = await gh.defaultBranch(repo)
    if (!base) return null
    const windowStart = now.getTime() - SHIP_WINDOW_DAYS * DAY_MS
    const created = attempt.created_at ? Date.parse(attempt.created_at) : NaN
    const since = Math.max(windowStart, Number.isFinite(created) ? created : 0)
    const merged = (await gh.mergedInto(repo, base, new Date(windowStart).toISOString())) ?? []
    const shipped = merged.find((r) => !!r.mergedAt && Date.parse(r.mergedAt) >= since && !isRevertTitle(r.title) && lists(r))
    return shipped ? { number: shipped.number, url: shipped.url } : null
  } catch (err) {
    log.warn('folded-PR check failed (non-fatal)', { prUrl: attempt.pr_url, err: err instanceof Error ? err.message : String(err) })
    return null
  }
}

/**
 * The batch a report records as its fold merged without proof that it carried the fix (R11, lead
 * 2026-12-07: a reworked fix waits for a person). Writes folded_into.merged_at, so the bug asks
 * "Did #N ship this fix?" (bug-state link_shipped) instead of waiting out the 14-day hold. Only while
 * the report is in Fixing and records this batch; never throws.
 */
export async function noteFoldMergedWithoutProof(
  db: Db,
  attempt: Pick<FixAttemptMergeRow, 'report_id' | 'project_id'>,
  batch: { number: number; mergedAt: string | null },
): Promise<boolean> {
  try {
    if (!batch.mergedAt) return false
    const { data: rep } = await db.from('reports').select('status, custom_metadata').eq('id', attempt.report_id).eq('project_id', attempt.project_id).maybeSingle()
    const row = rep as { status?: string; custom_metadata?: unknown } | null
    const fold = foldedIntoOf(row?.custom_metadata)
    if (!row || row.status !== 'fixing' || !fold || fold.pr_number !== batch.number || fold.merged_at) return false
    const meta = row.custom_metadata as Record<string, unknown>
    const { data: done } = await db
      .from('reports')
      .update({ custom_metadata: { ...meta, folded_into: { ...(meta.folded_into as Record<string, unknown>), merged_at: batch.mergedAt } } })
      .eq('id', attempt.report_id)
      .eq('project_id', attempt.project_id)
      .eq('status', 'fixing')
      .select('id')
      .maybeSingle()
    return !!done
  } catch (err) {
    log.warn('fold merged note failed (non-fatal)', { reportId: attempt.report_id, err: err instanceof Error ? err.message : String(err) })
    return false
  }
}

/**
 * Record a closed fix as shipped in `match.release`. Returns whether this
 * call promoted it (false when it was merged already, or the guard held).
 */
export async function promoteShippedFix(
  db: Db,
  attempt: FixAttemptMergeRow,
  match: ShipMatch,
  repository: string,
): Promise<{ promoted: boolean; reason?: string }> {
  if (!attempt.pr_url) return { promoted: false, reason: 'no_pr_url' }
  if (match.evidence !== 'commit') {
    // Content is weaker evidence: never a second merged fix (and a second
    // fixes_succeeded) for a report that already has one.
    const { count, error } = await db
      .from('fix_attempts')
      .select('id', { count: 'exact', head: true })
      .eq('report_id', attempt.report_id)
      .neq('id', attempt.id)
      .not('shipped_at', 'is', null)
    if (error || (count ?? 0) > 0) return { promoted: false, reason: error ? 'sibling_read_failed' : 'sibling_merged' }
  }
  const res = await finalizeFixMerge(db, attempt, {
    prUrl: attempt.pr_url,
    prNumber: attempt.pr_number,
    repository,
    mergedAt: match.release.mergedAt,
    source: 'release_train',
    shippedVia: { number: match.release.number, url: match.release.url, evidence: match.evidence },
  })
  if (res.justMerged) {
    // ADR 0116: the 72 h regression watch and the safety stops find a merge by fix_merge_gates.merge_sha.
    // A fix that shipped inside a fold/release PR gets that row too, at the release's merge commit
    // (260 of 288 fixes in 14 days shipped this way and were never watched). Never throws.
    if (match.release.mergeSha) {
      const rec = await recordMergedHead(db as never, attempt, {
        headSha: attempt.commit_sha ?? match.release.mergeSha,
        mergeSha: match.release.mergeSha,
        mergedAt: match.release.mergedAt ?? new Date().toISOString(),
      })
      if (!rec.recorded) log.warn('regression watch row for a shipped fix not written', { fixAttemptId: attempt.id, err: rec.error ?? null })
    } else {
      log.warn('a fix shipped in a release with no known merge commit: the regression watch cannot see it', { fixAttemptId: attempt.id, release: match.release.number })
    }
    // ADR 0063 marked the report "fix rejected" when the PR closed; it was not.
    const { data: rep } = await db.from('reports').select('custom_metadata').eq('id', attempt.report_id).eq('project_id', attempt.project_id).maybeSingle()
    const meta = (rep?.custom_metadata ?? null) as Record<string, unknown> | null
    if (meta && 'fix_rejected' in meta) {
      const { fix_rejected: _dropped, ...rest } = meta
      await db.from('reports').update({ custom_metadata: rest }).eq('id', attempt.report_id).eq('project_id', attempt.project_id)
    }
    log.info('fix shipped in a release PR', { fixAttemptId: attempt.id, prNumber: attempt.pr_number, release: match.release.number, evidence: match.evidence })
  }
  return { promoted: res.justMerged }
}

/**
 * After a fix PR closed without merging: did it ship in a release? Promotes
 * when it did (unless `dryRun`). Never throws: the close is already recorded.
 */
export async function shipCheckClosedFix(
  db: Db,
  gh: ShipGithub,
  attempt: ShipAttemptRow,
  opts: { now: Date; pull?: PullFacts | null; windowDays?: number; dryRun?: boolean },
): Promise<{ match: ShipMatch | null; promoted: boolean }> {
  try {
    const repo = repoOfPrUrl(attempt.pr_url)
    const n = prNumberOfAttempt(attempt)
    if (!repo || !n || attempt.merged_at || attempt.shipped_at) return { match: null, promoted: false }
    const pull = opts.pull ?? (await gh.pull(repo, n))
    if (!pull || pull.merged || pull.state !== 'closed') return { match: null, promoted: false }
    // The fold the close recorded on the report (closeUnmergedBookkeeping), same repo only. A read error loses only it.
    const { data: rep } = await db.from('reports').select('custom_metadata').eq('id', attempt.report_id).eq('project_id', attempt.project_id).maybeSingle()
    const fold = foldedIntoOf((rep as { custom_metadata?: unknown } | null)?.custom_metadata)
    const recordedFold = fold && repoOfPrUrl(fold.pr_url) === repo ? fold.pr_number : null
    const match = await findReleaseForClosedFix(gh, repo, { ...pull, reportId: attempt.report_id }, opts.now, opts.windowDays, recordedFold)
    // Its recorded batch merged into the default branch after the fix opened, from this repo, and did
    // not carry it: say so on the report, so a person is asked (R11). One more read, only for a fold.
    if (!match && !opts.dryRun && recordedFold != null && !fold?.merged_at) {
      const batch = await gh.pull(repo, recordedFold)
      const base = batch?.merged && batch.mergedAt && !batch.fromFork ? await gh.defaultBranch(repo) : null
      const created = Date.parse(pull.createdAt ?? '')
      if (batch?.mergedAt && base && batch.baseRef === base && !(Number.isFinite(created) && Date.parse(batch.mergedAt) < created)) {
        await noteFoldMergedWithoutProof(db, attempt, { number: batch.number, mergedAt: batch.mergedAt })
      }
    }
    if (!match || opts.dryRun) return { match, promoted: false }
    const { promoted } = await promoteShippedFix(db, attempt, match, repo)
    return { match, promoted }
  } catch (err) {
    log.warn('release check of a closed fix failed (non-fatal)', { fixAttemptId: attempt.id, err: err instanceof Error ? err.message : String(err) })
    return { match: null, promoted: false }
  }
}

export interface ReleaseShipSummary {
  scanned: number
  shipped: Array<{ fixAttemptId: string; prNumber: number | null; releaseNumber: number; releaseUrl: string; evidence: string; promoted: boolean }>
  /** No token, unreadable PR, or the GitHub budget ran out first. */
  skipped: number
  dryRun: boolean
}

/**
 * The sweep phase and the backfill: closed, unmerged fixes created in the
 * last `days`, not visited for `revisitMs`, oldest visit first. A visit
 * stamps updated_at so the next tick moves on. Stops when a token's GitHub
 * budget runs out (those rows are not stamped and come first next time).
 */
export async function reconcileReleaseShips(
  db: Db,
  deps: {
    now: Date
    /** The GitHub token for one attempt (ci-sync: the App installation, else the stored token). */
    token: (attempt: ShipAttemptRow) => Promise<string | null>
    fetch?: FetchLike
    days?: number
    limit?: number
    dryRun?: boolean
    revisitMs?: number
    /** GitHub calls per token per run. */
    budget?: number
  },
): Promise<ReleaseShipSummary> {
  const days = deps.days ?? SHIP_WINDOW_DAYS
  const dryRun = deps.dryRun === true
  const summary: ReleaseShipSummary = { scanned: 0, shipped: [], skipped: 0, dryRun }
  const nowMs = deps.now.getTime()
  const limit = deps.limit ?? 10
  const windowStart = nowMs - days * DAY_MS
  const due = (openedSince: number, n: number) =>
    db
      .from('fix_attempts')
      .select(SHIP_ATTEMPT_COLUMNS)
      .eq('pr_state', 'closed')
      .is('merged_at', null)
      .is('shipped_at', null)
      .not('pr_url', 'is', null)
      // A combined fix's children ship with its lead (ADR 0111).
      .is('combined_into', null)
      .gte('created_at', new Date(openedSince).toISOString())
      .lt('updated_at', new Date(nowMs - (deps.revisitMs ?? SHIP_REVISIT_MS)).toISOString())
      .order('updated_at', { ascending: true })
      .limit(n)
  const [recent, { data, error }] = await Promise.all([due(Math.max(windowStart, nowMs - RECENT_FIX_MS), Math.min(RECENT_FIX_SHARE, limit)), due(windowStart, limit)])
  if (error) {
    log.warn('closed-fix scan failed', { err: error.message })
    return summary
  }
  // Recent fixes first (a failed read of them only loses the order), then the oldest visits.
  const rows: ShipAttemptRow[] = []
  const picked = new Set<string>()
  for (const r of [...((recent.error ? [] : recent.data ?? []) as ShipAttemptRow[]), ...((data ?? []) as ShipAttemptRow[])]) {
    if (rows.length >= limit) break
    if (picked.has(r.id)) continue
    picked.add(r.id)
    rows.push(r)
  }
  const clients = new Map<string, ShipGithub | null>()
  for (const attempt of rows) {
    const key = `${attempt.project_id}|${repoOfPrUrl(attempt.pr_url) ?? ''}`
    if (!clients.has(key)) {
      const token = await deps.token(attempt).catch(() => null)
      clients.set(key, token ? new ShipGithub(deps.fetch ?? ((u, i) => fetch(u, i)), token, deps.budget ?? 60) : null)
    }
    const gh = clients.get(key) ?? null
    if (gh?.exhausted) {
      summary.skipped++
      continue
    }
    summary.scanned++
    if (!gh) summary.skipped++
    const r = gh ? await shipCheckClosedFix(db, gh, attempt, { now: deps.now, windowDays: Math.max(days, SHIP_WINDOW_DAYS), dryRun }) : { match: null, promoted: false }
    if (r.match) {
      summary.shipped.push({ fixAttemptId: attempt.id, prNumber: prNumberOfAttempt(attempt), releaseNumber: r.match.release.number, releaseUrl: r.match.release.url, evidence: r.match.evidence, promoted: r.promoted })
    }
    // A dry run writes nothing. A promoted row was written; any other visit is stamped.
    if (!dryRun && !r.promoted) await db.from('fix_attempts').update({ updated_at: deps.now.toISOString() }).eq('id', attempt.id)
  }
  return summary
}

/** Recorded folds read per page. The repository filter applies before this limit. */
const FOLD_PAGE = 200
/** Pages of recorded folds walked, in id order, so a full page is not the end of the list. */
const FOLD_PAGES = 20
/**
 * Report ids named in one open-attempt query. Recorded folds can supply
 * FOLD_PAGE * FOLD_PAGES ids; one `.in` would put all of them in the URL.
 */
export const REPORT_ID_PAGE = 100

/**
 * Reports in these projects that record a fold into PR #n of `repo`
 * (custom_metadata.folded_into), even when the batch body omits the id.
 * The repository is filtered before the page limit, then the rows are read
 * in id order, so the same pull request number in another repository cannot
 * fill the page and hide this one. A read error keeps the folds already
 * collected. A body listing is still used.
 */
async function reportIdsFoldedInto(db: Db, projectIds: string[], repo: string, prNumber: number): Promise<string[]> {
  if (projectIds.length === 0) return []
  const prLike = `%github.com/${repo.replace(/[\\%_]/g, (c) => `\\${c}`)}/pull/%`
  const ids: string[] = []
  let afterId: string | null = null
  for (let page = 0; page < FOLD_PAGES; page++) {
    let query = db
      .from('reports')
      .select('id, custom_metadata')
      .in('project_id', projectIds)
      .eq('custom_metadata->folded_into->>pr_number', String(prNumber))
      .ilike('custom_metadata->folded_into->>pr_url', prLike)
      .order('id', { ascending: true })
      .limit(FOLD_PAGE)
    if (afterId) query = query.gt('id', afterId)
    const { data, error } = await query
    if (error) {
      log.warn('recorded-fold lookup for a merged batch failed', { repo, pr: prNumber, err: error.message })
      return ids
    }
    if (!Array.isArray(data) || data.length === 0) break
    let lastId: string | null = null
    for (const r of data as Array<{ id?: unknown; custom_metadata?: unknown }>) {
      if (typeof r.id !== 'string') continue
      lastId = r.id
      const fold = foldedIntoOf(r.custom_metadata)
      if (fold && fold.pr_number === prNumber && repoOfPrUrl(fold.pr_url) === repo) ids.push(r.id)
    }
    if (data.length < FOLD_PAGE || !lastId || lastId === afterId) break
    afterId = lastId
  }
  return ids
}

/**
 * The reports (of these) a merged PR names on purpose: listed as "Mushi report: <id>" in its body,
 * or recorded as folded into it (reports.custom_metadata.folded_into, same repo and number).
 * Empty on a read error: the content and commit checks still run.
 */
async function reportsNamedBy(db: Db, release: PullFacts, repo: string, reportIds: string[]): Promise<Set<string>> {
  const ids = [...new Set(reportIds.filter(Boolean))]
  const named = new Set<string>(ids.filter((id) => listsMushiReport(release.body, id)))
  if (ids.length === 0) return named
  const { data, error } = await db.from('reports').select('id, custom_metadata').in('id', ids)
  if (error) return named
  for (const r of (Array.isArray(data) ? data : []) as Array<{ id: string; custom_metadata: unknown }>) {
    const f = foldedIntoOf(r.custom_metadata)
    if (f && f.pr_number === release.number && repoOfPrUrl(f.pr_url) === repo) named.add(r.id)
  }
  return named
}

/**
 * A PR merged into the default branch (webhook): promote the fixes it
 * shipped. Open fixes whose report the batch lists, or that record a fold
 * into it, are read before closed fixes spend the shared GitHub budget.
 * A closed fix holds calls only when it qualifies for a read. A squash holds
 * the pull, its diff and the batch diff. A commit match holds the pull. The
 * batch diff is read only while checking a candidate that needs content.
 * Open attempts are queried a page of report ids at a time. Closed fixes it
 * lists or whose commit it carries are read with what remains.
 * Returns how many were promoted. Never throws.
 */
export async function shipScanMergedPr(
  db: Db,
  gh: ShipGithub,
  input: { repo: string; release: PullFacts; projectIds: string[]; now: Date; defaultBranch?: string | null },
): Promise<number> {
  try {
    const { repo, release } = input
    if (!release.merged || !release.mergedAt || release.fromFork || isRevertTitle(release.title) || input.projectIds.length === 0) return 0
    const base = input.defaultBranch ?? (await gh.defaultBranch(repo))
    if (!base || release.baseRef !== base) return 0
    const { data, error } = await db
      .from('fix_attempts')
      .select(SHIP_ATTEMPT_COLUMNS)
      .in('project_id', input.projectIds)
      .eq('pr_state', 'closed')
      .is('merged_at', null)
      .is('shipped_at', null)
      .not('pr_url', 'is', null)
      .is('combined_into', null)
      .gte('created_at', new Date(input.now.getTime() - BACKFILL_WINDOW_DAYS * DAY_MS).toISOString())
      .order('created_at', { ascending: false })
      .limit(200)
    if (error) return 0
    // The batch often merges a few seconds before the fix PRs it lists are closed
    // (reports 21d9411e, 40eae0b3, a2ce87f9, 156e1414). Those are still open here.
    // The repository predicate is in the query, before the page: the newest
    // attempts for one report, or attempts in another repo, must not fill the
    // page and hide a listed fix in this one. A full page is another read.
    // Report ids are paged too: one query names at most REPORT_ID_PAGE of them.
    const listedIds = mushiReportIds(release.body)
    // A report can record the fold (custom_metadata.folded_into) while the batch body omits its id.
    const foldedIds = await reportIdsFoldedInto(db, input.projectIds, repo, release.number)
    const openReportIds = [...new Set([...listedIds, ...foldedIds])]
    let openNamed: ShipAttemptRow[] = []
    if (openReportIds.length > 0) {
      const pageSize = 20
      const prLike = `%github.com/${repo.replace(/[\\%_]/g, (c) => `\\${c}`)}/pull/%`
      const seenOpen = new Set<string>()
      for (let start = 0; start < openReportIds.length; start += REPORT_ID_PAGE) {
        const reportIds = openReportIds.slice(start, start + REPORT_ID_PAGE)
        let cursor: { createdAt: string; id: string } | null = null
        for (let page = 0; page < 40; page++) {
          let query = db
            .from('fix_attempts')
            .select(SHIP_ATTEMPT_COLUMNS)
            .in('project_id', input.projectIds)
            .in('report_id', reportIds)
            .in('pr_state', ['open', 'draft'])
            .is('merged_at', null)
            .is('shipped_at', null)
            .not('pr_url', 'is', null)
            .is('combined_into', null)
            .ilike('pr_url', prLike)
            .order('created_at', { ascending: false })
            .order('id', { ascending: false })
            .limit(pageSize)
          if (cursor) query = query.or(`created_at.lt.${cursor.createdAt},and(created_at.eq.${cursor.createdAt},id.lt.${cursor.id})`)
          const openRes = await query
          if (openRes.error) {
            // Logged, then the other report-id pages and the closed attempts below are still scanned.
            log.warn('open fix lookup for a merged batch failed', { repo, pr: release.number, err: openRes.error.message })
            break
          }
          const rows = (openRes.data ?? []) as ShipAttemptRow[]
          let fresh = 0
          for (const row of rows) {
            if (seenOpen.has(row.id)) continue
            seenOpen.add(row.id)
            openNamed.push(row)
            fresh++
          }
          if (rows.length < pageSize || fresh === 0) break
          const last = rows.at(-1)
          if (!last?.created_at) break
          cursor = { createdAt: last.created_at, id: last.id }
        }
      }
    }
    // Only these rows may still be open on GitHub. They are the attempts the batch lists, stored as open or draft.
    const listedOpenIds = new Set(openNamed.map((a) => a.id))
    const seen = new Set<string>()
    const keepAttempt = (a: ShipAttemptRow): boolean => {
      if (seen.has(a.id) || repoOfPrUrl(a.pr_url) !== repo || prNumberOfAttempt(a) === release.number) return false
      seen.add(a.id)
      return true
    }
    const closedRows = ((data ?? []) as ShipAttemptRow[]).filter(keepAttempt)
    const openRows = openNamed.filter(keepAttempt)
    // Listed open fixes first, so closed fixes cannot spend the shared GitHub budget
    // before one is reached. Listed open fixes stay exempt from MAX_FIX_READS.
    const attempts = [...openRows, ...closedRows]
    if (attempts.length === 0) return 0
    const facts: MergedPrFacts = { ...toMerged(release), commitShas: await gh.commitShas(repo, release.number) }
    // Reports this merged PR names on purpose: a "Mushi report: <id>" line in its body, or the
    // report's own record that its fix was folded into it (custom_metadata.folded_into). Such a
    // report shipped even when the batch rewrote the fix, as the "Shipped in PR #" link says
    // (evidence 'confirmed'); the attempt stays not merged and not as-is for model records.
    const named = await reportsNamedBy(db, release, repo, attempts.map((a) => a.report_id))
    const carriedCommit = (a: ShipAttemptRow): boolean => !!a.commit_sha && !!facts.commitShas?.includes(a.commit_sha)
    const qualifiesForRead = (a: ShipAttemptRow): boolean => {
      const n = prNumberOfAttempt(a)
      if (!n) return false
      const ref = prReference(release.title, release.body, n, a.report_id)
      return carriedCommit(a) || ref === 'listed' || ref === 'closed' || named.has(a.report_id)
    }
    // A closed row that the batch does not name and whose commit it does not carry is not read.
    // Holding a call for it would starve a listed open fix. A squash is not in the commit list:
    // verifying it needs the fix's diff as well as its pull, and the batch diff. That diff is read
    // only while checking a candidate that needs content, so it cannot spend the pull a commit match
    // still needs.
    const eligibleClosed = closedRows.filter(qualifiesForRead)
    const holdForClosed = openRows.length > 0 && eligibleClosed.length > 0
      ? Math.max(...eligibleClosed.map((a) => (carriedCommit(a) ? CLOSED_COMMIT_READS : CLOSED_CONTENT_READS + BATCH_DIFF_READS)))
      : 0
    let reads = 0
    let promoted = 0
    for (const a of attempts) {
      const n = prNumberOfAttempt(a) as number
      const ref = prReference(release.title, release.body, n, a.report_id)
      const carried = !!a.commit_sha && !!facts.commitShas?.includes(a.commit_sha)
      const confirmed = named.has(a.report_id)
      if (!carried && ref !== 'listed' && ref !== 'closed' && !confirmed) continue
      const listedOpen = listedOpenIds.has(a.id)
      // Closed fixes share MAX_FIX_READS. Spending that cap skips the rest of them.
      // It does not end the scan. A listed open fix stops early enough that one
      // eligible closed fix can still be read: its pull when the commit list
      // proves it, or its pull, its diff and the batch diff when it does not.
      if (gh.exhausted) break
      if (!listedOpen && reads >= MAX_FIX_READS) continue
      if (listedOpen && holdForClosed > 0 && gh.calls >= gh.budget - holdForClosed) continue
      if (!listedOpen) reads++
      const pull = await gh.pull(repo, n)
      // A listed open or draft attempt may still be open: the batch often merges first.
      // Every other attempt must be closed on GitHub, so a stale closed row whose pull request was reopened is not shipped.
      if (!pull || pull.merged || (!listedOpenIds.has(a.id) && pull.state !== 'closed')) continue
      const fix = { number: n, headSha: pull.headSha, createdAt: pull.createdAt, reportId: a.report_id }
      let match = findShippingRelease(fix, [facts], { defaultBranch: base })
      // 'closed' reads the lines too, but findShippingRelease ships it only at 90% (content), never as listed.
      let fixLines: AddedLines | null = null
      if (!match && (ref === 'listed' || ref === 'closed' || confirmed)) {
        const held = listedOpen && holdForClosed > 0 && gh.calls >= gh.budget - holdForClosed
        if (!gh.exhausted && !held) {
          fixLines = await gh.addedLines(repo, n)
          const releaseHeld = listedOpen && holdForClosed > 0 && gh.calls >= gh.budget - holdForClosed
          if (facts.addedLines === undefined && !gh.exhausted && !releaseHeld) facts.addedLines = await gh.addedLines(repo, release.number)
          match = findShippingRelease({ ...fix, addedLines: fixLines }, [facts], { defaultBranch: base })
        }
      }
      // Named on purpose (recorded fold, "Mushi report:" line) ships it only with its content: 90% of
      // its lines, however few. A reworked fix waits for a person (lead, R11 2026-12-07; it shipped
      // with no content check from SBC #1423, 2026-12-05).
      const created = a.created_at ? Date.parse(a.created_at) : NaN
      if (!match && confirmed && fixLines && facts.addedLines && !(Number.isFinite(created) && Date.parse(release.mergedAt) < created)) {
        const ov = contentOverlap(fixLines, facts.addedLines)
        if (ov.total > 0 && ov.ratio >= CONTENT_ONLY_RATIO) match = { release: toMerged(release), evidence: 'confirmed', overlap: ov.ratio }
      }
      if (match && (await promoteShippedFix(db, a, match, repo)).promoted) promoted++
      else if (!match) await noteFoldMergedWithoutProof(db, a, { number: release.number, mergedAt: release.mergedAt })
    }
    return promoted
  } catch (err) {
    log.warn('merged-PR release scan failed (non-fatal)', { repo: input.repo, pr: input.release.number, err: err instanceof Error ? err.message : String(err) })
    return 0
  }
}
