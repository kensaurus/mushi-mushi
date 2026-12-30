/**
 * FILE: packages/server/supabase/functions/_shared/fix-release-ship.ts
 * PURPOSE: A fix PR closed without merging whose change shipped inside a
 *          merged release PR is a merged fix (live walk 2026-12-01: #1214 was
 *          closed, its change shipped in #1217, and Mushi said "closed without
 *          merging", kept the bug open and offered the branch for clean-up).
 *
 * Three ways in, one decision (release-ship.ts findShippingRelease):
 *   - a fix PR just closed unmerged (ci-sync, the pull_request.closed webhook):
 *     shipCheckClosedFix reads the PRs merged into the default branch in the
 *     last 30 days that list it or look like a release;
 *   - a PR merged into the default branch (webhook): shipScanMergedPr checks
 *     the closed fixes it lists or whose commit it carries;
 *   - ci-sync's sweep, every tick: reconcileReleaseShips revisits closed
 *     fixes of the last 30 days, oldest visit first, every 6 hours, because
 *     the release usually merges after the fix PRs close and PR webhooks do
 *     not reach Mushi today. A fix whose recorded batch merged since its last
 *     visit does not wait for that (foldsMergedSinceVisit). Its 60-day
 *     backfill is a dry run unless asked.
 *
 * A match runs finalizeFixMerge with source 'release_train': the attempt is
 * shipped (shipped_at = the release's merge time, merged_via_pr_*; its own
 * closed PR stays closed, merged_at null, since 2026-12-05), the bug
 * goes to Fixed, fixes_succeeded is metered once. Content-only evidence never
 * promotes a second attempt of a report that already has a merged one.
 *
 * A combined fix's members ship with their lead (ADR 0111). When the lead's own
 * report moved on to another pull request, the members are folded into that one
 * on their own (the-wanting-mind #531 into #539): shipFoldedMembers checks each.
 */

import type { getServiceClient } from './db.ts'
import { finalizeFixMerge, type FixAttemptMergeRow } from './fix-merge.ts'
import { foldedIntoOf } from './fix-loop-status.ts'
import { recordMergedHead } from './fix-verify-db.ts'
import { parseGithubRepoUrl } from './github.ts'
import { log as rootLog } from './logger.ts'
import { carriesFixCommit, CONTENT_ONLY_RATIO, contentOverlap, fileOverlap, findShippingRelease, foldedIntoFromComments, isRevertTitle, LISTED_CONTENT_RATIO, leftOutOfList, listsMushiReport, looksLikeRelease, prReference, replacesFix, type AddedLines, type MergedPrFacts, type ShipMatch } from './release-ship.ts'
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

export const SHIP_ATTEMPT_COLUMNS = 'id, project_id, report_id, agent, branch, commit_sha, pr_url, pr_number, merged_at, shipped_at, pr_state, repo_id, created_at, updated_at, combined_into'

