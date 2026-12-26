/**
 * FILE: apps/admin/src/lib/withoutConnection.test.tsx
 * PURPOSE: The app from the home screen without a connection, with the installed Supabase library and
 *          the real modules: it opens signed in, shows what it read before with its time, sends no
 *          decision, keeps a report until there is a connection, and signing out leaves nothing.
 */
import { act, createElement, Fragment, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installApp, setOnline, type FakeCaches } from './__fixtures__/fakeCaches'

vi.mock('./mushi-self', () => ({ getMushiSelf: () => null }))

const LIST = '/v1/admin/reports?status=open'
const APP = '1000000a-0000-4000-8000-000000000000'
const encode = (part: object) => btoa(JSON.stringify(part)).replace(/=+$/, '')
function session(user = 'user-1', expiresInSeconds = 3600) {
  const expiresAt = Math.floor(Date.now() / 1000) + expiresInSeconds
  return {
    access_token: `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: user, exp: expiresAt })}.sig`,
    refresh_token: `r-${user}-${expiresAt}`,
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: expiresAt,
    user: { id: user, aud: 'authenticated', email: 'me@example.com', app_metadata: {}, user_metadata: {}, created_at: '' },
  }
}
const json = (status: number, body: object) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

let caches: FakeCaches
let network: boolean
let sent: Array<{ method: string; path: string; key: string | null; auth: string | null; body: string }>
let answer: (method: string, path: string) => Response
const roots: Root[] = []
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function goOffline() {
  network = false
  setOnline(false)
  window.dispatchEvent(new Event('offline'))
}
function goOnline() {
  network = true
  setOnline(true)
  window.dispatchEvent(new Event('online'))
}
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

/** A start of the app: its own copy of every module, the phone's one storage. `more` is drawn in it too. */
async function start(path: string | null = LIST, more: () => Promise<ReactNode> = async () => null) {
  vi.resetModules()
  const [auth, supabase, toast, banner, page, waiting] = await Promise.all([
    import('./auth'), import('./supabase'), import('./toast'), import('../components/OfflineBanner'), import('./usePageData'), import('./waitingReports'),
  ])
  const drawn = await more()
  let who!: ReturnType<typeof auth.useAuth>
  let read!: ReturnType<typeof page.usePageData>
  const Probe = () => {
    who = auth.useAuth()
    read = page.usePageData(who.user ? path : null, { scope: 'none' })
    return null
  }
  const host = document.createElement('div')
  const root = createRoot(host)
  roots.push(root)
  await act(async () => {
    root.render(createElement(MemoryRouter, null, createElement(auth.AuthProvider, null, createElement(toast.ToastProvider, null, createElement(Fragment, null, createElement(Probe), createElement(banner.OfflineBanner), drawn)))))
    await vi.advanceTimersByTimeAsync(50)
  })
  await pass(2_000)
  const { storageKey } = supabase.supabase.auth as unknown as { storageKey: string }
  return { who: () => who, read: () => read, line: () => host.querySelector('[data-testid="mushi-offline-line"]')?.textContent ?? null, text: () => host.textContent ?? '', button: (name: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(name)), api: supabase, waiting, storageKey }
}

async function closeAll() {
  await act(async () => roots.splice(0).forEach((r) => r.unmount()))
}

async function signedIn(stored: object) {
  const { storageKey } = await start(null)
  await closeAll()
  localStorage.setItem(storageKey, JSON.stringify(stored))
}

const report = (userId = 'user-1') => ({ userId, appName: 'Tally', projectId: APP, body: { title: 'Total shows NaN' }, key: '7000000a-0000-4000-8000-000000000000' })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  localStorage.clear()
  caches = installApp()
  network = true
  setOnline(true)
  sent = []
  answer = (method, path) =>
    path.startsWith('/v1/admin/reports') ? json(200, { ok: true, data: { reports: [{ id: 'a' }], total: 1 } }) : method === 'POST' ? json(201, { ok: true, data: { reportId: 'new-1' } }) : json(200, { ok: true, data: {} })
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input instanceof Request ? input.url : input)
    if (!network) throw new TypeError('Failed to fetch')
    if (url.includes('/auth/v1/token')) return json(200, session())
    if (url.includes('/auth/v1/')) return json(200, {})
    const path = url.slice(url.lastIndexOf('/v1/'))
    const headers = new Headers(init.headers)
    sent.push({ method: init.method ?? 'GET', path, key: headers.get('Idempotency-Key'), auth: headers.get('Authorization'), body: String(init.body ?? '') })
    return answer(init.method ?? 'GET', path)
  })
})

