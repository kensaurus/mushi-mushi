/**
 * FILE: apps/admin/src/lib/apiFetchShellAcrossLoads.test.ts
 * PURPOSE: A page load re-read every shell call (2026-12-05: about 10 per load, half of the
 *          console's API calls while the database ran out of memory). A shell read now answers
 *          from the previous load for its short max-age, for the same signed-in user only, and
 *          a write, a reload or a sign-out makes the next read go out again.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  userId: 'user-a' as string | null,
  authListener: null as null | ((event: string, session: unknown) => void),
}))

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    auth: {
      getSession: () =>
        Promise.resolve({
          data: {
            session: mocks.userId
              ? { access_token: `token-${mocks.userId}`, expires_at: 9_999_999_999, user: { id: mocks.userId } }
              : null,
          },
        }),
      onAuthStateChange: (fn: (event: string, session: unknown) => void) => {
        mocks.authListener = fn
        return { data: { subscription: { unsubscribe: () => {} } } }
      },
    },
  }),
}))

vi.mock('@sentry/react', () => ({ addBreadcrumb: vi.fn(), captureException: vi.fn(), captureMessage: vi.fn() }))
vi.mock('./env', () => ({
  RESOLVED_SUPABASE_URL: 'http://supabase.local',
  RESOLVED_SUPABASE_ANON_KEY: 'anon',
  RESOLVED_API_URL: 'http://api.local',
}))

function json(data: unknown) {
  return new Response(JSON.stringify({ ok: true, data }), { status: 200, headers: { 'Content-Type': 'application/json' } })
}

/** A fresh copy of the module, as after a page load; localStorage survives like the browser's. */
async function pageLoad() {
  vi.resetModules()
  return import('./supabase')
}

