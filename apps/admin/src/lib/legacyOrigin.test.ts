/**
 * @vitest-environment jsdom
 *
 * The console's OLD address (kensaur.us/mushi-mushi/admin, an origin shared
 * with other apps) clears the console's storage there and forwards to the
 * console's own origin (ADR 0091). It must:
 *   - remove the console's sign-in and saved accounts, and nothing that
 *     belongs to another kensaur.us app (glot-it's Supabase session, the Mushi
 *     SDK keys an embedding app uses);
 *   - keep the page and query, never carry a session over in the URL;
 *   - retire the old service worker and its caches.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import legacySource from '../../legacy-origin/legacy-redirect.js?raw'
import killSwitchSource from '../../legacy-origin/sw.js?raw'

interface LegacyApi {
  CONSOLE_ORIGIN: string
  isConsoleKey(key: string, refs: string[]): boolean
  clearConsoleStorage(local: Storage | null, session: Storage | null): string[]
  destination(loc: { pathname: string; search?: string; hash?: string }): string | null
  run(win: unknown): Promise<unknown>
}

let api: LegacyApi

beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.__MUSHI_LEGACY_NO_AUTORUN__ = true
  new Function(legacySource)()
  api = g.MushiLegacyOrigin as LegacyApi
})

afterEach(() => {
  localStorage.clear()
  sessionStorage.clear()
})

describe('clearing the old origin', () => {
  it('removes the console session, saved accounts and console keys', () => {
    localStorage.setItem('sb-dxptnwrhwsqckaftyymj-auth-token', '{"access_token":"a","refresh_token":"r"}')
    localStorage.setItem('sb-dxptnwrhwsqckaftyymj-auth-token-code-verifier', 'v')
    localStorage.setItem('sb-dxptnwrhwsqckaftyymj-auth-token-user', '{}')
    localStorage.setItem('mushi:accounts', '{"accounts":[{"session":{"refresh_token":"r2"}}]}')
    localStorage.setItem('mushi:active_project_id', 'p1')
    localStorage.setItem('mushi:needs-you-seen:p1', '3')
    localStorage.setItem('mushi:pagehelp:dismissed:Reports', '1')
    sessionStorage.setItem('mushi:github-grant:p1', 'g')

    const removed = api.clearConsoleStorage(localStorage, sessionStorage)

    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
    expect(removed).toContain('mushi:accounts')
    expect(removed).toContain('sb-dxptnwrhwsqckaftyymj-auth-token')
  })

  it("keeps every other kensaur.us app's storage", () => {
    const others: Record<string, string> = {
      // glot-it's own Supabase project on the same origin
      'sb-ixrdttionueowivjdlyb-auth-token': '{"access_token":"glot"}',
      // the Mushi SDK inside an embedding app (packages/web, packages/core)
      'mushi:capture': '1',
      'mushi:tester-jwt:proj': 't',
      'mushi:last-run': '1',
      mushi_session_id: 's',
      mushi_offline_queue: '[]',
      mushi_fingerprint_hash: 'h',
      'mushi-launcher-hidden': '1',
      // the docs site's own keys
      'mushi:docs:auth': '{}',
      kensaurus_attribution: '{}',
    }
    for (const [k, v] of Object.entries(others)) localStorage.setItem(k, v)
    localStorage.setItem('mushi:accounts', '{}')

    api.clearConsoleStorage(localStorage, sessionStorage)

    for (const [k, v] of Object.entries(others)) expect(localStorage.getItem(k)).toBe(v)
    expect(localStorage.getItem('mushi:accounts')).toBeNull()
  })

  it("also clears a self-hosted backend's session the console was pointed at", () => {
    localStorage.setItem('mushi_admin_supabase_url', 'https://abcdefghijklmnop.supabase.co')
    localStorage.setItem('sb-abcdefghijklmnop-auth-token', '{}')
    api.clearConsoleStorage(localStorage, null)
    expect(localStorage.getItem('sb-abcdefghijklmnop-auth-token')).toBeNull()
    expect(localStorage.getItem('mushi_admin_supabase_url')).toBeNull()
  })
})

describe('where the old address forwards to', () => {
  it('keeps the page and query on the console origin', () => {
    expect(api.CONSOLE_ORIGIN).toBe('https://mushi.kensaur.us')
    expect(api.destination({ pathname: '/mushi-mushi/admin/' })).toBe('https://mushi.kensaur.us/')
    expect(api.destination({ pathname: '/mushi-mushi/admin' })).toBe('https://mushi.kensaur.us/')
    expect(api.destination({ pathname: '/mushi-mushi/admin/index.html' })).toBe('https://mushi.kensaur.us/')
    expect(api.destination({ pathname: '/mushi-mushi/admin/reports/r1', search: '?tab=fix', hash: '#notes' })).toBe(
      'https://mushi.kensaur.us/reports/r1?tab=fix#notes',
    )
  })

  it('passes the CLI sign-in code and email-link token_hash through', () => {
    expect(api.destination({ pathname: '/mushi-mushi/admin/cli-auth', search: '?code=ABCD-1234' })).toBe(
      'https://mushi.kensaur.us/cli-auth?code=ABCD-1234',
    )
    expect(api.destination({ pathname: '/mushi-mushi/admin/auth/confirm', search: '?token_hash=abc&type=email' })).toBe(
      'https://mushi.kensaur.us/auth/confirm?token_hash=abc&type=email',
    )
  })

  it('never carries a session over in the address', () => {
    const url = api.destination({
      pathname: '/mushi-mushi/admin/reset-password',
      hash: '#access_token=a&refresh_token=r&type=recovery',
    })
    expect(url).toBe('https://mushi.kensaur.us/reset-password')
  })

  it('asks for a fresh sign-in when the link needs the removed PKCE verifier', () => {
    expect(api.destination({ pathname: '/mushi-mushi/admin/', search: '?code=2f6d0a52-7b1e-4c2a-9a55-0e1c2b3d4e5f' })).toBeNull()
  })

  it('cannot be turned into an open redirect', () => {
    for (const pathname of ['/mushi-mushi/admin//evil.example/x', '/mushi-mushi/admin/\\evil.example']) {
      const url = new URL(api.destination({ pathname })!)
      expect(url.origin).toBe('https://mushi.kensaur.us')
    }
  })
})

describe('run()', () => {
  it('clears, unregisters the old worker, deletes its caches, then replaces the location', async () => {
    localStorage.setItem('sb-dxptnwrhwsqckaftyymj-auth-token', '{}')
    const unregisterOld = vi.fn(async () => true)
    const unregisterOther = vi.fn(async () => true)
    const deleted: string[] = []
    const replace = vi.fn()
    const win = {
      localStorage,
      sessionStorage,
      document,
      location: { pathname: '/mushi-mushi/admin/settings', search: '', hash: '', replace },
      navigator: {
        serviceWorker: {
          getRegistrations: async () => [
            { scope: 'https://kensaur.us/mushi-mushi/admin/', unregister: unregisterOld },
            { scope: 'https://kensaur.us/glot-it/', unregister: unregisterOther },
          ],
        },
      },
      caches: {
        keys: async () => ['mushi-admin-shell-v1', 'mushi-share', 'glot-it-pages'],
        delete: async (n: string) => {
          deleted.push(n)
          return true
        },
      },
    }
    await api.run(win)
    expect(localStorage.getItem('sb-dxptnwrhwsqckaftyymj-auth-token')).toBeNull()
    expect(unregisterOld).toHaveBeenCalled()
    expect(unregisterOther).not.toHaveBeenCalled()
    expect(deleted.sort()).toEqual(['mushi-admin-shell-v1', 'mushi-share'])
    expect(replace).toHaveBeenCalledWith('https://mushi.kensaur.us/settings')
  })
})

describe('the old service worker kill switch', () => {
  it('takes over, deletes console caches, unregisters and reloads its tabs', async () => {
    const listeners: Record<string, (e: unknown) => void> = {}
    const deleted: string[] = []
    const navigate = vi.fn(async () => null)
    const selfLike = {
      addEventListener: (type: string, fn: (e: unknown) => void) => {
        listeners[type] = fn
      },
      skipWaiting: vi.fn(),
      registration: { unregister: vi.fn(async () => true) },
      clients: {
        claim: vi.fn(async () => undefined),
        matchAll: async () => [{ url: 'https://kensaur.us/mushi-mushi/admin/reports', navigate }],
      },
    }
    const cachesLike = {
      keys: async () => ['mushi-admin-shell-v1', 'glot-it-pages'],
      delete: async (n: string) => {
        deleted.push(n)
        return true
      },
    }
    new Function('self', 'caches', killSwitchSource)(selfLike, cachesLike)

    listeners.install!({})
    expect(selfLike.skipWaiting).toHaveBeenCalled()
    let work: Promise<unknown> = Promise.resolve()
    listeners.activate!({ waitUntil: (p: Promise<unknown>) => (work = p) })
    await work
    expect(deleted).toEqual(['mushi-admin-shell-v1'])
    expect(selfLike.registration.unregister).toHaveBeenCalled()
    expect(navigate).toHaveBeenCalledWith('https://kensaur.us/mushi-mushi/admin/reports')
    expect(listeners.fetch).toBeUndefined()
  })
})