afterEach(async () => {
  await closeAll()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  localStorage.clear()
  setOnline(true)
})

describe('the app without a connection', () => {
  it('opens signed in long after the session ran out, and shows the last list with its time', async () => {
    await signedIn(session())
    const before = await start()
    expect(before.read().data).toEqual({ reports: [{ id: 'a' }], total: 1 })
    expect(before.line()).toBeNull()
    const readAt = before.read().lastFetchedAt
    await closeAll()

    goOffline()
    vi.setSystemTime(Date.now() + 3 * 60 * 60_000)
    const app = await start()
    expect(app.who()).toMatchObject({ loading: false, user: { id: 'user-1' } })
    expect(app.read()).toMatchObject({ data: { total: 1 }, error: null, lastFetchedAt: readAt })
    expect(app.line()).toBe('No connection. Last read 3 hours ago.')

    // The library gives up after half a minute and says "no session": still signed in here.
    await pass(40_000)
    expect(app.who().user?.id).toBe('user-1')

    // Back: the session is renewed, the list is read again, and the line goes.
    answer = () => json(200, { ok: true, data: { reports: [], total: 0 } })
    await act(async () => goOnline())
    await pass(90_000)
    expect(app.read().data).toEqual({ reports: [], total: 0 })
    expect(app.line()).toBeNull()
    expect(sent.every((s) => s.auth?.startsWith('Bearer '))).toBe(true)
  })

  it('shows it too when there is a network and the server does not answer', async () => {
    await signedIn(session())
    await start()
    await closeAll()
    network = false
    const app = await start()
    expect(app.read()).toMatchObject({ data: { total: 1 }, error: null })
    expect(app.line()).toBe('Mushi Mushi does not answer. Last read just now.')
    // No event says when it is back: it is asked again by itself.
    network = true
    await pass(21_000)
    expect(app.line()).toBeNull()
  })

  it('never answers a decision from the phone, and never sends one later', async () => {
    await signedIn(session())
    const app = await start()
    goOffline()
    const res = await app.api.apiFetch('/v1/admin/reports/a', { method: 'PATCH', body: '{"status":"dismissed"}' })
    expect(res).toMatchObject({ ok: false, error: { code: 'NETWORK_ERROR', message: expect.stringContaining('not sent later') } })
    await act(async () => goOnline())
    await pass(60_000)
    expect(sent.filter((s) => s.method !== 'GET')).toEqual([])
  })

  it('says there is no connection where nothing was kept, not the browser\'s words and the server\'s name', async () => {
    await signedIn(session())
    const app = await start()
    goOffline()
    expect(await app.api.apiFetch('/v1/admin/fixes/f/verification')).toMatchObject({ ok: false, error: { code: 'NETWORK_ERROR', message: 'No connection' } })
    // With a network it is the server that does not answer, and which one helps whoever runs it.
    setOnline(true)
    expect(await app.api.apiFetch('/v1/admin/fixes/g/verification')).toMatchObject({ ok: false, error: { message: expect.stringContaining('Failed to fetch') } })
  })

  it('every way to the server says it in our words, never the browser\'s or the server\'s name', async () => {
    await signedIn(session())
    const { api } = await start()
    goOffline()
    const get = '/v1/admin/audit/export'
    const said = [
      (await api.apiFetch(get)).error?.message,
      await api.apiFetchRaw(get).catch((e: Error) => e.message),
      (await api.apiFetch(get, { method: 'POST' })).error?.message,
      (await api.apiFetchMutate(get)).error?.message,
      await api.apiFetchRaw(get, { method: 'POST' }).catch((e: Error) => e.message),
    ]
    expect(said.slice(0, 2)).toEqual(['No connection', 'No connection'])
    for (const change of said.slice(2)) expect(change).toMatch(/^No connection\. This is not sent later/)
  })

  it('so do the sheets and panels of a fix: what could not be read, and what was not done', async () => {
    await signedIn(session())
    goOffline()
    const app = await start(null, async () => {
      const [merge, gates, quality] = await Promise.all([import('../components/fixes/MergeFixPreflight'), import('../components/fixes/FixGateChecklist'), import('../components/fixes/FixQualityPanel')])
      return createElement(Fragment, null,
        createElement(merge.MergeFixPreflight, { fixId: 'f', prUrl: 'https://github.com/example/shop/pull/41', prNumber: 41, ciConclusion: 'success', agent: 'cursor_cloud' } as never),
        createElement(gates.FixGateChecklist, { fixId: 'f' }),
        createElement(quality.FixQualityPanel, { fixId: 'f' }))
    })
    await act(async () => app.button('Merge')!.click())
    await pass(20_000)
    const shown = `${app.text()} ${document.body.textContent}`
    for (const part of ['AI review', 'Merge checks', 'Quality gate']) expect(shown).toContain(`${part}: could not load (No connection).`)
    expect(shown).not.toMatch(/Failed to fetch|API proxy|localhost|127\.0\.0\.1|supabase/i)
  })

  it('without a network neither the services nor the stored replay are said to be broken', async () => {
    await signedIn(session())
    goOffline()
    const app = await start(null, async () => {
      const [checks, replay] = await Promise.all([import('../components/BackendDiagnostics'), import('../components/report-detail/ReportReplayPlayer')])
      return createElement(Fragment, null, createElement(checks.BackendDiagnostics), createElement(replay.ReportReplayPlayer, { reportId: 'r', events: null, replayPath: 'p/r.json' } as never))
    })
    await act(async () => app.button('Run')!.click())
    await pass(20_000)
    expect(app.text().match(/No connection/g)!.length).toBeGreaterThanOrEqual(4)
    expect(app.text()).toContain('No connection. Open this report again when you are back online.')
    expect(app.text()).not.toMatch(/Unreachable|Failed to fetch|npx supabase|may have expired/)
  })

  it('keeps nothing in a browser tab, and nothing of a read it does not know', async () => {
    await signedIn(session())
    await start('/v1/admin/billing/invoices')
    expect(caches.stores.has('mushi-kept')).toBe(false)
    caches = installApp(false)
    const tab = await start()
    expect(await tab.waiting.keepWaiting(report())).toBeNull()
    expect([...caches.stores.keys()]).toEqual([])
  })

  it('does not show one person what another one read, and forgets it when access ends', async () => {
    await signedIn(session())
    const app = await start()
    expect(caches.stores.has('mushi-kept')).toBe(true)
    localStorage.setItem(app.storageKey, JSON.stringify(session('user-2')))
    await closeAll()
    goOffline()
    const other = await start()
    expect(other.who().user?.id).toBe('user-2')
    expect(other.read()).toMatchObject({ data: null, errorCode: 'NETWORK_ERROR' })

    await act(async () => goOnline())
    answer = () => json(403, { ok: false, error: { code: 'FORBIDDEN', message: 'no' } })
    await other.api.apiFetch(LIST, { scope: 'none', cache: 'no-store' })
    expect(caches.stores.has('mushi-kept')).toBe(false)
  })
})

