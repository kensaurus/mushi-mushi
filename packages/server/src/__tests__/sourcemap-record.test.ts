/**
 * POST /v1/sourcemaps keeps a map's name, hash and size, never its content, so
 * a caller may send the size alone instead of the file.
 */
import { beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const P = '10000000-0000-4000-8000-000000000001'
let db: FakeDb

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/storage.ts', () => ({ getStorageAdapter: async () => ({}), getStorageSettings: async () => null }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/auth.ts', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('../../supabase/functions/_shared/auth.ts')),
  apiKeyAuth: async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('projectId', P)
    c.set('apiKeyScopes', ['ci:ingest', 'mcp:write', 'report:write'])
    c.set('apiKeyBrowserSignals', { last_seen_origin: null, browser_seen_at: null })
    await next()
  },
}))

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const { registerPublicRoutes } = await import('../../supabase/functions/api/routes/public.ts')
  app = new Hono()
  registerPublicRoutes(app as never)
}, 30_000)
beforeEach(() => { db = makeFakeDb({ sourcemaps: [] }, { rpc: () => 1 }) })

const post = async (extra: Record<string, string | File>) => {
  const form = new FormData()
  for (const [k, v] of Object.entries({ filename: 'app.js.map', release: '1.4.2', sha256: 'a'.repeat(64), ...extra })) form.set(k, v)
  return (await app.request('/v1/sourcemaps', { method: 'POST', body: form })).status
}
const size = () => db.tables.sourcemaps![0]?.size_bytes

it('takes the size without the file', async () => {
  expect(await post({ size_bytes: '2048' })).toBe(201)
  expect(size()).toBe(2048)
})

it('a file still counts for itself', async () => {
  expect(await post({ file: new File(['abc'], 'app.js.map'), size_bytes: '2048' })).toBe(201)
  expect(size()).toBe(3)
})

it.each(['-1', '1.5', 'big', '', '99999999999999999999'])('refuses the size %j', async (size_bytes) => {
  expect(await post({ size_bytes })).toBe(400)
  expect(db.tables.sourcemaps).toEqual([])
})
