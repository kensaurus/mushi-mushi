/**
 * FILE: apps/admin/src/lib/apiFetchServerBackoff.test.ts
 * PURPOSE: MB-089: a read the server failed (5xx, 503 included) is not sent again at once. Each
 *          failure in a row doubles the wait (2 s, 4 s, 8 s … capped at 60 s); callers in between
 *          get the failure back without a request, a hidden tab waits until it is visible, and a
 *          success clears the wait.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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

const down = () => new Response(JSON.stringify({ ok: false, error: { code: 'DB_ERROR', message: 'unavailable' } }), { status: 503 })
const fine = () => new Response(JSON.stringify({ ok: true, data: { n: 1 } }), { status: 200 })

let visibility: DocumentVisibilityState = 'visible'

describe('apiFetch after a server failure', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-07T03:00:00Z'))
    visibility = 'visible'
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    vi.resetModules()
  })

  const at = (ms: number) => vi.setSystemTime(new Date(Date.parse('2026-12-07T03:00:00Z') + ms))

  it('a 503 is not sent again at once, and each failure in a row doubles the wait', async () => {
    const fetchMock = vi.fn(async () => down())
    vi.stubGlobal('fetch', fetchMock)
    const { apiFetch } = await import('./supabase')
    const read = () => apiFetch<{ n: number }>('/v1/admin/backoff-a', { cache: 'no-store' })

    expect((await read()).ok).toBe(false)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    // At once, and 1.9 s later: the failure comes back with no request.
    expect((await read()).error?.code).toBe('DB_ERROR')
    at(1_900)
    await read()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    // After 2 s it goes out again; the second failure waits 4 s.
    at(2_000)
    await read()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    at(5_900)
    await read()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    at(6_000)
    await read()
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('a success clears the wait', async () => {
    const answers = [down(), fine(), down(), fine()]
    const fetchMock = vi.fn(async () => answers.shift()!)
    vi.stubGlobal('fetch', fetchMock)
    const { apiFetch } = await import('./supabase')
    const read = () => apiFetch<{ n: number }>('/v1/admin/backoff-b', { cache: 'no-store' })
    await read()
    at(2_000)
    expect((await read()).ok).toBe(true)
    // A new failure starts again at 2 s, not 4 s.
    await read()
    at(4_000)
    expect((await read()).ok).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(4)
  })

  it('a hidden tab does not send it again until it is visible', async () => {
    const fetchMock = vi.fn(async () => down())
    vi.stubGlobal('fetch', fetchMock)
    const { apiFetch } = await import('./supabase')
    const read = () => apiFetch<{ n: number }>('/v1/admin/backoff-c', { cache: 'no-store' })
    await read()
    visibility = 'hidden'
    at(120_000)
    await read()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    visibility = 'visible'
    await read()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it("a person's Retry goes out at once; a new 503 makes everyone else wait longer", async () => {
    const fetchMock = vi.fn(async () => down())
    vi.stubGlobal('fetch', fetchMock)
    const { apiFetch } = await import('./supabase')
    const auto = () => apiFetch<{ n: number }>('/v1/admin/backoff-f', { cache: 'no-store' })
    await auto()
    await auto()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await apiFetch('/v1/admin/backoff-f', { cache: 'no-store', userRetry: true })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    // The second failure in a row waits 4 s, not 2 s.
    at(3_900)
    await auto()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    at(4_000)
    await auto()
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it("a person's Retry that succeeds clears the wait for everyone", async () => {
    const answers = [down(), fine(), fine()]
    const fetchMock = vi.fn(async () => answers.shift()!)
    vi.stubGlobal('fetch', fetchMock)
    const { apiFetch } = await import('./supabase')
    const { asUserRetry } = await import('./userRetry')
    const read = () => apiFetch<{ n: number }>('/v1/admin/backoff-g', { cache: 'no-store' })
    await read()
    let retried: ReturnType<typeof read> | undefined
    asUserRetry(() => {
      retried = read()
    })
    expect((await retried!).ok).toBe(true)
    expect((await read()).ok).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('writes and 4xx answers are never held back', async () => {
    const answers = [down(), down(), new Response(JSON.stringify({ ok: false, error: { code: 'NOT_FOUND', message: 'x' } }), { status: 404 }), fine()]
    const fetchMock = vi.fn(async () => answers.shift()!)
    vi.stubGlobal('fetch', fetchMock)
    const { apiFetch } = await import('./supabase')
    await apiFetch('/v1/admin/backoff-d', { method: 'POST', body: '{}' })
    await apiFetch('/v1/admin/backoff-d', { method: 'POST', body: '{}' })
    await apiFetch('/v1/admin/backoff-e', { cache: 'no-store' })
    expect((await apiFetch('/v1/admin/backoff-e', { cache: 'no-store' })).ok).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(4)
  })

  it('the wait doubles from 2 s and stops at 60 s', async () => {
    const { serverFailBackoffMs } = await import('./supabase')
    expect([1, 2, 3, 4, 5, 6, 10].map(serverFailBackoffMs)).toEqual([2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000])
  })
})