describe('a report without a connection', () => {
  it('waits, goes once when the connection is back, and is the same report when no answer was heard', async () => {
    await signedIn(session())
    const app = await start()
    goOffline()
    expect(await app.waiting.keepWaiting(report())).toEqual(expect.any(String))
    await pass(10)
    expect(app.line()).toContain('1 report waits.')

    // It arrives, but the answer is lost on the way.
    const heard = answer
    answer = (method, path) => {
      if (method === 'POST') throw new TypeError('Failed to fetch')
      return heard(method, path)
    }
    await act(async () => goOnline())
    await pass(100)
    expect(await app.waiting.listWaiting('user-1')).toHaveLength(1)
    answer = heard
    await pass(21_000)
    const posts = sent.filter((s) => s.method === 'POST')
    expect(posts.map((p) => [p.path, p.key])).toEqual([[`/v1/admin/projects/${APP}/reports`, report().key], [`/v1/admin/projects/${APP}/reports`, report().key]])
    expect(await app.waiting.listWaiting('user-1')).toEqual([])
  })

  it('stays with the reason when the server does not take it, and goes under its own name only', async () => {
    await signedIn(session())
    const app = await start(null)
    await app.waiting.keepWaiting(report())
    await app.waiting.keepWaiting(report('user-2'))
    answer = () => json(402, { ok: false, error: { code: 'QUOTA_EXCEEDED', message: 'The plan is full.' } })
    await app.waiting.sendWaiting('user-1')
    const [refused] = await app.waiting.listWaiting('user-1')
    expect(refused.refused).toBe('The plan is full.')
    await app.waiting.sendWaiting('user-1')
    expect(sent.filter((s) => s.method === 'POST')).toHaveLength(1)

    answer = () => json(201, { ok: true, data: { reportId: 'new-1' } })
    await app.waiting.tryWaitingAgain(refused)
    expect(await app.waiting.sendWaiting('user-1')).toMatchObject([{ reportId: 'new-1' }])
    const posts = sent.filter((s) => s.method === 'POST')
    // Answered once, so it is a new try: an old "no" is not repeated to it.
    expect(posts[1].key).not.toBe(posts[0].key)
    expect(await app.waiting.listWaiting('user-2')).toHaveLength(1)
  })

  it.each([
    ['DB_ERROR', 500, { ok: false, error: { code: 'DB_ERROR', message: 'Not stored.' } }],
    ['PICTURE_NOT_STORED', 503, { ok: false, error: { code: 'PICTURE_NOT_STORED', message: 'Not stored.' } }],
    ['no words', 502, null],
  ])('one that fails every time (%s) does not hold up the next one', async (_code, status, words) => {
    await signedIn(session())
    const app = await start(null)
    await app.waiting.keepWaiting({ ...report(), body: { title: 'Always fails' } })
    await pass(10)
    await app.waiting.keepWaiting({ ...report(), body: { title: 'Good' }, key: '7000000a-0000-4000-8000-000000000001' })
    answer = () => (sent.at(-1)?.body.includes('Always fails') ? (words ? json(status, words) : new Response('<html>', { status })) : json(201, { ok: true, data: { reportId: 'new-1' } }))
    const sending = app.waiting.sendWaiting('user-1')
    await pass(30_000)
    expect(await sending).toMatchObject([{ title: 'Good' }])
    const left = await app.waiting.listWaiting('user-1')
    expect(left).toMatchObject([{ body: { title: 'Always fails' } }])
    expect(left[0].refused).toBeUndefined()
  })

  it.each([
    ['a refused sign-in', 401, 'INVALID_TOKEN'],
    ['a missing second step', 403, 'MFA_REQUIRED'],
    ['too many', 429, 'RATE_LIMITED'],
  ])('%s holds up the rest: the next one would hear the same', async (_why, status, code) => {
    await signedIn(session())
    const app = await start(null)
    await app.waiting.keepWaiting(report())
    await app.waiting.keepWaiting({ ...report(), key: '7000000a-0000-4000-8000-000000000001' })
    answer = () => json(status, { ok: false, error: { code, message: 'no' } })
    const sending = app.waiting.sendWaiting('user-1')
    await pass(30_000)
    expect(await sending).toEqual([])
    expect(new Set(sent.filter((s) => s.method === 'POST').map((s) => s.key)).size).toBe(1)
    const left = await app.waiting.listWaiting('user-1')
    expect(left.map((r) => r.refused)).toEqual([undefined, undefined])
  })

  it('too many in an hour: it waits on, with nothing to decide', async () => {
    await signedIn(session())
    const app = await start(null)
    await app.waiting.keepWaiting(report())
    answer = () => json(429, { ok: false, error: { code: 'RATE_LIMITED', message: 'Later.' } })
    const sending = app.waiting.sendWaiting('user-1')
    await pass(20_000)
    expect(await sending).toEqual([])
    const [left] = await app.waiting.listWaiting('user-1')
    expect(left.refused).toBeUndefined()
    expect(left.key).not.toBe(report().key)
  })
})

