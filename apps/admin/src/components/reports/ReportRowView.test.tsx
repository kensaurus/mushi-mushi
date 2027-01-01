/**
 * @vitest-environment jsdom
 *
 * One bug on one line (ADR 0147): what stands in the row, what a click does with and without the side
 * panel, and the row's menu. The next step, the source and the evidence are the panel's: BugPanel.test.tsx.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('../../lib/supabase', () => ({ apiFetch }))
vi.mock('../ProjectSwitcher', () => ({ useActiveProjectId: () => '11111111-1111-4111-8111-111111111111' }))

import { ReportRowView } from './ReportRowView'
import type { ReportRow } from './types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ROW = {
  id: 'c0e99783-a48f-43bf-9fd9-84708dec1a3c',
  project_id: '11111111-1111-4111-8111-111111111111',
  description: 'Checkout button does nothing',
  category: 'bug',
  severity: 'high',
  summary: 'Pay button dead',
  status: 'new',
  created_at: '2026-10-02T10:00:00Z',
  user_category: 'bug',
  confidence: 0.9,
  component: null,
} as ReportRow

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.stubEnv('BASE_URL', '/mushi-mushi/admin/')
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  apiFetch.mockReset()
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllEnvs()
})

type RowProps = Parameters<typeof ReportRowView>[0]
let path = ''
const Where = () => {
  path = useLocation().pathname
  return null
}

async function render(over: Partial<RowProps> = {}) {
  const props: RowProps = {
    row: ROW, index: 0, isSelected: false, isCurrent: false, isCursor: false, showBroke: true,
    onToggleSelect: vi.fn(), onFocus: vi.fn(), onOpen: vi.fn(), onCopyLink: vi.fn(), onDismiss: vi.fn(), ...over,
  }
  await act(async () => {
    root.render(createElement(MemoryRouter, { initialEntries: ['/reports'] }, createElement(Where), createElement('table', null, createElement('tbody', null, createElement(ReportRowView, props)))))
  })
  return props
}
const cells = () => [...container.querySelectorAll('td')]
const title = () => container.querySelector<HTMLAnchorElement>('[data-testid="report-row-title"]')!
const click = (el: Element, init: MouseEventInit = {}) => act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1, ...init })) })

async function menu(): Promise<HTMLElement[]> {
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="report-row-more"]')!.click())
  return [...document.body.querySelectorAll<HTMLElement>('[data-testid="report-row-more-menu"] [role="menuitem"]')]
}

describe('what stands in a row', () => {
  it('is the severity once with the box to tick, the title, how it broke, where it is, the age and one menu', async () => {
    const props = await render({ row: { ...ROW, eb_primary: 'wait', experience: { source: 'stage2' } } })
    expect(cells()).toHaveLength(6)
    expect(container.querySelectorAll('[data-testid="severity-block"]')).toHaveLength(1)
    expect(cells()[0]!.textContent).toBe('High')
    await act(async () => cells()[0]!.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click())
    expect(props.onToggleSelect).toHaveBeenCalledTimes(1)
    // Nothing in front of the title: every title starts at the same place.
    expect(cells()[1]!.textContent).toBe('Pay button dead')
    expect(cells()[2]!.textContent).toBe('Kept waiting')
    expect(cells()[3]!.textContent).toBe('New')
    expect(cells()[3]!.querySelector('svg')!.getAttribute('data-place')).toBe('new')
    // No "Fix →" or "Triage →" per row.
    expect([...container.querySelectorAll('button')].map((b) => b.getAttribute('aria-haspopup'))).toEqual(['menu'])
  })

  it('a finding nobody checked stands under stripes, with a question mark (ADR 0143, 0169)', async () => {
    await render({ row: { ...ROW, known_by: 'inferred', evidence_level: 'suspected' } })
    const sev = container.querySelector<HTMLElement>('[data-testid="severity-block"]')!
    expect(sev.textContent).toBe('High?. Not sure yet: Mushi Mushi read this in the code, and nobody has checked it.')
    expect(sev.dataset.unsure).toBe('true')
    // The row has one stop for it, not two: the sentence is read with the row.
    expect(sev.querySelector('button')).toBeNull()
    await render()
    expect(container.querySelector<HTMLElement>('[data-testid="severity-block"]')!.dataset.unsure).toBeUndefined()
  })

  it('a viewer has no box to tick', async () => {
    await render({ onToggleSelect: undefined })
    expect(container.querySelector('input')).toBeNull()
  })

  it('a test or a setup task is not a bug: it says what it is in place of a severity', async () => {
    const tag = () => cells()[0]!.querySelector<HTMLElement>('[data-testid="report-source-tag"]')
    await render({ row: { ...ROW, metadata_source: 'admin_test_report' } })
    expect(tag()?.dataset.sourceKind).toBe('test')
    await render({ row: { ...ROW, source: 'sdk_health' } })
    expect(tag()?.textContent).toBe('☐Setup task')
    await render()
    expect(tag()).toBeNull()
  })

  it('has at most one mark after the title: a reply before a return before a repeat', async () => {
    const note = () => cells()[1]!.textContent!.replace('Pay button dead', '')
    await render({ row: { ...ROW, status: 'reopened', last_reporter_reply_at: '2026-10-03T10:00:00Z' }, isVariant: true })
    expect(note()).toBe('New reply')
    await render({ row: { ...ROW, status: 'reopened' }, isVariant: true })
    expect(note()).toBe('Came back')
    await render({ row: { ...ROW, bug_state: { state: 'diagnosed', label: 'Came back', line: '', action: { kind: 'none', label: '' }, fix_offered: false, reopened: { pr_number: 7, shipped_at: null, reopened_at: null, line: '' } } as unknown as ReportRow['bug_state'] } })
    expect(note()).toBe('Came back')
    await render({ isVariant: true })
    expect(note()).toBe('same bug')
  })

  it('says in bold where the next move is yours, and how well the cause is known where it is not', async () => {
    const at = () => cells()[3]!.querySelector<HTMLElement>('[data-testid="bug-state-word"]')!
    const state = (s: string) => ({ state: s, label: '', line: '', action: { kind: 'none', label: '' }, fix_offered: false }) as unknown as ReportRow['bug_state']
    await render({ row: { ...ROW, bug_state: state('needs_you') } })
    expect([at().textContent, at().dataset.mine]).toEqual(['Your call', 'true'])
    await render({ row: { ...ROW, bug_state: state('diagnosed') } })
    expect([at().textContent, at().dataset.mine]).toEqual(['No cause yet', undefined])
    await render({ row: { ...ROW, bug_state: state('diagnosed'), stage2_model: 'm' } as ReportRow })
    expect(at().textContent).toBe('Likely cause')
  })

  it('draws the age in four steps beside its number', async () => {
    const steps = () => cells()[4]!.querySelectorAll('.age-bar [data-on]').length
    await render({ row: { ...ROW, created_at: new Date(Date.now() - 3 * 86_400_000).toISOString() } })
    expect([steps(), cells()[4]!.textContent]).toEqual([2, '3 days3 d'])
    await render({ row: { ...ROW, created_at: 'soon' } })
    expect(steps()).toBe(0)
  })
})

describe('a click', () => {
  it('opens the report where there is no panel', async () => {
    const props = await render()
    await click(cells()[3]!)
    expect(props.onOpen).toHaveBeenCalledTimes(1)
    await click(title())
    expect(path).toBe(`/reports/${ROW.id}`)
  })

  it('shows the bug in the panel where there is one; the keyboard and a new tab still follow the link', async () => {
    const onSelect = vi.fn()
    const props = await render({ onSelect })
    await click(cells()[3]!)
    await click(title())
    expect(onSelect).toHaveBeenCalledTimes(2)
    expect(props.onOpen).not.toHaveBeenCalled()
    expect(path).toBe('/reports')
    // A screen reader's press arrives as a click with detail 0.
    await click(title(), { detail: 0 })
    expect(path).toBe(`/reports/${ROW.id}`)
    expect(onSelect).toHaveBeenCalledTimes(2)
  })

  // Firefox makes a click with detail 1 from Enter, so the row only got selected there (2026-12-23).
  it('Enter on the title opens the bug, and leaves no click behind', async () => {
    const onSelect = vi.fn()
    const props = await render({ onSelect })
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    await act(async () => { title().dispatchEvent(enter) })
    expect(props.onOpen).toHaveBeenCalledTimes(1)
    expect(enter.defaultPrevented).toBe(true)
    const newTab = new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true })
    await act(async () => { title().dispatchEvent(newTab) })
    expect(newTab.defaultPrevented).toBe(false)
    expect(props.onOpen).toHaveBeenCalledTimes(1)
  })

  it('a passing mouse moves nothing beside the panel', async () => {
    const over = () => act(async () => { container.querySelector('tr')!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    const narrow = await render()
    await over()
    expect(narrow.onFocus).toHaveBeenCalled()
    const wide = await render({ onSelect: vi.fn(), index: 1 })
    await over()
    expect(wide.onFocus).not.toHaveBeenCalled()
  })
})

describe('the row menu', () => {
  it('opens the report in a new tab under the deploy base path', async () => {
    await render()
    const link = (await menu()).find((i) => i.textContent === 'Open in new tab') as HTMLAnchorElement
    expect(link.getAttribute('href')).toContain(`/mushi-mushi/admin/reports/${ROW.id}`)
    expect(link.target).toBe('_blank')
  })

  it('Dismiss hands the dismiss to the page and sends nothing itself', async () => {
    const props = await render()
    const dismiss = (await menu()).find((i) => i.textContent === 'Dismiss')!
    await act(async () => dismiss.click())
    expect(props.onDismiss).toHaveBeenCalledTimes(1)
    expect(apiFetch).not.toHaveBeenCalled()
  })

  it('shows the reports folded behind the row, the quick view without a panel, and no Dismiss to a viewer', async () => {
    const onToggle = vi.fn()
    await render({ similar: { label: 'Show 2 similar', onToggle }, onPreview: vi.fn(), onDismiss: undefined })
    const items = await menu()
    expect(items.map((i) => i.textContent)).toEqual(['Quick view', 'Show 2 similar', 'Copy link', 'Open in new tab'])
    await act(async () => items[1]!.click())
    expect(onToggle).toHaveBeenCalledTimes(1)
  })
})
