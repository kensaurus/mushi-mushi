/**
 * FILE: packages/server/src/__tests__/tester-magic-link-unavailable.test.ts
 * PURPOSE: POST /v1/tester/magic-link sent no email while the widget said
 *          "Check your email". It now says that email sign-in is not available. An
 *          installed widget shows `error.message` under its email field.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'

const generateLink = vi.fn(async () => ({ data: {}, error: null }))
const rpc = vi.fn(async () => ({ data: 1, error: null }))
const fakeDb = { rpc, auth: { admin: { generateLink } } }
const getServiceClient = vi.fn(() => fakeDb)

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => getServiceClient(), getUserClient: () => fakeDb }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  jwtAuth: async (_c: unknown, next: () => Promise<void>) => next(),
}))

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const { registerCommunityRoutes } = await import('../../supabase/functions/api/routes/community.ts')
  app = new Hono()
  registerCommunityRoutes(app as never)
})

beforeEach(() => vi.clearAllMocks())

const ask = (body: string) => app.request('/v1/tester/magic-link', { method: 'POST', headers: { 'content-type': 'application/json' }, body })

describe('POST /v1/tester/magic-link', () => {
  it('says email sign-in is not available, without using the database', async () => {
    const res = await ask(JSON.stringify({ email: 'someone@example.com' }))
    expect(res.status).toBe(410)
    const body = await res.json()
    expect(body).toMatchObject({ ok: false, error: { code: 'EMAIL_SIGN_IN_UNAVAILABLE' } })
    expect(body.error.message).toMatch(/not available, so no email was sent/)
    expect(generateLink).not.toHaveBeenCalled()
    expect(getServiceClient).not.toHaveBeenCalled()
    expect(rpc).not.toHaveBeenCalled()
  })

  it('answers every address and every body the same, and repeats none of it', async () => {
    const texts = await Promise.all(['{"email":"a@example.com"}', '{"email":"b@example.com"}', 'not json'].map(async (b) => (await ask(b)).text()))
    expect(new Set(texts).size).toBe(1)
    expect(texts[0]).not.toContain('example.com')
  })

  it('uses a status an installed widget shows at once: no retry, no "API is down", no key warning', async () => {
    const { status } = await ask('{}')
    expect(status).toBeGreaterThanOrEqual(400)
    expect(status).toBeLessThan(500)
    expect([401, 403, 429]).not.toContain(status)
  })
})
