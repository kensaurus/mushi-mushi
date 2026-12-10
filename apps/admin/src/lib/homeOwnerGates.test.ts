/**
 * Home's owner gates (review r7 S5): the held-fixes row in the words of Fixes › Shipped past a
 * hold, only for members who can act, never "0 not read"; the rows in the order the owner clears
 * them (the authenticator app first: it unlocks the other two).
 */
import { describe, expect, it } from 'vitest'
import { heldCountsPath, heldShipsGate, ownerGateRows } from './homeOwnerGates'

const P = '11111111-1111-4111-8111-111111111111'
const counts = (unreviewed: number, highUnreviewed: number) => ({ counts: { shipped: unreviewed + 2, unreviewed, high: highUnreviewed + 1, highUnreviewed } })

describe('heldShipsGate', () => {
  it('names the fixes not read yet and how many are high risk, linking to Shipped past a hold', () => {
    expect(heldShipsGate(counts(1, 0), P)).toEqual({
      id: 'gate_held_ships',
      impact: 0,
      count: 1,
      text: '1 fix shipped past a hold, not read yet, 0 of them high risk.',
      action: { label: 'Read them', to: `/fixes?view=holds&project=${P}` },
    })
    expect(heldShipsGate(counts(4, 2), P)!.text).toBe('4 fixes shipped past a hold, not read yet, 2 of them high risk.')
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
  it('orders the authenticator app, the held fixes, then the decisions', () => {
    const decisions = { id: 'delegated_decisions', impact: 0, text: '2 decisions…', action: { label: 'Read and answer', to: 'https://github.com/x', external: true } }
    const rows = ownerGateRows(
      [{ id: 'gate_authenticator', state: 'none', text: 'Add your authenticator app.', action: { label: 'Add it', to: '/settings?tab=security' } }],
      heldShipsGate(counts(2, 1), P),
      decisions,
    )
    expect(rows.map((r) => r.id)).toEqual(['gate_authenticator', 'gate_held_ships', 'delegated_decisions'])
  })

  it('a waiting authenticator app says when it counts, in local time; with no time yet, the server words', () => {
    const [waiting] = ownerGateRows([{ id: 'gate_authenticator', state: 'waiting', countsFrom: '2026-12-12T05:00:00Z', text: 'server', action: { label: 'Open Security', to: '/settings?tab=security' } }], null, null)
    expect(waiting.text).toMatch(/^Your new authenticator app counts from .+\. Confirm it from the email to use it now\.$/)
    const [silent] = ownerGateRows([{ id: 'gate_authenticator', state: 'waiting', countsFrom: null, text: 'server words', action: { label: 'Open Security', to: '/settings?tab=security' } }], null, null)
    expect(silent.text).toBe('server words')
  })
})
