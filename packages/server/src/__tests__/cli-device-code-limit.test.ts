/**
 * FILE: packages/server/src/__tests__/cli-device-code-limit.test.ts
 * PURPOSE: The routes that act on a CLI device sign-in by its user code (approve, reject,
 *          status) are limited per signed-in user. Codes are too many to guess in their 10
 *          minutes, but nothing else slowed a guesser, and a wrong approve attaches someone
 *          else's CLI to the approver. Approve and reject share one bucket (30 in 10 minutes);
 *          status has its own (150), roomy enough for the approval page's poll. A failed limit
 *          check refuses, it never lets the request through.
 */
import { Hono } from 'hono'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const state = vi.hoisted(() => ({ db: null as unknown, failLimit: false }))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db, getUserClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn(), withSentry: (f: unknown) => f }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop: Record<string, unknown> = {}
  for (const k of ['debug', 'info', 'warn', 'error', 'fatal', 'audit']) noop[k] = () => {}
  noop.child = () => noop
  return { log: noop, createLogger: () => noop }
})
vi.mock('../../supabase/functions/_shared/auth.ts', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', 'c0000000-0000-4000-8000-000000000001')
    c.set('authMethod', 'jwt')
    await next()
  }
  return { ...actual, jwtAuth: pass }
})

/** scoped_rate_limit_claim as the migration has it: a count per (user, scope) and window. */
function limitedDb(): FakeDb {
  const db = makeFakeDb({ cli_auth_requests: [] }, { autoId: true })
  const counts = new Map<string, number>()
  const rpc = db.rpc.bind(db)
  db.rpc = (async (fn: string, args: Record<string, unknown> = {}) => {
    if (fn !== 'scoped_rate_limit_claim') return rpc(fn, args)
    if (state.failLimit) return { data: null, error: { code: 'XX000', message: 'connection reset' } }
    const key = `${args.p_user_id}:${args.p_scope}`
    const n = (counts.get(key) ?? 0) + 1
    counts.set(key, n)
    return n > Number(args.p_max_per_window) ? { data: null, error: { code: 'P0001', message: 'rate_limit_exceeded' } } : { data: null, error: null }
  }) as never
  return db
}

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined, toObject: () => ({}) } }
  const { registerCliAuthRoutes } = await import('../../supabase/functions/api/routes/cli-auth.ts')
  app = new Hono()
  registerCliAuthRoutes(app as never)
})
beforeEach(() => {
  state.db = limitedDb()
  state.failLimit = false
})

const decide = (verb: 'approve' | 'reject') =>
  app.request(`/v1/cli/auth/device/${verb}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ user_code: 'ABCD-EFGH' }) })
const status = () => app.request('/v1/cli/auth/device/status?user_code=ABCD-EFGH')

describe('device sign-in codes are limited per signed-in user', () => {
  it('approve and reject share 30 tries in 10 minutes; the 31st is a 429', async () => {
    for (let i = 0; i < 15; i++) {
      expect((await decide('approve')).status).not.toBe(429)
      expect((await decide('reject')).status).not.toBe(429)
    }
    const res = await decide('approve')
    expect(res.status).toBe(429)
    expect(res.headers.get('Retry-After')).toBe('60')
    expect((await decide('reject')).status).toBe(429)
  })

  it("status keeps its own room for the approval page's poll, then stops at 150", async () => {
    for (let i = 0; i < 31; i++) await decide('approve')
    for (let i = 0; i < 150; i++) expect((await status()).status).not.toBe(429)
    expect((await status()).status).toBe(429)
  })

  it('a limit that cannot be checked refuses instead of letting the try through', async () => {
    state.failLimit = true
    expect((await decide('approve')).status).toBe(429)
    expect((await status()).status).toBe(429)
  })
})
