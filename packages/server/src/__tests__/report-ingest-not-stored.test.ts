/**
 * POST /v1/reports and /v1/reports/batch when the report could not be stored.
 * An SDK deletes a saved report on a 400 and keeps it on a 503, so the answer decides whether a
 * person's words are lost: 400 only when the report itself never fits, 503 for trouble on our side.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const P = '1000000a-0000-4000-8000-0000000000bb'
type DbError = { code: string; message: string }
let db: FakeDb
/** What the `reports` table answers to an insert; null stores it. */
let insertAnswer: () => DbError | null
const stored: string[] = []
const removed: string[] = []

const pass = vi.hoisted(() => async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
  c.set('projectId', '1000000a-0000-4000-8000-0000000000bb')
  await next()
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const logger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => logger }
  return { log: logger }
})
vi.mock('../../supabase/functions/_shared/webhook-middleware.ts', () => ({
  createWebhookMiddleware: () => ({}),
  ReplayAttackError: class extends Error {},
  RateLimitError: class extends Error {},
}))
vi.mock('../../supabase/functions/api/routes/cli-auth.ts', () => ({ claimIpRateLimit: async () => null, extractClientIp: () => '203.0.113.1' }))
vi.mock('../../supabase/functions/api/routes/ingest-sender-limit.ts', () => ({ claimSenderLimits: async () => null }))
vi.mock('../../supabase/functions/_shared/quota.ts', () => ({ checkIngestQuota: async () => ({ allowed: true }) }))
vi.mock('../../supabase/functions/_shared/background.ts', () => ({ runInBackground: (p: Promise<unknown>) => void p.catch(() => {}) }))
vi.mock('../../supabase/functions/_shared/anti-gaming.ts', () => ({ checkAntiGaming: async () => ({ allowed: true, flagged: false }), isOwnAutomationKey: () => false }))
vi.mock('../../supabase/functions/_shared/storage.ts', () => ({
  getStorageSettings: async () => null,
  getStorageAdapter: async () => ({
    upload: async ({ key }: { key: string }) => { stored.push(key); return { url: null, storagePath: `storage://supabase/screenshots/${key}` } },
    delete: async (key: string) => void removed.push(key),
  }),
}))

/** How the web SDKs in use up to core 1.52.1 decide to delete a saved report: by code and words, never by status. */
const deletedByInstalledSdks = ({ code, message }: { code: string; message: string }) =>
  /^(HTTP_4(00|13|22)|(INGEST|VALIDATION)_ERROR|PAYLOAD_TOO_LARGE|SERIALIZE_FAILED)$/.test(code) ||
  /invalid payload|description must be at least|validation/i.test(message)

// Letters, not digits: a number in the text is masked, and the same words twice are one report.
let words = 'a'
const report = (over: Record<string, unknown> = {}) => ({
  id: crypto.randomUUID(),
  category: 'bug',
  description: `The pay button does nothing ${(words += 'b')}`,
  environment: {
    userAgent: 'unit', platform: 'Win32', language: 'en', viewport: { width: 1, height: 1 },
    url: 'https://example.com/checkout', referrer: '', timestamp: new Date().toISOString(), timezone: 'UTC',
  },
  reporterToken: 'mushi_not-stored', // gitleaks:allow
  createdAt: new Date().toISOString(),
  ...over,
})

