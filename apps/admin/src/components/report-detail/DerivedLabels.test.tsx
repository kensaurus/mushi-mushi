/**
 * @vitest-environment jsdom
 */

/**
 * North Star R2 (the owner's spec 2026-12-14): the old Category and Severity, small, as labels
 * derived from the breakdown. When a checked breakdown disagrees, it wins: the old category is
 * struck through beside the derived one. Severity only breaks ties (ADR 0139).
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DerivedLabels } from './DerivedLabels'
import type { DerivedLabelsReport } from '../../lib/derivedLabels'
import { comprehensionProblems } from '../../lib/comprehension'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const render = (report: DerivedLabelsReport) => act(() => root.render(createElement(DerivedLabels, { report })))
const byTestId = (id: string) => container.querySelector(`[data-testid="${id}"]`)

describe('DerivedLabels', () => {
  it('strikes the old category when a checked breakdown disagrees, and shows the derived one', () => {
    render({ source: 'widget', experience: { source: 'stage2' }, eb_primary: 'reg', category: 'confusing', severity: 'medium' })
    const old = byTestId('derived-category-old')!
    expect(old.tagName).toBe('S')
    expect(old.textContent).toBe('Confusing UX')
    expect(byTestId('derived-category-new')!.textContent).toBe('Bug')
    expect(byTestId('derived-category')!.textContent).toBe('Category Confusing UX Bug · derived from the breakdown')
    expect(byTestId('derived-severity')!.textContent).toBe('Severity Medium · breaks ties only')
    expect(container.querySelectorAll('s')).toHaveLength(1)
    expect(comprehensionProblems(container)).toEqual([])
  })

  it('strikes nothing when they agree, or when the breakdown is only a first read', () => {
    render({ source: 'widget', experience: { source: 'stage2' }, eb_primary: 'reg', category: 'bug', severity: 'high' })
    expect(container.querySelector('s')).toBeNull()
    expect(byTestId('derived-category')!.textContent).toBe('Category Bug · derived from the breakdown')
    render({ source: 'widget', experience: { source: 'stage1' }, eb_primary: 'reg', category: 'confusing', severity: 'high' })
    expect(container.querySelector('s')).toBeNull()
    expect(byTestId('derived-category')!.textContent).toBe('Category Confusing UX · not derived yet: the breakdown is not checked')
  })

  it('is hidden without a breakdown', () => {
    render({ eb_primary: null, category: 'bug', severity: 'high' })
    expect(byTestId('derived-labels')).toBeNull()
  })
})