export interface ShipAttemptRow extends FixAttemptMergeRow {
  pr_state?: string | null
  shipped_at?: string | null
  repo_id?: string | null
  created_at?: string | null
  updated_at?: string | null
  /** The lead of the combined fix this attempt is a member of (ADR 0111); null on a lead. */
  combined_into?: string | null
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
  const merged = await gh.mergedInto(repo, base, new Date(windowStart).toISOString())
  if (!merged) return null
  // Fork PRs never ship a fix (R11, lead 2026-12-07); findShippingRelease refuses them too.
  const pool = merged.filter((r) => r.number !== fix.number && !r.fromFork && r.baseRef === base && !!r.mergedAt && Date.parse(r.mergedAt) >= since)
  // "Folded into #N" on the fix PR, by someone with write access, names N as the PR that ships it.
  const foldedInto = foldedIntoFromComments((await gh.comments(repo, fix.number)) ?? [])
  // Each PR's text is read once: the three lists below ask for it.
  const refs = new Map(pool.map((r) => [r, prReference(r.title, r.body, fix.number, fix.reportId)] as const))
  const refOf = (r: (typeof pool)[number]) => refs.get(r)
  const listed = pool.filter((r) => r.number === foldedInto || r.number === recordedFold || refOf(r) === 'listed')
  // "Closes #N": read it, but only its commit or 90% of the fix's lines ship the fix (findShippingRelease).
  const closing = pool.filter((r) => !listed.includes(r) && refOf(r) === 'closed')
  const releaseLike = pool.filter((r) => !listed.includes(r) && !closing.includes(r) && looksLikeRelease(r) && refOf(r) !== 'replaced')
  const pick = [...listed, ...closing, ...releaseLike].slice(0, MAX_RELEASES_READ)
  let fixLines: AddedLines | null | undefined
  for (const r of pick) {
    const facts: MergedPrFacts = { ...r, commitShas: await gh.commitShas(repo, r.number) }
    if (fixLines === undefined) fixLines = await gh.addedLines(repo, fix.number)
    if (!fixLines) continue
    const m = findShippingRelease({ ...fix, addedLines: fixLines }, [{ ...facts, addedLines: await gh.addedLines(repo, r.number) }], { defaultBranch: base })
    if (m) return m
    // A PR that names the fix: its diff may be cut off (GitHub lists 300 files at most here) or the
    // fix was re-applied by hand, so read the fix's own files as they are at the merge commit.
    // The same for a PR that carries the fix's commit, unless its text leaves the report out.
    const carried = carriesFixCommit(fix, facts) && !leftOutOfList(r.body, fix.reportId)
    if ((listed.includes(r) || carried) && r.mergeSha) {
      const ov = await overlapAtMerge(gh, repo, fixLines, r.mergeSha)
      if (ov && ov.total > 0 && ov.ratio >= LISTED_CONTENT_RATIO) return { release: r, evidence: carried ? 'commit' : 'listed_content', overlap: ov.ratio }
    }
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
  const named = prReference(pull.title, pull.body, fixNumber, attempt.report_id) !== null || replacesFix(pull.title, pull.body, fixNumber, attempt.report_id) || foldedIntoFromComments((await gh.comments(repo, fixNumber)) ?? []) === n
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
  /** It only says it replaces the fix (fix-replaced.ts). */
  replaces?: true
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
    type Named = { number: number; title: string; body: string | null; fromFork?: boolean }
    const lists = (p: Named) => p.number !== n && !p.fromFork && (p.number === foldedInto || listsMushiReport(p.body, attempt.report_id))
    const replaces = (p: Named) => !!n && p.number !== n && !p.fromFork && !isRevertTitle(p.title) && replacesFix(p.title, p.body, n, attempt.report_id)
    const open = (await gh.openPulls(repo)) ?? []
    const hit = open.find(lists)
    if (hit) return { number: hit.number, url: hit.url }
    const base = await gh.defaultBranch(repo)
    if (!base) return null
    const windowStart = now.getTime() - SHIP_WINDOW_DAYS * DAY_MS
    const created = attempt.created_at ? Date.parse(attempt.created_at) : NaN
    const since = Math.max(windowStart, Number.isFinite(created) ? created : 0)
    const merged = (await gh.mergedInto(repo, base, new Date(windowStart).toISOString())) ?? []
    const inTime = merged.filter((r) => !!r.mergedAt && Date.parse(r.mergedAt) >= since && !isRevertTitle(r.title))
    const shipped = inTime.find(lists)
    if (shipped) return { number: shipped.number, url: shipped.url }
    // Weaker than a list, so asked last: the PR only says it replaces this one (BL-254).
    const instead = inTime.find(replaces) ?? open.find(replaces)
    return instead ? { number: instead.number, url: instead.url, replaces: true } : null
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
  attempt: FixAttemptMergeRow & { combined_into?: string | null },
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
  if (attempt.combined_into) {
    // This member ships without its lead. Every later write to the lead copies the lead's state onto its
    // members (trg_fix_attempts_combined_push) and would erase the ship, so the member leaves it first.
    const { error } = await db.from('fix_attempts').update({ combined_into: null }).eq('id', attempt.id)
    if (error) return { promoted: false, reason: 'detach_failed' }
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
  opts: ShipCheckOptions,
): Promise<{ match: ShipMatch | null; promoted: boolean }> {
  const result = await checkClosedFix(db, gh, attempt, opts)
  // A shipped lead takes its members with it (finalizeFixMerge). One that did not ship may have members
  // folded into another pull request.
  if (!result.promoted && !opts.dryRun && !attempt.combined_into && !attempt.merged_at && !attempt.shipped_at) {
    await shipFoldedMembers(db, gh, { leadId: attempt.id }, opts)
  }
  return result
}

interface ShipCheckOptions {
  now: Date
  pull?: PullFacts | null
  windowDays?: number
  dryRun?: boolean
}

/** Members of combined fixes read per check: a combined fix holds a handful of reports. */
const MAX_FOLDED_MEMBERS = 50

/**
 * The members of combined fixes whose report still waits in Fixing behind a fold of its own: each gets
 * the check a closed fix gets, so it ships with its batch or a person is asked. Without this only the
 * lead was ever checked, and a member folded elsewhere stayed in Fixing after its batch merged
 * (report 17d139cb). Returns how many shipped. Never throws.
 */
async function shipFoldedMembers(
  db: Db,
  gh: ShipGithub,
  scope: { leadId: string } | { projectIds: string[]; repo: string; batchNumber: number },
  opts: ShipCheckOptions,
): Promise<number> {
  try {
    let q = db
      .from('fix_attempts')
      .select(SHIP_ATTEMPT_COLUMNS)
      .eq('pr_state', 'closed')
      .is('merged_at', null)
      .is('shipped_at', null)
    q = 'leadId' in scope
      ? q.eq('combined_into', scope.leadId)
      : q.in('project_id', scope.projectIds).not('combined_into', 'is', null).gte('created_at', new Date(opts.now.getTime() - BACKFILL_WINDOW_DAYS * DAY_MS).toISOString())
    const { data, error } = await q.order('created_at', { ascending: false }).limit('leadId' in scope ? MAX_FOLDED_MEMBERS : 200)
    if (error) return 0
    const members = ((data ?? []) as ShipAttemptRow[]).filter((a) => !!a.combined_into && (!('leadId' in scope) || a.combined_into === scope.leadId))
    if (members.length === 0) return 0
    const { data: reps, error: repErr } = await db.from('reports').select('id, status, custom_metadata').in('id', [...new Set(members.map((a) => a.report_id))])
    if (repErr) return 0
    const waiting = new Set<string>()
    for (const r of (Array.isArray(reps) ? reps : []) as Array<{ id: string; status: string; custom_metadata: unknown }>) {
      const fold = r.status === 'fixing' ? foldedIntoOf(r.custom_metadata) : null
      if (!fold) continue
      if ('leadId' in scope || (fold.pr_number === scope.batchNumber && repoOfPrUrl(fold.pr_url) === scope.repo)) waiting.add(r.id)
    }
    let shipped = 0
    for (const a of members) {
      if (!waiting.has(a.report_id) || gh.exhausted) continue
      if ((await checkClosedFix(db, gh, a, { ...opts, pull: null })).promoted) shipped++
    }
    return shipped
  } catch (err) {
    log.warn('release check of a combined fix member failed (non-fatal)', { err: err instanceof Error ? err.message : String(err) })
    return 0
  }
}

async function checkClosedFix(
  db: Db,
  gh: ShipGithub,
  attempt: ShipAttemptRow,
  opts: ShipCheckOptions,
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
    const match = await findReleaseForClosedFix(gh, repo, { ...pull, reportId: attempt.report_id }, opts.now, opts.windowDays, fold?.replaces ? null : recordedFold)
    // Its recorded batch merged into the default branch after the fix opened, from this repo, and did
    // not carry it: say so on the report, so a person is asked (R11). One more read, only for a fold.
    if (!match && !opts.dryRun && recordedFold != null && !fold?.merged_at) {
      const batch = await gh.pull(repo, recordedFold)
      const base = batch?.merged && batch.mergedAt && !batch.fromFork ? await gh.defaultBranch(repo) : null
      const created = Date.parse(pull.createdAt ?? '')
      if (batch?.mergedAt && base && batch.baseRef === base && !(Number.isFinite(created) && Date.parse(batch.mergedAt) < created)) {
        // Lines that were not read say nothing: the next visit reads them again before a person is asked.
        if (fold?.replaces || (await gh.addedLines(repo, n)) && (await gh.addedLines(repo, batch.number))) {
          await noteFoldMergedWithoutProof(db, attempt, { number: batch.number, mergedAt: batch.mergedAt })
        }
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

/** Batches asked per run whether they merged: one GitHub read each. */
const MAX_BATCHES_ASKED = 6

/**
 * Closed fixes whose recorded batch (reports.custom_metadata.folded_into) merged after their last visit.
 * They were last looked at when their pull request closed, before the batch merged, and stood neither
 * under a deploy nor under "Merged, not live yet" until the next visit, up to 6 hours later (BL-321).
 * One visit each: it stamps the row, so one that does not ship waits for its turn like the others.
 */
async function foldsMergedSinceVisit(db: Db, since: string, limit: number, client: (a: ShipAttemptRow) => Promise<ShipGithub | null>): Promise<ShipAttemptRow[]> {
  const { data: reps, error } = await db
    .from('reports')
    .select('id, custom_metadata')
    .eq('status', 'fixing')
    .not('custom_metadata->folded_into', 'is', null)
    .is('custom_metadata->folded_into->>merged_at', null)
    .order('updated_at', { ascending: false })
    .limit(200)
  // The sweep goes on without them: they wait for their next visit, and the log says so.
  if (error) log.warn('folded fixes not read (non-fatal)', { err: error.message })
  if (error || !Array.isArray(reps)) return []
  const folds = new Map((reps as Array<{ id: string; custom_metadata: unknown }>).map((r) => [r.id, foldedIntoOf(r.custom_metadata)] as const))
  if (folds.size === 0) return []
  const { data, error: readErr } = await db
    .from('fix_attempts')
    .select(SHIP_ATTEMPT_COLUMNS)
    .in('report_id', [...folds.keys()])
    .eq('pr_state', 'closed')
    .is('merged_at', null)
    .is('shipped_at', null)
    .is('combined_into', null)
    .gte('created_at', since)
    .order('updated_at', { ascending: true })
    .limit(200)
  if (readErr) log.warn('folded fixes not read (non-fatal)', { err: readErr.message })
  if (readErr || !Array.isArray(data)) return []
  const byBatch = new Map<string, { repo: string; number: number; fixes: ShipAttemptRow[] }>()
  for (const a of data as ShipAttemptRow[]) {
    const fold = folds.get(a.report_id)
    const repo = repoOfPrUrl(a.pr_url)
    if (!fold || !repo || repoOfPrUrl(fold.pr_url) !== repo) continue
    const key = `${a.project_id}|${repo}#${fold.pr_number}`
    const batch = byBatch.get(key) ?? { repo, number: fold.pr_number, fixes: [] }
    batch.fixes.push(a)
    byBatch.set(key, batch)
  }
  const ready: ShipAttemptRow[] = []
  for (const b of [...byBatch.values()].slice(0, MAX_BATCHES_ASKED)) {
    const mergedAt = Date.parse((await (await client(b.fixes[0]!))?.pull(b.repo, b.number))?.mergedAt ?? '')
    ready.push(...b.fixes.filter((a) => Date.parse(a.updated_at ?? '') < mergedAt))
  }
  return ready.slice(0, limit)
}

export interface ReleaseShipSummary {
  scanned: number
  shipped: Array<{ fixAttemptId: string; prNumber: number | null; releaseNumber: number; releaseUrl: string; evidence: string; promoted: boolean }>
  /** No token, unreadable PR, or the GitHub budget ran out first. */
  skipped: number
  dryRun: boolean
  /** Steps of the pass only: more is due, and the fix that needs a step of its own. */
  more?: boolean
  alone?: string
}

/**
 * The sweep phase and the backfill: closed, unmerged fixes created in the
 * last `days`, not visited for `revisitMs`, oldest visit first; before them,
 * in the sweep, the ones whose batch merged since their visit. A visit
 * stamps updated_at so the next tick moves on. Stops when a token's GitHub
 * budget runs out (those rows are not stamped and come first next time). A visit that ran out in the
 * middle found nothing because it did not look, so it does not count as one either.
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
    /**
     * One step of the pass (ci-steps.ts, ADR 0157): at most `visits` fixes of one repo, whose reads they
     * share. A fix that spent a whole budget comes back as `alone` and is then read with `only`.
     * `passOver`: reading the first was cut twice in a row; it moves to the back unread.
     */
    step?: { visits: number; only?: string; passOver?: boolean }
  },
): Promise<ReleaseShipSummary> {
  const days = deps.days ?? SHIP_WINDOW_DAYS
  const dryRun = deps.dryRun === true
  const summary: ReleaseShipSummary = { scanned: 0, shipped: [], skipped: 0, dryRun }
  const nowMs = deps.now.getTime()
  const limit = deps.limit ?? 10
  const windowStart = nowMs - days * DAY_MS
  const due = (openedSince: number, n: number) => {
    const q = db
      .from('fix_attempts')
      .select(SHIP_ATTEMPT_COLUMNS)
      .eq('pr_state', 'closed')
      .is('merged_at', null)
      .is('shipped_at', null)
      .not('pr_url', 'is', null)
      // A combined fix's children ship with its lead (ADR 0111).
      .is('combined_into', null)
      .gte('created_at', new Date(openedSince).toISOString())
      .order('updated_at', { ascending: true })
      .limit(n)
    // One that was sent on for a step of its own is due, whatever its last visit was.
    return deps.step?.only ? q.eq('id', deps.step.only) : q.lt('updated_at', new Date(nowMs - (deps.revisitMs ?? SHIP_REVISIT_MS)).toISOString())
  }
  const [recent, { data, error }] = await Promise.all([due(Math.max(windowStart, nowMs - RECENT_FIX_MS), Math.min(RECENT_FIX_SHARE, limit)), due(windowStart, limit)])
  if (error) {
    log.warn('closed-fix scan failed', { err: error.message })
    return summary
  }
  const clients = new Map<string, ShipGithub | null>()
  const keyOf = (a: ShipAttemptRow) => `${a.project_id}|${repoOfPrUrl(a.pr_url) ?? ''}`
  const clientOf = async (a: ShipAttemptRow): Promise<ShipGithub | null> => {
    const key = keyOf(a)
    if (!clients.has(key)) {
      const token = await deps.token(a).catch(() => null)
      clients.set(key, token ? new ShipGithub(deps.fetch ?? ((u, i) => fetch(u, i)), token, deps.budget ?? 60) : null)
    }
    return clients.get(key) ?? null
  }
  const shippable = dryRun || deps.revisitMs !== undefined || deps.step?.only ? [] : await foldsMergedSinceVisit(db, new Date(windowStart).toISOString(), limit, clientOf)
  // Then recent fixes (a failed read of them only loses the order), then the oldest visits.
  const rows: ShipAttemptRow[] = []
  const picked = new Set<string>()
  for (const r of [...shippable, ...((recent.error ? [] : recent.data ?? []) as ShipAttemptRow[]), ...((data ?? []) as ShipAttemptRow[])]) {
    if (rows.length >= limit) break
    if (picked.has(r.id)) continue
    picked.add(r.id)
    rows.push(r)
  }
  let stepKey: string | null = null
  for (const attempt of rows) {
    const key = keyOf(attempt)
    if (deps.step && ((stepKey !== null && stepKey !== key) || summary.scanned >= deps.step.visits)) {
      summary.more = true
      continue
    }
    if (deps.step?.passOver) {
      summary.scanned++
      await db.from('fix_attempts').update({ updated_at: deps.now.toISOString() }).eq('id', attempt.id)
      continue
    }
    const gh = await clientOf(attempt)
    if (gh?.exhausted) {
      summary.skipped++
      if (!gh.low) summary.more = true
      continue
    }
    stepKey = key
    summary.scanned++
    if (!gh) summary.skipped++
    const r = gh ? await shipCheckClosedFix(db, gh, attempt, { now: deps.now, windowDays: Math.max(days, SHIP_WINDOW_DAYS), dryRun }) : { match: null, promoted: false }
    if (r.match) {
      summary.shipped.push({ fixAttemptId: attempt.id, prNumber: prNumberOfAttempt(attempt), releaseNumber: r.match.release.number, releaseUrl: r.match.release.url, evidence: r.match.evidence, promoted: r.promoted })
    }
    if (gh?.starved && !r.match && !dryRun) {
      if (gh.low || !deps.step?.only) {
        summary.skipped++
        if (gh.low) {
          // Not a visit: another app's fixes, on a quota of their own, take its place in this step.
          summary.scanned--
          stepKey = null
        } else {
          summary.more = true
          // Its first reads were its own: a fresh budget of this size would end the same way.
          if (summary.scanned === 1) summary.alone = attempt.id
        }
        continue
      }
      log.warn('release search needed more GitHub reads than one step has', { fixAttemptId: attempt.id, calls: gh.calls })
    }
    // A dry run writes nothing. A promoted row was written; any other visit is stamped.
    if (!dryRun && !r.promoted) await db.from('fix_attempts').update({ updated_at: deps.now.toISOString() }).eq('id', attempt.id)
  }
  return summary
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
    // "Replaces #N" is a claim a person answers, never a list the lines prove (BL-254).
    if (f && !f.replaces && f.pr_number === release.number && repoOfPrUrl(f.pr_url) === repo) named.add(r.id)
  }
  return named
}

/**
 * A PR merged into the default branch (webhook): promote the closed fixes it
 * shipped. Only fixes it lists, or whose recorded commit it carries, are read
 * from GitHub. Returns how many were promoted. Never throws.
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
    const attempts = ((data ?? []) as ShipAttemptRow[]).filter((a) => repoOfPrUrl(a.pr_url) === repo && prNumberOfAttempt(a) !== release.number)
    // After the leads: a member its lead shipped a moment ago is no longer unshipped.
    const members = () => shipFoldedMembers(db, gh, { projectIds: input.projectIds, repo, batchNumber: release.number }, { now: input.now })
    if (attempts.length === 0) return await members()
    const facts: MergedPrFacts = { ...toMerged(release), commitShas: await gh.commitShas(repo, release.number) }
    // Reports this merged PR names on purpose: a "Mushi report: <id>" line in its body, or the
    // report's own record that its fix was folded into it (custom_metadata.folded_into). Such a
    // report shipped even when the batch rewrote the fix, as the "Shipped in PR #" link says
    // (evidence 'confirmed'); the attempt stays not merged and not as-is for model records.
    const named = await reportsNamedBy(db, release, repo, attempts.map((a) => a.report_id))
    let reads = 0
    let promoted = 0
    for (const a of attempts) {
      const n = prNumberOfAttempt(a) as number
      const ref = prReference(release.title, release.body, n, a.report_id)
      const carried = !!a.commit_sha && !!facts.commitShas?.includes(a.commit_sha)
      const confirmed = named.has(a.report_id)
      if (!carried && ref !== 'listed' && ref !== 'closed' && !confirmed) continue
      if (reads++ >= MAX_FIX_READS || gh.exhausted) break
      const pull = await gh.pull(repo, n)
      if (!pull || pull.merged || pull.state !== 'closed') continue
      const fix = { number: n, headSha: pull.headSha, createdAt: pull.createdAt, reportId: a.report_id }
      // Always the lines: carrying the fix's commit is no proof, a later commit may have undone it.
      // 'closed' reads them too, but findShippingRelease ships it only at 90% (content), never as listed.
      const fixLines = await gh.addedLines(repo, n)
      if (facts.addedLines === undefined) facts.addedLines = await gh.addedLines(repo, release.number)
      let match = findShippingRelease({ ...fix, addedLines: fixLines }, [facts], { defaultBranch: base })
      // A big release's diff may be cut off: read the fix's own files at the merge commit.
      if (!match && fixLines && facts.mergeSha && carriesFixCommit(fix, facts) && !leftOutOfList(release.body, a.report_id)) {
        const ov = await overlapAtMerge(gh, repo, fixLines, facts.mergeSha)
        if (ov && ov.total > 0 && ov.ratio >= LISTED_CONTENT_RATIO) match = { release: facts, evidence: 'commit', overlap: ov.ratio }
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
      // Lines that were not read say nothing: the sweep reads them again before a person is asked.
      else if (!match && fixLines && facts.addedLines) await noteFoldMergedWithoutProof(db, a, { number: release.number, mergedAt: release.mergedAt })
    }
    return promoted + (await members())
  } catch (err) {
    log.warn('merged-PR release scan failed (non-fatal)', { repo: input.repo, pr: input.release.number, err: err instanceof Error ? err.message : String(err) })
    return 0
  }
}
