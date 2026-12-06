/**
 * The per-caller request bucket (determinism T2), pure part: refill and burst,
 * the memory level scaling, and the stricter test-account limits.
 */
import { describe, expect, it } from 'vitest'
import { BASE_LIMITS, limitsFor, takeToken, type BucketState } from '../../supabase/functions/_shared/request-bucket.ts'

/** Calls every `stepMs` from t=0; returns the 1-based index of the first refused call, or null. */
function firstRefused(state: BucketState, key: string, calls: number, stepMs: number, level: 'ok' | 'warn' | 'urgent', base = BASE_LIMITS.person) {
  for (let i = 0; i < calls; i++) {
    if (!takeToken(state, key, i * stepMs, level, base).ok) return i + 1
  }
  return null
}

describe('takeToken', () => {
  it('the 121st call within a minute is refused, with a Retry-After', () => {
    const s: BucketState = new Map()
    // A call every 253 ms: by the 121st (at 30.4 s) the bucket has given its burst of 60 plus
    // 60.2 refilled tokens, so 120 calls passed and the 121st finds less than one token.
    expect(firstRefused(s, 'user:a', 121, 253, 'ok')).toBe(121)
    const r = takeToken(s, 'user:a', 30_400, 'ok', BASE_LIMITS.person)
    expect(r.ok).toBe(false)
    expect(r.retryAfterS).toBeGreaterThanOrEqual(1)
  })

  it('a steady 120 a minute keeps going', () => {
    expect(firstRefused(new Map(), 'user:a', 240, 500, 'ok')).toBeNull()
  })

  it('warn halves the allowed rate, urgent quarters it', () => {
    expect(limitsFor('person', 'warn')).toEqual({ refillPerMin: 60, burst: 30 })
    expect(limitsFor('person', 'urgent')).toEqual({ refillPerMin: 30, burst: 15 })
    // A steady 120 a minute is refused under warn (burst 30, refill 1 a second).
    const refused = firstRefused(new Map(), 'user:a', 120, 500, 'warn')
    expect(refused).not.toBeNull()
    expect(refused!).toBeLessThanOrEqual(62)
  })

  it('a full bucket is cut to the smaller burst when memory drops to warn', () => {
    const s: BucketState = new Map()
    takeToken(s, 'user:a', 0, 'ok', BASE_LIMITS.person) // 59 left at ok
    let ok = 0
    for (let i = 0; i < 59; i++) if (takeToken(s, 'user:a', 1, 'warn', BASE_LIMITS.person).ok) ok++
    expect(ok).toBe(30)
  })

  it('callers are independent', () => {
    const s: BucketState = new Map()
    expect(firstRefused(s, 'user:a', 61, 0, 'ok')).toBe(61)
    expect(takeToken(s, 'user:b', 0, 'ok', BASE_LIMITS.person).ok).toBe(true)
    expect(takeToken(s, 'key:a', 0, 'ok', BASE_LIMITS.key).ok).toBe(true)
  })

  it('test accounts have the stricter bucket', () => {
    expect(firstRefused(new Map(), 'user:qa', 61, 0, 'ok', BASE_LIMITS.test)).toBe(16)
  })
})
