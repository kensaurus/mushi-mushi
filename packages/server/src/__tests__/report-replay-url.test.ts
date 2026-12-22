/**
 * GET /v1/admin/reports/:id/replay-url. A replay path that is not the app's, and a replay file that is
 * gone, are answers (404), not storage failures. Every other failed signature stays an error with its
 * reason (Sentry MUSHI-MUSHI-SERVER-4T: a refused path was logged as "Replay signed URL failed").
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const P = '1000000f-0000-4000-8000-000000000001'
const OTHER = '1000000f-0000-4000-8000-000000000002'
const R = '2000000f-0000-4000-8000-000000000001'
const USER = '3000000f-0000-4000-8000-000000000001'
const own = `storage://supabase/screenshots/${P}/replays/a1.json`

let db: FakeDb
let signed: string[]
let answer: { data: { signedUrl: string } | null; error: { message: string; status?: number; statusCode?: string } | null }
const logs = vi.hoisted(() => ({ warn: [] as unknown[][], error: [] as unknown[][] }))

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const log = { info: () => {}, warn: (...a: unknown[]) => void logs.warn.push(a), error: (...a: unknown[]) => void logs.error.push(a), debug: () => {}, child: () => log }
  return { log }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', USER)
    c.set('authMethod', 'apiKey')
    c.set('projectId', P)
    c.set('isOrgScopedKey', false)
    await next()
  }
  return { jwtAuth: pass, adminOrApiKey: () => pass, apiKeyAuth: pass }
})
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: async () => {} }))

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = {
    env: { get: (k: string) => (k === 'SUPABASE_URL' ? 'https://x.supabase.co' : k === 'SUPABASE_SERVICE_ROLE_KEY' ? 'srk' : undefined) },
  }
  const { registerReportsRoutes } = await import('../../supabase/functions/api/routes/reports.ts')
  app = new Hono()
  registerReportsRoutes(app as never)
}, 60_000)

beforeEach(() => {
  signed = []
  logs.warn.length = 0
  logs.error.length = 0
  answer = { data: { signedUrl: 'https://x.supabase.co/storage/v1/object/sign/screenshots/a1.json?token=t' }, error: null }
})

async function replayUrl(replayPath: string) {
  db = makeFakeDb({
    projects: [{ id: P, name: 'App', owner_id: USER }],
    reports: [{ id: R, project_id: P, custom_metadata: { replayPath } }],
  })
  ;(db as unknown as { storage: unknown }).storage = { from: () => ({ createSignedUrl: async (key: string) => (signed.push(key), answer) }) }
  const res = await app.request(`/v1/admin/reports/${R}/replay-url`)
  return { status: res.status, body: (await res.json()) as { data?: { url: string }; error?: { code: string } } }
}
const replayErrors = () => logs.error.filter((l) => l[0] === 'Replay signed URL failed')

describe('GET /v1/admin/reports/:id/replay-url', () => {
  it("signs the app's own replay", async () => {
    const res = await replayUrl(own)
    expect(res.status).toBe(200)
    expect(res.body.data!.url).toContain('/object/sign/')
    expect(signed).toEqual([`${P}/replays/a1.json`])
  })

  it.each([`storage://supabase/screenshots/${OTHER}/replays/a1.json`, `storage://supabase/voice-intake/${P}/a1.webm`, 'https://evil.example/a1.json'])(
    "refuses %s without asking storage: a 404 and a warning, not a storage failure",
    async (path) => {
      const res = await replayUrl(path)
      expect(res.status).toBe(404)
      expect(res.body.error!.code).toBe('NOT_FOUND')
      expect(signed).toEqual([])
      expect(replayErrors()).toEqual([])
      expect(logs.warn).toContainEqual(['Replay not available', { reportId: R, why: 'not_own' }])
    },
  )

  it('a replay whose file is gone is a 404 too', async () => {
    answer = { data: null, error: { message: 'Object not found', status: 400, statusCode: '404' } }
    expect((await replayUrl(own)).status).toBe(404)
    expect(replayErrors()).toEqual([])
    expect(logs.warn).toContainEqual(['Replay not available', { reportId: R, why: 'gone' }])
  })

  it.each([
    ['storage is down', { message: 'upstream timed out', status: 504, statusCode: '504' }],
    ['the bucket is missing', { message: 'Bucket not found', status: 400, statusCode: '404' }],
    ['storage refuses', { message: 'Invalid JWT', status: 400, statusCode: '403' }],
  ])('stays a 502 and an error with its reason when %s', async (_what, error) => {
    answer = { data: null, error }
    const res = await replayUrl(own)
    expect(res.status).toBe(502)
    expect(res.body.error!.code).toBe('STORAGE_ERROR')
    expect(replayErrors()).toEqual([['Replay signed URL failed', { reportId: R, error: error.message }]])
  })
})
