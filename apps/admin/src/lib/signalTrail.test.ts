/**
 * Where the Signals tab's guesses went (re-check 2026-12-01 night, R8). glot.it
 * on 1 Dec (signal_trail, read-only): 1 promoted at 00:53 UTC, 8 rage-click
 * guesses dismissed 01:04 to 01:08, 134 code-audit guesses past their 14 days at
 * 04:41; and 200 code-audit guesses cleared by the open cap on 21 Nov.
 */
import { describe, expect, it } from 'vitest'
import { signalTrailLines } from './signalTrail'

const glot = [
  { hour: '2026-12-01T04:00:00Z', promoted: 0, dismissed: 0, cleared: 0, expired: 134 },
  { hour: '2026-12-01T01:00:00Z', promoted: 0, dismissed: 8, cleared: 0, expired: 0 },
  { hour: '2026-12-01T00:00:00Z', promoted: 1, dismissed: 0, cleared: 0, expired: 0 },
  { hour: '2026-11-21T12:00:00Z', promoted: 0, dismissed: 0, cleared: 200, expired: 0 },
]

describe('signalTrailLines', () => {
  it('one line per day, newest first, with how each guess left', () => {
    expect(signalTrailLines(glot, { timeZone: 'Asia/Tokyo' })).toEqual([
      '143 signals left on 1 Dec: 1 promoted to a bug, 8 dismissed, 134 past their 14 days with no decision.',
      "200 signals left on 21 Nov: 200 cleared by Mushi Mushi's clean-up.",
    ])
  })

  it('groups the hours by the viewer’s own day', () => {
    const late = [{ hour: '2026-11-30T16:00:00Z', promoted: 1, dismissed: 0, cleared: 0, expired: 0 }]
    expect(signalTrailLines(late, { timeZone: 'UTC' })[0]).toContain('on 30 Nov')
    expect(signalTrailLines(late, { timeZone: 'Asia/Tokyo' })[0]).toContain('on 1 Dec')
  })

  it('says nothing without a trail (an older API)', () => {
    expect(signalTrailLines(undefined)).toEqual([])
    expect(signalTrailLines([{ hour: '2026-12-01T00:00:00Z', promoted: 0, dismissed: 0, cleared: 0, expired: 0 }])).toEqual([])
  })
})
