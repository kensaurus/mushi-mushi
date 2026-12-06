/**
 * FILE: apps/admin/src/lib/apiFetchRateLimit.test.ts
 * PURPOSE: The server's request bucket (determinism T2) answers 429 with
 *          Retry-After. The console waits that long, sends the refused request
 *          once more, and holds the tab's next requests until the wait is over.
 *          A second 429 comes back as RATE_LIMITED, which reads in plain words.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { humanizeApiError } from './humanizeApiError'

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    auth: {
      getSession: () =>
        Promise.resolve({ data: { session: { access_token: 'test-token', expires_at: 9_999_999_999 } } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
    },
  }),
}))

vi.mock('@sentry/react', () => ({
  addBreadcrumb: vi.fn(),
  captureException: vi.fn(),
  captureMessage: vi.fn(),
}))

vi.mock('./env', () => ({
  RESOLVED_API_URL: 'https://api.test',
  RESOLVED_SUPABASE_URL: 'https://supabase.test',
  RESOLVED_SUPABASE_ANON_KEY: 'anon',
}))

const limited = () =>
  new Response(JSON.stringify({ ok: false, error: { code: 'RATE_LIMITED', message: 'Slowing down: too many requests. Try again in 1 s.' } }), {
    status: 429,
    headers: { 'Retry-After': '1', 'content-type': 'application/json' },
  })
const fine = () => new Response(JSON.stringify({ ok: true, data: { n: 1 } }), { status: 200 })

describe('apiFetch and 429', () => {
  beforeEach(() => vi.resetModules())
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('waits Retry-After, sends the request once more, and holds the next one too', async () => {
    const times: number[] = []
    const answers = [limited(), fine(), fine()]
    vi.stubGlobal('fetch', vi.fn(async () => {
      times.push(Date.now())
      return answers.shift()!
    }))
    const { apiFetch } = await import('./supabase')
    const res = await apiFetch<{ n: number }>('/v1/admin/rate-a', { method: 'POST', body: '{}' })
    expect(res.ok).toBe(true)
    expect(times).toHaveLength(2)
    expect(times[1] - times[0]).toBeGreaterThanOrEqual(900)
    await apiFetch('/v1/admin/rate-b')
    expect(times).toHaveLength(3)
  })

  it('a second 429 comes back as RATE_LIMITED, in plain words', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => limited()))
    const { apiFetch } = await import('./supabase')
    const res = await apiFetch('/v1/admin/rate-c', { method: 'POST', body: '{}' })
    expect(res.ok).toBe(false)
    expect(res.error?.code).toBe('RATE_LIMITED')
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2)
    expect(humanizeApiError(res.error?.message, res.error?.code)?.title).toBe('Too many requests: slowing down for a moment.')
  })
})
