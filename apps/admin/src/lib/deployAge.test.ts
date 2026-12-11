/**
 * Review r9 NEW 11 (2026-12-11): kensaur.us's deploy of 9 Dec 14:56 read "deployed 2 days ago" on
 * Home, "Release age 1d" on Apps and "last deploy seen 37 h ago" on Progress: one row, three roundings.
 */

import { describe, expect, it } from 'vitest'
import { deployAge } from './deployAge'
import { formatRelative } from '../components/ui/metrics'

const NOW = Date.parse('2026-12-11T03:56:37Z')
const ago = (ms: number) => new Date(NOW - ms).toISOString()
const H = 3_600_000

describe('deployAge', () => {
  it("reads the walk's 37-hour-old deploy one way: 37 h, 37 hours ago, 1 whole day", () => {
    expect(deployAge('2026-12-09T14:56:37Z', NOW)).toEqual({ short: '37 h', words: '37 hours ago', days: 1 })
    // The old Home rounding said "2 days" for the same deploy; the cell said 1.
    expect(formatRelative(new Date(Date.now() - 37 * H))).toBe('2 days ago')
  })

  it('rounds down in every unit, so it never claims more time than passed', () => {
    expect(deployAge(ago(59 * 60_000 + 59_000), NOW)!.words).toBe('59 minutes ago')
    expect(deployAge(ago(47 * H + 59 * 60_000), NOW)!.short).toBe('47 h')
    expect(deployAge(ago(48 * H), NOW)!.words).toBe('2 days ago')
    expect(deployAge(ago(71 * H), NOW)!.short).toBe('2 d')
    expect(deployAge(ago(30_000), NOW)!.words).toBe('just now')
    expect(deployAge(ago(H), NOW)!.words).toBe('1 hour ago')
  })

  it('keeps days on the same rounding as the words', () => {
    for (const h of [1, 23, 24, 37, 47, 48, 100, 24 * 204]) {
      const a = deployAge(ago(h * H), NOW)!
      expect(a.days).toBe(Math.floor(h / 24))
    }
  })

  it('returns null for a time it cannot read', () => {
    expect(deployAge('not a date', NOW)).toBeNull()
  })
})
