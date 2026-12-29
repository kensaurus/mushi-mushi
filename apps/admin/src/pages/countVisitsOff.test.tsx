/**
 * @vitest-environment jsdom
 */

/**
 * "Count visits" off for an app: no page shows a zero, a good or bad value or
 * a "set up the SDK" hint for something nobody counted. Each says "switched
 * off" (or "not measured", with that reason) and links to the switch. User
 * activity and Users & funnels: ActivityPage.test.tsx.
 */

import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const data = vi.hoisted(() => ({ byPath: {} as Record<string, unknown> }))
vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => ({
    data: path ? (Object.entries(data.byPath).find(([p]) => path.startsWith(p))?.[1] ?? null) : null,
    loading: false,
    error: null,
    reload: vi.fn(),
    lastFetchedAt: null,
    isValidating: false,
  }),
}))
const picked = vi.hoisted(() => vi.fn())
vi.mock('../components/ProjectSwitcher', async (original) => ({ ...(await original<Record<string, unknown>>()), useActiveProjectId: () => 'p1' }))
vi.mock('../lib/activeProject', async (original) => ({ ...(await original<Record<string, unknown>>()), setActiveProjectIdSnapshot: picked }))
vi.mock('../lib/useSetupStatus', () => ({ useSetupStatus: () => ({ activeProject: null, data: null, loading: false }) }))
vi.mock('../components/OrgSwitcher', () => ({ useActiveOrgId: () => null }))
vi.mock('../lib/supabase', () => ({ apiFetch: vi.fn(async () => ({ ok: true, data: {} })) }))
vi.mock('../lib/realtime', () => ({ useRealtimeReload: () => undefined }))
vi.mock('../lib/toast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn(), push: vi.fn() }) }))
vi.mock('../components/PageHeaderBar', () => ({ PageHeaderBar: () => null }))
vi.mock('../components/onboarding/FirstDiagnosisScreen', () => ({ FirstDiagnosisInline: () => null }))
vi.mock('../components/journeys/JourneyCanvas', () => ({ JourneyCanvas: ({ counted }: { counted?: boolean }) => createElement('i', { 'data-canvas': String(counted) }) }))

import { JourneysPage } from './JourneysPage'
import { OverviewPage } from './OverviewPage'
import { WeekCard } from '../components/home/WeekCard'
import { SitemapCard } from '../components/home/SitemapCard'
import { SignalsList } from '../components/reports/SignalsList'
import { DiscoveryTab } from '../components/inventory/DiscoveryTab'
import { metricValue, type PromiseHealthMetric } from '../lib/promiseHealth'
import { promiseTiles } from '../lib/promiseTiles'
import type { HomeSection, HomeSitemap, WeekRow } from '../lib/projectHome'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const SWITCH = '/projects?project=p1&tab=list#count-visits-p1'
const OFF = { visits: false, productEvents: false, canEdit: true }
const ON = { visits: true, productEvents: true, canEdit: true }

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  data.byPath = {}
  picked.mockReset()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})
async function render(el: ReactElement): Promise<string> {
  await act(async () => {
    root.render(createElement(MemoryRouter, null, el))
  })
  return container.textContent ?? ''
}
const switchLinks = () => container.querySelectorAll(`a[href="${SWITCH}"]`).length
const ok = <T,>(d: T): HomeSection<T> => ({ status: 'ok', data: d, connect: null, error: null })

describe('Home', () => {
  const rows: WeekRow[] = [
    { id: 'reports', label: 'Bug reports', thisWeek: 8, lastWeek: 5, moreIsBetter: false, href: '/reports?days=7' },
    { id: 'merged', label: 'Fixes merged', thisWeek: 0, lastWeek: 0, moreIsBetter: true, href: '/fixes' },
  ]
  const map = { pages: [{ path: '/pricing', depth: 0, views: 0, bugs: 1, broken: false }], totalPages: 1, sampled: false } as unknown as HomeSitemap

  it('the week and the page list say switched off, once each, and link to the switch', async () => {
    expect(await render(createElement(WeekCard, { section: ok(rows), visitsOffFor: 'p1' }))).toContain('App sessions: switched off.')
    expect(switchLinks()).toBe(1)
    const pages = await render(createElement(SitemapCard, { section: ok(map), visitsOffFor: 'p1' }))
    expect(pages).toContain('1 of 1 pages, by open bugs and broken pages. Page views: switched off.')
    expect(switchLinks()).toBe(1)
  })

  it('on: neither says anything of a switch', async () => {
    expect(await render(createElement(WeekCard, { section: ok(rows) }))).not.toContain('switched off')
    expect(await render(createElement(SitemapCard, { section: ok(map) }))).not.toContain('switched off')
  })
})

