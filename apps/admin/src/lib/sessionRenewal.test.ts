/**
 * FILE: apps/admin/src/lib/sessionRenewal.test.ts
 * PURPOSE: The console's own Supabase client with the installed library: a fault
 *          of the sign-in server during the renewal keeps the session, a refusal
 *          ends it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const encode = (part: object) => btoa(JSON.stringify(part)).replace(/=+$/, '')
const session = (refreshToken: string, expiresInSeconds: number) => {
  const expiresAt = Math.floor(Date.now() / 1000) + expiresInSeconds
  return {
    access_token: `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: 'user-1', exp: expiresAt })}.sig`,
    refresh_token: refreshToken,
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: expiresAt,
    user: { id: 'user-1', aud: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '' },
  }
}
const json = (status: number, body: object) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

let answer: () => Response
let renewals = 0

async function openConsole() {
  const { supabase } = await import('./supabase')
  const { storageKey } = supabase.auth as unknown as { storageKey: string }
  // The library reads the store again on every call, so the session can go in after the client exists.
  await supabase.auth.getSession()
  localStorage.setItem(storageKey, JSON.stringify(session('before', -60)))
  const events: string[] = []
  supabase.auth.onAuthStateChange((event) => void events.push(event))
  const renew = async () => {
    const result = supabase.auth.refreshSession()
    // It repeats a failed renewal for up to 30 seconds.
    await vi.advanceTimersByTimeAsync(31_000)
    return result
  }
  const stored = () => JSON.parse(localStorage.getItem(storageKey) ?? 'null') as { refresh_token: string } | null
  return { supabase, renew, stored, events }
}

describe('renewing the session of the console', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.useFakeTimers()
    localStorage.clear()
    renewals = 0
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input)
      if (!url.includes('/auth/v1/token?grant_type=refresh_token')) return json(200, {})
      renewals += 1
      return answer()
    })
  })
  afterEach(async () => {
    const { supabase } = await import('./supabase')
    await supabase.auth.stopAutoRefresh()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    localStorage.clear()
  })

  it.each([
    ['as JSON', () => json(500, { code: 500, msg: 'Internal Server Error' })],
    ['as an error page', () => new Response('<html></html>', { status: 500 })],
  ])('keeps the session after a 500 %s, and renews it once the server answers', async (_how, fault) => {
    answer = fault
    const { renew, stored, events } = await openConsole()

    expect((await renew()).error).not.toBeNull()
    expect(renewals).toBeGreaterThan(1)
    expect(stored()?.refresh_token).toBe('before')
    expect(events).not.toContain('SIGNED_OUT')

    // A failed renewal is not sent again for a minute.
    await vi.advanceTimersByTimeAsync(61_000)
    answer = () => json(200, session('after', 3600))
    expect((await renew()).error).toBeNull()
    expect(stored()?.refresh_token).toBe('after')
  })

  it('keeps the session after a 429, and asks again only once Retry-After is over', async () => {
    answer = () => new Response(JSON.stringify({ code: 429, error_code: 'over_request_rate_limit', msg: 'Request rate limit reached' }), { status: 429, headers: { 'content-type': 'application/json', 'retry-after': '120' } })
    const { renew, stored, events } = await openConsole()

    expect((await renew()).error).not.toBeNull()
    expect(stored()?.refresh_token).toBe('before')
    expect(events).not.toContain('SIGNED_OUT')
    expect(renewals).toBe(1)

    // The library would send it again after a minute.
    await vi.advanceTimersByTimeAsync(55_000)
    expect((await renew()).error).not.toBeNull()
    expect(renewals).toBe(1)

    await vi.advanceTimersByTimeAsync(61_000)
    answer = () => json(200, session('after', 3600))
    expect((await renew()).error).toBeNull()
    expect(stored()?.refresh_token).toBe('after')
  })

  it('leaves a 429 of any other request as it is', async () => {
    const { supabase } = await openConsole()
    vi.stubGlobal('fetch', async () => json(429, { code: 429, error_code: 'over_request_rate_limit', msg: 'Request rate limit reached' }))
    const { error } = await supabase.auth.signInWithPassword({ email: 'ada@example.com', password: 'x' })
    expect(error?.status).toBe(429)
  })

  it('signs out when the server refuses the renewal', async () => {
    answer = () => json(400, { code: 400, error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token' })
    const { renew, stored, events } = await openConsole()

    expect((await renew()).error).not.toBeNull()
    expect(renewals).toBe(1)
    expect(stored()).toBeNull()
    expect(events).toContain('SIGNED_OUT')
  })
})
