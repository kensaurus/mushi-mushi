/**
 * Progress's dismissed measure as three figures (re-check 2026-12-01 night, R7).
 * glot.it's live split on 2 Dec (report_dismissal_breakdown, read-only): 464
 * bugs, 131 dismissed: 25 by a person, 43 in bulk, 63 set aside; 68 of those
 * closes predate the record and are split by time.
 */
import { describe, expect, it } from 'vitest'
import { dismissedMeasure } from './dismissedMeasure'

describe('dismissedMeasure', () => {
  const glot = { bugs: 464, dismissed: 131, byPerson: 25, inBulk: 43, setAside: 63, estimated: 68 }

  it('splits the dismissed bugs three ways, adding up to the Bugs page Dismissed chip', () => {
    const m = dismissedMeasure(glot)!
    expect(m.headline).toBe('131 of 464 bugs dismissed (28%)')
    expect(m.lines.map((l) => [l.key, l.count])).toEqual([
      ['person', 25],
      ['bulk', 43],
      ['aside', 63],
    ])
    expect(m.lines.reduce((n, l) => n + l.count, 0)).toBe(glot.dismissed)
  })

  it('the goal counts only bugs a person dismissed one at a time', () => {
    const m = dismissedMeasure(glot)!
    expect(m.goal).toBe('Dismissed by a person, one at a time: 5.4%. Goal: under 10%.')
    expect(m.goalMet).toBe(true)
    expect(dismissedMeasure({ ...glot, byPerson: 60 })!.goalMet).toBe(false)
  })

  it('says when part of the split is estimated, and shows nothing without numbers', () => {
    expect(dismissedMeasure(glot)!.estimateNote).toContain('68 of them were closed before')
    expect(dismissedMeasure({ ...glot, estimated: 0 })!.estimateNote).toBeNull()
    expect(dismissedMeasure(null)).toBeNull()
    expect(dismissedMeasure({ ...glot, bugs: 0 })).toBeNull()
  })
})
