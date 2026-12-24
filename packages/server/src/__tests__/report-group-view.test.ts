/**
 * What GET /v1/admin/groups says about reports that read alike (_shared/report-group-view.ts): every
 * number comes from the reports, and a page of the app reads one way.
 */
import { describe, expect, it } from 'vitest'
import {
  appPageOf, basePathOf, groupReportState, groupsView, GROUP_REPORTS_SENT, type GroupReportRow, type GroupRow,
} from '../../supabase/functions/_shared/report-group-view.ts'

const group = (id: string, extra: Partial<GroupRow> = {}): GroupRow => ({
  id, project_id: 'app', title: null, canonical_report_id: null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', ...extra,
})
let n = 0
const report = (group: string, status: string, extra: Partial<GroupReportRow> = {}): GroupReportRow => ({
  id: `r${(n += 1)}`, report_group_id: group, title: null, summary: 'Text', component: null, severity: 'medium', status,
  created_at: '2026-12-02T00:00:00Z', closed_reason: null, source: 'widget', url: null, ...extra,
})

describe('groupsView', () => {
  it('counts the reports and leaves out groups with none or one', () => {
    const view = groupsView(
      [group('two'), group('one'), group('none')],
      [report('two', 'classified'), report('two', 'fixed'), report('one', 'classified'), report('gone', 'classified')],
    )
    expect(view.groups.map((g) => g.id)).toEqual(['two'])
    expect(view.groups[0]).toMatchObject({ members: 2, report_count: 2, open: 1, fixed: 1, fixing: 0, dismissed: 0, guess: 0 })
    expect(view).toMatchObject({ total: 1, still_open: 1, left_out: { empty: 1, single: 1 } })
  })

  it('puts a group with something open before a bigger closed one', () => {
    const view = groupsView(
      [group('closed'), group('open')],
      [...['fixed', 'fixed', 'dismissed'].map((s) => report('closed', s)), report('open', 'fixing'), report('open', 'fixed')],
    )
    expect(view.groups.map((g) => g.id)).toEqual(['open', 'closed'])
  })

  it('a machine guess keeps no group open', () => {
    const view = groupsView([group('g')], [report('g', 'classified', { lane: 'signal' }), report('g', 'fixed')])
    expect(view.groups[0]).toMatchObject({ open: 0, guess: 1 })
    expect(view.still_open).toBe(0)
  })

  it('sends the open reports first and never more than the limit, but counts all', () => {
    const many = Array.from({ length: GROUP_REPORTS_SENT + 5 }, () => report('g', 'fixed'))
    const view = groupsView([group('g')], [...many, report('g', 'new')])
    expect(view.groups[0]!.reports).toHaveLength(GROUP_REPORTS_SENT)
    expect(view.groups[0]!.reports[0]!.state).toBe('open')
    expect(view.groups[0]!.members).toBe(GROUP_REPORTS_SENT + 6)
  })

  it('says how many were opened again after they were closed', () => {
    const view = groupsView([group('g')], [
      report('g', 'reopened', { reopened_at: '2026-12-03T00:00:00Z' }),
      report('g', 'fixed', { regression_count: 2 }),
      report('g', 'fixed', { reopened_at: null, regression_count: 0 }),
    ])
    expect(view.groups[0]!.came_back).toBe(2)
    expect(view.groups[0]!.reports.map((r) => r.came_back ?? false).sort()).toEqual([false, true, true])
  })

  it('leaves out what a report does not say', () => {
    const view = groupsView([group('g')], [report('g', 'fixed'), report('g', 'fixed')])
    expect(Object.keys(view.groups[0]!.reports[0]!).sort()).toEqual(['created_at', 'id', 'severity', 'state', 'status', 'summary'])
  })

  it('drops the path an app lives under, only where its address is stored', () => {
    const rows = [
      report('g', 'fixed', { url: 'https://app.example/shop/practice' }),
      report('g', 'fixed', { url: 'http://localhost:3000/practice/' }),
      report('g', 'fixed', { url: 'https://app.example/shop' }),
      report('g', 'fixed', { url: 'https://app.example/shopping' }),
    ]
    const pages = (address: string | null) =>
      groupsView([group('g')], rows, new Map([['app', address]])).groups[0]!.reports.map((r) => r.page)
    expect(pages('https://app.example/shop/')).toEqual(['/practice', '/practice', '/', '/shopping'])
    expect(pages(null)).toEqual(['/shop/practice', '/practice', '/shop', '/shopping'])
    expect(pages('https://app.example')).toEqual(['/shop/practice', '/practice', '/shop', '/shopping'])
  })
})

describe('what a report says about itself', () => {
  it('a status nobody knows yet counts as open', () => {
    expect(groupReportState({ status: 'waiting_for_moon', source: 'widget', lane: null })).toBe('open')
  })

  it("a tracker's address, a file path and nothing are no page of the app", () => {
    expect(appPageOf('https://acme.sentry.io/issues/123')).toBeNull()
    expect(appPageOf('https://github.com/acme/app/pull/1')).toBeNull()
    expect(appPageOf('src/App.tsx')).toBeNull()
    expect(appPageOf(null)).toBeNull()
    expect(appPageOf('https://app.example/')).toBe('/')
  })

  it('an address without a path has no base', () => {
    expect(basePathOf('https://app.example/')).toBe('')
    expect(basePathOf(null)).toBe('')
    expect(basePathOf('https://app.example/shop/')).toBe('/shop')
  })
})
