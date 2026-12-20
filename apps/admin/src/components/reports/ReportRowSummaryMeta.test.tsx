/**
 * @vitest-environment jsdom
 */

/**
 * A bug's breakdown in its panel, and its plain words in the list's column (P1-B.2, owner review 2026-12-09): a first read (Stage 1's quick
 * sort, not checked by the diagnosis or a person) shows as provisional, with a hollow mark, muted
 * words, a dotted underline and "First read, not checked yet" for a screen reader, the same mark
 * as the bug page. A checked breakdown keeps the solid mark.
 *
 * Review r7 S4 (2026-12-11): until first reads agree often enough (the committed record,
 * firstReadAgreement.ts) a first read names only its family and links to the family; a finding
 * one of Mushi Mushi's own checks wrote reads "Would show as: …" with its own mark ◌.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const gate = vi.hoisted(() => ({ shown: false }))
vi.mock('../../lib/firstReadAgreement', () => ({
  get FIRST_READ_SPECIES_SHOWN() {
    return gate.shown
  },
}))
import { BreakdownLink, BreakdownWords } from './ReportRowSummaryMeta'
import type { ReportRow } from './types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  gate.shown = false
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
  act(() => root.render(createElement(MemoryRouter, null, createElement(BreakdownLink, { row: r }))))
  return container.querySelector('[data-testid="report-row-breakdown"]') as HTMLAnchorElement | null
}

describe('the breakdown in the bug panel', () => {
  it('marks a first read as provisional and, below the bar, names only its family and links to it', () => {
    const chip = render(row({ eb_primary: 'mis', experience: { source: 'stage1' } }))!
    expect(chip.getAttribute('data-first-read')).toBe('true')
    expect(chip.getAttribute('data-mark')).toBe('first_read')
    expect(chip.getAttribute('data-family-only')).toBe('true')
    expect(chip.getAttribute('aria-label')).toBe('Reality: First read, not checked yet')
    expect(chip.textContent).not.toContain("Numbers don't agree")
    expect(chip.querySelector('[aria-hidden]')!.textContent).toBe('◇')
    expect(chip.className).toContain('text-fg-muted')
    expect(chip.innerHTML).toContain('decoration-dotted')
    expect(chip.getAttribute('href')).toBe('/reports?breakdown=R')
  })

  it('names a first read in full once the record reaches the bar', () => {
    gate.shown = true
    const chip = render(row({ eb_primary: 'mis', experience: { source: 'stage1' } }))!
    expect(chip.getAttribute('aria-label')).toBe("Numbers don't agree: First read, not checked yet")
    expect(chip.hasAttribute('data-family-only')).toBe(false)
    expect(chip.getAttribute('href')).toBe('/reports?breakdown=mis')
  })

  it("marks a check's finding as a prediction, not an experience, and keeps its filter link", () => {
    const chip = render(row({ eb_primary: 'mis', source: 'ux_scorecard', experience: { source: 'stage2' } }))!
    expect(chip.getAttribute('data-mark')).toBe('predicted')
    expect(chip.querySelector('[aria-hidden]')!.textContent).toBe('◌')
    expect(chip.textContent).toContain("Would show as: Numbers don't agree")
    expect(chip.hasAttribute('data-first-read')).toBe(false)
    expect(chip.getAttribute('href')).toBe('/reports?breakdown=mis')
  })

  it("a check's finding that is also a first read: ◌, full words (the gate is for experiences), still dotted", () => {
    const chip = render(row({ eb_primary: 'mis', source: 'ux_scorecard', experience: { source: 'stage1' } }))!
    expect(chip.getAttribute('data-mark')).toBe('predicted')
    expect(chip.textContent).toContain("Would show as: Numbers don't agree")
    expect(chip.hasAttribute('data-family-only')).toBe(false)
    expect(chip.getAttribute('data-first-read')).toBe('true')
    expect(chip.innerHTML).toContain('decoration-dotted')
    expect(chip.getAttribute('href')).toBe('/reports?breakdown=mis')
  })

  it('a check named only in custom_metadata.source counts too; Sentry is a monitor, not a check', () => {
    expect(render(row({ eb_primary: 'mis', metadata_source: 'ux_scorecard', experience: { source: 'stage2' } }))!.getAttribute('data-mark')).toBe('predicted')
    expect(render(row({ eb_primary: 'mis', source: 'sentry', experience: { source: 'stage2' } }))!.getAttribute('data-mark')).toBe('checked')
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

// ADR 0147: the column is fifty rows of the same few words, so it says them plainly; a breakdown nobody
// checked keeps its doubt on hover and in words for a screen reader; the panel draws it.
describe('the "How it broke" column', () => {
  const words = (over: Partial<ReportRow>) => {
    act(() => root.render(createElement(BreakdownWords, { row: row(over) })))
    return container.querySelector<HTMLElement>('[data-testid="report-row-broke"]')
  }

  it("says the app's own words, without the prediction's lead", () => {
    const el = words({ eb_primary: 'mis', source: 'ux_scorecard', experience: { source: 'stage2' } })!
    expect(el.firstChild?.textContent).toBe("Numbers don't agree")
    expect(el.title).toContain('Predicted by a check; nobody has run into it')
    expect(el.querySelector('.sr-only')?.textContent).toContain('Predicted by a check')
  })

  it('a checked one has no doubt to show, a first read names only its family', () => {
    const checked = words({ eb_primary: 'wait', experience: { source: 'stage2' } })!
    expect(checked.textContent).toBe('Kept waiting')
    expect(checked.title).toBe('Kept waiting')
    expect(words({ eb_primary: 'mis', experience: { source: 'stage1' } })!.firstChild?.textContent).toBe('Reality')
    expect(words({ eb_primary: 'none' })).toBeNull()
  })

  // "Others" under "How it broke" looked like an answer and said nothing (lead, 2026-12-18).
  it('leaves the cell empty for a first read that is only Others, with the reason on hover', () => {
    const el = words({ eb_primary: 'other', experience: { source: 'stage1' } })!
    expect(el.firstChild?.textContent?.trim()).toBe('')
    expect(el.title).toContain('says too little')
    expect(words({ eb_primary: 'other', experience: { source: 'stage2' } })!.textContent).toBe('Something acted behind my back')
  })
})
