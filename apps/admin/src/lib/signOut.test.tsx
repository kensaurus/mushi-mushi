/**
 * FILE: apps/admin/src/lib/signOut.test.tsx
 * PURPOSE: Sign out always ends the session on this device: with the installed
 *          Supabase library, whatever the sign-in server answers, in every tab
 *          and after a reload.
 */
import { act, createElement, Fragment } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./mushi-self', () => ({ getMushiSelf: () => null }))

const encode = (part: object) => btoa(JSON.stringify(part)).replace(/=+$/, '')
const session = (refreshToken: string, expiresInSeconds = 3600) => {
  const expiresAt = Math.floor(Date.now() / 1000) + expiresInSeconds
  return {
    access_token: `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: 'user-1', exp: expiresAt })}.sig`,
    refresh_token: refreshToken,
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: expiresAt,
    user: { id: 'user-1', aud: 'authenticated', email: 'me@example.com', app_metadata: {}, user_metadata: {}, created_at: '' },
  }
}
const json = (status: number, body: object) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const noNetwork = () => Promise.reject(new TypeError('Failed to fetch'))
const noAnswer = () => new Promise<Response>(() => {})

let logout: () => Response | Promise<Response>
let renewal: () => Response | Promise<Response>
let calls: string[]
const roots: Root[] = []

/** A tab: its own copy of the console's modules and of the client, the browser's one storage. */
async function openTab() {
  vi.resetModules()
  const [{ AuthProvider, useAuth }, { supabase }, { ToastProvider }, { SignOutFailedHost }] = await Promise.all([
    import('./auth'),
    import('./supabase'),
    import('./toast'),
    import('../components/security/SignOutFailedHost'),
  ])
  let auth!: ReturnType<typeof useAuth>
  const Probe = () => {
    auth = useAuth()
    return null
  }
  const host = document.createElement('div')
  const root = createRoot(host)
  roots.push(root)
  await act(async () => {
    root.render(createElement(AuthProvider, null, createElement(ToastProvider, null, createElement(Fragment, null, createElement(Probe), createElement(SignOutFailedHost)))))
    await vi.advanceTimersByTimeAsync(50)
  })
  const { storageKey } = supabase.auth as unknown as { storageKey: string }
  return { auth: () => auth, supabase, storageKey, text: () => host.textContent }
}

async function signedIn(stored = session('mine')) {
  const { storageKey } = await openTab()
  localStorage.setItem(storageKey, JSON.stringify(stored))
  return storageKey
}

/** Sign out, and let up to `ms` pass for it. */
async function signOutIn(tab: Awaited<ReturnType<typeof openTab>>, ms: number) {
  let done: boolean | null = null
  await act(async () => {
    void tab.auth().signOut().then((out) => (done = out))
    await vi.advanceTimersByTimeAsync(ms)
  })
  return done
}

/** Nothing of the session is left in the browser, and a new page load is signed out. */
async function expectSignedOut(storageKey: string) {
  const left = Object.keys(localStorage).filter((key) => localStorage.getItem(key)!.includes('refresh_token'))
  expect(left).toEqual([])
  expect(localStorage.getItem(storageKey)).toBeNull()
  const reloaded = await openTab()
  expect(reloaded.auth()).toMatchObject({ loading: false, session: null, user: null })
}

describe('sign out', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    localStorage.clear()
    calls = []
    logout = () => new Response(null, { status: 204 })
    renewal = () => json(200, session('renewed'))
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input)
      const path = url.split('/auth/v1/')[1]
      if (!path) return json(200, {})
      calls.push(path)
      if (path.startsWith('logout')) return logout()
      if (path.startsWith('token')) return renewal()
      return json(200, {})
    })
  })
  afterEach(async () => {
    await act(async () => roots.splice(0).forEach((root) => root.unmount()))
    vi.useRealTimers()
    vi.unstubAllGlobals()
    localStorage.clear()
  })

  it('ends the session here and on every other device', async () => {
    const key = await signedIn()
    const tab = await openTab()
    expect(tab.auth().user?.id).toBe('user-1')

    expect(await signOutIn(tab, 100)).toBe(true)
    expect(calls).toEqual(['logout?scope=global'])
    expect(tab.auth().session).toBeNull()
    await expectSignedOut(key)
  })

  it.each([
    ['the server answers 500', () => json(500, { code: 500, msg: 'Internal Server Error' })],
    ['the server answers 429', () => json(429, { code: 429, msg: 'Too many requests' })],
    ['there is no network', noNetwork],
    ['the server never answers', noAnswer],
  ])('ends the session on this device when %s', async (_when, answer) => {
    logout = answer
    const key = await signedIn()
    const tab = await openTab()
    expect(tab.auth().user?.id).toBe('user-1')

    expect(await signOutIn(tab, 5_000)).toBe(true)
    expect(tab.auth().session).toBeNull()
    await expectSignedOut(key)
  })

  it.each([
    ['there is no network', noNetwork],
    ['the server never answers', noAnswer],
  ])('ends a session that has to be renewed first when %s', async (_when, answer) => {
    renewal = answer
    const key = await signedIn(session('mine', 30))
    const tab = await openTab()

    expect(await signOutIn(tab, 9_000)).toBe(true)
    expect(tab.auth().session).toBeNull()
    await expectSignedOut(key)
  })

  it('stays signed out when a renewal answers after the sign-out', async () => {
    let answerRenewal!: (response: Response) => void
    renewal = () => new Promise<Response>((resolve) => (answerRenewal = resolve))
    const key = await signedIn(session('mine', 30))
    const tab = await openTab()

    expect(await signOutIn(tab, 9_000)).toBe(true)
    await act(async () => {
      answerRenewal(json(200, session('late')))
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(tab.auth().session).toBeNull()
    await expectSignedOut(key)
  })

  it('signs the other tab out as well when the server cannot be reached', async () => {
    logout = noNetwork
    const key = await signedIn()
    const other = await openTab()
    const tab = await openTab()
    expect(other.auth().user?.id).toBe('user-1')

    await signOutIn(tab, 5_000)
    vi.useRealTimers()
    await act(async () => vi.waitFor(() => expect(other.auth().session).toBeNull()))
    expect((await other.supabase.auth.getSession()).data.session).toBeNull()
    expect(localStorage.getItem(key)).toBeNull()
  })

  it('stays signed in and says so when the browser keeps the session', async () => {
    const key = await signedIn()
    const tab = await openTab()
    const remove = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {})
    const out = await signOutIn(tab, 100)
    remove.mockRestore()
    expect(out).toBe(false)
    expect(calls).toEqual([])
    expect(tab.auth().user?.id).toBe('user-1')
    expect(tab.text()).toContain('You are still signed in on this device')

    expect(await signOutIn(tab, 100)).toBe(true)
    await expectSignedOut(key)
  })
})
