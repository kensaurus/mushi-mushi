/**
 * FILE: apps/admin/src/lib/screensOverview.test.ts
 * PURPOSE: The hash on a scored group's heading, and the line that says why
 *          a group stays open.
 */

import { describe, expect, it } from 'vitest'
import { groupHeldNote, screenGroupHeadingId, screenGroupIdFromHash, unscoredReasons } from './screensOverview'

describe('screen group heading hash', () => {
  it('reads the heading id and the same id without -heading', () => {
    expect(screenGroupHeadingId('needsWork')).toBe('screens-group-needsWork-heading')
    expect(screenGroupIdFromHash('#screens-group-needsWork-heading')).toBe('needsWork')
    expect(screenGroupIdFromHash('#screens-group-ok')).toBe('ok')
    expect(screenGroupIdFromHash('screens-group-good-heading')).toBe('good')
    expect(screenGroupIdFromHash('#screens-group-%6F%6B')).toBe('ok')
  })

  it('ignores an empty hash, a broken escape, and an unknown group', () => {
    expect(screenGroupIdFromHash('')).toBeNull()
    expect(screenGroupIdFromHash('#')).toBeNull()
    expect(screenGroupIdFromHash('#screens-group-%')).toBeNull()
    expect(screenGroupIdFromHash('#screens-group-okay')).toBeNull()
    expect(screenGroupIdFromHash('#other')).toBeNull()
  })
})

describe('groupHeldNote', () => {
  it('names the filter, the open screen, the finding, or both, and what closes the group', () => {
    expect(groupHeldNote('Needs work', true, false, false)).toBe('Stays open while the Needs work filter is on. Select Needs work again to close it.')
    expect(groupHeldNote('Needs work', false, true, false)).toBe('Stays open while a screen in it is open. Close that screen to close it.')
    expect(groupHeldNote('Needs work', false, false, true)).toBe('Stays open while a finding in it is selected. Clear that finding to close it.')
    expect(groupHeldNote('Needs work', true, true, true)).toBe(
      'Stays open while the Needs work filter is on and a screen in it is open. Select Needs work again and close that screen to close it.',
    )
    expect(groupHeldNote('Needs work', true, false, true)).toBe(
      'Stays open while the Needs work filter is on and a finding in it is selected. Select Needs work again and clear that finding to close it.',
    )
    expect(groupHeldNote('Needs work', false, false, false)).toBeNull()
  })
})

describe('unscoredReasons', () => {
  const screen = (over: object) => ({ key: 'k', label: 'K', row: null, ...over })
  it('adds up to every screen in the group, so "2 not scored" above and "4" here agree', () => {
    expect(unscoredReasons([screen({ budgetLeft: true }), screen({ budgetLeft: true }), screen({ notLoaded: true }), screen({ notFound: true })])).toBe(
      '2 left when the AI budget ran out, 1 did not finish loading, 1 not found on your site.',
    )
  })
  it('a screen no review ran on is said as not reviewed, so 75 of them do not read as a result', () => {
    expect(unscoredReasons(Array.from({ length: 75 }, () => screen({})))).toBe('75 not reviewed yet.')
  })
  it('says nothing when the line above already covers every one', () => {
    expect(unscoredReasons([screen({ budgetLeft: true })])).toBeNull()
  })
})
