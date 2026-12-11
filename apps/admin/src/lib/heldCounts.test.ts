/**
 * Review r9 #2: Holds' "62 shipped past a hold, 62 not read yet" beside Supervision's
 * "Shipped unread 78/78". Holds counts a read after the fix shipped; Supervision a read before.
 */

import { describe, expect, it } from 'vitest'
import { HELD_SCOPE, heldCountsLine } from './heldCounts'

describe('heldCountsLine', () => {
  it("says the read it counts came after shipping, with the walk's numbers", () => {
    const line = heldCountsLine({ shipped: 62, unreviewed: 62, high: 21, highUnreviewed: 18, riskUnknown: 0, riskUnknownUnreviewed: 0 })
    expect(line).toBe('62 shipped past a hold, 62 not read since they shipped, 18 of them high risk')
    expect(line).not.toMatch(/not read yet/)
  })

  it('uses "it" for one', () => {
    expect(heldCountsLine({ shipped: 3, unreviewed: 1, high: 0, highUnreviewed: 0 })).toBe('3 shipped past a hold, 1 not read since it shipped, 0 of them high risk')
  })

  it('places the held fixes inside every shipped fix and names the other count', () => {
    expect(HELD_SCOPE).toContain('A part of the fixes shipped in the last 30 days')
    expect(HELD_SCOPE).toContain('before a person read them')
  })
})
