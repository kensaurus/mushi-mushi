/**
 * FILE: apps/admin/src/lib/heldFixes.test.ts
 * PURPOSE: The words a held fix's row uses for where it stands with a person (R4-2): a verified
 *          person, or a console decision nobody verified, which is shown and not counted; an AI
 *          agent's own account is named as the agent's, never a person's.
 */
import { describe, expect, it } from 'vitest'
import { heldPersonWords, riskLine } from './heldFixes'
import { heldPickable } from './heldFixes'

describe('heldPersonWords', () => {
  it('names a verified person', () => {
    expect(heldPersonWords({ person: 'cleared', pending: false })).toBe('A person said fine (verified)')
    expect(heldPersonWords({ person: 'needs_fix', pending: false })).toBe('A person said it needs a fix (verified)')
  })
  it('shows an unverified "needs a fix" without counting it: it still waits for a verified person', () => {
    expect(heldPersonWords({ person: null, pending: false, unverified: { outcome: 'needs_fix', decidedAt: null, note: 'x' } })).toContain('(not verified)')
    expect(heldPersonWords({ person: null, pending: false, unverified: null })).toBe('Nobody read it yet')
    expect(heldPersonWords({ person: null, pending: true })).toBe('Waiting in a batch: a person decides before it merges')
  })
  it("names an agent's own account as the agent's: it still waits for a person", () => {
    const agent = { outcome: 'needs_fix' as const, decidedAt: null, note: 'x', evidence: 'agent_account' as const }
    expect(heldPersonWords({ person: null, pending: false, unverified: agent })).toBe('An agent account (Claude) said it needs a fix, so it still waits for a person')
    expect(heldPersonWords({ person: null, pending: false, unverified: { ...agent, evidence: 'console_unverified' } })).toContain('(not verified)')
  })
})

describe('riskLine for a fix with no stored file list (r8 #2a)', () => {
  it('says the risk is unknown and to read the diff, never "High risk" with no areas', () => {
    expect(riskLine({ high: true, riskUnknown: true, areas: [], highFiles: [] })).toBe('Risk unknown: no file list was stored for this fix. Read the diff.')
    expect(riskLine({ high: false, areas: [], highFiles: [] })).toBeNull()
  })
})

// Review r4 P0-1 (2026-12-15): one check for many is for low-risk fixes only.
describe('heldPickable', () => {
  it('only an undecided low-risk fix can be picked for "I read them: fine"', () => {
    expect(heldPickable({ person: null, high: false })).toBe(true)
    expect(heldPickable({ person: null, high: true })).toBe(false)
    expect(heldPickable({ person: 'cleared', high: false })).toBe(false)
    expect(heldPickable({ person: 'acknowledged', high: true })).toBe(false)
  })
})
