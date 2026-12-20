/**
 * FILE: packages/server/src/__tests__/sec1216-tester-magic-link-limits.test.ts
 * PURPOSE: POST /v1/tester/magic-link is unauthenticated and calls the Auth
 *          admin API, which skips Supabase Auth's own email limits. The route
 *          carries its own (api/routes/community.ts): per caller IP, per
 *          address and overall, each failing closed, and the address never
 *          goes into a log line.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'

const logged: Array<{ msg: string; meta?: Record<string, unknown> }> = []
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const l = {
    info: () => {},
    debug: () => {},
    warn: (msg: string, meta?: Record<string, unknown>) => logged.push({ msg, meta }),
    error: (msg: string, meta?: Record<string, unknown>) => logged.push({ msg, meta }),
    child: () => l,
  }
  return { log: l }
})

let buckets: Map<string, number>
let rpcFailure: string | null
let linkError: { message: string } | null
const generateLink = vi.fn(async () => ({ data: {}, error: linkError }))

const fakeDb = {
  rpc: async (_fn: string, a: { p_user_id: string; p_scope: string; p_max_per_window: number }) => {
    if (rpcFailure) return { data: null, error: { code: 'XX000', message: rpcFailure } }
    const key = `${a.p_scope}:${a.p_user_id}`
    const n = (buckets.get(key) ?? 0) + 1
    buckets.set(key, n)
    return n > a.p_max_per_window
      ? { data: null, error: { code: 'P0001', message: 'rate_limit_exceeded retry_after=60' } }
      : { data: n, error: null }
  },
  auth: { admin: { generateLink } },
}

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => fakeDb, getUserClient: () => fakeDb }))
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

beforeEach(() => {
  buckets = new Map()
  rpcFailure = null
  linkError = null
  logged.length = 0
  generateLink.mockClear()
})

const ask = (email: string, ip = '198.51.100.9') =>
  app.request('/v1/tester/magic-link', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip },
    body: JSON.stringify({ email }),
  })

describe('POST /v1/tester/magic-link', () => {
  it('throttles one caller asking for many addresses', async () => {
    const codes: number[] = []
    for (let i = 0; i < 8; i++) codes.push((await ask(`person${i}@example.com`)).status)
    expect(codes.slice(0, 5)).toEqual([200, 200, 200, 200, 200])
    expect(codes.slice(5)).toEqual([429, 429, 429])
    expect(generateLink).toHaveBeenCalledTimes(5)
  })

  it('throttles one address asked for from many IPs', async () => {
    const codes: number[] = []
    for (let i = 0; i < 5; i++) codes.push((await ask('Same@Example.com', `203.0.113.${i}`)).status)
    expect(codes).toEqual([200, 200, 200, 429, 429])
    expect(generateLink).toHaveBeenCalledTimes(3)
  })

  it('refuses when the limit cannot be checked, and creates no user', async () => {
    rpcFailure = 'connection reset'
    expect((await ask('someone@example.com')).status).toBe(429)
    expect(generateLink).not.toHaveBeenCalled()
  })

  it('never logs the address', async () => {
    linkError = { message: 'smtp down' }
    await ask('private.person@example.com')
    expect(JSON.stringify(logged)).not.toContain('private.person@example.com')
  })
})
