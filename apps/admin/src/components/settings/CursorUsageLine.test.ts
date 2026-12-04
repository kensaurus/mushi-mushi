import { describe, expect, it } from 'vitest'
import { cursorUsageLine } from './CursorUsageLine'

const NOW = Date.parse('2026-12-04T09:00:00Z')
const reading = (o: Record<string, unknown> = {}) => ({ at: '2026-12-04T08:55:00Z', first: 71.4, other: 40, total: null, resetAt: '2026-12-31T07:38:00Z', onDemand: { enabled: false, spentCents: 0 }, ...o })

describe('cursorUsageLine (ADR 0109)', () => {
  it('says what the account used and when it resets', () => {
    expect(cursorUsageLine({ usage: reading(), usageMeter: true }, NOW)).toEqual({ tone: 'ok', meterOn: true, text: "Cursor's models 71% used · Other models 40% used · resets in 27 days (Dec 31)." })
  })
  it('at its cap, and with on-demand on, it says what happens to new fixes', () => {
    expect(cursorUsageLine({ usage: reading({ first: 99, other: 99 }), usageMeter: true }, NOW)).toMatchObject({ tone: 'warn', text: expect.stringMatching(/At its cap: new fixes use another key until it resets\./) })
    expect(cursorUsageLine({ usage: reading({ onDemand: { enabled: true, spentCents: 0 } }), usageMeter: true }, NOW)!.text).toMatch(/on-demand billing is on, so new fixes stop a point early/)
  })
  it('unknown is never room: an unread or stale meter says so, with why', () => {
    expect(cursorUsageLine({ usage: null, usageReadError: 'refused', usageMeter: true }, NOW)!.text).toBe('Usage not read: Cursor refused the key. Until it is, this key counts as unknown and keys with a reading go first.')
    expect(cursorUsageLine({ usage: reading({ at: '2026-12-04T07:00:00Z' }), usageMeter: true }, NOW)!.text).toMatch(/^Usage not read yet\./)
    expect(cursorUsageLine({ usageMeter: false }, NOW)).toMatchObject({ meterOn: false, text: expect.stringMatching(/turned off here/) })
    expect(cursorUsageLine({}, NOW)).toBeNull()
  })
})
