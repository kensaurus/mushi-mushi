/**
 * FILE: packages/server/supabase/functions/_shared/bug-guards-ship.ts
 * PURPOSE: ADR 0129 §4, kept apart from bug-guards.ts so the api function (fix-merge, the Security
 *          page read) loads only these few lines (api upload budget). Pure; its one import is the
 *          one rule for "the fix no longer stands" (fix-report-truth.ts, review r7 S1), which the
 *          api function loads already.
 */

import { isFixUndone } from './fix-report-truth.ts'

/** Release flags of ADR 0129 (rollout-flags.ts). */
export const BUG_GUARD_FLAGS = {
  registry: 'bug_guard_registry',
  prCheck: 'pr_check_bug_guards',
  qualityGate: 'fix_guard_gate',
  recurrence: 'guard_recurrence_link',
} as const

// ─────────────────────────────────────────────────────────────────────────────
// A ship never says "fixed" over a scan that still finds it (ADR 0129 §4, lead 2026-12-07)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Sources whose finding only a re-scan closes (ADR 0095 §7, ADR 0101 §7): the newest deterministic
 * scan is the truth until it runs again. yen-yen 57c9cffe (2026-12-05/06): a release ship set the drift
 * finding `fixed` while the drift scan still listed 334 objects.
 */
export const RESCAN_CLOSED_SOURCES: readonly string[] = ['security_check', 'ai_scan']

export interface MergedFix {
  at: string
  prUrl: string
  attemptId: string
  /** 'merge' (its own pull request) or 'release' (shipped inside another). */
  via: 'merge' | 'release'
}

/** True when a merge or ship must leave the report open ("merged, still open") for the re-scan to close. */
export function shipLeavesOpen(source: string | null | undefined): boolean {
  return !!source && RESCAN_CLOSED_SOURCES.includes(source)
}

/** The report's metadata with the merged fix recorded; every other key kept. */
export function withMergedFix(meta: unknown, fix: MergedFix): Record<string, unknown> {
  const base = meta && typeof meta === 'object' && !Array.isArray(meta) ? (meta as Record<string, unknown>) : {}
  return { ...base, merged_fix: fix }
}

/**
 * The merged fix a ship recorded on an open report, or null. A marker older than the report's last
 * reopen (`regressed.at`, written when a closed finding came back) is history, not this report's state.
 */
export function mergedFixOf(meta: unknown): MergedFix | null {
  const m = meta && typeof meta === 'object' ? (meta as { merged_fix?: unknown }).merged_fix : null
  if (!m || typeof m !== 'object') return null
  const f = m as Partial<MergedFix>
  if (typeof f.at !== 'string' || typeof f.prUrl !== 'string') return null
  const reopenedAt = (meta as { regressed?: { at?: unknown } }).regressed?.at
  // The one rule for "the fix no longer stands" (fix-report-truth.ts isFixUndone; review r7 S1).
  if (typeof reopenedAt === 'string' && isFixUndone({ id: '', report_id: '', merged_at: f.at }, { reopened_at: reopenedAt })) return null
  return f as MergedFix
}
