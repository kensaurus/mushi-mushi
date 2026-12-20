/**
 * FILE: packages/server/supabase/functions/_shared/fix-pr-reuse.ts
 * PURPOSE: One pull request per bug (ADR 0075 §6).
 *
 *   - Short branch names: `mushi/fix-<first 6 of the report id>`, longer
 *     (8, 12, then all 32 hex characters) only when another report in the
 *     project already uses the short one. Old names
 *     (`bugfix/MUSHI-<uuid>-<slug>`, `cursor/…`) are still read: the
 *     reusable PR is found from the report's own attempt rows, never by
 *     parsing a name, so old and new branches match the same way.
 *   - A retry for a report that already has an open Mushi PR pushes a new
 *     commit to that PR's branch instead of opening another
 *     (pickReusableFixPr). The newer attempt takes the PR over
 *     (transferFixPr): fix_attempts.pr_url is unique, so the older row lets
 *     go of it first and records who replaced it.
 *   - When two open PRs exist for one report anyway (a cloud agent opened its
 *     own, or a branch template changed), the older ones are closed with a
 *     short comment that links the new one (supersededFixPrs, supersedeComment).
 *
 *          Pure apart from transferFixPr, which takes a structural database
 *          handle, so vitest imports this file directly.
 */

import { isOpenFixPr } from './autofix-brakes.ts'

export const SHORT_FIX_BRANCH_PREFIX = 'mushi/fix-'
/** `mushi/fix-` and 6 to 32 lowercase hex characters of the report id. */
export const SHORT_FIX_BRANCH_RE = /^mushi\/fix-[a-f0-9]{6,32}$/
/** The id lengths tried, shortest first. */
const SHORT_ID_LENGTHS = [6, 8, 12, 32] as const

function reportIdHex(reportId: string): string {
  return reportId.toLowerCase().replace(/[^a-f0-9]/g, '')
}

/** `mushi/fix-<first n hex characters of the report id>`. */
export function shortFixBranchName(reportId: string, length = 6): string {
  return `${SHORT_FIX_BRANCH_PREFIX}${reportIdHex(reportId).slice(0, length)}`
}

/**
 * The short name for this report that no other report in the project uses.
 * `takenByOthers` holds the branches other reports' attempts recorded. Two
 * reports never share a branch: a retry pushes to its branch, so a shared
 * name would push one bug's fix onto another's PR.
 */
export function pickShortFixBranchName(reportId: string, takenByOthers: ReadonlySet<string>): string {
  for (const n of SHORT_ID_LENGTHS) {
    const name = shortFixBranchName(reportId, n)
    if (!takenByOthers.has(name)) return name
  }
  return shortFixBranchName(reportId, 32)
}

export interface ReportFixPrRow {
  id: string
  pr_url?: string | null
  pr_number?: number | null
  pr_state?: string | null
  merged_at?: string | null
  status?: string | null
  branch?: string | null
  branch_name?: string | null
  created_at?: string | null
}

interface ReusableFixPr {
  attemptId: string
  prUrl: string
  prNumber: number
  branch: string
}

/** `https://github.com/<owner>/<repo>/pull/<n>` → its parts, lowercased owner and repo. */
function prParts(url: string | null | undefined): { owner: string; repo: string; number: number } | null {
  const m = /^https:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)\/?$/i.exec((url ?? '').trim())
  if (!m) return null
  return { owner: m[1]!.toLowerCase(), repo: m[2]!.toLowerCase(), number: Number(m[3]) }
}

function newestFirst(a: ReportFixPrRow, b: ReportFixPrRow): number {
  return (Date.parse(b.created_at ?? '') || 0) - (Date.parse(a.created_at ?? '') || 0)
}

/**
 * The open Mushi PR this report's retry should push to: the newest attempt
 * row of the same report whose PR is still open, in the repo the retry
 * writes to, with a known branch. Null: open a new PR.
 */
export function pickReusableFixPr(
  rows: readonly ReportFixPrRow[],
  target: { owner: string; repo: string; excludeAttemptId?: string | null },
): ReusableFixPr | null {
  const owner = target.owner.toLowerCase()
  const repo = target.repo.toLowerCase()
  for (const r of [...rows].sort(newestFirst)) {
    if (r.id === target.excludeAttemptId || !isOpenFixPr(r)) continue
    const parts = prParts(r.pr_url)
    const branch = (r.branch ?? r.branch_name ?? '').trim()
    if (!parts || parts.owner !== owner || parts.repo !== repo || !branch) continue
    return { attemptId: r.id, prUrl: r.pr_url!, prNumber: r.pr_number ?? parts.number, branch }
  }
  return null
}

/**
 * The report's other open PRs in the same repository once `keep` is the one
 * that stays: one row per PR, oldest first. A row whose PR is `keep` (by
 * URL) is never closed, and neither is a PR in another repository: a fix
 * that spans repos (cross-repo fan-out) has one PR in each.
 */
