/**
 * Screens keeps the element each axe rule flagged. The signed-in check of 2026-12-11 found
 * label-content-name-mismatch on 60 of 67 pages for its test account, while the owner's session
 * showed none; with only rule ids stored, the element could not be found. The capture now sends
 * up to 5 selectors a rule, and the schema keeps them (a zod object drops unknown keys).
 */
import { describe, expect, it } from 'vitest'
import { UxScorecardFacts } from '../../supabase/functions/_shared/ux-scorecard-io.ts'

const facts = (axe: unknown) => ({
  key: '/dashboard',
  path: '/dashboard',
  label: 'Home',
  title: 'Home — App',
  headings: ['Home'],
  text: 'Home',
  controls: [],
  settleMs: 1200,
  axe,
  overflowX: false,
  consoleErrors: 0,
  cls: 0,
  viewport: { width: 1440, height: 900 },
})

describe('stored axe facts', () => {
  it('keep the flagged elements of each rule', () => {
    const axe = { critical: 0, serious: 1, rules: ['label-content-name-mismatch'], targets: [{ rule: 'label-content-name-mismatch', nodes: ['header button[aria-haspopup="listbox"]'] }] }
    const r = UxScorecardFacts.safeParse(facts(axe))
    expect(r.success).toBe(true)
    expect(r.success && r.data.axe?.targets).toEqual(axe.targets)
  })

  it('still read a capture from a worker that sends no targets', () => {
    const r = UxScorecardFacts.safeParse(facts({ critical: 0, serious: 0, rules: [] }))
    expect(r.success).toBe(true)
    expect(r.success && r.data.axe?.targets).toBeUndefined()
  })

  it('refuse more than 5 elements for one rule', () => {
    const nodes = ['a', 'b', 'c', 'd', 'e', 'f']
    const r = UxScorecardFacts.safeParse(facts({ critical: 0, serious: 1, rules: ['x'], targets: [{ rule: 'x', nodes }] }))
    expect(r.success).toBe(false)
  })
})
