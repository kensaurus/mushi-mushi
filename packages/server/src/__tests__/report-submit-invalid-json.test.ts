/**
 * POST /v1/reports and /v1/reports/batch with a body that is not JSON.
 *
 * The single-report route caught the parse error in its catch-all and logged
 * "Unhandled report submission error" with a 500 (Sentry
 * MUSHI-MUSHI-SERVER-4E, 2026-12-02). The batch route let it escape the
 * handler. A malformed body is the client's mistake: both answer 400
 * INVALID_JSON and log nothing as an error.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const P = '1000000a-0000-4000-8000-000000000000'
let db: FakeDb
const logError = vi.fn()

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const child = () => logger
  const logger = { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: logError, child }
  return { log: logger, createLogger: () => logger }
})
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('projectId', P)
    await next()
  }
  return { jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass }
})
vi.mock('../../supabase/functions/_shared/webhook-middleware.ts', () => {
  class ReplayAttackError extends Error {}
  class RateLimitError extends Error {}
  return { createWebhookMiddleware: () => ({}), ReplayAttackError, RateLimitError }
})
vi.mock('../../supabase/functions/api/routes/cli-auth.ts', () => ({
  claimIpRateLimit: async () => null,
  extractClientIp: () => '203.0.113.1',
}))

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const { registerPublicRoutes } = await import('../../supabase/functions/api/routes/public.ts')
  app = new Hono()
  registerPublicRoutes(app as never)
})

beforeEach(() => {
  db = makeFakeDb({}, { autoId: true })
  logError.mockClear()
})

async function post(path: string, body: string) {
  const res = await app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
  })
  return { status: res.status, json: (await res.json()) as { ok: boolean; error?: { code: string } } }
}

describe('report submission with a malformed body', () => {
  it('POST /v1/reports answers 400 INVALID_JSON and logs no error', async () => {
    const out = await post('/v1/reports', '{"description": "x", oops}')
    expect(out.status).toBe(400)
    expect(out.json).toMatchObject({ ok: false, error: { code: 'INVALID_JSON' } })
    expect(logError).not.toHaveBeenCalledWith('Unhandled report submission error', expect.anything())
  })

  it('POST /v1/reports/batch answers 400 INVALID_JSON', async () => {
    const out = await post('/v1/reports/batch', '{"reports": [')
    expect(out.status).toBe(400)
    expect(out.json).toMatchObject({ ok: false, error: { code: 'INVALID_JSON' } })
  })

  it('POST /v1/reports/batch with a JSON null body is a validation error, not a crash', async () => {
    const out = await post('/v1/reports/batch', 'null')
    expect(out.status).toBe(400)
    expect(out.json).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } })
  })
})