describe('Overview', () => {
  const card = (over: Record<string, unknown>) => ({
    project_id: 'p1', name: 'a', label: 'App A', slug: 'a', sessions_7d: 0, users_7d: 0, open_reports: 0, critical_reports: 0,
    last_report_at: null, last_seen_at: new Date().toISOString(), dau_spark: [], ...over,
  })

  it('an app that is off is not "No sessions this week", not OK, and links to its switch', async () => {
    data.byPath = { '/v1/admin/portfolio': [card({ visits_off: true, sessions_7d: 4, users_7d: 3 })] }
    const text = await render(createElement(OverviewPage))
    expect(text).toContain('Count visits is switched off (1)')
    expect(text).not.toContain('No sessions this week')
    expect(text).not.toMatch(/\bOK\b|Not connected|SDK stopped|4 sessions/)
    expect(text).toMatch(/Sessions \(7d\)\s*—\s*switched off/)
    expect(text).toMatch(/Devices \(7d\)\s*—\s*switched off/)
    const link = container.querySelector<HTMLAnchorElement>(`a[href="${SWITCH}"]`)!
    act(() => link.click())
    expect(picked).toHaveBeenCalledWith('p1')
  })

  it('the totals count the other apps only and say how many are off', async () => {
    data.byPath = { '/v1/admin/portfolio': [card({ visits_off: true, sessions_7d: 4 }), card({ project_id: 'p2', label: 'App B', sessions_7d: 75, users_7d: 18 })] }
    const text = await render(createElement(OverviewPage))
    expect(text).toMatch(/Sessions \(7d\)\s*75\s*switched off in 1 app/)
    expect(text).not.toContain('79')
  })
})

describe('Signals', () => {
  const sources = (rage: Record<string, unknown>) => [
    { id: 'sdk_rage', windowDays: 7, ...rage },
    { id: 'code_audit', state: 'not_collected', reason: 'not_run', windowDays: 30 },
  ]
  const show = async (rage: Record<string, unknown>) => {
    data.byPath = {
      '/v1/admin/reports': { reports: [], total: 0 },
      '/v1/admin/bug-trail/signals': { hours: [], collection: sources(rage), persistence: { windowDays: 30, groups: [], truncated: false } },
      '/v1/admin/signals/heat': { heat: { windowDays: 30, rows: [], moreScreens: 0, capped: false } },
    }
    return render(createElement(SignalsList, { scope: 'project', enabled: true, onChanged: () => {} }))
  }

  it('rage clicks: switched off and not measured, never "needs the SDK" or a count', async () => {
    const text = await show({ state: 'not_collected', reason: 'visits_off', appsOff: 1 })
    expect(container.querySelector('[data-testid="mushi-signal-source-state"]')!.textContent).toBe('○ Off on purpose')
    expect(text).toContain('Not measured: Count visits is switched off.')
    expect(container.querySelector('[data-testid="mushi-signal-heat-empty"]')!.textContent).toBe('Not measured: Count visits is switched off.')
    expect(text).not.toMatch(/web SDK 1\.47|sessions/)
    expect(switchLinks()).toBe(1)
  })

  it('some apps off: the count stands, and says how many it leaves out', async () => {
    const text = await show({ state: 'collecting', sessions: 216, counted: 136, found: 0, appsOff: 2 })
    expect(text).toContain('136 of 216 sessions seen this week, none found. Count visits is switched off in 2 apps.')
  })
})

