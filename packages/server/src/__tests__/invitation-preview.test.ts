/**
 * GET /v1/invitations/preview says "not found" only for an invitation that is not there. When the
 * read itself failed, the person was told the same about a link that may be fine.
 */
import { beforeAll, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const TOKEN = 'a-made-up-token-for-this-test'
let db: FakeDb
let app: Hono

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (_c: unknown, next: () => Promise<void>) => next()
  return { jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass, timingSafeEqual: () => true, requireServiceRoleAuth: () => null }
})
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const { registerOrganizationRoutes } = await import('../../supabase/functions/api/routes/organizations.ts')
  app = new Hono()
  registerOrganizationRoutes(app as never)
})

const preview = async () => {
  const res = await app.request(`/v1/invitations/preview?token=${TOKEN}`)
  return { status: res.status, code: ((await res.json()) as { error?: { code: string } }).error?.code }
}

it('an invitation that is not there is not found', async () => {
  db = makeFakeDb({ invitations: [] })
  expect(await preview()).toEqual({ status: 404, code: 'NOT_FOUND' })
})

it('a read that failed is not "not found"', async () => {
  db = makeFakeDb({ invitations: [] }, { failRead: (table) => (table === 'invitations' ? 'the read failed' : null) })
  const answer = await preview()
  expect(answer.status).toBeGreaterThanOrEqual(500)
  expect(answer.code).not.toBe('NOT_FOUND')
})
