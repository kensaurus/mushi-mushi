/**
 * Compliance › Data requests while a model-call trace still waits to be deleted: the list says how many,
 * and nobody can mark the request completed. The real handlers of api/routes/admin-ops.ts on an
 * in-memory db; the count itself runs on Postgres in trace-deletions.runtime.test.ts.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const MINE = '1000000a-0000-4000-8000-000000000000'
const THEIRS = '1000000b-0000-4000-8000-000000000000'
let db: FakeDb
let pending: Record<string, number>

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', 'owner')
    await next()
  }
  return { adminOrApiKey: () => pass, apiKeyAuth: pass, jwtAuth: pass }
})
vi.mock('../../supabase/functions/_shared/ee-gate.ts', () => ({ requireEeLicense: () => async (_c: unknown, next: () => Promise<void>) => next() }))
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: vi.fn(async () => {}) }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/api/shared.ts', async (orig) => ({ ...(await orig<Record<string, unknown>>()), ownedProjectIds: async () => [MINE], enumerateAccessibleProjectIds: async () => [MINE] }))

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const { registerAdminOpsRoutes } = await import('../../supabase/functions/api/routes/admin-ops.ts')
  app = new Hono()
  registerAdminOpsRoutes(app as never)
}, 60_000)

beforeEach(() => {
  pending = { erased: 1 }
  db = makeFakeDb({
    data_subject_requests: [
      { id: 'erased', project_id: MINE, status: 'in_progress', request_type: 'deletion', created_at: '2026-12-02' },
      { id: 'triage', project_id: MINE, status: 'in_progress', request_type: 'deletion', created_at: '2026-12-01' },
      { id: 'theirs', project_id: THEIRS, status: 'in_progress', request_type: 'deletion', created_at: '2026-12-01' },
    ],
  })
  Object.assign(db.options, {
    rpc: (fn: string, args: { p_request_ids?: string[] }) =>
      fn === 'trace_deletions_pending' ? (args.p_request_ids ?? []).filter((id) => pending[id]).map((id) => ({ request_id: id, pending: pending[id] })) : null,
  })
})

const complete = async (id: string) => {
  const res = await app.request(`/v1/admin/compliance/dsars/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status: 'completed' }) })
  return { status: res.status, text: await res.text() }
}
const statusOf = (id: string) => db.table('data_subject_requests').find((r) => r.id === id)?.status

describe('a data request whose traces still wait', () => {
  it('says how many wait, only on that request', async () => {
    const res = await app.request('/v1/admin/compliance/dsars')
    const { data } = (await res.json()) as { data: { requests: Array<{ id: string; traces_pending?: number }> } }
    expect(data.requests.map((r) => [r.id, r.traces_pending])).toEqual([['erased', 1], ['triage', undefined]])
  })

  it('a count that cannot be read: the list still loads, and the request cannot be completed', async () => {
    Object.assign(db.options, { rpcError: (fn: string) => (fn === 'trace_deletions_pending' ? { code: 'PGRST202', message: 'no such function' } : null) })
    expect((await app.request('/v1/admin/compliance/dsars')).status).toBe(200)
    expect((await complete('erased')).status).toBe(500)
    expect(statusOf('erased')).toBe('in_progress')
  })

  it('cannot be marked completed until they are gone', async () => {
    const res = await complete('erased')
    expect(res.status).toBe(409)
    expect(res.text).toContain('1 AI trace is still waiting to be deleted')
    expect(statusOf('erased')).toBe('in_progress')
    pending = {}
    expect((await complete('erased')).status).toBe(200)
    expect(statusOf('erased')).toBe('completed')
  })

  it('the count of another team is not given away', async () => {
    pending = { theirs: 3 }
    expect((await complete('theirs')).text).not.toContain('3 AI traces')
    expect(statusOf('theirs')).toBe('in_progress')
  })
})
