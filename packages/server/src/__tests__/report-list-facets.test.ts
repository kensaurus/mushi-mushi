/**
 * FILE: packages/server/src/__tests__/report-list-facets.test.ts
 * PURPOSE: The Bugs page's chips count what the list shows (console batch 4,
 *          W8/B6). Live walk 2026-12-01: test and sample bugs were rows and
 *          "Fix first" items while the chips left them out ("Critical 0 ·
 *          High 0" beside four High test rows), and no chip followed "From".
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { isNonRealSource, listFacets, showTestFallback, statusFilterMatches } from '../../supabase/functions/_shared/report-list-facets.ts'

const rows = [
  { status: 'new', severity: 'high', metadata_source: null },
  { status: 'triaged', severity: 'high', metadata_source: 'widget' },
  { status: 'fixing', severity: 'critical', metadata_source: null },
  { status: 'resolved', severity: 'low', metadata_source: null },
  { status: 'dismissed', severity: 'medium', metadata_source: null },
  // The demo project's four High test rows.
  { status: 'new', severity: 'high', metadata_source: 'admin_test_report' },
  { status: 'new', severity: 'high', metadata_source: 'admin_test_report' },
  { status: 'classified', severity: 'high', metadata_source: 'mushi-marketing-seed' },
  { status: 'classified', severity: 'medium', metadata_source: 'mushi_sample' },
]

describe('listFacets', () => {
  it('leaves test, seed and sample reports out of every count, and says how many it hid', () => {
    const f = listFacets(rows, 'open', false)
    expect(f.total).toBe(5)
    expect(f.openCount).toBe(2)
    expect(f.byStatus).toEqual({ new: 1, classified: 1, fixing: 1, fixed: 1, dismissed: 1 })
    expect(f.bySeverityOpen).toEqual({ high: 2 })
    expect(f.bySeverity).toEqual({ high: 2, critical: 1, low: 1, medium: 1 })
    expect(f.hiddenTest).toBe(4)
  })

  it('counts only them, and hides nothing, under the test-reports filter', () => {
    const f = listFacets(rows.filter((r) => isNonRealSource(r.metadata_source)), 'open', true)
    expect(f.total).toBe(4)
    expect(f.bySeverityOpen).toEqual({ high: 3, medium: 1 })
    expect(f.hiddenTest).toBe(0)
  })

  it('has the row behind an upkeep pull request on neither list', () => {
    const upkeep = { status: 'fixed', severity: 'low', metadata_source: 'upkeep' }
    for (const testReports of [false, true]) {
      expect(listFacets([...rows, upkeep], '', testReports)).toEqual(listFacets(rows, '', testReports))
    }
  })

  it('counts hidden rows under the status the list is on', () => {
    expect(listFacets(rows, 'fixed', false).hiddenTest).toBe(0)
    expect(listFacets(rows, 'new', false).hiddenTest).toBe(2)
    expect(listFacets(rows, '', false).hiddenTest).toBe(4)
  })
})

describe('the line under the Bugs title (re-check 2026-12-01 night)', () => {
  it('counts where the rows under the active status came from: no backlog item is a person', () => {
    const live = [
      // glot.it's Open list on 1 Dec: 2 Sentry, 1 skill run, 10 backlog items, none from a person.
      ...Array.from({ length: 10 }, () => ({ status: 'classified', severity: 'low', source: 'widget', platform: 'repo' })),
      { status: 'classified', severity: 'medium', source: 'sentry', platform: 'javascript' },
      { status: 'reopened', severity: 'medium', source: 'sentry', platform: 'javascript' },
      { status: 'classified', severity: 'medium', source: 'skill_run', platform: null },
      { status: 'fixing', severity: 'medium', source: 'sentry', platform: null },
      { status: 'fixed', severity: 'low', source: 'widget', platform: 'web' },
    ]
    const f = listFacets(live, 'open', false)
    expect(f.bySourceKind).toEqual({ backlog: 10, sentry: 2, check: 1 })
    expect(f.openCount).toBe(13)
    // Open adds up from its chips: Classified + Reopened; Fixing is counted apart.
    expect((f.byStatus.classified ?? 0) + (f.byStatus.reopened ?? 0) + (f.byStatus.new ?? 0)).toBe(f.openCount)
    expect(listFacets(live, '', false).bySourceKind).toEqual({ backlog: 10, sentry: 3, check: 1, user: 1 })
  })
})

describe('an app with no real report (ADR 0075 §10)', () => {
  const sampleOnly = listFacets([{ status: 'classified', severity: 'medium', metadata_source: 'mushi_sample' }], 'open', false)

  it('lists its test and sample rows on the plain list, while every count stays at zero', () => {
    expect(sampleOnly).toMatchObject({ total: 0, openCount: 0, byStatus: {}, bySeverity: {}, bySeverityOpen: {}, hiddenTest: 1 })
    expect(showTestFallback(sampleOnly, { otherFilters: false, rows: 0 })).toBe(true)
  })

  it('never once the app has a real report, under another filter, or without facets', () => {
    const withReal = listFacets([{ status: 'fixed', severity: 'low', metadata_source: null }, { status: 'new', severity: 'high', metadata_source: 'admin_test_report' }], 'open', false)
    expect(showTestFallback(withReal, { otherFilters: false, rows: 0 })).toBe(false)
    expect(showTestFallback(sampleOnly, { otherFilters: true, rows: 0 })).toBe(false)
    expect(showTestFallback(null, { otherFilters: false, rows: 0 })).toBe(false)
  })
})

describe('statusFilterMatches mirrors the list route', () => {
  it.each([
    ['open', 'triaged', true],
    ['open', 'fixing', false],
    ['classified', 'grouped', true],
    ['fixed', 'completed', true],
    ['new', 'queued', true],
    ['active', 'dismissed', false],
    ['unresolved', 'verified', false],
    ['unresolved', 'fixing', true],
    ['reopened', 'reopened', true],
    ['', 'anything', true],
  ])('%s / %s → %s', (filter, stored, want) => {
    expect(statusFilterMatches(filter, stored)).toBe(want)
  })
})

describe('list route wiring', () => {
  const src = readFileSync(resolve(__dirname, '../../supabase/functions/api/routes/reports.ts'), 'utf8')
  it('keeps test reports out unless the person asks for them, and counts facets from the same filters', () => {
    expect(src).toContain("const includeNonReal = sourceKindParam === 'test';")
    expect(src).toContain('if (!includeNonReal && !skip.nonReal) orGroups.push(REAL_REPORT_OR_FILTER);')
    expect(src).toContain("query = query.in('custom_metadata->>source', [...TEST_REPORT_SOURCES]);")
    expect(src).toContain('{ status: true, severity: true, nonReal: true }')
    expect(src).toContain('const fb = (await applyFilters(listQuery(), { nonReal: true })) as ListResult;')
    expect(src).toContain('...(wantFacets ? { facets, testFallback, breakdownsShown: showBreakdowns } : {})')
  })
})