export function supersededFixPrs<T extends ReportFixPrRow>(
  rows: readonly T[],
  keep: { attemptId: string; prUrl: string },
): Array<T & { pr_url: string; pr_number: number }> {
  const keepParts = prParts(keep.prUrl)
  if (!keepParts) return []
  const keepKey = keep.prUrl.trim().toLowerCase().replace(/\/+$/, '')
  const seen = new Set<string>([keepKey])
  const out: Array<T & { pr_url: string; pr_number: number }> = []
  for (const r of [...rows].sort(newestFirst).reverse()) {
    if (r.id === keep.attemptId || !isOpenFixPr(r)) continue
    const parts = prParts(r.pr_url)
    if (!parts || parts.owner !== keepParts.owner || parts.repo !== keepParts.repo) continue
    const key = r.pr_url!.trim().toLowerCase().replace(/\/+$/, '')
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ ...r, pr_url: r.pr_url!, pr_number: r.pr_number ?? parts.number })
  }
  return out
}

/** The comment left on an older PR before Mushi closes it. */
export function supersedeComment(newPr: { url: string; number: number }): string {
  return [
    `Replaced by #${newPr.number} (${newPr.url}), a newer Mushi Mushi fix for the same bug.`,
    '',
    'Mushi Mushi keeps one pull request per bug, so this one is closed. Nothing here was merged.',
  ].join('\n')
}

export interface PrCommit {
  committedAt: string | null
  parentCount: number
}

/**
 * Did a run started at `startedAt` add its own commit to the PR? A merge from
 * the base branch is upkeep, not a fix, so it does not count.
 */
export function prGainedWork(commits: readonly PrCommit[], startedAt: string | null | undefined): boolean {
  const start = Date.parse(startedAt ?? '')
  if (!Number.isFinite(start)) return false
  return commits.some((c) => c.parentCount < 2 && Date.parse(c.committedAt ?? '') >= start)
}

// ── Taking a PR over ─────────────────────────────────────────────────────────

type DbResult = PromiseLike<{ error: { message: string; code?: string } | null }>
interface UpdateQuery extends DbResult {
  eq(column: string, value: unknown): UpdateQuery
  in(column: string, values: readonly unknown[]): UpdateQuery
}
/** The slice of the Supabase client transferFixPr uses. */
export interface FixPrTransferDb {
  from(table: string): { update(values: Record<string, unknown>): UpdateQuery }
}

/** Time for the retry to write `pr_url` before its review runs. */
const MOVED_REVIEW_DELAY_MS = 5 * 60_000

/** Merge-queue states a PR leaves when it gets a new commit (fix-close.ts uses the same set). */
const QUEUED_STATES = ['queued', 'waiting', 'resolving', 'blocked'] as const

/**
 * Move an open PR from the attempt that opened it to the retry that just
 * pushed to it. Must run BEFORE the retry writes `pr_url`: the unique index
 * on fix_attempts.pr_url refuses a second row with the same PR.
 *
 *   1. The older attempt lets go of `pr_url` (it keeps pr_number and branch,
 *      so its history still names the PR). A failure here stops the move.
 *   2. It records the retry in `superseded_by` (best effort: before
 *      migration 20261130180000 the column is missing).
 *   3. Its merge-queue entry is removed: the new commit is reviewed again.
 *   4. The PR's review moves along and is queued again. It keeps its verdict
 *      until then, so a hold still blocks; left behind, nothing could ever
 *      clear it (an attempt without `pr_url` is not reviewed).
 */
export async function transferFixPr(
  db: FixPrTransferDb,
  input: { fromAttemptId: string; toAttemptId: string; now: Date },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const at = input.now.toISOString()
  const released = await db.from('fix_attempts').update({ pr_url: null, updated_at: at }).eq('id', input.fromAttemptId)
  if (released.error) return { ok: false, error: released.error.message }
  await db.from('fix_attempts').update({ superseded_by: input.toAttemptId }).eq('id', input.fromAttemptId)
  await db
    .from('fix_merge_queue')
    .update({ state: 'removed', detail: 'A newer attempt pushed a new commit to this pull request; it is reviewed again.', updated_at: at, claimed_until: null })
    .eq('fix_attempt_id', input.fromAttemptId)
    .in('state', QUEUED_STATES)
  await db
    .from('fix_reviews')
    .update({
      fix_attempt_id: input.toAttemptId,
      status: 'queued',
      run_id: null,
      skip_reason: null,
      attempts: 0,
      queued_at: new Date(input.now.getTime() + MOVED_REVIEW_DELAY_MS).toISOString(),
      updated_at: at,
    })
    .eq('fix_attempt_id', input.fromAttemptId)
  return { ok: true }
}
