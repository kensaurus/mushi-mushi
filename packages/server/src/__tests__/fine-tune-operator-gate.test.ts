/**
 * Starting a fine-tune (POST /v1/admin/fine-tuning and /:id/submit) is for platform operators only
 * until the uploading key is recorded on the job (MB-111). An outside app's owner or admin gets 403,
 * and nothing is created or sent to OpenAI.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const OPERATOR = 'a000000a-0000-4000-8000-000000000000'
const ORG = '5000000a-0000-4000-8000-000000000000'
const P = '1000000a-0000-4000-8000-000000000000'
const JOB = '3000000a-0000-4000-8000-000000000000'

let db: FakeDb
let userId = 'owner'
const fetchMock = vi.fn(async () => Response.json({ id: 'x', status: 'queued' }))

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', userId)
    c.set('authMethod', 'jwt')
    await next()
  }
  return { jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass }
})

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => (k === 'MUSHI_OPERATOR_USER_IDS' ? OPERATOR : undefined) } }
  const { registerFineTuningRoutes } = await import('../../supabase/functions/api/routes/fine-tuning.ts')
  app = new Hono()
  registerFineTuningRoutes(app as never)
}, 60_000)

beforeEach(() => {
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
  db = makeFakeDb({
    projects: [{ id: P, name: 'App', slug: 'app', organization_id: ORG, owner_id: 'owner' }],
    organization_members: [
      { organization_id: ORG, user_id: 'owner', role: 'owner', created_at: '2026-01-01' },
      { organization_id: ORG, user_id: 'admin', role: 'admin', created_at: '2026-01-01' },
      { organization_id: ORG, user_id: OPERATOR, role: 'owner', created_at: '2026-01-01' },
    ],
    fine_tuning_jobs: [{ id: JOB, project_id: P, base_model: 'openai:gpt-4o-mini', status: 'exported', export_storage_path: `fine-tune/${P}/${JOB}.jsonl`, metrics: {} }],
  })
})

const post = (path: string, body: unknown = {}) =>
  app.request(path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-mushi-project-id': P }, body: JSON.stringify(body) })

describe('starting a fine-tune', () => {
  it.each(['owner', 'admin'])('is refused for an outside app’s %s, and nothing is created or sent', async (who) => {
    userId = who
    const jobs = db.table('fine_tuning_jobs').length
    const create = await post('/v1/admin/fine-tuning', { projectId: P })
    expect(create.status).toBe(403)
    const submit = await post(`/v1/admin/fine-tuning/${JOB}/submit`)
    expect(submit.status).toBe(403)
    expect(db.table('fine_tuning_jobs')).toHaveLength(jobs)
    expect(db.table('fine_tuning_jobs')[0]).toMatchObject({ status: 'exported' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('passes the gate for an operator', async () => {
    userId = OPERATOR
    expect((await post('/v1/admin/fine-tuning', { projectId: P })).status).not.toBe(403)
    expect((await post(`/v1/admin/fine-tuning/${JOB}/submit`)).status).not.toBe(403)
  })
})
