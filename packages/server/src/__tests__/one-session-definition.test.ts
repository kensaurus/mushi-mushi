/**
 * FILE: packages/server/src/__tests__/one-session-definition.test.ts
 * PURPOSE: Review r8 #13 #14 #30 (2026-12-11). One app session (not a bot), one window (UTC
 *          midnight, today included: the bug counts' start), one person (named by a user token
 *          or identify() in that visit), one path per page (the console's old base path folded),
 *          the same in TypeScript and in the SQL summaries (migration 20261216211000).
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => { throw new Error('no real db') } }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))

import { canonicalRoute, sessionWindowStartIso, SESSION_WEEK_DAYS } from '../../supabase/functions/_shared/app-sessions.ts'
import { reportWindowStartIso } from '../../supabase/functions/_shared/report-list-filters.ts'
import { buildSitemap } from '../../supabase/functions/_shared/project-home.ts'
import { buildJourneyMap, withEntryPages } from '../../supabase/functions/_shared/journey-map.ts'

const FILE = '20261216211000_one_session_definition.sql'
const sql = readFileSync(resolve(__dirname, '../../supabase/migrations', FILE), 'utf8')
const helm = readFileSync(resolve(__dirname, '../../../../deploy/helm/migrations', FILE), 'utf8')

/** The body of one function in the migration. */
function body(name: string): string {
  const start = sql.indexOf(`create or replace function public.${name}(`)
  expect(start).toBeGreaterThanOrEqual(0)
  const open = /\nas (\$\w+\$)/.exec(sql.slice(start))!
  const tag = open[1]!
  const from = start + open.index + open[0].length
  return sql.slice(start, sql.indexOf(tag, from))
}

/** public.app_route_key, run in JS from the migration's own patterns (POSIX `~` and regexp_replace). */
function sqlRouteKey(route: string): string {
  const def = body('app_route_key')
  const test = def.match(/p_route ~ '([^']+)'/)![1]!
  const strip = def.match(/regexp_replace\(p_route, '([^']+)', ''\)/)![1]!
  if (!new RegExp(test).test(route)) return route
  return route.replace(new RegExp(strip), '') || '/'
}

