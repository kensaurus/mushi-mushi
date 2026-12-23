/**
 * FILE: fix-roles-routes.test.ts
 * PURPOSE: GET/PUT /v1/admin/projects/:id/fix-roles (api/routes/fix-roles.ts, ADR 0140) through
 *          the real handlers on an in-memory database: off unless the release flag is on, each
 *          role's setting, choices and last pick; a saved model checked against Cursor's live
 *          list (its own parameter names), null handing the role back to the optimiser; owners
 *          and admins only, audited.
 */

import { beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

const mocks = vi.hoisted(() => ({ flag: vi.fn(async () => true) }))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => { throw new Error('no real db') } }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  adminOrApiKey: () => async (_c: unknown, next: () => Promise<void>) => next(),
  apiKeyAuth: async (_c: unknown, next: () => Promise<void>) => next(),
  jwtAuth: async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/model-router-db.ts', async () => {
  const CATALOG = [
    { id: 'gpt-6.3-astra', parameters: [{ id: 'reasoning', values: [{ value: 'high' }, { value: 'xhigh' }] }] },
    { id: 'claude-opus-5-5', parameters: [{ id: 'effort', values: [{ value: 'medium' }] }] },
  ]
  return {
    routerFlagOn: mocks.flag,
    routerAccounts: async () => [{ keyId: 'k', key: 'crsr_k' }],
    loadRouterCatalog: async () => CATALOG,
    withInheritedPriors: async (priors: unknown[]) => priors,
    loadRouterPriors: async () => [
      { roles: ['plan', 'write'], model_id: 'gpt-6.3-astra', metric: 'cursorbench', value: 67.7 },
      { roles: ['review'], model_id: 'claude-opus-5-5', metric: 'review_recall', value: 29.8 },
      { roles: ['plan', 'write'], model_id: 'gemini-4-neon', metric: 'cursorbench', value: 65.4 },
    ],
    readRoleSettings: async (db: { table: (t: string) => Array<Record<string, unknown>> }, projectId: string) => {
      const r = db.table('project_settings').find((x) => x.project_id === projectId) ?? {}
      return { plan: r.fix_plan_model ?? null, write: r.fix_write_model ?? null, review: r.fix_review_model ?? null }
    },
  }
})

let routes: typeof import('../../supabase/functions/api/routes/fix-roles.ts')
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => process.env[k] } }
  routes = await import('../../supabase/functions/api/routes/fix-roles.ts')
})

const PROJECT = '1000000a-0000-4000-8000-000000000000'
const ORG = '5000000a-0000-4000-8000-000000000000'
const OWNER = 'user-owner'
const MEMBER = 'user-member'

type Res = { status: number; body: { ok: boolean; data?: Record<string, unknown>; error?: { code: string; message?: string } } }
type Handler = (c: unknown, next?: () => Promise<void>) => Promise<unknown> | unknown

class FakeApp {
  routes: Array<{ method: string; pattern: RegExp; handlers: Handler[] }> = []
  private add(method: string, path: string, handlers: Handler[]) {
    this.routes.push({ method, handlers, pattern: new RegExp(`^${path.replace(/:(\w+)/g, '([^/]+)')}$`) })
  }
  get(path: string, ...handlers: Handler[]) { this.add('GET', path, handlers) }
  put(path: string, ...handlers: Handler[]) { this.add('PUT', path, handlers) }
  async call(method: string, url: string, opts: { user?: string; body?: unknown } = {}): Promise<Res> {
    for (const r of this.routes) {
      const m = r.method === method ? r.pattern.exec(url) : null
      if (!m) continue
      const vars: Record<string, unknown> = { userId: opts.user ?? OWNER, authMethod: 'jwt' }
      const c = {
        req: { param: () => m[1], query: () => undefined, header: () => undefined, json: async () => opts.body },
        get: (k: string) => vars[k],
        set: (k: string, v: unknown) => { vars[k] = v },
        json: (body: unknown, status = 200) => ({ body, status }),
      }
      return (await r.handlers[r.handlers.length - 1](c)) as Res
    }
    throw new Error(`no route ${method} ${url}`)
  }
}

