/**
 * North Star R2 (the owner's spec 2026-12-14): Category and Severity are labels derived from the
 * breakdown. A checked breakdown wins a conflict; a first read or a check's prediction never does.
 * The mapping is docs/experience/breakdowns.md "Mapping to category". Severity is never struck.
 */

import { describe, expect, it } from 'vitest'
import { derivedCategory, severityNote } from './derivedLabels'

const CHECKED = { source: 'widget', experience: { source: 'stage2' } }

describe('derivedCategory', () => {
  it('a checked breakdown wins over a category that is not one of its usual ones', () => {
    expect(derivedCategory({ ...CHECKED, eb_primary: 'reg', category: 'confusing' })).toEqual({
      stored: 'Confusing UX',
      derived: 'Bug',
      conflict: true,
      unchecked: false,
    })
    // A code with two usual categories names both.
    expect(derivedCategory({ ...CHECKED, eb_primary: 'ack', category: 'visual' })).toMatchObject({ derived: 'Bug or Slow', conflict: true })
  })

  it('agrees when the stored category is one of the usual ones', () => {
    expect(derivedCategory({ ...CHECKED, eb_primary: 'mis', category: 'confusing' })).toMatchObject({ derived: 'Confusing UX', conflict: false })
    expect(derivedCategory({ ...CHECKED, eb_primary: 'exp', category: 'visual' })).toMatchObject({ derived: 'Visual or Confusing UX', conflict: false })
  })

  it('never conflicts with Other, which takes any breakdown, or with no category', () => {
    expect(derivedCategory({ ...CHECKED, eb_primary: 'reg', category: 'other' })!.conflict).toBe(false)
    expect(derivedCategory({ ...CHECKED, eb_primary: 'reg', category: null })).toMatchObject({ stored: null, conflict: false })
  })

  it('a first read or a prediction does not overrule a label', () => {
    expect(derivedCategory({ source: 'widget', experience: { source: 'stage1' }, eb_primary: 'reg', category: 'confusing' })).toMatchObject({ conflict: false, unchecked: true })
    expect(derivedCategory({ source: 'ux_scorecard', experience: { source: 'stage2' }, eb_primary: 'reg', category: 'confusing' })).toMatchObject({ conflict: false, unchecked: true })
  })

  it('is null without a breakdown a person can read', () => {
    expect(derivedCategory({ eb_primary: null, category: 'bug' })).toBeNull()
    expect(derivedCategory({ eb_primary: 'none', category: 'bug' })).toBeNull()
  })
})

describe('severityNote', () => {
  it('keeps severity as a tie-break only (ADR 0139)', () => {
    expect(severityNote({ severity: 'medium' })).toEqual({ label: 'Medium', note: 'breaks ties only' })
  })
})
