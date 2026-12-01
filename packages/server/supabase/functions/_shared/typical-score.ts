/**
 * FILE: packages/server/supabase/functions/_shared/typical-score.ts
 * PURPOSE: THE "typical score": one name, one rule, one scale for every page
 *          that sums up scores (live walk 2026-12-01, U4). Screens said
 *          "typical score 6/10" (a median), the Timeline "Scorecard average
 *          5.2/10" (a mean) and Improvement runs "average score 55%" (a mean,
 *          in percent), all about the same app.
 *
 *          Rule: the median, the lower middle one when the count is even, so
 *          it is a score some screen or run really has (ux-scorecard.ts
 *          typicalScore, which the Screens page uses; a parity test holds
 *          them equal). Scale: whole points out of 10.
 *
 * Pure and import-free, so the small `api` bundle can use it.
 */

/** The lower median of whole scores out of 10, or null with none. */
export function typicalScore(scores: readonly number[]): number | null {
  const sorted = scores.filter((s) => Number.isFinite(s)).sort((a, b) => a - b)
  if (!sorted.length) return null
  return sorted[Math.floor((sorted.length - 1) / 2)] ?? null
}

/** The same, for scores stored as fractions (0–1), as whole points out of 10. */
export function typicalScoreOfFractions(fractions: readonly number[]): number | null {
  const t = typicalScore(fractions.filter((f) => Number.isFinite(f)).map((f) => f * 10))
  return t == null ? null : Math.round(t)
}
