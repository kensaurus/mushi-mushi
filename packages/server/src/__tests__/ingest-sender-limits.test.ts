/**
 * Report ingest, for the holders of an app's public key:
 * - A2: one IP, or one device's reporter token, can't use up the app's per-minute burst or its day.
 *   A new token from the same IP doesn't help. A batch counts every report in it.
 * - A4: an app over its quota answers 402 with the reason only; the plan, the counts and the reset
 *   date are for the app's own tooling (a private key).
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const P = '1000000a-0000-4000-8000-000000000000'
let db: FakeDb
let scopes: string[] | undefined
let quota: Record<string, unknown>

// ingestReport stops at its schema: these tests are about what happens before it.
vi.mock('../../supabase/functions/_shared/schemas.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../supabase/functions/_shared/schemas.ts')>()
  return {
    ...real,
    reportSubmissionSchema: new Proxy(real.reportSubmissionSchema, {
      get: (t, prop, r) => (prop === 'safeParse' ? () => ({ success: false, error: { issues: [{ path: ['stop'], code: 'custom', message: 'stopped' }] } }) : Reflect.get(t, prop, r)),
    }),
  }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('projectId', P)
    c.set('apiKeyScopes', scopes)
    await next()
  }
  return { jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass }
})
vi.mock('../../supabase/functions/_shared/webhook-middleware.ts', () => {
  class ReplayAttackError extends Error {}
  class RateLimitError extends Error {}
  return { createWebhookMiddleware: () => ({}), ReplayAttackError, RateLimitError }
})
vi.mock('../../supabase/functions/api/routes/cli-auth.ts', () => ({ claimIpRateLimit: async () => null, extractClientIp: () => '203.0.113.1' }))
vi.mock('../../supabase/functions/_shared/quota.ts', () => ({ checkIngestQuota: async () => quota }))

const { claimSenderLimits, SENDER_LIMITS } = await import('../../supabase/functions/api/routes/ingest-sender-limit.ts')

/** Both claim functions on Postgres, by actor and scope: P0001 past the cap. */
function counter() {
  const counts = new Map<string, number>()
  return async (fn: string, args: Record<string, unknown>) => {
    const app = fn === 'report_ingest_rate_limit_claim'
    if (!app && fn !== 'scoped_rate_limit_claim') return { data: null, error: null }
    const key = app ? `app ${args.p_project_id}` : `${args.p_user_id} ${args.p_scope}`
    const n = counts.get(key) ?? 0
    if (n >= ((app ? args.p_max_per_minute : args.p_max_per_window) as number)) return { data: null, error: { code: 'P0001', message: 'rate_limit_exceeded: scope=x' } }
    counts.set(key, n + 1)
    return { data: n + 1, error: null }
  }
}

const IP_MINUTE = SENDER_LIMITS.find((l) => l.by === 'ip' && l.window === '1 minute')!.max
const TOKEN_MINUTE = SENDER_LIMITS.find((l) => l.by === 'token' && l.window === '1 minute')!.max

describe('claimSenderLimits', () => {
  it('one device: refused past its per-minute cap, with a minute to wait', async () => {
    const rpc = counter()
    for (let i = 0; i < TOKEN_MINUTE; i++) expect(await claimSenderLimits({ rpc }, P, `10.0.0.${i}`, ['tok-a'])).toBeNull()
    expect(await claimSenderLimits({ rpc }, P, '10.0.1.1', ['tok-a'])).toMatchObject({ retryAfterSeconds: 60 })
  })

  it('one IP: a new token each time does not get past the IP cap', async () => {
    const rpc = counter()
    for (let i = 0; i < IP_MINUTE; i++) expect(await claimSenderLimits({ rpc }, P, '198.51.100.7', [`tok-${i}`])).toBeNull()
    expect(await claimSenderLimits({ rpc }, P, '198.51.100.7', ['tok-new'])).not.toBeNull()
    // Another sender is not held up by it.
    expect(await claimSenderLimits({ rpc }, P, '198.51.100.8', ['tok-other'])).toBeNull()
  })

  it('the caps are per app', async () => {
    const rpc = counter()
    for (let i = 0; i < TOKEN_MINUTE; i++) await claimSenderLimits({ rpc }, P, '10.1.0.1', ['tok-b'])
    expect(await claimSenderLimits({ rpc }, '2000000b-0000-4000-8000-000000000000', '10.1.0.1', ['tok-b'])).toBeNull()
  })

  it('a batch counts every report in it', async () => {
    const rpc = counter()
    expect(await claimSenderLimits({ rpc }, P, '10.2.0.1', Array(TOKEN_MINUTE).fill('tok-c'))).toBeNull()
    expect(await claimSenderLimits({ rpc }, P, '10.2.0.2', ['tok-c'])).not.toBeNull()
  })

  it('fails closed on an unexpected error, open only while the function is missing', async () => {
    expect(await claimSenderLimits({ rpc: async () => ({ error: { code: '57014', message: 'canceling statement due to statement timeout' } }) }, P, '10.3.0.1', ['t'])).toMatchObject({ retryAfterSeconds: 30 })
    expect(await claimSenderLimits({ rpc: async () => ({ error: { code: '42883', message: 'function public.scoped_rate_limit_claim does not exist' } }) }, P, '10.3.0.1', ['t'])).toBeNull()
  })
})

