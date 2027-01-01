/**
 * Home's owner gates (review r7 S5): the held-fixes row in the words of Fixes › Shipped past a
 * hold, only for members who can act, never "0 not read"; the rows in the order the owner clears
 * them (the authenticator app first: it unlocks the other two).
 */
import { describe, expect, it, vi } from 'vitest'
import { consoleDate } from './format'

vi.mock('./supabase', () => ({ apiFetch: vi.fn(), supabase: {}, syncAccessToken: vi.fn() }))

import { heldCountsPath, heldShipsGate, ownerGateRows } from './homeOwnerGates'

const P = '11111111-1111-4111-8111-111111111111'
const counts = (unreviewed: number, highUnreviewed: number) => ({ counts: { shipped: unreviewed + 2, unreviewed, high: highUnreviewed + 1, highUnreviewed } })

describe('heldShipsGate', () => {
  it('names the fixes not read yet and how many are high risk, linking to Shipped past a hold', () => {
    expect(heldShipsGate(counts(1, 0), P)).toEqual({
      id: 'gate_held_ships',
      impact: 0,
      count: 1,
      text: 'Read the changes that went live without your OK',
      detail: '1 not read since shipping, 0 of them high risk.',
      action: { label: 'Read them', to: `/sign-offs?project=${P}` },
      // The fact it says, tagged for the cross-page parity test (lib/facts.ts, review 2026-12-16).
      fact: { 'data-fact': 'held.not_read_since_ship_30d', 'data-fact-value': '1' },
    })
    expect(heldShipsGate(counts(4, 2), P)).toMatchObject({ count: 4, detail: '4 not read since shipping, 2 of them high risk.' })
  })

  // Console walk r8 (2026-12-11, #2a): a held fix with no stored file list counted as low risk ("16"
  // where 18 were). The server counts it with high risk and apart; Home and Holds name both parts.
  it('names the fixes with no file list apart from the known high-risk ones, never as low risk', () => {
    const c = { counts: { shipped: 62, unreviewed: 62, high: 21, highUnreviewed: 21, riskUnknown: 5, riskUnknownUnreviewed: 5 } }
    expect(heldShipsGate(c, P)).toMatchObject({ count: 62, detail: '62 not read since shipping, 16 of them high risk, 5 with no file list (risk unknown).' })
  })

  it('no row when every one was read, or when the counts were not sent', () => {
    expect(heldShipsGate(counts(0, 0), P)).toBeNull()
    expect(heldShipsGate({}, P)).toBeNull()
    expect(heldShipsGate(null, P)).toBeNull()
  })
})

describe('heldCountsPath', () => {
  it('reads the counts only for someone who can act', () => {
    expect(heldCountsPath(P, true)).toBe(`/v1/admin/projects/${P}/held-fixes?view=counts`)
    expect(heldCountsPath(P, false)).toBeNull()
    expect(heldCountsPath(null, true)).toBeNull()
  })
})

describe('ownerGateRows', () => {
  const add = { id: 'gate_authenticator' as const, state: 'none' as const, text: 'Add your authenticator app.', action: { label: 'Add it', to: '/settings?tab=security' } }
  const decisions = { id: 'delegated_decisions', impact: 0, text: '2 decisions…', action: { label: 'Read on GitHub', to: 'https://github.com/x', external: true } }

  it('orders the authenticator app, the held fixes, then the decisions', () => {
    const rows = ownerGateRows([add], heldShipsGate(counts(2, 1), P), decisions)
    expect(rows.map((r) => r.id)).toEqual(['gate_authenticator', 'gate_held_ships', 'delegated_decisions'])
  })

  // The lead's decision, on the owner's delegation, 2026-12-11: no nag with nothing to sign off.
  it('shows the authenticator row only while something needs it', () => {
    expect(ownerGateRows([add], null, null)).toEqual([])
    expect(ownerGateRows([add], null, null, ['critical_waiting', 'sdk_upgrade'])).toEqual([])
    expect(ownerGateRows([add], heldShipsGate(counts(1, 0), P), null).map((r) => r.id)).toEqual(['gate_authenticator', 'gate_held_ships'])
    expect(ownerGateRows([add], null, decisions).map((r) => r.id)).toEqual(['gate_authenticator', 'delegated_decisions'])
    for (const id of ['approvals_waiting', 'fixes_need_you', 'pipeline_hold', 'pipeline_not_queued']) {
      expect(ownerGateRows([add], null, null, [id]).map((r) => r.id)).toEqual(['gate_authenticator'])
    }
  })

  it('a waiting authenticator app says when it counts (24 h after the email), in local time; never announced, the server words', () => {
    const [waiting] = ownerGateRows([{ id: 'gate_authenticator', state: 'waiting', alertedAt: '2026-12-11T05:00:00Z', text: 'server', action: { label: 'Open Settings › Security', to: '/settings?tab=security' } }], null, decisions)
    expect(waiting.text).toMatch(/^Your new authenticator app counts from .+\. Confirm it from the email to use it now\.$/)
    // The console's English date and 24-hour clock, in this browser's time zone (review 2026-12-18, U5).
    const local = consoleDate(new Date('2026-12-12T05:00:00Z'), { time: true })
    expect(local).toMatch(/^1[12] Dec (?:2026 )?\d\d:00$/)
    expect(waiting.text).toContain(local)
    const [silent] = ownerGateRows([{ id: 'gate_authenticator', state: 'waiting', alertedAt: null, text: 'Your new authenticator app does not count yet. Open Settings › Security to finish adding it.', action: { label: 'Open Settings › Security', to: '/settings?tab=security' } }], null, decisions)
    expect(silent.text).toBe('Your new authenticator app does not count yet. Open Settings › Security to finish adding it.')
  })
})
