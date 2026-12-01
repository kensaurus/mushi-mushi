import { describe, expect, it } from 'vitest'
import { isTrustedDevice, offersThisIsMe } from './antiGamingTrust'

// Live walk 2026-12-01: the owner's own script was flagged and lit the red dot.
describe('This is me', () => {
  it('is offered on a flagged device that is not yet marked as yours', () => {
    expect(offersThisIsMe({ flagged_as_suspicious: true, cross_account_flagged: false })).toBe(true)
    expect(offersThisIsMe({ flagged_as_suspicious: false, cross_account_flagged: true, trusted_at: null })).toBe(true)
  })
  it('is not offered on an unflagged or already trusted device', () => {
    expect(offersThisIsMe({ flagged_as_suspicious: false, cross_account_flagged: false })).toBe(false)
    expect(offersThisIsMe({ flagged_as_suspicious: true, cross_account_flagged: false, trusted_at: '2026-12-01T00:00:00Z' })).toBe(false)
  })
  it('reads trust from trusted_at only', () => {
    expect(isTrustedDevice({ trusted_at: '2026-12-01T00:00:00Z' })).toBe(true)
    expect(isTrustedDevice({ trusted_at: null })).toBe(false)
    expect(isTrustedDevice({})).toBe(false)
  })
})
