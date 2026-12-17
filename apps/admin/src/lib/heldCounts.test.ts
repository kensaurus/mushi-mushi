/**
 * Review r9 #2: Holds' "62 shipped past a hold, 62 not read yet" beside Supervision's
 * "Shipped unread 78/78". Holds counts a read after the fix shipped; Supervision a read before.
 */

import { describe, expect, it } from 'vitest'
import { HELD_SCOPE, heldCountsLine } from './heldCounts'

describe('heldCountsLine', () => {
  it("says the read it counts came after shipping, with the walk's numbers", () => {
    const line = heldCountsLine({ shipped: 62, unreviewed: 62, high: 21, highUnreviewed: 18, riskUnknown: 0, riskUnknownUnreviewed: 0 }).text
    expect(line).toBe('62 held fixes shipped past a hold, none read since shipping, 18 of them high risk')
    expect(line).not.toMatch(/not read yet/)
  })

  it('names both numbers when some were read, and the fact keeps its value when none was', () => {
    expect(heldCountsLine({ shipped: 62, unreviewed: 40, high: 21, highUnreviewed: 18 }).text).toBe('62 held fixes shipped past a hold, 40 not read since shipping, 18 of them high risk')
    const { parts } = heldCountsLine({ shipped: 62, unreviewed: 62, high: 21, highUnreviewed: 18 })
    expect(parts.find((p) => p.fact?.['data-fact'] === 'held.not_read_since_ship_30d')!.fact!['data-fact-value']).toBe('62')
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

  it('places the held fixes inside every shipped fix and names the other count', () => {
    expect(HELD_SCOPE).toContain('A part of the fixes shipped in the last 30 days')
    expect(HELD_SCOPE).toContain('before a person read them')
  })
})
