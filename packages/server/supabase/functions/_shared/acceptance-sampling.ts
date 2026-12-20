/**
 * FILE: packages/server/supabase/functions/_shared/acceptance-sampling.ts
 * PURPOSE: What reading some of a list proves about the rest (ADR 0142, Proposed). Pure.
 *
 *          A list of N shipped fixes; n of them, picked at random, are read and none has a fault. If D
 *          of the N were faulty, the chance of that is C(N−D, n) / C(N, n) (hypergeometric: reading
 *          without putting back). The largest D whose chance is still 5% or more cannot be ruled out
 *          at 95% confidence, so "at most D of N are faulty" is what the reading proves.
 *
 *          44 fixes: 5 read proves at most 18 (41%); 19 read at most 4 (9%); 28 read at most 2 (5%).
 *
 *          One fault ends it: then the rest is read. Only for low and medium risk, never for high or
 *          unknown risk (held-fix-samples-db.ts).
 */

/** 95% confidence: a chance under this is ruled out. */
export const SAMPLING_ALPHA = 0.05
/** The limits the console offers: at most 10%, at most 5%. */
export const SAMPLE_LIMITS = [0.1, 0.05] as const

/** The chance that `read` fixes picked at random from `total` show no fault when `faulty` have one. */
export function chanceOfNoFault(total: number, faulty: number, read: number): number {
  if (faulty <= 0 || read <= 0) return 1
  if (faulty > total - read) return 0
  // C(total−faulty, read) / C(total, read), as a product: no factorial overflows.
  let p = 1
  for (let i = 0; i < read; i++) p *= (total - faulty - i) / (total - i)
  return p
}

/** With `read` of `total` read and no fault found: how many of the `total` may still be faulty (95%). */
export function mostFaulty(total: number, read: number): number {
  if (total <= 0) return 0
  if (read <= 0) return total
  let d = 0
  while (d < total - read && chanceOfNoFault(total, d + 1, read) >= SAMPLING_ALPHA) d++
  return d
}

/** The fewest fixes to read, with no fault found, to say at most `limit` (a share) of `total` is faulty. */
export function sampleSizeFor(total: number, limit: number): number {
  if (total <= 0) return 0
  // Rounding noise must not turn "5% of 40" into 1 instead of 2.
  const allowed = Math.floor(total * limit + 1e-9)
  for (let n = 1; n < total; n++) if (mostFaulty(total, n) <= allowed) return n
  return total
}

export interface SampleOption {
  limit: number
  sampleSize: number
  atMost: number
}

export function sampleOptions(total: number): SampleOption[] {
  if (total <= 0) return []
  return SAMPLE_LIMITS.map((limit) => {
    const sampleSize = sampleSizeFor(total, limit)
    return { limit, sampleSize, atMost: mostFaulty(total, sampleSize) }
  })
}

/** `size` ids picked at random, each as likely as any other. `below(n)`: a random whole number from 0 to n−1. */
export function pickSample(ids: readonly string[], size: number, below: (n: number) => number = secureBelow): string[] {
  const pool = [...ids]
  const n = Math.min(size, pool.length)
  for (let i = 0; i < n; i++) {
    const j = i + below(pool.length - i)
    ;[pool[i], pool[j]] = [pool[j]!, pool[i]!]
  }
  return pool.slice(0, n)
}

/** A random whole number below n, without modulo bias. */
function secureBelow(n: number): number {
  const max = Math.floor(0x1_0000_0000 / n) * n
  const buf = new Uint32Array(1)
  do crypto.getRandomValues(buf)
  while (buf[0]! >= max)
  return buf[0]! % n
}

export type SampleState = 'reading' | 'fault_found' | 'ready' | 'accepted'

/** Where a sample stands. A fix counts as read only after a verified person opened its diff and said fine. */
export function sampleState(input: { accepted: boolean; sampleSize: number; read: number; faults: number }): SampleState {
  if (input.accepted) return 'accepted'
  if (input.faults > 0) return 'fault_found'
  return input.read >= input.sampleSize ? 'ready' : 'reading'
}