function setup() {
  const db = makeFakeDb({
    projects: [{ id: PROJECT, owner_id: OWNER, organization_id: ORG }],
    organization_members: [{ organization_id: ORG, user_id: MEMBER, role: 'member' }],
    project_members: [],
    project_settings: [{ project_id: PROJECT, fix_write_model: null }],
    model_router_decisions: [
      { project_id: PROJECT, role: 'plan', source: 'optimiser', model: 'gpt-6.3-astra?reasoning=high', model_id: 'gpt-6.3-astra', pool: 'other', lambda: 0, rho: 0.02, quality_mean: 0.08, quality_sample: 0.11, cost_value: null, cost_unit: 'usd', cost_source: 'unknown', candidates: [], why: null, created_at: '2026-12-15T12:00:00Z' },
    ],
    audit_logs: [],
  }, { uniques: { project_settings: ['project_id'] } })
  const audits: unknown[][] = []
  const app = new FakeApp()
  routes.registerFixRolesRoutes(app as never, { getServiceClient: () => db as never, logAudit: (async (...a: unknown[]) => { audits.push(a) }) as never })
  return { db, app, audits }
}

const url = `/v1/admin/projects/${PROJECT}/fix-roles`
const setting = (db: ReturnType<typeof setup>['db'], col: string) => db.table('project_settings').find((r) => r.project_id === PROJECT)?.[col]

describe('fix roles', () => {
  it('says off and nothing else while the release flag is off for the app', async () => {
    mocks.flag.mockResolvedValueOnce(false)
    const { app } = setup()
    const res = await app.call('GET', url)
    expect(res.body).toEqual({ ok: true, data: { on: false } })
  })

  it("shows each role's setting, the listed models with evidence, and the last pick", async () => {
    const { app } = setup()
    const res = await app.call('GET', url)
    const roles = res.body.data!.roles as Record<string, { setting: string | null; choices: string[]; last: Record<string, unknown> | null }>
    expect(res.body.data!.on).toBe(true)
    // gemini has evidence but is not listed live: not offered.
    expect(roles.plan.choices).toEqual(['gpt-6.3-astra'])
    expect(roles.review.choices).toEqual(['claude-opus-5-5'])
    expect(roles.plan.last).toMatchObject({ model_id: 'gpt-6.3-astra', lambda: 0, cost_source: 'unknown' })
    expect(roles.write.last).toBeNull()
    expect(roles.write.setting).toBeNull()
  })

  it('saves a model checked against the live list, audited; null hands it back to the optimiser', async () => {
    const { db, app, audits } = setup()
    const ok = await app.call('PUT', url, { body: { role: 'write', model: 'gpt-6.3-astra?reasoning=xhigh' } })
    expect(ok.body).toEqual({ ok: true, data: { role: 'write', model: 'gpt-6.3-astra?reasoning=xhigh' } })
    expect(setting(db, 'fix_write_model')).toBe('gpt-6.3-astra?reasoning=xhigh')
    expect(audits[0]![6]).toMatchObject({ action: 'fix_role_model.set', role: 'write', from: null, to: 'gpt-6.3-astra?reasoning=xhigh' })
    const back = await app.call('PUT', url, { body: { role: 'write', model: null } })
    expect(back.body.data).toEqual({ role: 'write', model: null })
    expect(setting(db, 'fix_write_model')).toBeNull()
  })

  it('forces the plan step on or off, or hands it back to the optimiser, audited', async () => {
    const { db, app, audits } = setup()
    expect((await app.call('PUT', url, { body: { plan_mode: 'off' } })).body).toEqual({ ok: true, data: { plan_mode: 'off' } })
    expect(setting(db, 'fix_plan_mode')).toBe('off')
    expect(audits.at(-1)![6]).toMatchObject({ action: 'fix_plan_mode.set', from: null, to: 'off' })
    expect((await app.call('GET', url)).body.data!.plan_mode).toBe('off')
    await app.call('PUT', url, { body: { plan_mode: null } })
    expect(setting(db, 'fix_plan_mode')).toBeNull()
    expect((await app.call('PUT', url, { body: { plan_mode: 'sometimes' } })).status).toBe(400)
    expect((await app.call('PUT', url, { user: MEMBER, body: { plan_mode: 'on' } })).status).toBe(403)
  })

  it("refuses another model's parameter name, an unknown role, and a member", async () => {
    const { app } = setup()
    const bad = await app.call('PUT', url, { body: { role: 'write', model: 'gpt-6.3-astra?reasoning_effort=high' } })
    expect(bad).toMatchObject({ status: 400, body: { error: { code: 'INVALID_MODEL', message: 'gpt-6.3-astra takes no reasoning_effort' } } })
    expect((await app.call('PUT', url, { body: { role: 'deploy', model: null } })).status).toBe(400)
    expect((await app.call('PUT', url, { user: MEMBER, body: { role: 'plan', model: null } })).status).toBe(403)
  })
})
