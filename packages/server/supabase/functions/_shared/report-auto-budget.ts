/**
 * FILE: packages/server/supabase/functions/_shared/report-auto-budget.ts
 * PURPOSE: One budget per report for the work Mushi Mushi does on its own (review r3 P1-2,
 *          2026-12-10; the lead, on the owner's delegation). Pure: the numbers, the counts, the
 *          stored stop and its words. The reads and the write are report-auto-budget-db.ts.
 *
 * WHY: report 156e1414 (a small console layout fix) had two fix PRs and six AI review runs,
 * about 59k tokens, and Decide for me then closed the second PR and started a third fix. The caps
 * were per pull request (fix-review-incremental.ts roundCapFor, 2 or 3 reviews) and per path (Decide for me's 3 PRs);
 * nothing counted across paths for one report. This follows the SRE retry-budget pattern: a
 * per-request cap plus a wider budget, then hand over instead of retrying
 * (https://sre.google/sre-book/handling-overload/).
 *
 * The rule:
 *   - at most AUTO_FIX_ATTEMPTS_PER_REPORT fix attempts and AUTO_REVIEWS_PER_REPORT AI review
 *     runs per report, counted over EVERY path (Decide for me's redo, the autofix lanes, the
 *     cloud dispatch, a fold redo) and over a person's own attempts and reviews too;
 *   - only automatic work is refused when the budget is spent. A person's "Start a fix", "Ask for
 *     changes" or "Re-run review" still runs (and counts);
 *   - the automatic path that hits the budget stores the stop on the report
 *     (`custom_metadata.auto_paused`), and the bug says "Your decision" with the plain reason and
 *     the counts (bug-state.ts). Every automatic path reads that stop first.
 *
 * A third reason stops automatic work: the AI review thinks the bug may already be fixed
 * (`possibly_already_fixed`, fix-review.ts). No new fix starts on its own; a person checks.
 *
 * The window (the lead's follow-up, 2026-12-10): the budget counts only work since the report was
 * last reopened (`reports.reopened_at`; all time if it never was), and a stop stored before the
 * last reopen no longer applies (activeAutoPause). A reopen is a new problem, so it gets a fresh
 * budget; there is no other way to resume automatic work.
 */

/** Fix attempts one report may have before Mushi Mushi stops starting fixes on its own. */
export const AUTO_FIX_ATTEMPTS_PER_REPORT = 2
/** AI review runs (model calls) one report may have before automatic reviews stop. */
export const AUTO_REVIEWS_PER_REPORT = 6

/** Why automatic work stopped on a report. */
export type AutoPauseWhy = 'fix_budget' | 'review_budget' | 'maybe_fixed'

/** `reports.custom_metadata.auto_paused`: the stop, as the automatic path that hit it stored it. */
export interface AutoPause {
  why: AutoPauseWhy
  /** When it stopped (ISO). */
  at: string
  /** Fix attempts on the report when it stopped. */
  fixes: number
  /** AI review runs on the report when it stopped. */
  reviews: number
  /** `maybe_fixed`: the review's own evidence, clipped; else null. */
  note?: string | null
  /** `maybe_fixed`: an approved acceptance check was sent to run against production. */
  check_queued?: boolean
}

export interface ReportAutoUsage {
  fixes: number
  reviews: number
}

const WHYS: ReadonlySet<string> = new Set(['fix_budget', 'review_budget', 'maybe_fixed'])

/** An attempt that never started an agent does not count: a skipped job spent nothing. */
function attemptCounts(a: { status?: string | null }): boolean {
  const s = (a.status ?? '').toLowerCase()
  return !s.startsWith('skipped') && s !== 'cancelled'
}

function ms(iso: string | null | undefined): number {
  const t = Date.parse(iso ?? '')
  return Number.isFinite(t) ? t : NaN
}

/**
 * Fix attempts that count against the report's budget: since the last reopen (`since`, ISO), all
 * time without one. An attempt with no creation time counts (never under-count).
 */
