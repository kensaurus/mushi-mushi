/**
 * Honest uncertainty (owner's console audit, 2026-12-16): one rule decides a share held to a target,
 * from its 95% Wilson interval.
 */
import { describe, expect, it } from 'vitest'
import { judgeShare, successesOf, wilsonInterval } from './uncertainty'

describe('wilsonInterval', () => {
  it('matches the textbook 95% Wilson interval', () => {
    const ci = wilsonInterval(12, 15)!
    expect(ci.lo).toBeCloseTo(0.548, 3)
    expect(ci.hi).toBeCloseTo(0.93, 3)
    const zero = wilsonInterval(0, 20)!
    expect(zero.lo).toBe(0)
    expect(zero.hi).toBeCloseTo(0.161, 3)
    expect(wilsonInterval(20, 20)!.hi).toBe(1)
  })

  it('has no interval without rows or with an impossible count', () => {
    expect(wilsonInterval(0, 0)).toBeNull()
    expect(wilsonInterval(5, 4)).toBeNull()
  })
})

describe('judgeShare', () => {
  it("is Can't tell yet when the interval straddles the target, never a colour flip at the line", () => {
    expect(judgeShare(12, 15, 0.8)!.verdict).toBe('cant_tell')
    expect(judgeShare(11, 14, 0.8)!.verdict).toBe('cant_tell')
    expect(judgeShare(12, 15, 0.8)!.reason).toBe('could be 55% to 93% (target at least 80%)')
  })

  it('meets only when the whole interval is at or above the target, and needs you when it is all below', () => {
    expect(judgeShare(190, 200, 0.8)!.verdict).toBe('meets')
    expect(judgeShare(5, 51, 0.8)!.verdict).toBe('needs_you')
    expect(judgeShare(0, 0, 0.8)).toBeNull()
  })

  it('reads the successes back from a rounded share', () => {
    expect(successesOf(0.8, 15)).toBe(12)
    expect(successesOf(0.786, 14)).toBe(11)
    expect(successesOf(1.2, 5)).toBe(5)
  })
})
