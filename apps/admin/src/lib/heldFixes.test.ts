/**
 * FILE: apps/admin/src/lib/heldFixes.test.ts
 * PURPOSE: The words a held fix's row uses for where it stands with a person (R4-2): a verified
 *          person, or a console decision nobody verified, which is shown and not counted.
 */
import { describe, expect, it } from 'vitest'
import { heldPersonWords } from './heldFixes'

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
})
