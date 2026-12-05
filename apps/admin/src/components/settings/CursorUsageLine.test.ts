import { describe, expect, it } from 'vitest'
import { cursorUsageLine } from './CursorUsageLine'

const NOW = Date.parse('2026-12-04T09:00:00Z')
const reading = (o: Record<string, unknown> = {}) => ({ at: '2026-12-04T08:55:00Z', first: 71.4, other: 40, total: null, resetAt: '2026-12-31T07:38:00Z', onDemand: { enabled: false, spentCents: 0 }, ...o })

describe('cursorUsageLine (ADR 0109)', () => {
  it('the meter is off until turned on, and the line says what turning it on does', () => {
    expect(cursorUsageLine({ usageMeter: false }, NOW)).toEqual({
      tone: 'muted',
      meterOn: false,
      text: 'Usage meter: off. Turn it on to route new fixes by the credit this account has left. Off, this key counts as unknown: keys with a reading go first.',
    })
    expect(cursorUsageLine({}, NOW)).toBeNull()
  })

  it('says what the account used, when it resets and where this key stops', () => {
    expect(cursorUsageLine({ usage: reading(), usageMeter: true }, NOW)).toEqual({ tone: 'ok', meterOn: true, text: "Cursor's models 71% used · Other models 40% used · resets in 27 days (Dec 31). New fixes stop using it at 98% used." })
    expect(cursorUsageLine({ usage: reading(), usageMeter: true, usageCapFirst: 70, usageCapOther: 40 }, NOW)).toMatchObject({ tone: 'warn', text: expect.stringMatching(/stop using it at 70% used of Cursor's models and 40% of other models\. At its cap/) })
  })

  it('at its cap, and with on-demand on, it says what happens to new fixes', () => {
    expect(cursorUsageLine({ usage: reading({ first: 99, other: 99 }), usageMeter: true }, NOW)).toMatchObject({ tone: 'warn', text: expect.stringMatching(/At its cap: new fixes use another key until it resets\./) })
    expect(cursorUsageLine({ usage: reading({ onDemand: { enabled: true, spentCents: 0 } }), usageMeter: true }, NOW)!.text).toMatch(/On-demand billing is on, so it stops a point early\./)
  })

  it('unknown is never room: an unread or stale meter says so, with why', () => {
    expect(cursorUsageLine({ usage: null, usageReadError: 'refused', usageMeter: true }, NOW)!.text).toBe('Usage meter: on, not read: Cursor refused the key. Until it is, this key counts as unknown. New fixes stop using it at 98% used.')
    expect(cursorUsageLine({ usage: reading({ at: '2026-12-04T07:00:00Z' }), usageMeter: true }, NOW)!.text).toMatch(/^Usage meter: on, not read yet/)
  })
})