describe('shell reads across page loads', () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
    window.localStorage.clear()
    window.history.replaceState({}, '', '/')
    mocks.userId = 'user-a'
  })

  it('a reload answers the billing read from the previous load, with no call', async () => {
    const fetchMock = vi.fn(async () => json({ plan: 'free' }))
    vi.stubGlobal('fetch', fetchMock)
    const first = await pageLoad()
    expect(await first.apiFetch('/v1/admin/billing')).toMatchObject({ ok: true, data: { plan: 'free' } })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const second = await pageLoad()
    expect(await second.apiFetch('/v1/admin/billing')).toMatchObject({ ok: true, data: { plan: 'free' } })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('a page read that is not a shell read still goes out on every load', async () => {
    const fetchMock = vi.fn(async () => json({ rows: [] }))
    vi.stubGlobal('fetch', fetchMock)
    await (await pageLoad()).apiFetch('/v1/admin/reports')
    await (await pageLoad()).apiFetch('/v1/admin/reports')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('another user never gets the first user\'s answer', async () => {
    const fetchMock = vi.fn(async () => json({ organizations: ['team-a'] }))
    vi.stubGlobal('fetch', fetchMock)
    await (await pageLoad()).apiFetch('/v1/org', { scope: 'none' })
    mocks.userId = 'user-b'
    await (await pageLoad()).apiFetch('/v1/org', { scope: 'none' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('a write, a reload and a sign-out each make the next read go out', async () => {
    const fetchMock = vi.fn(async () => json({ plan: 'free' }))
    vi.stubGlobal('fetch', fetchMock)
    const a = await pageLoad()
    await a.apiFetch('/v1/admin/billing')
    await a.apiFetch('/v1/admin/billing/spend-cap', { method: 'PUT', body: '{}' })
    await (await pageLoad()).apiFetch('/v1/admin/billing')
    expect(fetchMock).toHaveBeenCalledTimes(3)

    const b = await pageLoad()
    await b.apiFetch('/v1/admin/billing', { cache: 'no-store' })
    expect(fetchMock).toHaveBeenCalledTimes(4)

    mocks.authListener?.('SIGNED_OUT', null)
    await (await pageLoad()).apiFetch('/v1/admin/billing')
    expect(fetchMock).toHaveBeenCalledTimes(5)
  })

  // MB-089 (lead 2026-12-07): the sidebar counts are the same on every page. A reload within 60 s
  // reuses them; a person's write or a later load re-reads them.
  // MB-089: a second navigation within 60 s re-reads only the page (Home) and the activity feed.
  it('every shell read is reused for 60 s across page loads', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const reads = ['/v1/admin/setup', '/v1/admin/projects?view=switcher', '/v1/admin/entitlements', '/v1/admin/billing?view=plan', '/v1/admin/privacy-status?project_id=p1', '/v1/org']
      const fetchMock = vi.fn(async () => json({}))
      vi.stubGlobal('fetch', fetchMock)
      const first = await pageLoad()
      for (const p of reads) await first.apiFetch(p, { scope: 'none' })
      expect(fetchMock).toHaveBeenCalledTimes(reads.length)
      vi.setSystemTime(Date.now() + 55_000)
      const second = await pageLoad()
      for (const p of reads) await second.apiFetch(p, { scope: 'none' })
      expect(fetchMock).toHaveBeenCalledTimes(reads.length)
    } finally {
      vi.useRealTimers()
    }
  })

  it('the sidebar counts are reused for 60 s across page loads, and a write re-reads them', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const path = '/v1/admin/workspace/nav-meta?include=counts%2Csidebar'
      const fetchMock = vi.fn(async () => json({ counts: {} }))
      vi.stubGlobal('fetch', fetchMock)
      await (await pageLoad()).apiFetch(path)
      vi.setSystemTime(Date.now() + 55_000)
      await (await pageLoad()).apiFetch(path)
      expect(fetchMock).toHaveBeenCalledTimes(1)
      vi.setSystemTime(Date.now() + 10_000)
      await (await pageLoad()).apiFetch(path)
      expect(fetchMock).toHaveBeenCalledTimes(2)
      const c = await pageLoad()
      await c.apiFetch('/v1/admin/fixes/dispatch', { method: 'POST', body: '{}' })
      await (await pageLoad()).apiFetch(path)
      expect(fetchMock).toHaveBeenCalledTimes(4)
    } finally {
      vi.useRealTimers()
    }
  })

  // Lead 2026-12-07: what ends the 60 s reuse, in this tab's memory as well as across loads.
  describe('what drops the kept answers', () => {
    const ORG = '/v1/org'
    const refused = (status: number, code: string) => new Response(JSON.stringify({ ok: false, error: { code, message: 'no' } }), { status })
    /** One kept read, then `act`; how many times the read has gone out after asking again. */
    async function readsAfter(act: (m: Awaited<ReturnType<typeof pageLoad>>) => unknown, answer: (url: string) => Response | Promise<Response> = () => json({})) {
      window.localStorage.clear()
      let reads = 0
      vi.stubGlobal('fetch', vi.fn(async (url: string) => {
        if (String(url).endsWith(ORG)) {
          reads++
          return json({})
        }
        return answer(String(url))
      }))
      const m = await pageLoad()
      await m.apiFetch(ORG, { scope: 'none' })
      await m.apiFetch(ORG, { scope: 'none' })
      expect(reads).toBe(1)
      await act(m)
      await m.apiFetch(ORG, { scope: 'none' })
      return reads
    }

    it('sign-out and another user, in the same tab', async () => {
      expect(await readsAfter(() => mocks.authListener?.('SIGNED_OUT', null))).toBe(2)
      expect(await readsAfter(() => {
        mocks.authListener?.('SIGNED_IN', { user: { id: 'user-a' } })
        mocks.authListener?.('SIGNED_IN', { user: { id: 'user-b' } })
      })).toBe(2)
    })

    it('a refused request: 401, 403, or an app this person no longer reaches', async () => {
      for (const [status, code] of [[401, 'UNAUTHORIZED'], [403, 'FORBIDDEN'], [404, 'PROJECT_NOT_FOUND']] as const) {
        window.localStorage.clear()
        expect(await readsAfter((m) => m.apiFetch('/v1/admin/reports', { scope: 'none' }), () => refused(status, code)), code).toBe(2)
      }
      window.localStorage.clear()
      expect(await readsAfter((m) => m.apiFetch('/v1/admin/reports', { scope: 'none' }), () => refused(404, 'NOT_FOUND'))).toBe(1)
    })

    it('a switch to another team', async () => {
      expect(await readsAfter(async (m) => {
        const { setActiveOrgIdSnapshot } = await import('./activeOrg')
        // The first team of a visit is not a switch: nothing is read again.
        setActiveOrgIdSnapshot('11111111-1111-4111-8111-111111111111')
        await m.apiFetch(ORG, { scope: 'none' })
        setActiveOrgIdSnapshot('22222222-2222-4222-8222-222222222222')
      })).toBe(2)
    })

    it('a write, once it lands: a read answered while it ran is not kept', async () => {
      const noop = () => {}
      let land: (r: Response) => void = noop
      const reads = await readsAfter(async (m) => {
        const write = m.apiFetch('/v1/admin/members', { method: 'DELETE', scope: 'none' })
        await m.apiFetch(ORG, { scope: 'none' })
        await vi.waitFor(() => expect(land).not.toBe(noop))
        land(json({}))
        await write
      }, () => new Promise<Response>((resolve) => { land = resolve }))
      expect(reads).toBe(3)
    })

    it("a reload of one view also drops the path's other views", async () => {
      const seen: string[] = []
      vi.stubGlobal('fetch', vi.fn(async (url: string) => {
        seen.push(String(url))
        return json({})
      }))
      const m = await pageLoad()
      await m.apiFetch('/v1/admin/billing?view=plan', { scope: 'none' })
      await m.apiFetch('/v1/admin/billing', { scope: 'none', cache: 'no-store' })
      await m.apiFetch('/v1/admin/billing?view=plan', { scope: 'none' })
      expect(seen).toHaveLength(3)
    })
  })

  it('never keeps a failed answer', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: false, error: { code: 'X', message: 'down' } }), { status: 503 }))
      .mockResolvedValue(json({ plan: 'free' }))
    vi.stubGlobal('fetch', fetchMock)
    await (await pageLoad()).apiFetch('/v1/admin/billing')
    expect(await (await pageLoad()).apiFetch('/v1/admin/billing')).toMatchObject({ ok: true })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})
