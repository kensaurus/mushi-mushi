/**
 * FILE: apps/admin/src/components/reports/rowOffersFix.test.ts
 * PURPOSE: The Bugs list's Fix button follows the server's rule
 *          (`bug_state.fix_offered`, ADR 0075 §4); the console's copy of the
 *          rule (lib/fixOffer.ts) only answers for an API without bug_state.
 */
import { describe, expect, it } from 'vitest'
import { rowOffersFix } from './types'
import type { BugState } from '../../lib/bugState'

const state = (fix_offered: boolean): BugState => ({
  state: 'diagnosed',
  label: 'Diagnosed',
  line: '',
  action: { kind: fix_offered ? 'fix' : 'triage', label: '' },
  fix_offered,
})

describe('rowOffersFix', () => {
  it('the server answer wins over the console copy', () => {
    // A person's widget report the server says not to fix, and a guess it says to fix.
    expect(rowOffersFix({ status: 'classified', source: 'widget', confidence: 0.1, bug_state: state(false) })).toBe(false)
    expect(rowOffersFix({ status: 'classified', source: 'sentry', confidence: 0.3, bug_state: state(true) })).toBe(true)
  })

  it('falls back to the console rule without bug_state', () => {
    expect(rowOffersFix({ status: 'classified', source: 'widget', confidence: null })).toBe(true)
    expect(rowOffersFix({ status: 'classified', source: 'sentry', confidence: 0.5 })).toBe(false)
  })

  it('a new bug waits for triage; a fix under way keeps the control', () => {
    expect(rowOffersFix({ status: 'new', source: 'widget', confidence: 1, bug_state: state(true) })).toBe(false)
    // A bug that came back: the server's rule decides, as on its own page (walk, 2026-12-27).
    expect(rowOffersFix({ status: 'reopened', source: 'widget', confidence: 1, bug_state: state(true) })).toBe(true)
    expect(rowOffersFix({ status: 'reopened', source: 'widget', confidence: 1, bug_state: state(false) })).toBe(false)
    expect(rowOffersFix({ status: 'fixing', source: 'sentry', confidence: 0.1, bug_state: state(false) })).toBe(true)
  })
})
