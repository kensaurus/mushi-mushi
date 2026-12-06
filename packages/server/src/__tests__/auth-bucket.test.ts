/**
 * The request bucket in auth (determinism T2): jwtAuth takes one token per
 * verified call, keyed by the user (never the IP); nav-meta's pre-verified
 * in-process sub-requests take none; log_only never refuses; the memory level
 * halves the rate, and a failed metrics read counts as ok; test accounts get
 * the stricter bucket; an API key has its own.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'

const fakeLog = vi.hoisted(() => {
  const logger: Record<string, unknown> = {}
  for (const level of ['debug', 'info', 'warn', 'error', 'fatal', 'audit']) logger[level] = vi.fn()
  logger.child = () => logger
  return logger
})
vi.mock('../../supabase/functions/_shared/logger.ts', () => ({ log: fakeLog, createLogger: () => fakeLog }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
// A token is its user id; aal2 so the two-step check reads nothing.
vi.mock('../../supabase/functions/_shared/db.ts', () => ({
  getServiceClient: () => ({
    auth: { getClaims: async (t: string) => ({ data: { claims: { sub: t, role: 'authenticated', aal: 'aal2' } }, error: null }) },
  }),
}))

import { jwtAuth } from '../../supabase/functions/_shared/auth.ts'
import { trustSubRequest } from '../../supabase/functions/_shared/request-memo.ts'
import { requestBucketDenial, resetRequestBuckets, type BucketGateDeps } from '../../supabase/functions/_shared/request-bucket-gate.ts'

const env: Record<string, string | undefined> = {}

beforeEach(() => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => env[k] } }
  env.PER_USER_REQUEST_BUCKET = 'enforce'
  resetRequestBuckets()
})

afterEach(() => {
  for (const k of Object.keys(env)) delete env[k]
})

function app() {
  const a = new Hono()
  a.use('/v1/admin/*', jwtAuth as never)
  a.get('/v1/admin/x', (c) => c.json({ ok: true }))
  return a
}

const call = (a: Hono, user: string, ip = '203.0.113.7') =>
  a.fetch(new Request('https://api.example.test/v1/admin/x', { headers: { Authorization: `Bearer ${user}`, 'x-forwarded-for': ip } }))

async function burst(a: Hono, user: string, n: number, ip?: string): Promise<number[]> {
  const out: number[] = []
  for (let i = 0; i < n; i++) out.push((await call(a, user, ip)).status)
  return out
}

describe('jwtAuth with the request bucket', () => {
  it('refuses past the burst with 429, Retry-After and plain words', async () => {
    const a = app()
    const statuses = await burst(a, 'user-a', 60)
    expect(statuses.every((s) => s === 200)).toBe(true)
    const res = await call(a, 'user-a')
    expect(res.status).toBe(429)
    expect(Number(res.headers.get('Retry-After'))).toBeGreaterThanOrEqual(1)
    const body = (await res.json()) as { error: { code: string; message: string } }
    expect(body.error.code).toBe('RATE_LIMITED')
    expect(body.error.message).toMatch(/^Slowing down: too many requests/)
  })

  it('two users behind one IP are independent', async () => {
    const a = app()
    await burst(a, 'user-a', 61, '198.51.100.1')
    expect((await call(a, 'user-b', '198.51.100.1')).status).toBe(200)
  })

  it("nav-meta's pre-verified sub-requests take no token", async () => {
    const a = app()
    for (let i = 0; i < 100; i++) {
      const req = trustSubRequest(new Request('https://api.example.test/v1/admin/x', { headers: { Authorization: 'Bearer user-a' } }), { id: 'user-a' })
      expect((await a.fetch(req)).status).toBe(200)
    }
    // The person's own bucket is still full.
    expect((await burst(a, 'user-a', 60)).every((s) => s === 200)).toBe(true)
  })

  it('off (unset) and log_only never refuse; log_only logs who would be slowed', async () => {
    delete env.PER_USER_REQUEST_BUCKET
    expect((await burst(app(), 'user-a', 80)).every((s) => s === 200)).toBe(true)
    env.PER_USER_REQUEST_BUCKET = 'log_only'
    resetRequestBuckets()
    ;(fakeLog.info as ReturnType<typeof vi.fn>).mockClear()
    expect((await burst(app(), 'user-a', 80)).every((s) => s === 200)).toBe(true)
    expect(fakeLog.info).toHaveBeenCalledWith('request bucket would throttle', { kind: 'person', level: 'ok', subject: 'user:user-a' })
    expect((fakeLog.info as ReturnType<typeof vi.fn>).mock.calls.filter((c) => c[0] === 'request bucket would throttle')).toHaveLength(1)
  })

  it('test accounts get the stricter bucket', async () => {
    env.REQUEST_BUCKET_TEST_USER_IDS = 'qa-user, other'
    const a = app()
    const statuses = await burst(a, 'qa-user', 16)
    expect(statuses.slice(0, 15).every((s) => s === 200)).toBe(true)
    expect(statuses[15]).toBe(429)
  })
})

describe('requestBucketDenial', () => {
  function ctx() {
    const headers: Record<string, string> = {}
    return {
      headers,
      c: {
        get: () => undefined,
        header: (k: string, v: string) => {
          headers[k] = v
        },
        json: (body: unknown, status: number) => new Response(JSON.stringify(body), { status }),
      },
    }
  }
  const deps = (over: Partial<BucketGateDeps> = {}): BucketGateDeps => ({
    mode: () => 'enforce',
    testUserIds: () => new Set(),
    level: async () => 'ok',
    now: () => 0,
    logWouldThrottle: () => {},
    ...over,
  })
  async function allowed(n: number, d: BucketGateDeps, subject = { type: 'user' as const, id: 'u' }): Promise<number> {
    let ok = 0
    for (let i = 0; i < n; i++) if ((await requestBucketDenial(ctx().c as never, subject, d)) === null) ok++
    return ok
  }

  it('memory warn halves the burst; a failed metrics read counts as ok', async () => {
    expect(await allowed(100, deps({ level: async () => 'warn' }))).toBe(30)
    resetRequestBuckets()
    expect(await allowed(100, deps({ level: async () => { throw new Error('metrics down') } }))).toBe(60)
    resetRequestBuckets()
    expect(await allowed(100, deps({ level: async () => null }))).toBe(60)
  })

  it('an API key has its own bucket, apart from its owner', async () => {
    const d = deps()
    expect(await allowed(60, d, { type: 'user', id: 'same-id' } as never)).toBe(60)
    expect(await allowed(60, d, { type: 'key', id: 'same-id' } as never)).toBe(60)
    const { c, headers } = ctx()
    const res = await requestBucketDenial(c as never, { type: 'key', id: 'same-id' }, d)
    expect(res?.status).toBe(429)
    expect(headers['Retry-After']).toBeDefined()
  })
})
