/**
 * "Live since 22 Nov" (re-check 2026-12-01 night, R10): bug 5b386672's fix
 * shipped through release batch #1217, deployed at 21 Nov 15:37 UTC (22 Nov in
 * Japan), and still read "not seen in production" on 1 Dec.
 */
import { describe, expect, it } from 'vitest'
import { bugStateLabel, wayOfBug, type BugState } from './bugState'

describe('bugStateLabel', () => {
  it('says since when, in the viewer’s own day', () => {
    const live = { state: 'live' as const, label: 'Live', live_since: '2026-11-21T15:37:00Z' }
    expect(bugStateLabel(live, 'Asia/Tokyo')).toBe('Live since 22 Nov')
    expect(bugStateLabel(live, 'UTC')).toBe('Live since 21 Nov')
  })

  it('keeps the server label otherwise', () => {
    expect(bugStateLabel({ state: 'live', label: 'Live' })).toBe('Live')
    expect(bugStateLabel({ state: 'merged', label: 'Merged', live_since: '2026-11-21T15:37:00Z' })).toBe('Merged')
  })
})

describe('a merged fix on the bug\'s way', () => {
  const merged = { state: 'merged', label: 'Merged', line: '', action: { kind: 'none', label: '' }, fix_offered: false } as BugState
  it('is at Fixing while a deploy can still be found, and on no step when none is waited for', () => {
    expect(wayOfBug(merged, 'fixed')?.step).toBe('fixing')
    for (const no_go_live of ['not_recorded', 'gave_up', 'no_site'] as const) expect(wayOfBug({ ...merged, no_go_live }, 'fixed')).toBeNull()
  })
})
