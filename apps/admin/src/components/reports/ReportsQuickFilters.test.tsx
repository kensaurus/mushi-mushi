/**
 * FILE: apps/admin/src/components/reports/ReportsQuickFilters.test.tsx
 * PURPOSE: The reports quick-filter rail keeps its status/severity divider
 *          from wrapping onto its own line at phone width.
 *
 * OVERVIEW:
 * - Renders the chip toolbar to static markup
 * - Asserts the two chip groups stack below sm and the divider stays
 *   inside the severity group, hidden until sm
 *
 * DEPENDENCIES:
 * - react-dom/server renderToStaticMarkup
 * - ReportsQuickFilters
 *
 * USAGE:
 * - vitest include src/**\/*.test.tsx
 *
 * NOTES:
 * - Markup only. Counts load in an effect, so this does not hit the API.
 */

import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { ReportsQuickFilters } from './ReportsQuickFilters'
import { ReportsFilterBar } from './ReportsFilterBar'

describe('ReportsQuickFilters divider', () => {
  it('stacks the chip groups and hides the divider below sm', () => {
    const html = renderToStaticMarkup(
      <ReportsQuickFilters status="" severity="" onSetFilter={vi.fn()} />,
    )

    const toolbarAt = html.indexOf('role="toolbar"')
    const toolbar = html.slice(Math.max(0, toolbarAt - 500), toolbarAt)
    expect(toolbar).toContain('flex-col')
    expect(toolbar).toContain('sm:flex-row')
    expect(toolbar).not.toContain('flex-wrap')

    const severityAt = html.indexOf('aria-label="Severity filters"')
    const dividerAt = html.indexOf('w-px')
    const criticalAt = html.indexOf('>Critical<')
    expect(severityAt).toBeGreaterThan(-1)
    expect(dividerAt).toBeGreaterThan(severityAt)
    expect(criticalAt).toBeGreaterThan(dividerAt)

    const divider = html.slice(dividerAt - 120, dividerAt + 40)
    expect(divider).toContain('hidden')
    expect(divider).toContain('sm:inline-block')
  })
})

// Live walk 2026-12-01: the chips counted every report while the list followed "From".
describe('counts from the list itself (facets)', () => {
  it('uses the list’s facets when sent, and shows the note after the chips', () => {
    const facets = { total: 3, openCount: 2, byStatus: { new: 2, fixed: 1 }, bySeverity: { high: 3 }, bySeverityOpen: { high: 2 } }
    const html = renderToStaticMarkup(
      <ReportsQuickFilters status="open" severity="" onSetFilter={vi.fn()} facets={facets} note={<span data-testid="note">3 shown</span>} />,
    )
    const doc = new DOMParser().parseFromString(html, 'text/html')
    const text = doc.body.textContent ?? ''
    // A bucket with none hides once counts are known; one with rows shows.
    // ADR 0139: the fixed bucket reads Live; Confirmed (verified) has none, so it hides.
    expect(text).toContain('Live')
    expect(text).not.toContain('Fixed')
    expect(text).not.toContain('Confirmed')
    expect(text).toContain('Open:')
    expect(doc.querySelector('[data-testid="note"]')?.textContent).toBe('3 shown')
  })

  it('without facets it waits for /v1/admin/stats and shows every chip', () => {
    const html = renderToStaticMarkup(<ReportsQuickFilters status="open" severity="" onSetFilter={vi.fn()} />)
    const text = new DOMParser().parseFromString(html, 'text/html').body.textContent ?? ''
    expect(text).toContain('Confirmed')
    expect(text).toContain('Any status:')
  })
})

// Owner 2026-11-18: the chips and the search/select bar were two filter rows.
// They are one row now: the chips lead the bar, with no sticky box of their own.
describe('one filter row', () => {
  it('puts the status and severity chips in the same row as search and the selects', () => {
    const html = renderToStaticMarkup(
      <ReportsFilterBar
        searchInput=""
        onSearchInputChange={vi.fn()}
        searchInputRef={{ current: null }}
        status=""
        category=""
        severity=""
        contextChips={[]}
        hasFilters={false}
        onSetFilter={vi.fn()}
        onClearAll={vi.fn()}
        quickFilters={<ReportsQuickFilters status="" severity="" onSetFilter={vi.fn()} inline />}
      />,
    )
    const doc = new DOMParser().parseFromString(html, 'text/html')
    const row = doc.querySelector('[data-testid="reports-filter-row"]')!
    expect(row.querySelector('[role="toolbar"][aria-label="Quick filters"]')).not.toBeNull()
    expect(row.querySelector('input[type="search"]')).not.toBeNull()
    expect(row.querySelector('select[aria-label="Filter by platform"]')).not.toBeNull()
    // The inline chips carry no sticky box; the row is the one sticky bar.
    expect(row.querySelector('[role="toolbar"]')!.className).not.toContain('sticky')
    expect(row.className).toContain('lg:sticky')
    // "Any status:" still says the severity counts include fixed bugs.
    expect(row.textContent).toContain('Any status:')
  })
})

// Live walk 2026-12-04 (P3): eleven "already fixed" verdicts took eleven page visits to close.
// The list filters to them (ADR 0104); the More filters group stays open while it is set.
describe('"Agent says already fixed" filter', () => {
  const bar = (verdict: string) =>
    new DOMParser().parseFromString(
      renderToStaticMarkup(
        <ReportsFilterBar
          searchInput=""
          onSearchInputChange={vi.fn()}
          searchInputRef={{ current: null }}
          status=""
          category=""
          severity=""
          verdict={verdict}
          contextChips={[]}
          hasFilters={Boolean(verdict)}
          onSetFilter={vi.fn()}
          onClearAll={vi.fn()}
        />,
      ),
      'text/html',
    )

  it('offers it, and shows it as a chip and an open group when set', () => {
    const off = bar('')
    const select = off.querySelector('[data-testid="reports-verdict-filter"]') as HTMLSelectElement
    expect([...select.options].map((o) => o.textContent)).toEqual(['Any agent answer', 'Agent says already fixed'])
    expect(off.querySelector('[data-testid="reports-more-filters"]')!.className).toContain('hidden')

    const on = bar('already_fixed')
    expect(on.querySelector('[data-testid="reports-more-filters"]')!.className).not.toContain('hidden')
    expect(on.body.textContent).toContain('says already fixed')
  })
})