describe('signing out', () => {
  it.each([['with', true], ['without', false]])('%s a connection leaves nothing on the phone', async (_w, online) => {
    await signedIn(session())
    const app = await start()
    await app.waiting.keepWaiting(report())
    await (await caches.open('mushi-share')).put('/__mushi_shared_picture', new Response('picture'))
    const unsubscribe = vi.fn(async () => true)
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { getRegistration: async () => ({ pushManager: { getSubscription: async () => ({ unsubscribe }) } }) } })
    if (!online) goOffline()
    await act(async () => {
      void app.who().signOut()
      await vi.advanceTimersByTimeAsync(20_000)
    })
    expect(app.who().session).toBeNull()
    expect(app.line()).toBe(online ? null : 'No connection. You can sign in when it is back.')
    expect([...caches.stores.keys()]).toEqual([])
    // The next notice would name a bug.
    expect(unsubscribe).toHaveBeenCalled()
    Reflect.deleteProperty(navigator, 'serviceWorker')
    // Not even what was still being written.
    await pass(1_000)
    expect([...caches.stores.keys()]).toEqual([])
  })

  it('by the server does the same', async () => {
    await signedIn(session())
    const app = await start()
    await app.waiting.keepWaiting(report())
    await act(async () => {
      await app.api.supabase.auth.signOut({ scope: 'local' })
    })
    await pass(10)
    expect([...caches.stores.keys()]).toEqual([])
  })

  it('the address of the chosen server stays for the next sign-in', async () => {
    const { keepServerChoice, readServerChoice } = await import('./serverChoice')
    await signedIn(session())
    const app = await start()
    keepServerChoice('https://bugs.acme.example')
    await act(async () => {
      await app.api.supabase.auth.signOut({ scope: 'local' })
    })
    await pass(10)
    expect(caches.stores.size).toBe(0)
    expect(readServerChoice()).toBe('https://bugs.acme.example')
    const { wipeDevice } = await import('./onDevice')
    await wipeDevice()
    expect(readServerChoice()).toBe('https://bugs.acme.example')
  })

  it('a write that began before it is taken back', async () => {
    const { putOnDevice, wipeDevice, KEPT_CACHE } = await import('./onDevice')
    const open = caches.open.bind(caches)
    let release!: () => void
    caches.open = async (name) => {
      await new Promise<void>((r) => (release = r))
      return open(name)
    }
    const writing = putOnDevice(KEPT_CACHE, '/x', new Response('x'))
    await wipeDevice()
    release()
    expect(await writing).toBe(false)
    expect(caches.stores.size).toBe(0)
  })
})

describe('how much stays', () => {
  it('the list for all apps stays, its counts for the icon do not', async () => {
    const { isKeptPath } = await import('./keptReads')
    expect(['/v1/admin/needs-you', '/v1/admin/needs-you/counts'].map(isKeptPath)).toEqual([true, false])
  })

  it('Home\'s counts do not push out the lists, and the oldest list goes first', async () => {
    const { keepRead, readKept } = await import('./keptReads')
    const list = (n: number) => `/v1/admin/reports?status=open&offset=${n}&limit=50`
    await keepRead('u', list(0), list(0), 0)
    for (let n = 1; n <= 30; n++) await keepRead('u', `c${n}`, `/v1/admin/reports?days=${n}&limit=1`, n)
    expect((await readKept('u', list(0), list(0)))?.data).toBe(0)
    for (let n = 1; n <= 12; n++) await keepRead('u', list(n), list(n), n)
    expect(await readKept('u', list(0), list(0))).toBeNull()
    expect((await readKept('u', list(12), list(12)))?.data).toBe(12)
    expect(await readKept('u', list(12), list(12), Date.now() + 8 * 24 * 60 * 60_000)).toBeNull()
  })
})
