/**
 * FILE: packages/server/supabase/functions/_shared/request-bucket.ts
 * PURPOSE: A token bucket per caller (determinism T2), pure and import-free.
 *
 *   One bucket per signed-in user (JWT `sub`) or per API key id, never per IP:
 *   two people behind one office address are independent. Each bucket holds up
 *   to `burst` tokens and refills at `refillPerMin`. A call takes one token;
 *   an empty bucket answers "wait retryAfterS seconds".
 *
 *   The database memory level scales every refill (AIMD-style): warn halves it,
 *   urgent quarters it, ok restores it. Test and QA accounts get a stricter
 *   bucket. State is per isolate, so the limits are approximate by design.
 *
 *   Limits (proposal from the 2026-12-05 outage: an e2e run made about 170
 *   console calls a minute; a person's busiest page load is far below 60):
 *     person  refill 120 a minute, burst 60
 *     test    refill 30 a minute, burst 15
 *     key     refill 120 a minute, burst 60
 */

export type BucketLevel = 'ok' | 'warn' | 'urgent'
export type BucketKind = 'person' | 'test' | 'key'

export interface BucketLimits {
  refillPerMin: number
  burst: number
}

export interface BucketEntry {
  tokens: number
  at: number
}

export type BucketState = Map<string, BucketEntry>

export const BASE_LIMITS: Readonly<Record<BucketKind, BucketLimits>> = {
  person: { refillPerMin: 120, burst: 60 },
  test: { refillPerMin: 30, burst: 15 },
  key: { refillPerMin: 120, burst: 60 },
}

const LEVEL_FACTOR: Record<BucketLevel, number> = { ok: 1, warn: 0.5, urgent: 0.25 }

/** Buckets kept per isolate before idle ones are dropped. */
const MAX_ENTRIES = 5_000

/** The limits for a kind at a memory level: warn halves, urgent quarters. */
export function limitsFor(kind: BucketKind, level: BucketLevel): BucketLimits {
  return scale(BASE_LIMITS[kind], level)
}

function scale(base: BucketLimits, level: BucketLevel): BucketLimits {
  const f = LEVEL_FACTOR[level] ?? 1
  return { refillPerMin: base.refillPerMin * f, burst: Math.max(1, Math.round(base.burst * f)) }
}

/** Drop buckets that have refilled to full (they hold nothing worth keeping). */
function prune(state: BucketState, now: number): void {
  if (state.size < MAX_ENTRIES) return
  for (const [key, e] of state) {
    if (now - e.at > 120_000) state.delete(key)
  }
}

/**
 * Take one token for `key` at `now` (ms). `base` is the caller kind's limits at level ok;
 * `level` scales them. A bucket holding more than the scaled burst is cut down to it.
 */
export function takeToken(
  state: BucketState,
  key: string,
  now: number,
  level: BucketLevel,
  base: BucketLimits,
): { ok: boolean; retryAfterS: number } {
  const { refillPerMin, burst } = scale(base, level)
  const perMs = refillPerMin / 60_000
  const prev = state.get(key)
  let tokens = prev ? Math.min(burst, prev.tokens + Math.max(0, now - prev.at) * perMs) : burst
  if (!prev) prune(state, now)
  if (tokens >= 1) {
    tokens -= 1
    state.set(key, { tokens, at: now })
    return { ok: true, retryAfterS: 0 }
  }
  state.set(key, { tokens, at: now })
  return { ok: false, retryAfterS: Math.max(1, Math.ceil((1 - tokens) / perMs / 1000)) }
}
