/**
 * What reading some of a list proves about the rest (ADR 0142, acceptance-sampling.ts): the exact
 * hypergeometric limit at 95% confidence, not a rule of thumb.
 */
import { describe, expect, it } from 'vitest'
import { chanceOfNoFault, mostFaulty, pickSample, SAMPLING_ALPHA, sampleOptions, sampleSizeFor, sampleState } from '../../supabase/functions/_shared/acceptance-sampling.ts'

/** C(n, k) exactly. */
function choose(n: number, k: number): bigint {
  if (k < 0 || k > n) return 0n
  let r = 1n
  for (let i = 1n; i <= BigInt(k); i++) r = (r * (BigInt(n) - BigInt(k) + i)) / i
  return r
}
const exact = (total: number, faulty: number, read: number) => Number((choose(total - faulty, read) * 10n ** 18n) / choose(total, read)) / 1e18

describe('the limit a clean sample proves', () => {
  it('44 fixes: 5 read leaves up to 18, 19 read up to 4 (under 10%), 28 read up to 2 (under 5%)', () => {
    expect(mostFaulty(44, 5)).toBe(18)
    expect(mostFaulty(44, 19)).toBe(4)
    expect(mostFaulty(44, 28)).toBe(2)
    // One fewer read does not reach the limit.
    expect(mostFaulty(44, 18)).toBe(5)
    expect(mostFaulty(44, 27)).toBe(3)
    expect(sampleSizeFor(44, 0.1)).toBe(19)
    expect(sampleSizeFor(44, 0.05)).toBe(28)
    expect(sampleOptions(44)).toEqual([{ limit: 0.1, sampleSize: 19, atMost: 4 }, { limit: 0.05, sampleSize: 28, atMost: 2 }])
  })

  it('matches the exact binomial coefficients, and is the last number 95% cannot rule out', () => {
    for (const [total, read] of [[44, 5], [44, 19], [10, 3], [100, 29], [200, 60], [7, 7], [1, 1]] as const) {
      for (let d = 0; d <= total - read; d++) expect(chanceOfNoFault(total, d, read)).toBeCloseTo(exact(total, d, read), 10)
      const most = mostFaulty(total, read)
      expect(exact(total, most, read)).toBeGreaterThanOrEqual(SAMPLING_ALPHA)
      if (most < total - read) expect(exact(total, most + 1, read)).toBeLessThan(SAMPLING_ALPHA)
    }
  })

  it('reading none proves nothing, reading all proves there is none, and a small list is read whole', () => {
    expect(mostFaulty(44, 0)).toBe(44)
    expect(mostFaulty(44, 44)).toBe(0)
    expect(mostFaulty(0, 0)).toBe(0)
    // 10% of 5 is less than one fix: only reading all five can say that.
    expect(sampleSizeFor(5, 0.1)).toBe(5)
    expect(sampleOptions(0)).toEqual([])
  })

  it('reading more never proves less', () => {
    for (let n = 1; n <= 60; n++) expect(mostFaulty(60, n)).toBeLessThanOrEqual(mostFaulty(60, n - 1))
  })
})

describe('the sample', () => {
  it('holds the asked number of different fixes from the list', () => {
    const ids = Array.from({ length: 44 }, (_, i) => `f${i}`)
    const s = pickSample(ids, 19)
    expect(new Set(s).size).toBe(19)
    expect(s.every((id) => ids.includes(id))).toBe(true)
    expect(pickSample(['a'], 5)).toEqual(['a'])
  })

  it('every fix can be picked: it is not the first ones of the list', () => {
    const ids = ['a', 'b', 'c', 'd']
    const seen = new Set(Array.from({ length: 400 }, () => pickSample(ids, 1)[0]))
    expect([...seen].sort()).toEqual(ids)
  })

  it('one fault stops it, whatever was read', () => {
    expect(sampleState({ accepted: false, sampleSize: 19, read: 18, faults: 0 })).toBe('reading')
    expect(sampleState({ accepted: false, sampleSize: 19, read: 19, faults: 0 })).toBe('ready')
    expect(sampleState({ accepted: false, sampleSize: 19, read: 19, faults: 1 })).toBe('fault_found')
    expect(sampleState({ accepted: true, sampleSize: 19, read: 19, faults: 0 })).toBe('accepted')
  })
})
