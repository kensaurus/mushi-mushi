/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/lib/twoAccounts.test.ts
 * PURPOSE: Two accounts on one device, with the installed Supabase library and the real modules: changing
 *          between them, or an account that cannot be opened any more, never signs the other one out and
 *          never ends its notices or takes its waiting reports.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installApp, setOnline, type FakeCaches } from './__fixtures__/fakeCaches'

const encode = (part: object) => btoa(JSON.stringify(part)).replace(/=+$/, '')
function session(user: string, expiresInSeconds = 3600) {
  const expiresAt = Math.floor(Date.now() / 1000) + expiresInSeconds
  return {
    access_token: `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: user, exp: expiresAt })}.sig`,
    refresh_token: `r-${user}`,
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: expiresAt,
    user: { id: user, aud: 'authenticated', email: `${user}@example.com`, app_metadata: {}, user_metadata: {}, created_at: '' },
  }
}
type Session = ReturnType<typeof session>
const json = (status: number, body: object) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const who = (token: string) => (JSON.parse(atob(token.split('.')[1])) as { sub: string }).sub

let caches: FakeCaches
/** Accounts whose session was ended elsewhere. */
let ended: Set<string>
let network: boolean
/** The sign-in server answers renewals with "too many requests". */
let limited: boolean
/** The server's rows: whose notices go to this browser. */
let rows: Set<string>
let removed: string[]
let address: string | null
const unsubscribe = vi.fn(async () => {
  address = null
  return true
})
const ADDRESS = 'https://fcm.googleapis.com/fcm/send/this-browser'
const navigated = vi.hoisted(() => vi.fn())
vi.mock('./appPath', async (original) => ({ ...(await original<object>()), hardNavigate: navigated }))

beforeEach(() => {
  localStorage.clear()
  caches = installApp()
  setOnline(true)
  ended = new Set()
  network = true
  limited = false
  rows = new Set()
  removed = []
  unsubscribe.mockClear()
  navigated.mockClear()
  address = ADDRESS
  const device = () => ({ endpoint: address, options: {}, unsubscribe, toJSON: () => ({ endpoint: address, keys: { p256dh: 'p', auth: 'a' } }) })
  const registration = {
    pushManager: {
      getSubscription: async () => (address ? device() : null),
      subscribe: async () => {
        address = `${ADDRESS}-2`
        return device()
      },
    },
  }
  vi.stubGlobal('isSecureContext', true)
  vi.stubGlobal('PushManager', class {})
  vi.stubGlobal('Notification', { permission: 'granted' })
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { ready: Promise.resolve(registration), getRegistration: async () => registration } })
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input instanceof Request ? input.url : input)
    if (!network) throw new TypeError('Failed to fetch')
    const token = new Headers(init.headers).get('Authorization')?.replace('Bearer ', '') ?? ''
    if (url.includes('/auth/v1/token')) {
      if (limited) return json(429, { error_code: 'over_request_rate_limit', msg: 'Request rate limit reached' })
      const user = (JSON.parse(String(init.body)) as { refresh_token: string }).refresh_token.slice(2)
      return ended.has(user) ? json(400, { error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token' }) : json(200, session(user))
    }
    if (url.includes('/auth/v1/user')) return ended.has(who(token)) ? json(403, { error_code: 'session_not_found', msg: 'Session from session_id claim in JWT does not exist' }) : json(200, session(who(token)).user)
    if (url.includes('/auth/v1/')) return json(200, {})
    if (url.endsWith('/v1/push/vapid-public-key')) return json(200, { ok: true, publicKey: 'BAEC' })
    if (url.endsWith('/v1/push/subscriptions')) {
      const user = who(token)
      if (init.method === 'DELETE') {
        removed.push(user)
        rows.delete(user)
        return json(200, { ok: true, removed: 1 })
      }
      if (init.method === 'POST') rows.add(user)
      return json(200, { ok: true, endpoints: rows.has(user) ? [address] : [] })
    }
    return json(200, { ok: true, data: {} })
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(navigator, 'serviceWorker')
  localStorage.clear()
})

/** The console open as Ada, with Ben's account on the same device. */
async function open(ada: Session, ben: Session) {
  vi.resetModules()
  const { supabase } = await import('./supabase')
  const accounts = await import('./accountSessions')
  const pwa = await import('./pwa')
  const key = supabase.auth['storageKey'] as string
  await supabase.auth.getSession()
  localStorage.setItem(key, JSON.stringify(ada))
  accounts.upsertAccount(ben as never, false)
  accounts.upsertAccount(ada as never, true)
  await (await caches.open('mushi-waiting')).put('/__mushi_waiting/ada/1', new Response('{}'))
  const events: string[] = []
  supabase.auth.onAuthStateChange((event) => events.push(event))
  await supabase.auth.getSession()
  events.length = 0
  // As after an hour in the pocket: the stored one may have run out since.
  localStorage.setItem(key, JSON.stringify(ada))
  const signedIn = () => (JSON.parse(localStorage.getItem(key) ?? 'null') as Session | null)?.user.id ?? null
  return { ...accounts, ...pwa, events, signedIn }
}

