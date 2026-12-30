/**
 * ADR 0139: fix-verifier moves a report an acceptance check or a quiet signal proved to `verified`
 * without telling the reporter (live-proof.ts). The reporter's own "Yes, it works" must still count:
 * mushi_apply_reporter_feedback answers ALREADY_APPLIED on a `verified` row, so the reply route
 * stamps verified_at once and sends the same "thanks for confirming" it sends for a fixed report.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb, type Row } from './__stubs__/fake-supabase.ts'

const P = '1000000d-0000-4000-8000-000000000000'
const TOKEN = 'rk1_' + 'c'.repeat(64)
const REPORT = '1f000000-0000-4000-8000-000000000001'
let db: FakeDb
const createNotification = vi.fn(async () => ({ sent: ['in_app'], skipped: [], failed: [] }))

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const child = () => logger
  const logger = { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn(), child }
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
vi.mock('../../supabase/functions/api/routes/reporter-auth.ts', () => ({
  resolveReporterAuth: async () => ({ ok: true, tokenHash: TOKEN }),
}))
vi.mock('../../supabase/functions/_shared/notifications.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createNotification: (...a: unknown[]) => createNotification(...(a as [])),
}))

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const { registerPublicRoutes } = await import('../../supabase/functions/api/routes/public.ts')
  app = new Hono()
  registerPublicRoutes(app as never)
})

const AUTO = { resolution: { kind: 'acceptance', at: '2026-12-08T00:00:00.000Z', by: 'fix-verifier' } }

function seed(row: Row) {
  db = makeFakeDb(
    { reports: [{ id: REPORT, project_id: P, reporter_token_hash: TOKEN, ...row }], report_comments: [] },
    {
      autoId: true,
      // The RPC as migrated: a `verified` row answers ALREADY_APPLIED to "confirms".
      rpc: (fn) => (fn === 'mushi_apply_reporter_feedback' ? { ok: true, code: 'ALREADY_APPLIED', report_id: REPORT, status: 'verified' } : null),
    },
  )
}

const confirm = () =>
  app.request(`/v1/reporter/reports/${REPORT}/reply`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ feedback_signal: 'confirms' }),
  })

describe('a reporter says the fix does not work', () => {
  it.each([
    ['reply', { feedback_signal: 'not_fixed' }],
    ['reopen', {}],
  ])('by %s: a "fixed" that has not reached them yet is withdrawn', async (path, body) => {
    const about = { report_id: REPORT, project_id: P, reporter_token_hash: TOKEN, notification_type: 'fixed' }
    db = makeFakeDb(
      {
        reports: [{ id: REPORT, project_id: P, reporter_token_hash: TOKEN, status: 'fixed' }],
        report_comments: [],
        reporter_notifications: [{ id: 'n1', ...about, status: 'held' }],
        notification_deliveries: [{ id: 'd1', ...about, channel: 'email', status: 'deferred' }],
      },
      { autoId: true, rpc: (fn) => (fn === 'mushi_apply_reporter_feedback' ? { ok: true, code: 'REOPENED', report_id: REPORT, child_report_id: '1f000000-0000-4000-8000-000000000002', status: 'reopened' } : null) },
    )
    const res = await app.request(`/v1/reporter/reports/${REPORT}/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    expect(res.status).toBeLessThan(300)
    expect(db.table('reporter_notifications')[0].status).toBe('discarded')
    expect(db.table('notification_deliveries')[0].status).toBe('skipped')
    // "Reopened" is about the new report that carries their words on.
    expect(createNotification.mock.calls.map((c) => (c as unknown[]).slice(2, 5))).toEqual([['1f000000-0000-4000-8000-000000000002', TOKEN, 'reopened']])
    // Their own answer must not come back to them as something unread.
    expect((createNotification.mock.calls[0] as unknown[])[5]).toMatchObject({ byReporter: true })
  })
})

const verifiedNotices = () => createNotification.mock.calls.filter((c) => (c as unknown[])[4] === 'verified')

beforeEach(() => createNotification.mockClear())

describe('an answer given with one press', () => {
  it('is stored as its code and read as words in the language of their device', async () => {
    seed({ status: 'verified', verified_at: null, custom_metadata: AUTO, environment: { language: 'ja-JP' } })
    expect((await (await confirm()).json()).data.comment.body).toBe('はい、直りました。')
    expect(db.table('report_comments')[0]).toMatchObject({ body: '[confirms]', feedback_signal: 'confirms' })
    const read = await app.request(`/v1/reporter/reports/${REPORT}/comments`)
    expect((await read.json()).data.comments.map((c: { body: string }) => c.body)).toEqual(['はい、直りました。'])
  })
})

describe('a reporter confirms a report Mushi Mushi already confirmed', () => {
  it('stamps verified_at once and thanks them', async () => {
    seed({ status: 'verified', verified_at: null, custom_metadata: AUTO })
    const res = await confirm()
    expect(res.status).toBeLessThan(300)
    expect(db.table('reports')[0].verified_at).toEqual(expect.any(String))
    expect(verifiedNotices()).toHaveLength(1)
    expect((verifiedNotices()[0] as unknown[])[5]).toMatchObject({ byReporter: true })
    // A second tap changes nothing and thanks nobody again.
    const stamped = db.table('reports')[0].verified_at
    await confirm()
    expect(db.table('reports')[0].verified_at).toBe(stamped)
    expect(verifiedNotices()).toHaveLength(1)
  })

  it('a report a person or a re-check verified is left as it was', async () => {
    for (const row of [
      { status: 'verified', verified_at: '2026-12-07T00:00:00.000Z', custom_metadata: AUTO },
      { status: 'verified', verified_at: null, custom_metadata: { resolution: { kind: 'ai_rescan' } } },
    ]) {
      seed(row)
      await confirm()
      expect(db.table('reports')[0].verified_at).toBe(row.verified_at)
      expect(verifiedNotices()).toHaveLength(0)
    }
  })
})