describe('the ingest routes', () => {
  let app: Hono
  beforeAll(async () => {
    ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
    const { registerPublicRoutes } = await import('../../supabase/functions/api/routes/public.ts')
    app = new Hono()
    registerPublicRoutes(app as never)
  })
  beforeEach(() => {
    db = makeFakeDb({ reports: [], project_settings: [] }, { autoId: true })
    ;(db as unknown as { rpc: unknown }).rpc = counter()
    scopes = undefined
    quota = { allowed: true }
  })
  const send = (path: string, body: unknown, ip = '192.0.2.10') =>
    app.request(path, { method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip }, body: JSON.stringify(body) })

  it('POST /v1/reports: one device past its cap gets 429 with Retry-After', async () => {
    const report = { projectId: P, description: 'The checkout button does nothing', reporterToken: 'mushi_one-device' }
    for (let i = 0; i < TOKEN_MINUTE; i++) expect((await send('/v1/reports', report)).status).not.toBe(429)
    const res = await send('/v1/reports', report)
    expect(res.status).toBe(429)
    expect(res.headers.get('Retry-After')).toBe('60')
    expect(await res.json()).toMatchObject({ ok: false, error: { code: 'RATE_LIMITED' } })
  })

  it('POST /v1/reports/batch: the same caps, one slot per report', async () => {
    const reports = Array.from({ length: 10 }, () => ({ projectId: P, description: 'The checkout button does nothing', reporterToken: 'mushi_batch-device' }))
    expect((await send('/v1/reports/batch', { reports })).status).not.toBe(429)
    expect((await send('/v1/reports/batch', { reports: reports.slice(0, 1) })).status).toBe(429)
  })

  it.each(['/v1/reports', '/v1/reports/batch'])('%s: one IP far over its cap leaves room for everybody else', async (path) => {
    const body = (token: string) => {
      const report = { projectId: P, description: 'The checkout button does nothing', reporterToken: token }
      return path.endsWith('batch') ? { reports: [report] } : report
    }
    const flood = []
    for (let i = 0; i < 200; i++) flood.push((await send(path, body(`mushi_flood-${i}`), '192.0.2.66')).status)
    expect(flood.filter((s) => s !== 429)).toHaveLength(IP_MINUTE)
    expect((await send(path, body('mushi_someone-else'), '192.0.2.77')).status).not.toBe(429)
  })

  const over = {
    allowed: false,
    reason: 'quota_exceeded',
    used: 1000,
    limit: 1000,
    plan: { id: 'hobby', display_name: 'Hobby' },
    periodResetsAt: '2027-01-01T00:00:00.000Z',
    retryAfterSeconds: 3600,
  }

  it.each(['/v1/reports', '/v1/reports/batch'])('%s over quota, public key: 402 with the reason only', async (path) => {
    quota = over
    const body = path.endsWith('batch') ? { reports: [{ description: 'x', reporterToken: 'mushi_q' }] } : { description: 'x', reporterToken: 'mushi_q' }
    const res = await send(path, body)
    expect(res.status).toBe(402)
    const json = (await res.json()) as { error: Record<string, unknown> }
    expect(json.error).toEqual({ code: 'QUOTA_EXCEEDED', message: 'This app cannot take more reports right now.', reason: 'quota_exceeded' })
    expect(JSON.stringify(json)).not.toMatch(/Hobby|1000|2027/)
  })

  it("the app's own tooling (a private key) still gets the plan and the counts", async () => {
    quota = over
    scopes = ['mcp:read', 'mcp:write']
    const res = await send('/v1/reports', { description: 'x', reporterToken: 'mushi_q2' })
    expect(res.status).toBe(402)
    expect(await res.json()).toMatchObject({ error: { code: 'QUOTA_EXCEEDED', used: 1000, limit: 1000, plan: { display_name: 'Hobby' }, periodResetsAt: over.periodResetsAt } })
  })
})
