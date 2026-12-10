/**
 * @vitest-environment jsdom
 */

/**
 * The Bugs list row's breakdown (P1-B.2, owner review 2026-12-09): a first read (Stage 1's quick
 * sort, not checked by the diagnosis or a person) shows as provisional, with a hollow mark, muted
 * words, a dotted underline and "First read, not checked yet" for a screen reader, the same mark
 * as the bug page. A checked breakdown keeps the solid mark.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ReportTagChips } from './ReportRowSummaryMeta'
import type { ReportRow } from './types'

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

const row = (over: Partial<ReportRow>) =>
  ({ id: 'r1', project_id: 'p', description: 'd', category: 'bug', severity: 'low', summary: 's', status: 'new', created_at: '2026-12-09T00:00:00Z', user_category: 'bug', confidence: null, component: null, ...over }) as ReportRow

function render(r: ReportRow) {
  act(() => root.render(createElement(MemoryRouter, null, createElement(ReportTagChips, { row: r }))))
  return container.querySelector('[data-testid="report-row-breakdown"]') as HTMLAnchorElement | null
}

describe('the breakdown chip on a Bugs row', () => {
  it('marks a first read as provisional: hollow mark, muted, dotted, and named for a screen reader', () => {
    const chip = render(row({ eb_primary: 'mis', experience: { source: 'stage1' } }))!
    expect(chip.getAttribute('data-first-read')).toBe('true')
    expect(chip.getAttribute('aria-label')).toBe("Numbers don't agree: First read, not checked yet")
    expect(chip.querySelector('[aria-hidden]')!.textContent).toBe('◇')
    expect(chip.className).toContain('text-fg-muted')
    expect(chip.innerHTML).toContain('decoration-dotted')
    expect(chip.getAttribute('href')).toBe('/reports?breakdown=mis')
  })

  it('keeps the solid mark for the diagnosis, a person, a rule or the reporter', () => {
    for (const source of ['stage2', 'person', 'check_rule', 'signal_rule', 'reporter']) {
      const chip = render(row({ eb_primary: 'mis', experience: { source } }))!
      expect(chip.hasAttribute('data-first-read')).toBe(false)
      expect(chip.hasAttribute('aria-label')).toBe(false)
      expect(chip.querySelector('[aria-hidden]')!.textContent).toBe('◆')
      expect(chip.innerHTML).not.toContain('decoration-dotted')
    }
  })

  it('shows no chip for no experience impact, first read or not', () => {
    expect(render(row({ eb_primary: 'none', experience: { source: 'stage1' } }))).toBeNull()
  })
})