describe('one window', () => {
  it('"this week" is the bug counts\' 7 days: UTC midnight 6 days ago, today included', () => {
    expect(SESSION_WEEK_DAYS).toBe(7)
    const at0025 = new Date('2026-12-11T00:25:00Z')
    expect(sessionWindowStartIso(7, at0025)).toBe('2026-12-05T00:00:00.000Z')
    expect(sessionWindowStartIso(30, at0025)).toBe(reportWindowStartIso(30, at0025))
  })

  it('both SQL summaries start their window at UTC midnight, never now() minus N days', () => {
    for (const fn of ['org_portfolio_summary', 'project_activity_summary']) {
      const b = body(fn)
      expect(b).toMatch(/v_window_start timestamptz := \(date_trunc\('day', now\(\) at time zone 'utc'\) - [^;]+\) at time zone 'utc';/)
      expect(b).not.toMatch(/now\(\) - interval/)
      expect(b).not.toMatch(/now\(\) - \(p_window_days/)
    }
    expect(body('org_portfolio_summary')).toContain("- interval '6 days'")
    expect(body('project_activity_summary')).toContain('- (greatest(coalesce(p_window_days, 30), 1) - 1) * interval \'1 day\'')
  })

  it("Overview's bars count sessions a day, which add up to the card's count", () => {
    const b = body('org_portfolio_summary')
    expect(b).toMatch(/jsonb_build_object\('day', d, 'sessions', n, 'dau', c\)/)
    expect(b).toMatch(/count\(\*\)\s+as n,/)
    expect(b).toContain("(started_at at time zone 'utc')::date as d")
  })
})

describe('one session, one person', () => {
  it('every session count leaves bots out', () => {
    expect(body('org_portfolio_summary').match(/not s?\.?is_bot/g)!.length).toBe(3)
    expect(body('project_activity_summary')).toContain('and not s.is_bot')
  })

  it('a session is signed in when it has a user token or the app named the person with identify() in it', () => {
    const b = body('project_activity_summary')
    expect(b).toMatch(/named_sessions as \(\s+select e\.session_id, \(array_agg\(e\.end_user_id order by e\.ts\)\)\[1\] as end_user_id\s+from product_events e/)
    expect(b).toContain('coalesce(s.end_user_id, n.end_user_id) as person_id')
    expect(b).toContain('left join named_sessions n on n.session_id = s.session_id')
    expect(b).toMatch(/count\(distinct person_id\) filter \(where person_id is not null\) as identified_people/)
    expect(b).toMatch(/count\(distinct reporter_token_hash\) filter \(where person_id is null\) as anonymous_devices/)
  })
})

describe('one path per page', () => {
  const cases: Array<[string, string]> = [
    ['/mushi-mushi/admin/reports', '/reports'],
    ['/mushi-mushi/admin/integrations/config', '/integrations/config'],
    ['/mushi-mushi/admin', '/'],
    ['/mushi-mushi/admin/', '/'],
    ['/reports', '/reports'],
    ['/mushi-mushi/administrator', '/mushi-mushi/administrator'],
    ['/mushi-mushi/', '/mushi-mushi/'],
    ['/docs/mushi-mushi/admin', '/docs/mushi-mushi/admin'],
  ]

  it('folds the console\'s old base path, in TypeScript and in SQL alike', () => {
    for (const [route, key] of cases) {
      expect({ route, ts: canonicalRoute(route) }).toEqual({ route, ts: key })
      expect({ route, sql: sqlRouteKey(route) }).toEqual({ route, sql: key })
    }
  })

  it("User activity's top pages group by the folded path", () => {
    expect(body('project_activity_summary')).toMatch(/public\.app_route_key\(pv\.route\) as route,[\s\S]*group by 1/)
  })

  it("Home's page list counts one page once (walk: /reports 4 and /mushi-mushi/admin/reports)", () => {
    const view = buildSitemap({ views: ['/reports', '/reports', '/mushi-mushi/admin/reports', '/mushi-mushi/admin/dashboard', '/dashboard'], viewsCapped: false, bugUrls: [], brokenUrls: [] })
    const paths = view.pages.map((p) => p.path)
    expect(paths).not.toContain('/mushi-mushi/admin/reports')
    expect(view.pages.find((p) => p.path === '/reports')?.views).toBe(3)
    expect(view.pages.find((p) => p.path === '/dashboard')?.views).toBe(2)
    expect(view.totalPages).toBe(2)
  })
})

describe('Journeys draws every visit with its first page', () => {
  it('adds each visit\'s first page from its session row, never twice', () => {
    // Prod 2026-12-11: in 0 of 21 visits was the first page-view row the entry page.
    const views = [
      { session_id: 'a', route: '/pricing', ts: '2026-12-10T10:01:00Z' },
      { session_id: 'b', route: '/', ts: '2026-12-10T11:00:00Z' },
      { session_id: 'b', route: '/plans', ts: '2026-12-10T11:01:00Z' },
    ]
    const entries = [
      { session_id: 'a', entry_route: '/', started_at: '2026-12-10T10:00:00Z' },
      { session_id: 'b', entry_route: '/?ref=x', started_at: '2026-12-10T11:00:00Z' },
      { session_id: 'c', entry_route: '/', started_at: '2026-12-10T12:00:00Z' },
      { session_id: 'd', entry_route: null, started_at: '2026-12-10T12:00:00Z' },
    ]
    const all = withEntryPages(views, entries)
    expect(all).toHaveLength(5)
    const map = buildJourneyMap({ views: all, viewsSampled: false, scan: null, brokenUrls: [], now: new Date('2026-12-11T00:00:00Z') })
    // a: / → /pricing; b: / → /plans; c: one page. Before: 2 visits, 1.5 pages each, 50% "left after one page".
    expect(map.stats).toMatchObject({ sessions: 3, pageViews: 5, avgPagesPerSession: 1.67, bounceRate: 0.33 })
  })
})

describe('the migration', () => {
  it('keeps every function service-role only and the open-status list', async () => {
    ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
    const { OPEN_REPORT_STATUSES } = await import('../../supabase/functions/api/shared.ts')
    const lists = [...sql.matchAll(/v_open_statuses\s+constant\s+text\[\]\s*:=\s*array\[([^\]]*)\]/g)].map((m) => m[1]!.split(',').map((s) => s.trim().replace(/^'|'$/g, '')))
    expect(lists).toHaveLength(2)
    for (const list of lists) expect(list).toEqual([...OPEN_REPORT_STATUSES])
    for (const fn of ['app_route_key(text)', 'project_activity_summary(uuid, integer)', 'org_portfolio_summary(uuid)']) {
      const escaped = fn.replace(/[()[\]]/g, (c) => `\\${c}`)
      expect(sql).toMatch(new RegExp(`revoke (all|execute) on function public\\.${escaped} from public, anon, authenticated;`))
      expect(sql).toMatch(new RegExp(`grant execute on function public\\.${escaped} to service_role;`))
    }
  })

  it('ships a byte-identical copy for Helm', () => {
    expect(helm).toBe(sql)
  })
})
