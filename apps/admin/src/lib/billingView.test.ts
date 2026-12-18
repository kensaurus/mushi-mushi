/**
 * Team → Billing (round-2 review 2026-11-18): "Seats 3 / 5" next to
 * "Admin seats Unlimited", because the billing tier has no seat_limit.
 */

import { describe, expect, it } from 'vitest'
import { seatEntitlementLabel } from './billingView'

describe('seatEntitlementLabel', () => {
  it('uses the same limit as the Seats meter', () => {
    expect(seatEntitlementLabel({ teams: true, seatLimit: 5, limitKnown: true })).toBe('5')
  })

  it('never says Unlimited when the limit is unknown', () => {
    expect(seatEntitlementLabel({ teams: true, seatLimit: null, limitKnown: false })).toBeNull()
    expect(seatEntitlementLabel({ teams: true, seatLimit: null, limitKnown: true })).toBe('Unlimited')
  })

  it('a plan without teams is one person', () => {
    expect(seatEntitlementLabel({ teams: false, seatLimit: 5, limitKnown: true })).toBe('Just you')
  })
})

