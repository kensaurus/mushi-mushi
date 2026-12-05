/**
 * FILE: apps/admin/src/lib/skillDisplay.test.ts
 * PURPOSE: Skill pages show a readable skill name and a bug title, and still
 *          keep the hyphenated id and the short bug id.
 */

import { describe, expect, it } from 'vitest'
import { bugRunLabel, skillDisplayName, skillSlugIsSecondary } from './skillDisplay'

describe('skillDisplayName', () => {
  it('reads a hyphenated slug as words when the title is that slug', () => {
    const name = skillDisplayName({ slug: 'workflow-fix-and-ship', title: 'workflow-fix-and-ship' })
    expect(name).toBe('Workflow fix and ship')
    // Design review: the slug read as words is not repeated in mono underneath.
    expect(skillSlugIsSecondary('workflow-fix-and-ship', name)).toBe(false)
  })

  it('keeps a real title and a curated label', () => {
    expect(skillDisplayName({ slug: 'audit-ux', title: 'Audit UX' })).toBe('Audit UX')
    expect(skillSlugIsSecondary('audit-ux', 'Audit UX')).toBe(false)
    expect(skillDisplayName({ slug: 'audit-accessibility', label: 'Accessibility (WCAG 2.2 AA)' })).toBe('Accessibility (WCAG 2.2 AA)')
    // A name that is not the slug in words keeps the slug beside it.
    expect(skillSlugIsSecondary('audit-accessibility', 'Accessibility (WCAG 2.2 AA)')).toBe(true)
  })
})

describe('bugRunLabel', () => {
  const id = '11111111-2222-3333-4444-555555555555'

  it('shows the bug title and keeps the short id', () => {
    expect(bugRunLabel(id, 'Checkout button does nothing — the handler is missing')).toEqual({
      label: 'Checkout button does nothing',
      shortId: '11111111',
    })
  })

  it('falls back to the short id when the bug has no title', () => {
    expect(bugRunLabel(id, null)).toEqual({ label: 'Bug 11111111', shortId: '' })
  })
})
