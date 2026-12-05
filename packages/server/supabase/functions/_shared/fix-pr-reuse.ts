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
 *     (pickReusableFixPr). When the write hits uq_fix_attempts_pr_url,
 *     claim_fix_attempt_pr moves the URL in one transaction: the older row
 *     of the same bug lets go only if the newer row saved it.
 *   - When two open PRs exist for one report anyway (a cloud agent opened its
 *     own, or a branch template changed), the older ones are closed with a
 *     short comment that links the new one (supersededFixPrs, supersedeComment).
 *
 *          Pure apart from claimFixAttemptPr, which calls that function, so
 *          vitest imports this file directly.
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

const PR_URL_CONSTRAINT = 'uq_fix_attempts_pr_url'

/** The slice of the Supabase client the claim RPC uses. */
export interface FixPrClaimDb {
  rpc(
    fn: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: { message?: string; code?: string; details?: string | null } | null }>
}

export type FixPrUrlWriteError = { code?: string; message?: string; details?: string | null } | null

export type FixPrClaimResult =
  | { ok: true; outcome: 'claimed' | 'transferred' | 'already_mine'; fromAttemptId?: string }
  | { ok: false; outcome: 'not_newer' | 'other_report' | 'not_found' | 'lost_race' | 'error'; error: string }

export type FixPrUrlSettlement =
  | { action: 'saved'; outcome: 'wrote' | 'claimed' | 'transferred' | 'already_mine' }
  | { action: 'drop_pr' }
  | { action: 'taken' }
  | { action: 'missing' }
  | { action: 'unhandled'; error: { code?: string; message: string; details?: string | null } }

/**
 * True only for the partial unique index on fix_attempts.pr_url.
 * Any other 23505, and XX000, stay ordinary database errors.
 */
export function isFixPrUrlConflict(
  error: { code?: string; message?: string; details?: string | null } | null | undefined,
): boolean {
  if (!error || error.code !== '23505') return false
  return `${error.message ?? ''}\n${error.details ?? ''}`.includes(PR_URL_CONSTRAINT)
}

function readClaimBody(data: unknown): { outcome?: string; from_attempt_id?: string; error?: string } | null {
  const value = typeof data === 'string' ? safeJson(data) : data
  if (!value || typeof value !== 'object') return null
  return value as { outcome?: string; from_attempt_id?: string; error?: string }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown
  } catch {
    return null
  }
}

/**
 * Move `prUrl` onto `attemptId` inside claim_fix_attempt_pr. The function
 * releases the holder, writes this attempt, and drops the queue entry in
 * one transaction, or it changes nothing. A missing function is an error:
 * the caller must not clear the holder itself.
 */
export async function claimFixAttemptPr(
  db: FixPrClaimDb,
  input: { attemptId: string; prUrl: string; patch: Record<string, unknown> },
): Promise<FixPrClaimResult> {
  const res = await db.rpc('claim_fix_attempt_pr', {
    p_attempt_id: input.attemptId,
    p_pr_url: input.prUrl,
    p_patch: input.patch,
  })
  if (res.error) return { ok: false, outcome: 'error', error: res.error.message ?? 'claim_fix_attempt_pr failed' }
  const body = readClaimBody(res.data)
  const outcome = body?.outcome
  if (outcome === 'claimed' || outcome === 'transferred' || outcome === 'already_mine') {
    return { ok: true, outcome, fromAttemptId: body?.from_attempt_id }
  }
  if (outcome === 'not_newer' || outcome === 'other_report' || outcome === 'not_found' || outcome === 'lost_race') {
    return { ok: false, outcome, error: body?.error ?? outcome }
  }
  return { ok: false, outcome: 'error', error: body?.error ?? 'The pull request claim did not finish' }
}

/**
 * After a fix_attempts update: a free URL is already saved. This constraint
 * goes to claim_fix_attempt_pr. Anything else, including a different unique
 * index, is returned unchanged so the caller reports it as a database error.
 */
export async function settlePrUrlWrite(
  db: FixPrClaimDb,
  input: { attemptId: string; prUrl: string | null; patch: Record<string, unknown>; error: FixPrUrlWriteError },
): Promise<FixPrUrlSettlement> {
  if (!input.error) return { action: 'saved', outcome: 'wrote' }
  if (!input.prUrl || !isFixPrUrlConflict(input.error)) {
    return {
      action: 'unhandled',
      error: {
        code: input.error.code,
        message: input.error.message ?? 'database error',
        details: input.error.details,
      },
    }
  }
  const claim = await claimFixAttemptPr(db, { attemptId: input.attemptId, prUrl: input.prUrl, patch: input.patch })
  if (claim.ok) return { action: 'saved', outcome: claim.outcome }
  if (claim.outcome === 'not_newer') return { action: 'drop_pr' }
  if (claim.outcome === 'other_report' || claim.outcome === 'lost_race') return { action: 'taken' }
  if (claim.outcome === 'not_found') return { action: 'missing' }
  return { action: 'unhandled', error: { code: input.error.code, message: claim.error, details: input.error.details } }
}
