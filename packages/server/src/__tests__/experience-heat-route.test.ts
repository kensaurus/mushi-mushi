/**
 * FILE: experience-heat-route.test.ts
 * PURPOSE: GET /v1/admin/projects/:id/experience/heat (api/routes/experience-heat.ts, served by
 *          api-ext) through the real handler on an in-memory database:
 *            - it counts the rows the Bugs list shows for status=active, the window, the area and
 *              the breakdown: bugs lane, real reports, not dismissed, `none` and empty left out;
 *            - who wrote it is the stored reporter_kind, an empty one `unknown`;
 *            - a database before the breakdown migration answers an empty grid, `pending`;
 *            - one load costs EXPERIENCE_HEAT_READS (scripts/console-read-budget.json), its
 *              access lookup included.
 */

import { beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const state = vi.hoisted(() => ({
  db: null as unknown,
  accessible: [] as string[],
  params: {} as Record<string, string>,
  query: {} as Record<string, string>,
}))

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ jwtAuth: async (_c: unknown, next: () => Promise<void>) => next() }))
vi.mock('../../supabase/functions/api/shared.ts', () => ({
  dbError: (c: { json: (b: unknown, s: number) => unknown }, err: { message?: string } | null) => c.json({ ok: false, error: { code: 'DB_ERROR', message: err?.message ?? 'db' } }, 500),
  parseUuidParam: (c: { req: { param: (k: string) => string } }) => ({ ok: true, value: c.req.param('id') }),
  userCanAccessProject: async (_db: unknown, _user: string, projectId: string) => ({
    allowed: state.accessible.includes(projectId),
    role: state.accessible.includes(projectId) ? 'member' : null,
  }),
}))

const P = '2000000b-0000-4000-8000-000000000000'
const OTHER = '3000000c-0000-4000-8000-000000000000'

type Res = { status: number; body: { ok: boolean; data?: Record<string, any> | null; error?: { code: string } } }
type Handler = (c: unknown, next?: () => Promise<void>) => Promise<unknown> | unknown

class FakeApp {
  routes: Array<{ path: string; handlers: Handler[] }> = []
  get(path: string, ...h: Handler[]) {
    this.routes.push({ path, handlers: h })
  }
  async call(path: string): Promise<Res> {
    const route = this.routes.find((r) => r.path === path)
    if (!route) throw new Error(`no route ${path}`)
    const c = {
      req: { param: (k: string) => state.params[k], query: (k: string) => state.query[k] },
      get: (k: string) => (k === 'userId' ? 'u1' : undefined),
      json: (b: unknown, status = 200) => ({ body: b, status }),
    }
    return (await route.handlers[route.handlers.length - 1](c)) as Res
  }
}

let routes: typeof import('../../supabase/functions/api/routes/experience-heat.ts')
beforeAll(async () => {
  routes = await import('../../supabase/functions/api/routes/experience-heat.ts')
})

const recent = new Date(Date.now() - 2 * 86_400_000).toISOString()
const old = new Date(Date.now() - 60 * 86_400_000).toISOString()
let n = 0
const report = (over: Record<string, unknown>) => ({
  id: `r${++n}`,
  project_id: P,
  lane: 'bug',
  status: 'new',
  created_at: recent,
  area_tag: 'Checkout',
  eb_primary: 'ack',
  reporter_kind: 'end_user',
  custom_metadata: {},
  ...over,
})

function setup(seed = SEED): { app: FakeApp; db: FakeDb } {
  const db = makeFakeDb({ reports: seed })
  state.db = db
  state.accessible = [P]
  state.params = { id: P }
  state.query = {}
  const app = new FakeApp()
  routes.registerExperienceHeatRoutes(app as never)
  return { app, db }
}

const SEED = [
  report({}),
  report({}),
  report({ reporter_kind: null }),
  report({ area_tag: 'Settings', eb_primary: 'mis', reporter_kind: 'agent' }),
  // Left out: dismissed, no impact, not diagnosed, a signal, a sample, too old, another app.
  report({ status: 'dismissed' }),
  report({ eb_primary: 'none' }),
  report({ eb_primary: null }),
  report({ lane: 'signal' }),
  report({ custom_metadata: { source: 'mushi_sample' } }),
  report({ created_at: old }),
  report({ project_id: OTHER }),
]

const HEAT = '/v1/admin/projects/:id/experience/heat'

describe('GET /experience/heat', () => {
  it('groups the rows the Bugs list shows by area, code and stored author', async () => {
    const res = await setup().app.call(HEAT)
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ total: 4, days: 30, truncated: false })
    expect(res.body.data!.rows).toEqual([
      { area: 'Checkout', family: 'T', code: 'ack', reporter_kind: 'end_user', n: 2 },
      { area: 'Checkout', family: 'T', code: 'ack', reporter_kind: 'unknown', n: 1 },
      { area: 'Settings', family: 'R', code: 'mis', reporter_kind: 'agent', n: 1 },
    ])
  })

  it('refuses a bad window and a project the caller cannot see', async () => {
    const { app } = setup()
    state.query = { days: '400' }
    expect((await app.call(HEAT)).status).toBe(400)
    state.query = {}
    state.params = { id: OTHER }
    expect((await app.call(HEAT)).status).toBe(404)
  })

  it('answers an empty grid, pending, before the breakdown columns exist', async () => {
    const { app, db } = setup()
    vi.spyOn(db, 'from').mockImplementation(() => {
      const q: Record<string, unknown> = {}
      for (const m of ['select', 'eq', 'neq', 'gte', 'not', 'or', 'order']) q[m] = () => q
      q.range = () => Promise.resolve({ data: null, error: { code: '42703', message: 'column reports.eb_primary does not exist' } })
      return q as never
    })
    const res = await app.call(HEAT)
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ rows: [], total: 0, pending: true })
  })
})

describe('GET /experience/heat: reads per load (budget)', () => {
  it('one load costs EXPERIENCE_HEAT_READS reads, its access lookup included', async () => {
    const { EXPERIENCE_HEAT_READS } = await import('./__fixtures__/console-read-budget.ts')
    const { app, db } = setup()
    const from = vi.spyOn(db, 'from')
    const rpc = vi.spyOn(db, 'rpc')
    await app.call(HEAT)
    // The access check is mocked here: one project_access_role RPC on every console request.
    expect(from.mock.calls.length + rpc.mock.calls.length + 1).toBe(EXPERIENCE_HEAT_READS)
  })
})