export function countFixAttempts(attempts: ReadonlyArray<{ status?: string | null; created_at?: string | null }>, since?: string | null): number {
  const from = ms(since)
  return attempts.filter((a) => attemptCounts(a) && (!Number.isFinite(from) || !(ms(a.created_at) <= from))).length
}

export function fixBudgetSpent(fixes: number): boolean {
  return fixes >= AUTO_FIX_ATTEMPTS_PER_REPORT
}

export function reviewBudgetSpent(reviews: number): boolean {
  return reviews >= AUTO_REVIEWS_PER_REPORT
}

function nonNegInt(v: unknown): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0
}

/**
 * The stored stop from `custom_metadata` (the full row's jsonb), or the list's
 * `auto_paused` alias (`custom_metadata->auto_paused`). Null when there is none or it is malformed.
 */
export function autoPauseOf(value: unknown): AutoPause | null {
  const v = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
  // A whole custom_metadata object: look one level down.
  const p = v && 'auto_paused' in v ? (v.auto_paused as Record<string, unknown> | null) : v
  if (!p || typeof p !== 'object' || typeof p.why !== 'string' || !WHYS.has(p.why)) return null
  return {
    why: p.why as AutoPauseWhy,
    at: typeof p.at === 'string' ? p.at : '',
    fixes: nonNegInt(p.fixes),
    reviews: nonNegInt(p.reviews),
    note: typeof p.note === 'string' && p.note.trim() ? p.note : null,
    ...(p.check_queued === true ? { check_queued: true } : {}),
  }
}

/**
 * The stop that applies now: none when it was stored before the report's last reopen (a reopen
 * starts a fresh budget), or when there is none.
 */
export function activeAutoPause(value: unknown, reopenedAt?: string | null): AutoPause | null {
  const p = autoPauseOf(value)
  if (!p) return null
  const reopened = ms(reopenedAt)
  return Number.isFinite(reopened) && reopened > ms(p.at) ? null : p
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

/** The plain reason a person reads on the bug (ADR 0084: short sentences, no jargon). */
export function autoPauseLine(p: AutoPause): string {
  const counts = `${plural(p.fixes, 'fix', 'fixes')} and ${plural(p.reviews, 'AI review', 'AI reviews')}`
  if (p.why === 'maybe_fixed') {
    const check = p.check_queued ? ' Its acceptance check is running against production.' : ''
    return `The AI review thinks this may already be fixed, so Mushi Mushi stopped working on it on its own. Check it, then close the bug or start a fix.${check}`
  }
  return `Mushi Mushi stopped working on this bug on its own after ${counts}. Read the evidence, then start a fix yourself or close the bug.`
}

/** The stop to store when an automatic path refuses, from the counts it read. */
export function autoPauseFor(why: AutoPauseWhy, usage: ReportAutoUsage, now: Date, extra: { note?: string | null; checkQueued?: boolean } = {}): AutoPause {
  return {
    why,
    at: now.toISOString(),
    fixes: usage.fixes,
    reviews: usage.reviews,
    note: extra.note ? extra.note.slice(0, 500) : null,
    ...(extra.checkQueued ? { check_queued: true } : {}),
  }
}

/**
 * May an automatic path start a fix on this report? A stored stop of any kind, or a spent fix
 * budget, says no. `attempts` are the report's fix attempts (any order); `reopenedAt` opens the
 * window (reports.reopened_at).
 */
export function automaticFixRefusal(
  attempts: ReadonlyArray<{ status?: string | null; created_at?: string | null }>,
  customMetadata: unknown,
  reopenedAt?: string | null,
): { why: AutoPauseWhy; reason: string } | null {
  const paused = activeAutoPause(customMetadata, reopenedAt)
  if (paused) return { why: paused.why, reason: `Needs you: ${autoPauseLine(paused)}` }
  const fixes = countFixAttempts(attempts, reopenedAt)
  if (fixBudgetSpent(fixes)) {
    return {
      why: 'fix_budget',
      reason: `Needs you: this bug has had ${plural(fixes, 'fix attempt', 'fix attempts')}, the most Mushi Mushi starts on its own. Read the evidence, then start a fix yourself or close it.`,
    }
  }
  return null
}
