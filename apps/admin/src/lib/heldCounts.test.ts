/**
 * Review r9 #2: Holds' "62 shipped past a hold, 62 not read yet" beside Supervision's
 * "Shipped unread 78/78". Holds counts a read after the fix shipped; Supervision a read before.
 */

import { describe, expect, it } from 'vitest'
import { HELD_SCOPE, heldCountsLine } from './heldCounts'

describe('heldCountsLine', () => {
  it("says the read it counts came after shipping, with the walk's numbers", () => {
    const line = heldCountsLine({ shipped: 62, unreviewed: 62, high: 21, highUnreviewed: 18, riskUnknown: 0, riskUnknownUnreviewed: 0 }).text
    expect(line).toBe('62 held fixes shipped past a hold, 62 not read since shipping, 18 of them high risk')
    expect(line).not.toMatch(/not read yet/)
  })

  it('says one fix in the singular', () => {
    expect(heldCountsLine({ shipped: 1, unreviewed: 1, high: 0, highUnreviewed: 0 }).text).toBe('1 held fix shipped past a hold, 1 not read since shipping, 0 of them high risk')
  })

  it('tags each fact it says (lib/facts.ts)', () => {
    const { parts } = heldCountsLine({ shipped: 62, unreviewed: 40, high: 21, highUnreviewed: 18 })
    expect(parts.filter((p) => p.fact).map((p) => [p.fact!['data-fact'], p.fact!['data-fact-value']])).toEqual([
      ['held.shipped_past_hold_30d', '62'],
      ['held.not_read_since_ship_30d', '40'],
    ])
  })

  it('marks the first number as a repeat only when none was read, so the page draws one number once', () => {
    const drawn = (unreviewed: number) => heldCountsLine({ shipped: 62, unreviewed, high: 21, highUnreviewed: 18 }).parts.filter((p) => !p.repeats).map((p) => p.text).join('')
    expect(drawn(62)).toBe('62 not read since shipping, 18 of them high risk')
    expect(drawn(40)).toBe('62 held fixes shipped past a hold, 40 not read since shipping, 18 of them high risk')
  })

  it('places the held fixes inside every shipped fix and names the other count', () => {
    expect(HELD_SCOPE).toContain('A part of the fixes shipped in the last 30 days')
    expect(HELD_SCOPE).toContain('before a person read them')
  })
})
