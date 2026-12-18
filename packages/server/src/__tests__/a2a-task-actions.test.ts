/**
 * The A2A action routes, `{id}:cancel` and `{id}:subscribe`, on the real Hono router. Written as
 * `:id{[^:]+}:cancel` they matched no request (Hono reads a `:` after a parameter as another
 * parameter), so cancelling an A2A task answered 404 to everyone.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const P = '1000000a-0000-4000-8000-000000000000'
const JOB = '4000000a-0000-4000-8000-000000000000'
let db: FakeDb

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', 'user-1')
    c.set('authMethod', 'jwt')
    await next()
  }
  return { jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass }
})
vi.mock('../../supabase/functions/api/shared.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  callerCanAccessProject: async () => ({ allowed: true, role: 'owner' }),
}))

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const { registerA2ATaskRoutes } = await import('../../supabase/functions/api/routes/a2a-tasks.ts')
  app = new Hono()
  registerA2ATaskRoutes(app as never)
})

beforeEach(() => {
  db = makeFakeDb({
    fix_dispatch_jobs: [{ id: JOB, project_id: P, report_id: null, status: 'queued', created_at: '2026-12-18T00:00:00Z' }],
  })
})

const json = async (res: Response) => (await res.json().catch(() => null)) as { id?: string; error?: { code: string }; status?: { state?: string } } | null

describe('A2A task action routes', () => {
  it('POST {id}:cancel cancels the task', async () => {
    const res = await app.request(`/v1/a2a/tasks/${JOB}:cancel`, { method: 'POST' })
    expect(res.status).toBe(200)
    expect((await json(res))?.id).toBe(JOB)
    expect(db.table('fix_dispatch_jobs')[0]).toMatchObject({ status: 'cancelled' })
  })

  it('cancelling twice is a 409, an unknown task a 404 from the handler, not the router', async () => {
    await app.request(`/v1/a2a/tasks/${JOB}:cancel`, { method: 'POST' })
    const again = await app.request(`/v1/a2a/tasks/${JOB}:cancel`, { method: 'POST' })
    expect(again.status).toBe(409)
    const unknown = await app.request('/v1/a2a/tasks/5000000a-0000-4000-8000-000000000000:cancel', { method: 'POST' })
    expect(unknown.status).toBe(404)
    expect((await json(unknown))?.error?.code).toBe('NOT_FOUND')
  })

  it('GET {id} still reads the task, and GET {id}:subscribe reaches the stream, not the read', async () => {
    const read = await app.request(`/v1/a2a/tasks/${JOB}`)
    expect(read.status).toBe(200)
    expect((await json(read))?.id).toBe(JOB)
    const unknown = await app.request('/v1/a2a/tasks/5000000a-0000-4000-8000-000000000000:subscribe')
    expect(unknown.status).toBe(404)
    expect((await json(unknown))?.error?.code).toBe('NOT_FOUND')
    const plainRead = await app.request('/v1/a2a/tasks/5000000a-0000-4000-8000-000000000000')
    expect((await json(plainRead))?.error?.code).toBe('NOT_FOUND')
  })

  it('the old literal pattern is not a path anyone can call', async () => {
    const res = await app.request('/v1/a2a/tasks/:id{[^:]+}:cancel', { method: 'POST' })
    expect(res.status).toBe(404)
    expect(db.table('fix_dispatch_jobs')[0]).toMatchObject({ status: 'queued' })
  })
})