describe('a report that could not be stored', () => {
  let app: Hono
  beforeAll(async () => {
    ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
    const { registerPublicRoutes } = await import('../../supabase/functions/api/routes/public.ts')
    app = new Hono()
    registerPublicRoutes(app as never)
  })
  beforeEach(() => {
    stored.length = removed.length = 0
    insertAnswer = () => null
    db = makeFakeDb(
      { reports: [], processing_queue: [], usage_events: [], projects: [{ id: P }], project_settings: [] },
      { autoId: true, failWrite: (table, op) => (table === 'reports' && op === 'insert' ? insertAnswer() : null) },
    )
    ;(db as unknown as { rpc: unknown }).rpc = async () => ({ data: 1, error: null })
  })
  const send = async (path: string, body: unknown) => {
    const res = await app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    return { status: res.status, retryAfter: res.headers.get('Retry-After'), body: (await res.json()) as Record<string, any> }
  }
  const TIMEOUT: DbError = { code: '57014', message: 'canceling statement due to statement timeout' }
  const CHECK: DbError = { code: '23514', message: 'new row violates check constraint "reports_x_check"' }

  it.each<[string, DbError]>([
    ['a statement timeout', TIMEOUT],
    ['a full disk', { code: '53100', message: 'could not extend file' }],
    ['a column the migration has not added yet', { code: 'PGRST204', message: "Could not find the 'x' column" }],
    ['a NOT NULL column we do not fill', { code: '23502', message: 'null value in column "x"' }],
    ['a gateway page without a code', { code: '', message: '<html><title>522: Connection timed out</title></html>' }],
  ])('%s: 503, and no SDK deletes the report', async (_, error) => {
    insertAnswer = () => error
    const res = await send('/v1/reports', report())
    expect(res).toMatchObject({ status: 503, retryAfter: '30', body: { ok: false, error: { code: 'DB_ERROR' } } })
    expect(deletedByInstalledSdks(res.body.error)).toBe(false)
  })

  it.each<[string, DbError]>([
    ['a value outside a CHECK', CHECK],
    ['a character Postgres has no place for', { code: '22P05', message: 'unsupported Unicode escape sequence' }],
    ['a date that does not exist', { code: '22008', message: 'date/time field value out of range' }],
  ])('%s: 400, as it never fits', async (_, error) => {
    insertAnswer = () => error
    expect(await send('/v1/reports', report())).toMatchObject({ status: 400, retryAfter: null, body: { ok: false, error: { code: 'INGEST_ERROR' } } })
  })

  it('sent again after the timeout: stored once, and the picture of the first try is not left behind', async () => {
    const mine = report({ screenshotDataUrl: 'data:image/png;base64,AAAA' })
    insertAnswer = () => TIMEOUT
    expect((await send('/v1/reports', mine)).status).toBe(503)
    expect(stored).toHaveLength(1)
    expect(removed).toEqual(stored)
    insertAnswer = () => null
    expect((await send('/v1/reports', mine)).status).toBe(201)
    expect(removed).toHaveLength(1)
    expect(db.table('reports').map((r) => r.id)).toEqual([mine.id])
  })

  it('no answer from the database: the report may be stored after all, so its picture stays', async () => {
    insertAnswer = () => ({ code: '', message: 'upstream request timeout' })
    await send('/v1/reports', report({ screenshotDataUrl: 'data:image/png;base64,AAAA' }))
    expect(stored).toHaveLength(1)
    expect(removed).toEqual([])
  })

  describe('in a batch', () => {
    /** The inserts of a batch, in order. */
    const answers = (...list: Array<DbError | null>) => { insertAnswer = () => list.shift() ?? null }

    it('all of them, because of us: 503, and `results` is still there', async () => {
      answers(TIMEOUT, TIMEOUT)
      const res = await send('/v1/reports/batch', { reports: [report(), report()] })
      expect(res).toMatchObject({ status: 503, retryAfter: '30', body: { ok: false, error: { code: 'DB_ERROR' }, data: { sent: 0, failed: 2 } } })
      expect(res.body.data.results).toEqual(Array(2).fill({ ok: false, error: 'Failed to store report', retry: true }))
    })
    it('all of them, one because of us: 503, as sending again helps that one', async () => {
      answers(CHECK, TIMEOUT)
      expect((await send('/v1/reports/batch', { reports: [report(), report()] })).status).toBe(503)
    })
    it('all of them, for what is in them: 400 with the first reason', async () => {
      const res = await send('/v1/reports/batch', { reports: [{ ...report(), environment: {} }] })
      expect(res).toMatchObject({ status: 400, retryAfter: null, body: { ok: false, error: { code: 'INGEST_ERROR', message: expect.stringContaining('environment.') }, data: { sent: 0, failed: 1 } } })
    })
    it('some of them: 201 as before, and the one to send again says so', async () => {
      answers(null, TIMEOUT)
      const res = await send('/v1/reports/batch', { reports: [report(), report()] })
      expect(res).toMatchObject({ status: 201, body: { ok: true, data: { sent: 1, failed: 1 } } })
      expect(res.body.data.results.filter((r: { retry?: boolean }) => r.retry)).toHaveLength(1)
    })
  })
})
