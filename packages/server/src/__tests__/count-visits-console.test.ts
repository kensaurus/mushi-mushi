/**
 * What the console's session counts answer for an app whose "Count visits" is
 * off (_shared/count-visits.ts projectsWithoutVisits): "switched off" or "not
 * measured", never a zero, a pass or a miss, also while visits from before the
 * switch are still inside the window. A settings read that failed claims
 * nothing. Home: project-home-routes.test.ts.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import { loadPromiseHealthInputs } from '../../supabase/functions/_shared/promise-health-db.ts'
import { buildPromiseHealth } from '../../supabase/functions/_shared/promise-health.ts'
import { readSignalHistory } from '../../supabase/functions/_shared/signal-history.ts'

const P = '1000000c-0000-4000-8000-000000000001'
const Q = '1000000c-0000-4000-8000-000000000002'
const ORG = '3000000c-0000-4000-8000-000000000001'
const USER = '2000000c-0000-4000-8000-000000000001'
const NOW = Date.parse('2026-12-23T12:00:00Z')

let db: FakeDb
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: string) => void }, next: () => Promise<void>) => {
    c.set('userId', USER)
    await next()
  }
  return { jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass, getOrgIdFromContext: () => ORG }
})

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const { registerDashboardRoutes } = await import('../../supabase/functions/api/routes/dashboard.ts')
  app = new Hono()
  registerDashboardRoutes(app as never)
}, 120_000)

let n = 0
/** A visit of two hours ago that measured everything: slow, with rage taps. */
const visit = (project_id: string) => ({
  id: `v${++n}`, project_id, session_id: `v${n}`, started_at: new Date(NOW - 2 * 3_600_000).toISOString(), is_bot: false, rage_clicks: 3, lcp_ms: 9000, cls: 0.5, inp_ms: 900,
})
const visits = () => [...Array.from({ length: 30 }, () => visit(P)), visit(Q), visit(Q)]
const settings = (p: boolean, q = true) => [{ project_id: P, visits_enabled: p }, { project_id: Q, visits_enabled: q }]

describe('Signals: rage clicks', () => {
  const rage = async (ids: string[], rows: unknown[], failRead?: (t: string) => string | null) => {
    db = makeFakeDb({ end_user_sessions: visits(), project_settings: rows, projects: [] } as never, { rpc: () => [], ...(failRead ? { failRead } : {}) })
    return (await readSignalHistory(db as never, ids, NOW)).collection.find((s) => s.id === 'sdk_rage')!
  }

  it('off: not collected, for that reason, with no count at all', async () => {
    const s = await rage([P], settings(false))
    expect(s).toEqual({ id: 'sdk_rage', windowDays: 7, state: 'not_collected', reason: 'visits_off', appsOff: 1 })
  })

  it('several apps, one off: its visits are in neither count, and the answer says one is off', async () => {
    expect(await rage([P, Q], settings(false))).toMatchObject({ state: 'found', sessions: 2, counted: 2, found: 6, appsOff: 1 })
  })

  it('on, and a settings read that failed: as before, and nothing claimed', async () => {
    expect(await rage([P], settings(true))).toEqual({ id: 'sdk_rage', windowDays: 7, state: 'found', found: 90, sessions: 30, counted: 30 })
    expect(await rage([P], settings(false), (t) => (t === 'project_settings' ? 'connection reset' : null))).toMatchObject({ state: 'found', sessions: 30 })
  })
})

describe('Promise numbers counted from visits', () => {
  const FROM_VISITS = ['visit_lcp_p75', 'visit_inp_p75', 'visit_cls_p75', 'rage_clicks_per_1000_sessions']
  const n2 = async (on: boolean) => {
    db = makeFakeDb({ end_user_sessions: visits(), project_settings: settings(on) } as never)
    const row = buildPromiseHealth(await loadPromiseHealthInputs(db as never, P, new Date(NOW)), new Date(NOW)).promises.find((p) => p.promise === 'N2')!
    return { row, metrics: row.metrics.filter((m) => FROM_VISITS.includes(m.id)) }
  }

  it('on: slow visits miss their bar', async () => {
    const { row, metrics } = await n2(true)
    expect(metrics.map((m) => m.value)).toEqual(expect.arrayContaining([9000, 900, 0.5, 3000]))
    expect(row.state).toBe('needs_you')
  })

  it('off: none of the four has a value or a verdict, and each says why', async () => {
    const { row, metrics } = await n2(false)
    expect(metrics.map((m) => m.id).sort()).toEqual([...FROM_VISITS].sort())
    for (const m of metrics) expect(m, m.id).toMatchObject({ value: null, state: 'not_checked', notMeasuredReason: 'visits_off', computed: true })
    expect(row.state).toBe('not_checked')
  })
})

describe('GET /v1/admin/portfolio (Overview)', () => {
  it('marks only the app that is off', async () => {
    const cards = [P, Q].map((project_id) => ({ project_id, sessions_7d: 0, users_7d: 0 }))
    db = makeFakeDb(
      { organization_members: [{ organization_id: ORG, user_id: USER, role: 'owner' }], project_settings: settings(false), reports: [] } as never,
      { rpc: () => cards },
    )
    const res = await app.request('/v1/admin/portfolio')
    expect(res.status).toBe(200)
    const { data } = (await res.json()) as { data: Array<Record<string, unknown>> }
    expect(data.find((c) => c.project_id === P)).toMatchObject({ visits_off: true })
    expect(data.find((c) => c.project_id === Q)).not.toHaveProperty('visits_off')
  })
})
