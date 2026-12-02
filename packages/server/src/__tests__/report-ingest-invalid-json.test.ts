/**
 * POST /v1/reports and /v1/reports/batch answer a body that is not JSON with
 * 400 INVALID_JSON, the same as the other ingest routes (events, discovery,
 * spans). An unexpected failure answers 500 with a fixed message; the
 * exception text stays in the server log.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const P = '1000000a-0000-4000-8000-000000000000'
let db: FakeDb
let dbThrows: Error | null = null

vi.mock('../../supabase/functions/_shared/db.ts', () => ({
  getServiceClient: () => {
    if (dbThrows) throw dbThrows
    return db
  },
}))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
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
  db = makeFakeDb({ reports: [] }, { autoId: true })
  dbThrows = null
})

const post = (path: string, body: string) =>
  app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body })

describe('report ingest with a body that is not JSON', () => {
  it('POST /v1/reports answers 400 INVALID_JSON without the parser message', async () => {
    const res = await post('/v1/reports', '{"description": "cut off", "environment": {')
    expect(res.status).toBe(400)
    const text = await res.text()
    expect(JSON.parse(text)).toEqual({ ok: false, error: { code: 'INVALID_JSON', message: 'Body must be valid JSON' } })
    expect(text).not.toMatch(/SyntaxError|position \d+/)
  })

  it('POST /v1/reports/batch answers 400 INVALID_JSON', async () => {
    const res = await post('/v1/reports/batch', '{"reports": [')
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ ok: false, error: { code: 'INVALID_JSON', message: 'Body must be valid JSON' } })
  })
})

describe('report ingest on an unexpected failure', () => {
  it('answers 500 with a fixed message, not the exception text', async () => {
    dbThrows = new Error('internal detail: relation "reports" connection string host-xyz')
    const res = await post('/v1/reports', JSON.stringify({ projectId: P, description: 'a valid report' }))
    expect(res.status).toBe(500)
    const text = await res.text()
    expect(JSON.parse(text)).toEqual({
      ok: false,
      error: { code: 'INTERNAL_ERROR', message: 'The report could not be saved. Try again.' },
    })
    expect(text).not.toContain('internal detail')
  })
})
