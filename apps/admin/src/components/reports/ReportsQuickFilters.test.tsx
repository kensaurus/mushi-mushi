/**
 * @vitest-environment jsdom
 *
 * The two lines over the Bugs list (ADR 0147): where the bugs stand and how bad they are, each number a
 * filter; then one filter row, with everything that is on shown as a chip a person can take off.
 */

import { act, createElement, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const asked = vi.hoisted(() => ({ paths: [] as Array<string | null> }))
vi.mock('../../lib/usePageData', () => ({
  usePageData: (path: string | null) => {
    asked.paths.push(path)
    return { data: path ? { total: 9, openCount: 7, byStatus: { verified: 1 } } : null, loading: false, error: null, reload: () => {} }
  },
}))

import { ReportsQuickFilters } from './ReportsQuickFilters'
import { ReportsFilterBar, type BugFilters } from './ReportsFilterBar'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  asked.paths = []
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const FACETS = { total: 469, openCount: 63, byStatus: { new: 1, classified: 62, fixing: 12, fixed: 299 }, bySeverity: { high: 200 }, bySeverityOpen: { high: 28, medium: 29, low: 6 }, bySourceKind: { user: 53, sentry: 4 } }

describe('the state tabs and severity numbers', () => {
  const show = (over: Partial<ComponentProps<typeof ReportsQuickFilters>> = {}) => {
    const onSetFilter = vi.fn()
    act(() => root.render(createElement(ReportsQuickFilters, { status: 'open', severity: '', facets: FACETS, onSetFilter, ...over })))
    return onSetFilter
  }
  const tabs = () => [...host.querySelectorAll<HTMLElement>('[role="tab"]')]
  const tab = (label: string) => tabs().find((t) => t.textContent!.startsWith(label))!
  const numbers = () => [...host.querySelectorAll<HTMLElement>('[data-testid="reports-severity-counts"] button')]

  it('says in sight what the Live tab holds while it is open, for its rows also say Closed and Merged', () => {
    const means = () => host.querySelector('[data-testid="reports-tab-means"]')?.textContent ?? null
    show()
    expect(means()).toBeNull()
    show({ status: 'fixed', part: 'views' })
    expect(means()).toBe('Closed as fixed, not confirmed. Some are not live.')
    expect(tab('Live').title).toBe(means())
    show({ status: 'fixed', part: 'counts' })
    expect(means()).toBeNull()
  })

  // BL-458: the other tabs together were fewer than All, and nothing said why.
  it('says on All what it counts that Open does not, only when there is such a row and no source is picked', () => {
    const means = () => host.querySelector('[data-testid="reports-tab-means"]')?.textContent ?? null
    const withUpdates = { ...FACETS, bySourceKind: { ...FACETS.bySourceKind, update: 27 } }
    show({ status: '' })
    expect(means()).toBeNull()
    show({ status: '', facets: withUpdates })
    expect(means()).toBe('All also counts library updates. Open does not.')
    show({ status: '', facets: withUpdates, source: 'user' })
    expect(means()).toBeNull()
  })

  // The list said "Couldn't load your bugs" under four coloured parts that still read "…" (2026-12-28).
  it('says that the numbers are not known when the list could not be read, and reads it again', () => {
    const onRetry = vi.fn()
    show({ facets: undefined, onRetry })
    expect(host.textContent).not.toMatch(/…|\d/)
    expect(numbers()).toHaveLength(0)
    const unknown = host.querySelector('[data-testid="reports-counts-unknown"]')!
    expect(unknown.textContent).toContain('How many bugs: not known')
    act(() => unknown.querySelector('button')!.click())
    expect(onRetry).toHaveBeenCalledTimes(1)
    // The tabs still open each list.
    expect(tabs().map((t) => t.textContent)).toEqual(['Open', 'Came back', 'Fixing', 'All'])
    // While it loads, and once it is read, nothing says so.
    show({ facets: undefined })
    expect(host.querySelector('[data-testid="reports-counts-unknown"]')).toBeNull()
    expect(tab('Open').textContent).toBe('Open…')
    show({ onRetry })
    expect(numbers().length).toBeGreaterThan(0)
  })

  it('counts the rows each tab lists, and hides a state with none (ADR 0139: Live, never Fixed)', () => {
    show()
    // Home counts Live and Confirmed over 30 days, so the tabs say theirs are all time (2027-01-01).
    expect(tabs().map((t) => t.textContent)).toEqual(['Open63', 'Fixing12', 'Live, all time299', 'All469'])
    show({ days: '7' })
    expect(tab('Live').textContent).toBe('Live299')
    show()
    expect(tab('Open').getAttribute('aria-selected')).toBe('true')
    expect(tab('Open').title).toContain('1 new and 62 sorted')
    expect(asked.paths.every((p) => p === null)).toBe(true)
  })

  it('a tab and a number each set one filter; a second press on a number takes it off', () => {
    const set = show()
    act(() => tab('Fixing').click())
    expect(set).toHaveBeenLastCalledWith('status', 'fixing')
    act(() => tab('All').click())
    expect(set).toHaveBeenLastCalledWith('status', '')
    expect(numbers().map((b) => b.textContent)).toEqual(['28high', '29medium', '6low'])
    act(() => numbers()[0]!.click())
    expect(set).toHaveBeenLastCalledWith('severity', 'high')
    const again = show({ severity: 'high' })
    expect(numbers()[0]!.getAttribute('aria-pressed')).toBe('true')
    act(() => numbers()[0]!.click())
    expect(again).toHaveBeenLastCalledWith('severity', '')
  })

  it('shows the four usual tabs while the counts load, so they do not jump when these come', () => {
    show({ facets: undefined })
    expect(tabs().map((t) => t.textContent)).toEqual(['Open…', 'Came back…', 'Fixing…', 'All…'])
    expect(host.textContent).not.toContain('Any status:')
    show({ facets: undefined, status: 'dismissed' })
    expect(tab('Dismissed').getAttribute('aria-selected')).toBe('true')
  })

  it('says when the numbers count closed bugs too, and keeps Open chosen on a part of it', () => {
    show()
    expect(host.textContent).not.toContain('Any status:')
    show({ status: 'fixing' })
    expect(host.textContent).toContain('Any status:')
    show({ status: 'classified' })
    expect(tab('Open').getAttribute('aria-selected')).toBe('true')
  })

  it('a bug that came back is counted beside Open, never only under More', () => {
    const set = show({ facets: { ...FACETS, byStatus: { ...FACETS.byStatus, reopened: 2 } } })
    expect(tabs().slice(0, 2).map((t) => t.textContent)).toEqual(['Open63', 'Came back2'])
    act(() => tab('Came back').click())
    expect(set).toHaveBeenLastCalledWith('status', 'reopened')
  })

  it('says as a note that live updates are paused, and nothing while they run', () => {
    show()
    expect(host.textContent).not.toContain('Updates paused')
    show({ paused: { at: '2026-12-25T03:04:00' } })
    expect(host.textContent).toContain('Updates paused, last 03:04')
    expect(host.querySelector('[data-testid="reports-not-live"]')!.className).not.toContain('danger')
  })

  it('asks for the app totals only when the API sent no counts with the list', () => {
    show({ facets: undefined })
    expect(asked.paths).not.toContain('/v1/admin/stats')
    show({ facets: null })
    expect(asked.paths).toContain('/v1/admin/stats')
    expect(tab('Confirmed').textContent).toBe('Confirmed, all time1')
  })
})

describe('the filter row', () => {
  const OFF: BugFilters = { status: 'open', severity: '', breakdown: '', source: '', category: '', platform: '', sdkPackage: '', origin: '', verdict: '', days: '' }
  const recent = vi.fn(() => null)
  const show = (filters: Partial<BugFilters> = {}, over: Partial<ComponentProps<typeof ReportsFilterBar>> = {}) => {
    const onSetFilter = vi.fn()
    act(() =>
      root.render(
        createElement(ReportsFilterBar, {
          searchInput: '', onSearchInputChange: vi.fn(), searchInputRef: { current: null }, filters: { ...OFF, ...filters }, facets: FACETS, showBroke: true,
          contextChips: [], onSetFilter, onClearAll: vi.fn(), savedViews: 'Saved views', recent: createElement(recent), ...over,
        }),
      ),
    )
    return onSetFilter
  }
  const select = (name: string) => host.querySelector<HTMLSelectElement>(`[data-testid="reports-filter-${name}"]`)
  const pick = (el: HTMLSelectElement, value: string) => act(() => {
    el.value = value
    el.dispatchEvent(new Event('change', { bubbles: true }))
  })
  const more = () => host.querySelector<HTMLButtonElement>('[data-testid="reports-more-filters-toggle"]')!
  const chips = () => [...host.querySelectorAll('[aria-label="Active report filters"] button[aria-label]')].map((b) => b.getAttribute('aria-label'))

  it('offers "How it broke" only where there is one to pick, or while a link has it set', () => {
    show({}, { showBroke: false })
    expect(select('breakdown')).toBeNull()
    const onSetFilter = show({ breakdown: 'wait' }, { showBroke: false })
    expect(select('breakdown')!.value).toBe('wait')
    pick(select('breakdown')!, '')
    expect(onSetFilter).toHaveBeenCalledWith('breakdown', '')
  })

  it('is one row: search, how it broke, from and More; the severities stand beside the views, and the rest is read only once More opens', () => {
    recent.mockClear()
    show()
    const row = host.querySelector('[data-testid="reports-filter-row"]')!
    expect([...row.querySelectorAll('input, select, button')].map((e) => e.getAttribute('aria-label') ?? e.textContent)).toEqual([
      'Search reports by summary or description', 'Filter by how it broke', 'Filter by where the bug came from', 'More',
    ])
    expect(host.querySelector('[data-testid="reports-more-filters"]')).toBeNull()
    expect(recent).not.toHaveBeenCalled()
    act(() => more().click())
    for (const name of ['part', 'category', 'platform', 'sdkPackage', 'origin', 'verdict']) expect(select(name), name).not.toBeNull()
    expect(recent).toHaveBeenCalled()
    expect(host.textContent).toContain('Saved views')
  })

  it('sets how it broke by kind or by its plain words, and shows a deep link in words', () => {
    const set = show()
    const broke = select('breakdown')!
    expect([...broke.querySelectorAll('optgroup')].map((g) => g.label)).toEqual(['Time', 'Reality', 'Failure', 'Words', 'Body and habit', 'Others'])
    expect(broke.textContent).toContain('Kept waiting')
    pick(broke, 'R')
    expect(set).toHaveBeenLastCalledWith('breakdown', 'R')
    const off = show({ breakdown: 'ack' })
    expect(select('breakdown')!.selectedOptions[0]!.textContent).toBe('Nothing happened')
    act(() => host.querySelector<HTMLButtonElement>('[aria-label="Remove How it broke filter"]')!.click())
    expect(off).toHaveBeenLastCalledWith('breakdown', '')
  })

  // The "From" bar's numbers live in the filter that uses them.
  it('counts each source in the From list, until one is picked', () => {
    show()
    expect([...select('source')!.options].slice(0, 3).map((o) => o.textContent)).toEqual(['From', 'User report (53)', 'Sentry (4)'])
    show({ source: 'sentry' })
    expect(select('source')!.selectedOptions[0]!.textContent).toBe('Sentry')
  })

  it('reaches New and Sorted as parts of Open, and back', () => {
    const set = show()
    act(() => more().click())
    expect([...select('part')!.options].map((o) => o.textContent)).toEqual(['Part of Open', 'New (1)', 'Sorted (62)'])
    pick(select('part')!, 'classified')
    expect(set).toHaveBeenLastCalledWith('status', 'classified')
    const back = show({ status: 'classified' })
    expect(chips()).toEqual(['Remove Status filter'])
    pick(select('part')!, '')
    expect(back).toHaveBeenLastCalledWith('status', 'open')
  })

  // Live walk 2026-12-04: eleven "already fixed" answers took eleven page visits to close.
  it('a filter set under a closed More is never hidden: More counts it and a chip takes it off', () => {
    const set = show({ verdict: 'already_fixed', days: '14', status: 'unresolved' }, { contextChips: [{ key: 'area', label: 'Area', value: 'Checkout' }] })
    expect(more().textContent).toBe('More (1)')
    expect(host.textContent).toContain('says already fixed')
    expect(host.textContent).toContain('last 14 days')
    expect(chips()).toEqual(['Remove Status filter', 'Remove Agent filter', 'Remove Created filter', 'Remove Area filter'])
    act(() => host.querySelector<HTMLButtonElement>('[aria-label="Remove Agent filter"]')!.click())
    expect(set).toHaveBeenLastCalledWith('verdict', '')
  })

  it('a state with its own tab needs no chip', () => {
    show({ status: 'fixing' })
    expect(chips()).toEqual([])
  })
})
