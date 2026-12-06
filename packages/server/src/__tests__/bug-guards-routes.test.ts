/**
 * FILE: packages/server/src/__tests__/bug-guards-routes.test.ts
 * PURPOSE: Bug guards routes (ADR 0129, api-more): members read coverage and a report's guards;
 *          only an owner or admin retires a guard or changes the policy, always with a reason,
 *          audited before the write; a refused audit writes nothing.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

let db: FakeDb
let role = 'owner'
let auditRefused = false
const audits: unknown[] = []

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ jwtAuth: async (_c: unknown, next: () => Promise<void>) => next() }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/audit-required.ts', () => ({
  requireAudit: async (c: { json: (b: unknown, s: number) => Response }, _db: unknown, entries: unknown[]) => {
    if (auditRefused) return c.json({ ok: false, error: { code: 'AUDIT_UNAVAILABLE' } }, 503)
    audits.push(...entries)
    return null
  },
}))
vi.mock('../../supabase/functions/api/shared.ts', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  userCanAccessProject: async () => ({ allowed: role !== 'none', role }),
}))

let routes: typeof import('../../supabase/functions/api/routes/bug-guards.ts')
let HonoCtor: typeof import('hono').Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => process.env[k] } }
  routes = await import('../../supabase/functions/api/routes/bug-guards.ts')
  HonoCtor = (await import('hono')).Hono
})

const P = '3000000c-0000-4000-8000-000000000000'
const R = '4000000c-0000-4000-8000-000000000000'
const G = '5000000c-0000-4000-8000-000000000000'

beforeEach(() => {
  role = 'owner'
  auditRefused = false
  audits.length = 0
  db = makeFakeDb({
    project_settings: [{ project_id: P, guard_policy: 'warn' }],
    fix_attempts: [{ id: 'a1', project_id: P, report_id: R, shipped_at: new Date().toISOString() }],
    bug_guards: [{ id: G, project_id: P, report_id: R, repo: 'acme/web', test_path: 'src/draft.test.ts', state: 'active', reason_checked: true, source: 'ci_verify', proof_head_sha: 'bbbbbbb2', created_at: '2026-12-01T00:00:00Z' }],
  } as never, { autoId: true })
})

function app() {
  const a = new HonoCtor()
  a.use('*', async (c, next) => {
    c.set('userId' as never, 'user-a' as never)
    await next()
  })
  routes.registerBugGuardRoutes(a as never)
  return a
}
const send = (method: string, body?: unknown) => ({ method, body: body === undefined ? undefined : JSON.stringify(body), headers: { 'Content-Type': 'application/json' } })

describe('reads', () => {
  it('coverage: X of Y with the policy', async () => {
    const res = await app().request(`/v1/admin/projects/${P}/guards`)
    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: { coverage: { shipped: number; guarded: number }; policy: string } }
    expect(body.data.coverage).toMatchObject({ shipped: 1, guarded: 1 })
    expect(body.data.policy).toBe('warn')
  })

  it("a report's guards; a stranger gets 404; a bad id 400", async () => {
    const res = await app().request(`/v1/admin/projects/${P}/reports/${R}/guards`)
    expect(((await res.json()) as { data: { guards: Array<{ id: string }> } }).data.guards.map((g) => g.id)).toEqual([G])
    role = 'none'
    expect((await app().request(`/v1/admin/projects/${P}/guards`)).status).toBe(404)
    expect((await app().request('/v1/admin/projects/nope/guards')).status).toBe(400)
  })
})

describe('retire', () => {
  it('"Feature removed" with a reason retires it, audited first', async () => {
    const res = await app().request(`/v1/admin/projects/${P}/guards/${G}/retire`, send('POST', { reason: 'old checkout deleted', featureRemoved: true }))
    expect(res.status).toBe(200)
    expect(audits).toEqual([expect.objectContaining({ action: 'guard.retired', resourceId: G })])
    expect(db.table('bug_guards')[0]).toMatchObject({ state: 'retired', retired_reason: 'Feature removed: old checkout deleted' })
  })

  it('needs a reason, an owner or admin, and a written audit', async () => {
    expect((await app().request(`/v1/admin/projects/${P}/guards/${G}/retire`, send('POST', { reason: 'x' }))).status).toBe(400)
    role = 'member'
    expect((await app().request(`/v1/admin/projects/${P}/guards/${G}/retire`, send('POST', { reason: 'gone now' }))).status).toBe(403)
    role = 'viewer'
    expect((await app().request(`/v1/admin/projects/${P}/guards/${G}/retire`, send('POST', { reason: 'gone now' }))).status).toBe(403)
    role = 'owner'
    auditRefused = true
    expect((await app().request(`/v1/admin/projects/${P}/guards/${G}/retire`, send('POST', { reason: 'gone now' }))).status).toBe(503)
    expect(db.table('bug_guards')[0]).toMatchObject({ state: 'active' })
  })
})

describe('policy', () => {
  it('owner changes it with a reason; a wrong value is refused', async () => {
    expect((await app().request(`/v1/admin/projects/${P}/guards/policy`, send('PUT', { policy: 'block', reason: 'try it' }))).status).toBe(400)
    const res = await app().request(`/v1/admin/projects/${P}/guards/policy`, send('PUT', { policy: 'require', reason: 'every fix needs a test' }))
    expect(res.status).toBe(200)
    expect(audits).toEqual([expect.objectContaining({ action: 'guard.policy_changed', metadata: expect.objectContaining({ from: 'warn', to: 'require' }) })])
    expect(db.table('project_settings')[0]).toMatchObject({ guard_policy: 'require' })
  })
})
