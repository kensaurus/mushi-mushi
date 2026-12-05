/**
 * Report ingest (POST /v1/reports, /v1/reports/batch, ingestReport):
 * - A body that is not JSON gets 400 INVALID_JSON, the same as the other
 *   ingest routes (events, discovery, spans). An unexpected failure gets 500
 *   with a fixed message; the exception text stays in the server log.
 * - An ingest key belongs to one project, so the report's project is the
 *   key's: a body may leave projectId out (it is filled in from the key) or
 *   repeat the key's project; any other value is refused.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import { reportProjectFromKey } from '../../supabase/functions/_shared/schemas.ts'

const P = '1000000a-0000-4000-8000-000000000000'
let db: FakeDb
let dbThrows: Error | null = null

// What ingestReport hands to reportSubmissionSchema. The wrapped safeParse
// records its input and stops ingest right there, so these tests see the
// validated body without running the rest of the pipeline.
const schemaInputs = vi.hoisted(() => [] as Array<Record<string, unknown>>)
vi.mock('../../supabase/functions/_shared/schemas.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../supabase/functions/_shared/schemas.ts')>()
  const stop = (input: Record<string, unknown>) => {
    schemaInputs.push(input)
    return { success: false, error: { issues: [{ path: ['stop'], code: 'custom', message: 'stopped by test' }] } }
  }
  return {
    ...real,
    reportSubmissionSchema: new Proxy(real.reportSubmissionSchema, {
      get: (target, prop, receiver) => (prop === 'safeParse' ? stop : Reflect.get(target, prop, receiver)),
    }),
  }
})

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

describe('reportProjectFromKey', () => {
  it('uses the key’s project when the body leaves projectId out', () => {
    for (const v of [undefined, null, '']) expect(reportProjectFromKey(P, v)).toEqual({ ok: true, projectId: P })
  })

  it('accepts the key’s own project', () => {
    expect(reportProjectFromKey(P, P)).toEqual({ ok: true, projectId: P })
  })

  it('refuses any other project, whatever its type', () => {
    for (const v of ['2000000b-0000-4000-8000-000000000000', 'other', 42, {}]) {
      const r = reportProjectFromKey(P, v)
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.error).toMatch(/^projectId: does not match the API key's project/)
    }
  })
})

describe('ingestReport takes the project from the key', () => {
  const body = {
    category: 'bug',
    description: 'The save button on the settings page does nothing.',
    reporterToken: 'ingest-project-test',
    createdAt: '2026-12-02T00:00:00Z',
    environment: { url: 'https://example.test/', userAgent: 't', platform: 'web', language: 'en', viewport: { width: 1, height: 1 }, referrer: '', timestamp: '2026-12-02T00:00:00Z', timezone: 'UTC' },
  }
  const ingest = async (b: Record<string, unknown>) => {
    schemaInputs.length = 0
    const { ingestReport } = await import('../../supabase/functions/api/helpers.ts')
    return ingestReport(db as never, P, b)
  }

  it('fills projectId in from the key when the body leaves it out', async () => {
    const r = await ingest(body)
    expect(schemaInputs).toHaveLength(1)
    expect(schemaInputs[0].projectId).toBe(P)
    expect(r).toEqual({ ok: false, error: 'stop: stopped by test' })
  })

  it('keeps a body projectId that is the key’s project', async () => {
    await ingest({ ...body, projectId: P })
    expect(schemaInputs[0].projectId).toBe(P)
  })

  it('refuses another project before validating or storing anything', async () => {
    const r = await ingest({ ...body, projectId: '2000000b-0000-4000-8000-000000000000' })
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/^projectId: does not match the API key's project/)
    expect(schemaInputs).toHaveLength(0)
  })
})

describe('ingestReport keeps the test-sample mark for the console only', () => {
  const body = {
    category: 'bug',
    description: 'The save button on the settings page does nothing.',
    reporterToken: 'ingest-sample-test',
    metadata: { source: 'admin_test_report', page: 'settings' },
  }
  const ingest = async (opts?: { skipAntiGaming?: boolean }) => {
    schemaInputs.length = 0
    const { ingestReport } = await import('../../supabase/functions/api/helpers.ts')
    await ingestReport(db as never, P, body, opts)
    return schemaInputs[0].metadata
  }

  it('drops the mark from a report sent with an SDK key, and keeps the rest', async () => {
    expect(await ingest()).toEqual({ page: 'settings' })
  })

  it("keeps it on the console's own test report", async () => {
    expect(await ingest({ skipAntiGaming: true })).toEqual({ source: 'admin_test_report', page: 'settings' })
  })
})
