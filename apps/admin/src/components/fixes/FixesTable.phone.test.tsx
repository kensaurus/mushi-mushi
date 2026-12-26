/**
 * @vitest-environment jsdom
 *
 * /fixes?view=attempts on a phone (2026-12-04): at 390 px the attempts table was 664 px wide in
 * a 348 px scroll box, and an opened row's detail spanned the table, so all of it scrolled
 * sideways. Below `sm` the attempts are a list of stacked rows with no table and no sideways
 * scroll box, and the opened detail sits inside its own row. The real-browser widths are measured
 * in FixesTable.phone.browser.test.tsx; this guards the structure in every `pnpm test`.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../lib/supabase', () => ({ apiFetch: vi.fn(() => new Promise(() => {})) }))

import { FixesTable } from './FixesTable'
import type { FixAttempt } from './types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver

const fix = (n: number): FixAttempt =>
  ({
    id: `f${n}`,
    report_id: `r${n}`,
    agent: 'cursor_cloud',
    status: 'completed',
    started_at: '2026-12-04T09:00:00Z',
    report_fix_state: 'pr_open',
    is_latest_attempt: true,
    retryable: false,
    report_title: `Bug ${n}`,
    pr_url: `https://github.com/o/r/pull/${1000 + n}`,
    pr_number: 1000 + n,
  }) as FixAttempt

let root: Root
let host: HTMLDivElement
const realMatchMedia = window.matchMedia

function setPhone(phone: boolean) {
  window.matchMedia = ((q: string) => ({
    matches: phone && /max-width:\s*639/.test(q),
    media: q,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
  })) as unknown as typeof window.matchMedia
}

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  window.matchMedia = realMatchMedia
})

function render(count: number, expandedId: string | null, onToggle = vi.fn(), make: (n: number) => FixAttempt = fix) {
  act(() => {
    root.render(
      createElement(
        MemoryRouter,
        null,
        createElement(FixesTable, {
          fixes: Array.from({ length: count }, (_, i) => make(i + 1)),
          expandedId,
          timelines: { f2: [] },
          traceUrlFor: () => null,
          inFlightReportIds: new Set<string>(),
          inventoryActions: {},
          onToggle,
          onRetry: vi.fn(),
        }),
      ),
    )
  })
  return onToggle
}

describe('FixesTable on a phone', () => {
  it('draws stacked rows: no table and no sideways scroll box', () => {
    setPhone(true)
    render(3, null)
    expect(host.querySelector('table')).toBeNull()
    expect(host.querySelector('.responsive-table-scroll')).toBeNull()
    const list = host.querySelector('ul[data-testid="fixes-card-list"]')
    expect(list?.getAttribute('aria-label')).toBe('Fix attempts')
    expect(list?.querySelectorAll(':scope > li')).toHaveLength(3)
    // The deep link (FixesPage scrolls to #fix-<id>) and the tour find the phone row.
    expect(host.querySelector('#fix-f2')?.tagName).toBe('LI')
    expect(host.querySelector('[data-tour-id="fix-card"]')?.tagName).toBe('LI')
  })

  it('puts the opened detail inside its own row, at the row width', () => {
    setPhone(true)
    render(3, 'f2')
    const panel = host.querySelector('[data-testid="fix-detail-panel"]')
    expect(panel).not.toBeNull()
    expect(panel!.closest('li')?.id).toBe('fix-f2')
    expect(panel!.closest('td, .responsive-table-scroll')).toBeNull()
  })

  it('opens a row from a tap anywhere on it, and keeps one action per row', () => {
    setPhone(true)
    const onToggle = render(2, null)
    const row = host.querySelector('#fix-f1') as HTMLElement
    act(() => (row.querySelector('[data-testid="fix-row-started-phone"]') as HTMLElement).click())
    expect(onToggle).toHaveBeenCalledWith('f1')
    expect(row.querySelector('a[href="https://github.com/o/r/pull/1001"]')?.textContent).toBe('PR #1001')
  })

  // Text walls round 4 (live walk 2026-12-15): six attempts on one bug each repeated the same summary.
  it('says a summary the row above already said once, and points up', () => {
    setPhone(true)
    // Different bugs, one grouped fix: the same summary on each row.
    const same = (n: number): FixAttempt => ({ ...fix(n), summary: 'The six reports are the static marketing pages.' }) as FixAttempt
    render(3, null, vi.fn(), same)
    const rows = [...host.querySelectorAll('ul[data-testid="fixes-card-list"] > li')]
    expect(rows[0]!.querySelector('[data-testid="fix-row-summary-same"]')).toBeNull()
    expect(rows[1]!.querySelector('[data-testid="fix-row-summary-same"]')!.textContent).toContain('↑ same summary')
    // The words stay for screen readers and the tooltip.
    expect(rows[2]!.querySelector('[data-testid="fix-row-summary-same"]')!.getAttribute('title')).toContain('The six reports')
  })

  it('keeps "Show more" on a phone', () => {
    setPhone(true)
    render(70, null)
    expect(host.querySelectorAll('ul[data-testid="fixes-card-list"] > li')).toHaveLength(50)
    expect(host.querySelector('[data-testid="fixes-table-more"]')?.textContent).toContain('Showing 50 of 70 attempts')
  })

  it('stays a table from `sm` up, with the opened detail in its own table row', () => {
    setPhone(false)
    render(3, 'f2')
    expect(host.querySelector('ul[data-testid="fixes-card-list"]')).toBeNull()
    // State, report, start, action: the coloured stripe is gone, the mark and its word say the state (ADR 0163).
    expect(host.querySelectorAll('table thead th')).toHaveLength(4)
    expect(host.querySelector('[data-testid="fix-detail-panel"]')!.closest('td')).not.toBeNull()
  })
})
