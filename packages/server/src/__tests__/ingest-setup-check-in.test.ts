/**
 * GET /v1/sync/ingest-setup says where the last check-in came from to a private agent
 * key. The key inside an app gets what `mushi init` needs while it waits: the steps, the
 * time, and whether an app or a terminal checked in.
 */
import { Hono } from 'hono'
import { beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { checkInSource } from '../../../cli/src/heartbeat-wait.ts'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const P = '1000000a-0000-4000-8000-000000000000'
let db: FakeDb
let scopes: string[]

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/auth.ts', async () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('projectId', P)
    c.set('projectName', 'App')
    c.set('apiKeyScopes', scopes)
    await next()
  }
  return { ...(await vi.importActual<Record<string, unknown>>('../../supabase/functions/_shared/auth.ts')), apiKeyAuth: pass, adminOrApiKey: () => pass, requireApiKeyScope: () => pass }
})
vi.mock('../../supabase/functions/api/shared.ts', async (importOriginal) => ({ ...(await importOriginal<object>()), callerCanAccessProject: async () => ({ allowed: true }) }))

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const { registerSyncRoutes } = await import('../../supabase/functions/api/routes/sync.ts')
  app = new Hono()
  registerSyncRoutes(app as never)
})

const AT = '2026-12-20T09:00:00Z'
function checkedIn(last_seen_origin: string | null, last_seen_user_agent: string | null) {
  db = makeFakeDb({
    projects: [{ id: P, name: 'App', slug: 'app' }],
    reports: ['r1', 'r2', 'r3'].map((id) => ({ id, project_id: P, environment: {}, created_at: AT })),
    project_api_keys: [{ project_id: P, is_active: true, scopes: ['report:write'], last_seen_at: AT, last_seen_origin, last_seen_user_agent, last_seen_endpoint_host: 'api.example.com' }],
  })
}
async function read(path = '/v1/sync/ingest-setup') {
  const res = await app.request(path, { headers: path.includes('admin') ? { Origin: 'https://console.example.com' } : {} })
  expect(res.status).toBe(200)
  return ((await res.json()) as { data: Parameters<typeof checkInSource>[0] & Record<string, any> }).data
}

beforeEach(() => {
  scopes = ['report:write']
})

it.each([
  ['an app in a browser', 'https://staging.example.com', 'Mozilla/5.0 (X11)', null, 'app', 'app'],
  ['a native app', null, 'okhttp/4.12.0', null, 'app', 'app'],
  ['a server', null, '@mushi-mushi/node/1.2.0', null, 'app', 'app'],
  ['a terminal', null, 'node', null, 'node', 'terminal'],
  ['an app on this computer', 'http://localhost:5173', 'Mozilla/5.0 (X11)', 'http://localhost:5173', 'app', 'app'],
  ['a host that only starts like this computer', 'http://localhost.example.com', 'Mozilla/5.0', null, 'app', 'app'],
  ['an older SDK that said nothing', null, null, null, null, 'unknown'],
])('the key inside an app: %s', async (_name, origin, agent, shownOrigin, shownAgent, source) => {
  checkedIn(origin, agent)
  const data = await read()
  expect(data.diagnostic).toMatchObject({ last_sdk_seen_at: AT, last_sdk_origin: shownOrigin, last_sdk_user_agent: shownAgent, last_sdk_endpoint_host: null })
  expect([checkInSource(data), data.ready, data.recent_report_count]).toEqual([source, true, 1])
})

it.each(['/v1/sync/ingest-setup', `/v1/admin/projects/${P}/ingest-setup`])('a private agent key and the console get all of it: %s', async (path) => {
  scopes = ['mcp:read']
  checkedIn('https://staging.example.com', 'Mozilla/5.0 (X11)')
  const data = await read(path)
  expect(data.diagnostic).toMatchObject({ last_sdk_origin: 'https://staging.example.com', last_sdk_user_agent: 'Mozilla/5.0 (X11)', last_sdk_endpoint_host: 'api.example.com' })
  expect(data.recent_report_count).toBe(3)
})
