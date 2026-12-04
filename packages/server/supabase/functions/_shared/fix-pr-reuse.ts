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
 *   - A write that hits `uq_fix_attempts_pr_url` (persistFixAttemptWrite)
 *     gives the pull request to the newer attempt of the same bug and
 *     retries that write once. Another bug keeps the pull request.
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
    'Mushi keeps one pull request per bug, so this one is closed. Nothing here was merged.',
  ].join('\n')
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

/** Merge-queue states a PR leaves when it gets a new commit (fix-close.ts uses the same set). */
const QUEUED_STATES = ['queued', 'waiting', 'resolving', 'blocked'] as const

/**
 * Move an open PR from the attempt that opened it to the retry that just
 * pushed to it. The unique index on fix_attempts.pr_url refuses a second
 * row with the same PR, so the older row lets go first. persistFixAttemptWrite
 * does this again when a write still hits that index.
 *
 *   1. The older attempt lets go of `pr_url` (it keeps pr_number and branch,
 *      so its history still names the PR). When `prUrl` is set, only a row
 *      that still holds that URL lets go. A failure here stops the move.
 *   2. It records the retry in `superseded_by` (best effort: before
 *      migration 20261130180000 the column is missing).
 *   3. Its merge-queue entry is removed: the new commit is reviewed again.
 */
export async function transferFixPr(
  db: FixPrTransferDb,
  input: { fromAttemptId: string; toAttemptId: string; now: Date; prUrl?: string },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const at = input.now.toISOString()
  let release = db.from('fix_attempts').update({ pr_url: null, updated_at: at }).eq('id', input.fromAttemptId)
  if (input.prUrl) release = release.eq('pr_url', input.prUrl)
  const released = await release
  if (released.error) return { ok: false, error: released.error.message }
  await db.from('fix_attempts').update({ superseded_by: input.toAttemptId }).eq('id', input.fromAttemptId)
  await db
    .from('fix_merge_queue')
    .update({ state: 'removed', detail: 'A newer attempt pushed a new commit to this pull request; it is reviewed again.', updated_at: at, claimed_until: null })
    .eq('fix_attempt_id', input.fromAttemptId)
    .in('state', QUEUED_STATES)
  return { ok: true }
}

interface AttemptLookup {
  eq(column: string, value: unknown): AttemptLookup
  neq(column: string, value: unknown): AttemptLookup
  limit(n: number): AttemptLookup
  maybeSingle(): PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }>
}

/** The slice of the client releasePrUrlForNewerAttempt reads and writes. */
export interface FixAttemptPrDb extends FixPrTransferDb {
  from(table: string): {
    update(values: Record<string, unknown>): UpdateQuery
    select(columns: string): AttemptLookup
  }
}

type AttemptPrRow = {
  id: string
  project_id?: string | null
  report_id?: string | null
  created_at?: string | null
  pr_url?: string | null
}

export type PrUrlRelease =
  | { ok: true; movedFrom: string | null }
  | { ok: false; code: 'kept'; holderAttemptId: string }
  | { ok: false; code: 'update_failed'; error: string; holderAttemptId: string }
  | { ok: false; code: 'missing_attempt' }

/**
 * Free `prUrl` so `attemptId` can record it. The holder lets go only when it
 * is an earlier attempt of the same bug. A later attempt keeps the pull
 * request, and so does an attempt of another bug.
 */
export async function releasePrUrlForNewerAttempt(
  db: FixAttemptPrDb,
  input: { attemptId: string; prUrl: string; now?: Date },
): Promise<PrUrlRelease> {
  const mineRead = await db.from('fix_attempts').select('id, project_id, report_id, created_at, pr_url').eq('id', input.attemptId).maybeSingle()
  if (mineRead.error) return { ok: false, code: 'update_failed', error: mineRead.error.message, holderAttemptId: '' }
  const attempt = mineRead.data as AttemptPrRow | null
  if (!attempt) return { ok: false, code: 'missing_attempt' }
  if (attempt.pr_url === input.prUrl) return { ok: true, movedFrom: null }

  const holderRead = await db
    .from('fix_attempts')
    .select('id, project_id, report_id, created_at')
    .eq('pr_url', input.prUrl)
    .neq('id', input.attemptId)
    .limit(1)
    .maybeSingle()
  if (holderRead.error) return { ok: false, code: 'update_failed', error: holderRead.error.message, holderAttemptId: '' }
  const holder = holderRead.data as AttemptPrRow | null
  if (!holder) return { ok: true, movedFrom: null }
  if (holder.project_id !== attempt.project_id || holder.report_id !== attempt.report_id) {
    return { ok: false, code: 'kept', holderAttemptId: holder.id }
  }
  const mineAt = Date.parse(attempt.created_at ?? '')
  const holderAt = Date.parse(holder.created_at ?? '')
  if (Number.isFinite(mineAt) && Number.isFinite(holderAt) && mineAt < holderAt) {
    return { ok: false, code: 'kept', holderAttemptId: holder.id }
  }
  const moved = await transferFixPr(db, {
    fromAttemptId: holder.id,
    toAttemptId: input.attemptId,
    now: input.now ?? new Date(),
    prUrl: input.prUrl,
  })
  if (!moved.ok) return { ok: false, code: 'update_failed', error: moved.error, holderAttemptId: holder.id }
  return { ok: true, movedFrom: holder.id }
}

/**
 * Write a fix attempt. When `pr_url` is already on another attempt, the
 * unique index `uq_fix_attempts_pr_url` refuses the write. A newer attempt
 * of the same bug takes the pull request over and the write runs once more.
 * Another bug keeps it: `{ taken: true }`, and that unique conflict is not
 * reported as an unexpected database error. A 23505 that names some other
 * constraint is returned unchanged.
 */
export async function persistFixAttemptWrite<E extends { code?: string; message: string }>(
  db: FixAttemptPrDb,
  input: {
    attemptId: string
    prUrl: string | null
    write: () => PromiseLike<{ error: E | null }>
  },
): Promise<{ error: E | null; taken: boolean }> {
  const first = await input.write()
  if (first.error?.code !== '23505' || !input.prUrl) return { error: first.error, taken: false }
  const released = await releasePrUrlForNewerAttempt(db, { attemptId: input.attemptId, prUrl: input.prUrl })
  if (!released.ok && released.code === 'kept') return { error: null, taken: true }
  if (!released.ok && released.code === 'missing_attempt') return { error: first.error, taken: false }
  if (!released.ok) return { error: { code: 'XX000', message: released.error } as E, taken: false }
  if (released.movedFrom === null) return { error: first.error, taken: false }
  const second = await input.write()
  if (second.error?.code === '23505') return { error: null, taken: true }
  return { error: second.error, taken: false }
}
