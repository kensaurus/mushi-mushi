/**
 * FILE: apps/admin/src/lib/uncertainty.ts
 * PURPOSE: Honest uncertainty (owner's console audit, 2026-12-16). A share held to a target, such as
 *          "the grader agreed with 12 of 15 diagnoses, target 80%", is an estimate from a sample. On
 *          15 rows, 12 (80%) and 11 of 14 (79%) are the same result within noise, yet the console
 *          drew one green and the other amber. Every page now decides such a number with one rule:
 *
 *            Meets           the whole 95% Wilson interval is at or above the target
 *            Needs you       the whole interval is below it
 *            Can't tell yet  the interval straddles the target: more rows will tell
 *
 *          The Wilson score interval stays inside 0–100% and behaves on small samples and at 0 or
 *          100%, where the normal approximation does not. Counts that are facts, not samples
 *          ("3 reports closed without telling the reporter", target none), are not estimates and
 *          keep their exact rule.
 */

/** z for a two-sided 95% interval. */
const Z95 = 1.959964

/** @internal Exported for tests. The 95% Wilson score interval of `k` successes in `n` trials, as shares. Null when n is 0. */
export function wilsonInterval(k: number, n: number): { lo: number; hi: number } | null {
  if (!(n > 0) || k < 0 || k > n) return null
  const p = k / n
  const z2 = Z95 * Z95
  const denom = 1 + z2 / n
  const centre = (p + z2 / (2 * n)) / denom
  const half = (Z95 * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom
  return { lo: Math.max(0, centre - half), hi: Math.min(1, centre + half) }
}

export type ShareVerdict = 'meets' | 'needs_you' | 'cant_tell'

/** The words of each verdict, the same on every page. */
export const SHARE_VERDICT_WORDS: Readonly<Record<ShareVerdict, string>> = {
  meets: 'Meets target',
  needs_you: 'Needs you',
  cant_tell: "Can't tell yet",
}

export interface ShareJudgement {
  verdict: ShareVerdict
  lo: number
  hi: number
  /** "could be 55% to 93% (target at least 80%)": why, in plain words. */
  reason: string
}

const pct = (v: number) => `${Math.round(v * 100)}%`

/**
 * A share of `k` in `n` against a target of at least `bar` (a share): Meets, Needs you or Can't tell
 * yet, from the 95% Wilson interval. Null when there are no rows (n is 0): not measured, not a verdict.
 */
export function judgeShare(k: number, n: number, bar: number): ShareJudgement | null {
  const ci = wilsonInterval(k, n)
  if (!ci) return null
  const verdict: ShareVerdict = ci.lo >= bar ? 'meets' : ci.hi < bar ? 'needs_you' : 'cant_tell'
  const range = `could be ${pct(ci.lo)} to ${pct(ci.hi)}`
  return { verdict, lo: ci.lo, hi: ci.hi, reason: `${range} (target at least ${pct(bar)})` }
}

/** The successes behind a share as the server sends it (a rounded value of n rows). */
export function successesOf(share: number, n: number): number {
  return Math.min(n, Math.max(0, Math.round(share * n)))
}