describe('two accounts on one device', () => {
  it.each([['still valid', 3600], ['run out', -60]])('changing to the other one (its session is %s) signs nobody out', async (_w, left) => {
    const app = await open(session('ada'), session('ben', left))
    expect(await app.switchToAccount('ben')).toEqual({})
    expect(app.signedIn()).toBe('ben')
    expect(app.events).not.toContain('SIGNED_OUT')
    expect(unsubscribe).not.toHaveBeenCalled()
    expect(caches.stores.has('mushi-waiting')).toBe(true)
    expect(navigated).toHaveBeenCalledWith('/dashboard')
  })

  it.each([
    ['valid', 'valid', 3600, 3600],
    ['valid', 'run out', 3600, -60],
    ['run out', 'valid', -60, 3600],
    ['run out', 'run out', -60, -60],
  ])('one that was signed out elsewhere cannot be opened, and the open one stays (%s, %s)', async (_a, _b, ada, ben) => {
    const app = await open(session('ada', ada), session('ben', ben))
    ended.add('ben')
    expect((await app.switchToAccount('ben')).error).toBeTruthy()
    expect(app.signedIn()).toBe('ada')
    expect(app.events).not.toContain('SIGNED_OUT')
    expect(unsubscribe).not.toHaveBeenCalled()
    expect(caches.stores.has('mushi-waiting')).toBe(true)
    expect(app.getAccountsSnapshot().accounts.find((a) => a.userId === 'ben')?.needsReauth).toBe(true)
  })

  it('without a connection the other one is not taken for signed out', async () => {
    const app = await open(session('ada'), session('ben'))
    network = false
    expect((await app.switchToAccount('ben')).error).toMatch(/connection/i)
    expect(app.signedIn()).toBe('ada')
    expect(app.getAccountsSnapshot().accounts.find((a) => a.userId === 'ben')?.needsReauth).toBeFalsy()
  })

  it('too many renewals do not mark the other one as signed out', async () => {
    const app = await open(session('ada'), session('ben', -60))
    limited = true
    vi.useFakeTimers()
    const switching = app.switchToAccount('ben')
    // The library repeats a failed renewal for up to 30 seconds.
    await vi.advanceTimersByTimeAsync(31_000)
    expect((await switching).error).toBeTruthy()
    expect(app.signedIn()).toBe('ada')
    expect(app.getAccountsSnapshot().accounts.find((a) => a.userId === 'ben')?.needsReauth).toBeFalsy()
  })

  it("says that this device gets notices only to the person whose notices it gets", async () => {
    const app = await open(session('ada'), session('ben'))
    expect(await app.getWorkingPushSubscription()).toBeNull()
    rows.add('ada')
    expect(await app.getWorkingPushSubscription()).toMatchObject({ endpoint: ADDRESS })
  })

  it('stopping your notices leaves those of the other account', async () => {
    const app = await open(session('ada'), session('ben'))
    rows = new Set(['ada', 'ben'])
    expect(await app.unsubscribeFromPush()).toEqual({ ok: true })
    expect([...rows]).toEqual(['ben'])
    expect(unsubscribe).not.toHaveBeenCalled()
    app.removeAccount('ben')
    expect(await app.unsubscribeFromPush()).toEqual({ ok: true })
    expect(unsubscribe).toHaveBeenCalledOnce()
  })

  it('an account taken off the device gets no notices there any more, and the other one keeps its own', async () => {
    const app = await open(session('ada'), session('ben', -60))
    rows = new Set(['ada', 'ben'])
    expect(await app.takeAccountOffDevice('ben')).toEqual({})
    expect([...rows]).toEqual(['ada'])
    expect(removed).toEqual(['ben'])
    expect(unsubscribe).not.toHaveBeenCalled()
    expect(app.signedIn()).toBe('ada')
    expect(app.getAccountsSnapshot().accounts.map((a) => a.userId)).toEqual(['ada'])
  })

  it('one that was signed out elsewhere: the browser gets a new address, and who is signed in signs up again', async () => {
    const app = await open(session('ada'), session('ben'))
    ended.add('ben')
    rows = new Set(['ada', 'ben'])
    expect(await app.takeAccountOffDevice('ben')).toEqual({})
    expect(unsubscribe).toHaveBeenCalledOnce()
    expect([...rows]).toEqual(['ben', 'ada'])
    expect(address).toBe(`${ADDRESS}-2`)
    expect(app.getAccountsSnapshot().accounts.map((a) => a.userId)).toEqual(['ada'])
  })

  it('and when that fails it says what to do', async () => {
    const app = await open(session('ada'), session('ben'))
    ended.add('ben')
    rows = new Set(['ada', 'ben'])
    vi.stubGlobal('Notification', { permission: 'denied', requestPermission: async () => 'denied' })
    expect((await app.takeAccountOffDevice('ben')).note).toMatch(/turn them on again/)
  })
})
