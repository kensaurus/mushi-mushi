/**
 * FILE: packages/server/supabase/functions/_shared/wilson.ts
 * PURPOSE: The 95% Wilson score interval, the server's copy of the console's (apps/admin/src/lib/
 *          uncertainty.ts wilsonInterval; wilson.test.ts checks the two agree). A share from a sample
 *          is judged by its whole interval, never by the point. Pure.
 */

/** z for a two-sided 95% interval. */
const Z95 = 1.959964

/** The 95% Wilson score interval of `k` successes in `n` trials, as shares. Null when n is 0. */
export function wilsonInterval(k: number, n: number): { lo: number; hi: number } | null {
  if (!(n > 0) || k < 0 || k > n) return null
  const p = k / n
  const z2 = Z95 * Z95
  const denom = 1 + z2 / n
  const centre = (p + z2 / (2 * n)) / denom
  const half = (Z95 * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom
  return { lo: Math.max(0, centre - half), hi: Math.min(1, centre + half) }
}
