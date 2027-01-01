/**
 * FILE: apps/admin/src/lib/bugCounts.test.ts
 * PURPOSE: One rule for the four numbers of a bug's way, for the page they stand on, and for the step a bug
 *          walked into (ADR 0176).
 */
import { describe, expect, it } from 'vitest'
import { bugCounts, wayHere, wayWalked, type BugCounts } from './bugCounts'

const way = (over: Partial<BugCounts> = {}): BugCounts => ({ open: 3, fixing: 0, live: 8, confirmed: 0, days: 30, ...over })
const counts = { critical: 1, high: 2, medium: 5, low: 3, unrated: 0 }

describe('the four numbers', () => {
  it('leave library updates out of the open bugs, and count findings from code as live', () => {
    const updates = { critical: 0, high: 0, medium: 5, low: 3, unrated: 0 }
    const shipped = { windowDays: 30, detail: { confirmed: 1, came_back: 4, not_seen: 2, no_chance: 5, from_code_live: 1, from_code_confirmed: 2 } }
    expect(bugCounts({ counts, total: 11, updates }, 2, shipped)).toEqual({ open: 3, fixing: 2, live: 8, confirmed: 3, days: 30 })
  })

  it('are null when they were not read, never 0', () => {
    expect(bugCounts(null, undefined, null)).toEqual({ open: null, fixing: null, live: null, confirmed: null, days: null })
    // The second look failed: how many are live is not known, how many are confirmed is.
    expect(bugCounts(null, 0, { windowDays: 30, detail: { confirmed: 2 } })).toMatchObject({ fixing: 0, live: null, confirmed: 2 })
  })
})

describe('the number you are on', () => {
  it('is the one whose bugs the list shows, else the page\'s step; Check has none', () => {
    expect(wayHere('/reports', '', 'catch')).toBe('open')
    expect(wayHere('/reports', '?status=fixed&days=7', 'catch')).toBe('live')
    expect(wayHere('/reports', '?status=dismissed', 'catch')).toBe('open')
    expect(wayHere('/fixes', '?status=verified', 'fix')).toBe('fixing')
    expect(wayHere('/releases', '', 'ship')).toBe('live')
    expect(wayHere('/screens', '', 'improve')).toBe('confirmed')
    expect(wayHere('/security', '', 'check')).toBeNull()
  })
})

describe('the step a bug walked into', () => {
  it('is the furthest number that grew', () => {
    expect(wayWalked(way(), way({ fixing: 1, open: 2 }))).toBe('fix')
    expect(wayWalked(way({ fixing: 2 }), way({ fixing: 1, live: 9 }))).toBe('ship')
    expect(wayWalked(way(), way({ live: 9, confirmed: 1 }))).toBe('improve')
  })

  it('is none on the first look, for a new bug, when a number fell, and when a number was not known', () => {
    expect(wayWalked(null, way())).toBeNull()
    expect(wayWalked(way(), way())).toBeNull()
    expect(wayWalked(way(), way({ open: 4 }))).toBeNull()
    expect(wayWalked(way({ fixing: 2 }), way({ fixing: 1, live: 7 }))).toBeNull()
    expect(wayWalked(way({ live: null }), way({ live: 8 }))).toBeNull()
  })
})
