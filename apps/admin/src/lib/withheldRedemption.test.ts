import { describe, expect, it } from 'vitest'
import { isE2eTestHandle, withheldWaitWords } from './withheldRedemption'

// Walk r9 #45: "@e2e-tester … $10 gift card … Requested 22 May" read as a live pending payout.
describe('withheld redemption words', () => {
  const now = Date.parse('2026-12-11T12:00:00Z')
  it('says how long the request has waited', () => {
    expect(withheldWaitWords('2026-05-22T11:04:09Z', now)).toBe('waiting 203 days')
    expect(withheldWaitWords('2026-12-10T11:00:00Z', now)).toBe('waiting 1 day')
    expect(withheldWaitWords('2026-12-11T09:00:00Z', now)).toBe('waiting since today')
    expect(withheldWaitWords('not a date', now)).toBeNull()
  })
  it('names only an e2e handle as a test handle, never a person who picked a test-like name', () => {
    expect(isE2eTestHandle('e2e-tester')).toBe(true)
    expect(isE2eTestHandle('E2E_bot')).toBe(true)
    for (const h of ['bug-tester', 'tester', 'qa-anna', 'test', 'me2e-x', null]) expect(isE2eTestHandle(h)).toBe(false)
  })
})