describe('the promise numbers (Home, Promises, Judge)', () => {
  const metric = (id: string, unit: 'ms' | 'rate'): PromiseHealthMetric => ({
    id, computed: true, planned: false, unit, value: null, of: null, windowDays: 7, lastAt: null, producedLately: false, state: 'not_checked', notMeasuredReason: 'visits_off', windowFrom: 'visited',
  }) as PromiseHealthMetric

  it('page speed and rage taps read "not measured", with the reason', () => {
    const metrics = [metric('visit_lcp_p75', 'ms'), metric('rage_clicks_per_1000_sessions', 'rate')]
    for (const m of metrics) expect(metricValue(m)).toBe('Not measured: Count visits is switched off')
    const [tile] = promiseTiles([{ promise: 'N2', state: 'not_checked', measured: 0, total: 2, planned: 0, metrics }], Date.now())
    expect(tile!.state).toBe('not_measured')
    expect(tile!.numbers.map((n) => [n.value, n.state, n.reason])).toEqual(metrics.map(() => [null, 'not_measured', 'Count visits is switched off']))
  })
})

describe('Journeys', () => {
  const journeys = (sessions: number) => ({
    days: 30, liveUrl: null, scan: null,
    mapScan: { id: 's', status: 'done', baseUrl: 'https://example.com', pageCount: 4, error: null, createdAt: '2026-12-20T00:00:00Z', finishedAt: '2026-12-20T00:01:00Z' },
    recording: { until: null, sampleRate: 1 },
    map: {
      stats: { sessions, pageViews: sessions * 2, pages: 4, avgPagesPerSession: sessions ? 2 : 0, bounceRate: sessions ? 0.25 : 0, sampled: false },
      score: 90, rootPath: '/', edges: [], flows: [], findings: [],
      nodes: [{ path: '/', label: 'Home', visits: sessions, entries: 0, exits: 0, exitRate: null, inScan: true, inbound: 0, outbound: 1, depth: 0, broken: false, issues: [] }],
    },
    visits: sessions,
  })
  const show = (counting: unknown, sessions: number) => {
    data.byPath = { '/v1/admin/projects/p1/count-visits': counting, '/v1/admin/projects/p1/journeys': journeys(sessions) }
    return render(createElement(JourneysPage))
  }
  const notice = () => container.querySelector('[data-testid="count-visits-off"]')

  it('off with a site scan: the notice, no zero visits, no recording and no SDK hint', async () => {
    const text = await show(OFF, 0)
    expect(notice()?.textContent).toContain('Count visits is switched off')
    expect(notice()?.textContent).not.toContain('from before')
    expect(switchLinks()).toBe(1)
    expect(text.match(/—\s*switched off/g)).toHaveLength(3)
    expect(container.querySelector('[data-canvas]')?.getAttribute('data-canvas')).toBe('false')
    expect(text).toContain('Not measured: Count visits is switched off.')
    expect(text).not.toMatch(/SDK not sending visits|Set up the SDK|Record visits on demand|0 page views|trackSessions/)
  })

  it('off with visits from before: the numbers stay and are marked as from before', async () => {
    const text = await show(OFF, 12)
    expect(notice()?.textContent).toContain('The numbers below are from before.')
    expect(text).toContain('24 page views')
    // Five numbers on a phone: the visits have a line of their own, so none is left alone in half a line.
    const figures = [...container.querySelectorAll('[data-testid="journeys-figures"] > div')]
    expect(figures).toHaveLength(5)
    expect(figures[0]!.className).toContain('max-sm:first:col-span-2')
    expect(container.querySelector('[data-canvas]')?.getAttribute('data-canvas')).toBe('true')
  })

  it('on, or not known yet: no notice, and an app without visits still gets the hint', async () => {
    for (const counting of [ON, null]) {
      const text = await show(counting, 0)
      expect(notice()).toBeNull()
      expect(text).toContain('SDK not sending visits')
      expect(text).toContain('Set up the SDK')
    }
  })
})

describe('What people can do, Discovery', () => {
  const show = (counting: unknown) => {
    data.byPath = {
      '/v1/admin/projects/p1/count-visits': counting,
      '/v1/admin/inventory/p1/discovery': { routes: [], total_events: 0, distinct_routes: 0, ready_to_propose: false },
      '/v1/admin/inventory/p1/proposals': { proposals: [] },
    }
    return render(createElement(DiscoveryTab, { projectId: 'p1', onAccepted: () => {} }))
  }

  it('off: says so in place of "discoverInventory is off"', async () => {
    expect(await show(OFF)).not.toContain('discoverInventory')
    expect(switchLinks()).toBe(1)
    expect(await show(ON)).toContain('discoverInventory')
    expect(switchLinks()).toBe(0)
  })
})
