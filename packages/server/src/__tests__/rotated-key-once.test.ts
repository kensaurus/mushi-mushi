/**
 * A rotated app key is shown once, in the first answer, and is stored nowhere in plain text. A
 * repeat of the same request rotates nothing: it says that the key was already rotated and which
 * key to rotate to get a usable one.
 */
import { afterAll, beforeEach, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const PROJECT = '11111111-1111-4111-8111-111111111111'
const KEY_ID = '22222222-2222-4222-8222-222222222222'
const REPEAT = '33333333-3333-4333-8333-333333333333'
let db: FakeDb

vi.stubGlobal('Deno', { env: { get: () => undefined } })
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: async () => {} }))
vi.mock('../../supabase/functions/_shared/audit-required.ts', async (original) => ({ ...(await original<object>()), requireAudit: async () => null }))
vi.mock('../../supabase/functions/_shared/product-events.ts', () => ({ emitProductEvent: () => {} }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: () => {}, reportMessage: () => {}, ensureSentry: () => {} }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => { c.set('userId', 'owner'); c.set('authMethod', 'jwt'); await next() }
  return { jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass }
})
vi.mock('../../supabase/functions/api/shared.ts', async (original) => ({
  ...(await original<object>()),
  callerCanAccessProject: async () => ({ allowed: true, role: 'owner' }),
}))
afterAll(() => vi.unstubAllGlobals())

beforeEach(() => {
  db = makeFakeDb({
    projects: [{ id: PROJECT, name: 'Shop' }],
    project_api_keys: [{ id: KEY_ID, project_id: PROJECT, key_prefix: 'mushi_old111', label: 'app', scopes: ['report:write'], is_active: true }],
    request_idempotency: [],
  })
})

const rotate = async (body: object, header = REPEAT) => {
  const { registerProjectKeysRoutes } = await import('../../supabase/functions/api/routes/project-keys.ts')
  const app = new Hono()
  registerProjectKeysRoutes(app as never)
  const res = await app.request(`/v1/admin/projects/${PROJECT}/keys/rotate`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...(header ? { 'Idempotency-Key': header } : {}) }, body: JSON.stringify(body),
  })
  return { status: res.status, replayed: res.headers.get('Idempotency-Replayed'), body: await res.json() }
}

it('the first answer has the key, no table has it, a repeat says how to go on', async () => {
  const first = await rotate({ key_id: KEY_ID })
  expect(first.status).toBe(201)
  const { key, id, prefix } = first.body.data
  expect(key).toMatch(/^mushi_[0-9a-f]{32}$/)
  expect(db.table('request_idempotency')).toHaveLength(1)
  expect(JSON.stringify(db.tables)).not.toContain(key)

  const again = await rotate({ key_id: KEY_ID })
  expect(again).toMatchObject({ status: 409, replayed: 'true', body: { ok: false, error: { code: 'KEY_ALREADY_ROTATED', new_key_id: id, new_key_prefix: prefix } } })
  expect(again.body.error.message).toContain(`(${prefix}…) was shown once`)
  expect(JSON.stringify(again)).not.toContain(key)
  // The repeat changed nothing: one old key off, one new key on.
  expect(db.table('project_api_keys').map((k) => k.is_active)).toEqual([false, true])

  // And what the answer says works.
  const next = await rotate({ key_id: again.body.error.new_key_id }, '44444444-4444-4444-8444-444444444444')
  expect(next.status).toBe(201)
  expect(next.body.data.key).not.toBe(key)
})

it('a refusal is repeated as it was', async () => {
  const wrong = { key_id: '55555555-5555-4555-8555-555555555555' }
  const first = await rotate(wrong)
  expect(first.status).toBe(404)
  expect(await rotate(wrong)).toEqual({ ...first, replayed: 'true' })
})
