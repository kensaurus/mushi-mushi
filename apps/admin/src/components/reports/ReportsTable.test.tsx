/**
 * @vitest-environment jsdom
 */

/**
 * The Bugs list as a table and, on a phone, as stacked rows: what each shows, its targets, its pager and
 * its menu. One row's own behaviour: ReportRowView.test.tsx.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../lib/supabase', () => ({ apiFetch: vi.fn() }))
vi.mock('../ProjectSwitcher', () => ({ useActiveProjectId: () => '11111111-1111-4111-8111-111111111111' }))

import { ReportsTable, ReportsTableSkeleton } from './ReportsTable'
import { buildListBlocks } from './reportDisplayRows'
import type { ReportRow } from './types'

const row = (id: string, over: Partial<ReportRow> = {}) =>
  ({
    id,
    project_id: '11111111-1111-4111-8111-111111111111',
    description: `Bug ${id}`,
    category: 'bug',
    severity: 'medium',
    summary: `Summary ${id}`,
    status: 'new',
    created_at: '2026-11-18T10:00:00Z',
    user_category: 'bug',
    confidence: 0.9,
    component: null,
    ...over,
  }) as ReportRow

// jsdom has no ResizeObserver; ResponsiveTable measures its scroll shadow with one.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const table = (reports: ReportRow[], over: Partial<Parameters<typeof ReportsTable>[0]> = {}, groupCollapse = false, expanded: string[] = []) => {
  const noop = vi.fn()
  return createElement(ReportsTable, {
    blocks: buildListBlocks(reports, { byApp: false, groupCollapse, expandedGroups: new Set(expanded) }),
    total: 2138, page: 0, totalPages: 43, sort: 'severity', dir: 'desc',
    selected: new Set<string>(), cursor: 0, currentId: null, allSelected: false, someSelected: false, mixedStates: false, showBroke: true,
    onToggleGroup: noop, onToggleSelectAll: noop, onToggleSelect: noop, onSetSort: noop, onSetCursor: noop, onSetPage: noop,
    onOpen: noop, onCopyLink: noop, onDismiss: noop, ...over,
  })
}
const render = (...args: Parameters<typeof table>) => act(async () => root.render(createElement(MemoryRouter, null, table(...args))))
const $ = (sel: string) => container.querySelector<HTMLElement>(sel)

describe('Bugs list on a phone', () => {
  it('stacks each bug: its severity at the edge, the title, then where it is and its age; hidden from sm up', async () => {
    await render([row('a', { eb_primary: 'wait', experience: { source: 'stage2' } }), row('b', { status: 'dismissed', severity: 'low' })], { mixedStates: true })
    const list = $('[data-testid="reports-card-list"]')!
    expect(list.className).toContain('sm:hidden')
    const a = list.querySelector('[data-testid="report-card-a"]')!
    expect(a.querySelector('a')!.textContent).toBe('Summary a')
    expect(a.querySelector('[data-testid="severity-block"]')!.textContent).toBe('Medium')
    expect(a.querySelector('[data-testid="bug-state-word"]')!.textContent).toBe('New')
    // A dismissed row says so in words, not a bare ⊘.
    expect(list.querySelector('[data-testid="report-card-b"]')!.textContent).toContain('Dismissed')
    expect($('table')!.closest('.hidden.sm\\:block')).toBeTruthy()
  })

  // Console UX pass 2026-11-22: the checkbox and the one action were 14–20px on a phone.
  it('gives the checkbox and the menu 44px tap targets', async () => {
    await render([row('a')])
    const a = $('[data-testid="report-card-a"]')!
    // The whole coloured cell is the box's (bug-look.css: label::after covers it).
    expect(a.querySelector('label')!.closest('[data-testid="severity-block"]')!.className).toContain('w-11')
    expect(a.querySelector('[data-testid="report-row-more"]')!.parentElement!.className).toContain('size-11')
    expect(a.querySelector('[data-testid="report-row-more"]')!.className).toContain('pointer-coarse:h-11')
  })
})

describe('Bugs list as a table', () => {
  it('names its columns, the same in every tab; Progress sorts where bugs in several states are mixed', async () => {
    const head = () => [...container.querySelectorAll('thead th')].map((th) => th.textContent?.replace(/[↑↓]/, ''))
    await render([row('a')])
    const sorts = () => [...container.querySelectorAll('th button')].map((b) => b.textContent?.replace(/[↑↓]/, ''))
    expect(head()).toEqual(['Severity', 'Bug', 'How it broke', 'Progress', 'Age', 'More'])
    expect(container.querySelectorAll('colgroup col')).toHaveLength(6)
    expect(sorts()).toEqual(['Severity', 'Age'])
    await render([row('a')], { mixedStates: true })
    expect(head()).toEqual(['Severity', 'Bug', 'How it broke', 'Progress', 'Age', 'More'])
    expect(sorts()).toEqual(['Severity', 'Progress', 'Age'])
    expect(container.querySelector('tbody')!.textContent).toContain('New')
  })

  // An app without breakdowns: the title takes the column's room, in the header, the widths and every row.
  it('leaves "How it broke" out where the list has none to show, also while it loads', async () => {
    const head = () => [...container.querySelectorAll('thead th')].map((th) => th.textContent?.replace(/[↑↓]/, ''))
    await render([row('a')], { showBroke: false })
    expect(head()).toEqual(['Severity', 'Bug', 'Progress', 'Age', 'More'])
    expect(container.querySelectorAll('colgroup col')).toHaveLength(5)
    expect(container.querySelectorAll('tbody tr:first-child td')).toHaveLength(5)
    await act(async () => root.render(createElement(ReportsTableSkeleton, { mixedStates: false, showBroke: false, sort: 'severity', dir: 'desc' })))
    expect(head()).toEqual(['Severity', 'Bug', 'Progress', 'Age', 'More'])
    expect(container.querySelectorAll('tbody tr:first-child td')).toHaveLength(5)
  })

  // ADR 0133, 0134: a model's own number is never shown, in a row or a column.
  it("never shows the model's confidence", async () => {
    await render([row('hi', { confidence: 0.97 }), row('low', { confidence: 0.3 })])
    expect(container.innerHTML).not.toMatch(/97|30%|Conf|aria-valuenow/)
  })

  it('says the range and the order once, and keeps the pager on one line', async () => {
    await render([row('a')])
    const foot = $('[data-testid="reports-foot"]')!
    expect(foot.textContent).toContain('1 to 50 of 2,138, worst first')
    const pager = $('[data-testid="reports-pager"]')!
    expect(pager.className).toContain('whitespace-nowrap')
    expect([...pager.querySelectorAll('button')].map((b) => [b.textContent, b.disabled])).toEqual([['Back', true], ['Next', false]])
    await render([row('a')], { total: 1, totalPages: 1 })
    expect($('[data-testid="reports-pager"]')).toBeNull()
  })

  it('folds reports of one bug behind a row, says how many, and opens them from its menu', async () => {
    const twins = [row('a', { report_group_id: 'g1' }), row('b', { report_group_id: 'g1' })]
    const onToggleGroup = vi.fn()
    await render(twins, { onToggleGroup }, true)
    expect(container.querySelectorAll('tbody tr')).toHaveLength(1)
    expect($('[data-testid="reports-foot"]')!.textContent).toContain('1 repeat folded')
    await act(async () => container.querySelector<HTMLButtonElement>('tbody [data-testid="report-row-more"]')!.click())
    const show = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((i) => i.textContent === 'Show 1 similar')!
    await act(async () => show.click())
    expect(onToggleGroup).toHaveBeenCalledWith('g1')
    await render(twins, {}, true, ['g1'])
    expect(container.querySelectorAll('tbody tr')[1]!.textContent).toContain('same bug')
  })

  it('marks the bug in the side panel, or the keyboard where there is none', async () => {
    const rows = () => [...container.querySelectorAll('tbody tr')]
    await render([row('a'), row('b')], { currentId: 'b', onSelect: vi.fn() })
    expect(rows().map((tr) => tr.getAttribute('aria-current'))).toEqual([null, 'true'])
    expect(rows()[0]!.hasAttribute('data-cursor')).toBe(false)
    await render([row('a'), row('b')], { cursor: 1 })
    expect(rows().map((tr) => tr.hasAttribute('data-cursor'))).toEqual([false, true])
  })

  it("lets the keyboard and touch reach the row's More menu", async () => {
    await render([row('a')])
    expect($('tbody tr .row-kebab-reveal [data-testid="report-row-more"]')).toBeTruthy()
  })
})

// Console polish 2026-11-22: copy link, new tab and dismiss were three ~20 px icons on a
// touch tablet. They sit behind one "More" menu with 44 px targets on coarse pointers.
describe('Bugs list row More menu', () => {
  const raf = () => act(async () => { await new Promise((r) => setTimeout(r, 40)) })

  it('replaces the three icons with one 44 px More trigger', async () => {
    await render([row('a')])
    const tr = container.querySelector('tbody tr')!
    expect(tr.querySelector('[aria-label="Dismiss"]')).toBeNull()
    expect(tr.querySelector('[aria-label="Copy link"]')).toBeNull()
    const more = tr.querySelector<HTMLButtonElement>('[data-testid="report-row-more"]')!
    expect(more.getAttribute('aria-haspopup')).toBe('menu')
    expect(more.getAttribute('aria-expanded')).toBe('false')
    expect(more.getAttribute('aria-label')).toMatch(/copy link, open in new tab, dismiss/)
    expect(more.className).toContain('pointer-coarse:h-11')
    expect(more.className).toContain('pointer-coarse:w-11')
  })

  it('opens a menu of 44 px items that copy, open in a new tab and dismiss, without opening the row', async () => {
    const onOpen = vi.fn()
    const onCopyLink = vi.fn()
    const onDismiss = vi.fn()
    await render([row('a')], { onOpen, onCopyLink, onDismiss })
    const more = container.querySelector<HTMLButtonElement>('tbody tr [data-testid="report-row-more"]')!
    await act(async () => more.click())
    await raf()
    expect(more.getAttribute('aria-expanded')).toBe('true')
    const menu = document.querySelector<HTMLElement>('[data-testid="report-row-more-menu"]')!
    expect(menu.getAttribute('role')).toBe('menu')
    const items = Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]'))
    expect(items.map((i) => i.textContent)).toEqual(['Copy link', 'Open in new tab', 'Dismiss'])
    for (const i of items) expect(i.className).toContain('pointer-coarse:min-h-11')
    expect(items[1].getAttribute('href')).toContain('/reports/a')
    expect(items[1].getAttribute('target')).toBe('_blank')
    // Keyboard: focus starts on the first item; arrows move; Escape closes.
    expect(document.activeElement).toBe(items[0])
    await act(async () => { items[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })) })
    expect(document.activeElement).toBe(items[1])
    await act(async () => { items[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })) })
    expect(document.activeElement).toBe(items[0])
    await act(async () => items[0].click())
    expect(onCopyLink).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[data-testid="report-row-more-menu"]')).toBeNull()

    await act(async () => more.click())
    await raf()
    const dismiss = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="report-row-more-menu"] [role="menuitem"]')).find((i) => i.textContent === 'Dismiss')!
    await act(async () => dismiss.click())
    expect(onDismiss).toHaveBeenCalledTimes(1)
    // Neither the trigger nor a menu item opens the report underneath.
    expect(onOpen).not.toHaveBeenCalled()

    await act(async () => more.click())
    await raf()
    const first = document.querySelector<HTMLElement>('[data-testid="report-row-more-menu"] [role="menuitem"]')!
    await act(async () => { first.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(document.querySelector('[data-testid="report-row-more-menu"]')).toBeNull()
  })
})
