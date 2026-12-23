/**
 * inventory-guards — exhaustive unit tests for the four security
 * primitives consolidated in `_shared/inventory-guards.ts`.
 *
 * The helpers replace the inline scope-check / fetch / rate-limit code
 * that used to live in inventory.ts (audit follow-ups #1, #2, #3, #5).
 * Each test below pins the contract one of those routes depends on:
 *
 *   - assertSafeOutboundUrl: covers every category in OWASP's SSRF
 *     prevention cheatsheet — bad scheme, embedded creds, blocked port,
 *     and every private-IP family (RFC1918, loopback, link-local incl.
 *     cloud metadata, CGNAT, multicast, IPv6 ULA / link-local /
 *     IPv4-mapped).
 *   - hostMatchesAllowlist: wildcards must NOT match the bare apex.
 *   - safeFetch: redirect re-validation + Authorization stripping
 *     across origins (CVE-2025-21620 mitigation).
 *   - RateLimiter: fixed token-bucket math; validates that successive
 *     drops report a coherent retry-after.
 *   - assertProjectScope: a project-bound API key mismatches with 403; an
 *     account key may act on every project its owner can reach and 403s
 *     outside that set; JWT non-members return 403. The account-key path
 *     is also run through the real `adminOrApiKey` middleware, which is
 *     what sets `isOrgScopedKey`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { log } from '../../supabase/functions/_shared/logger.ts'
import { hashApiKey } from '../../supabase/functions/_shared/api-key-mint.ts'
import { runWithKeyProjectScope } from '../../supabase/functions/_shared/key-project-scope.ts'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

const authDb = vi.hoisted(() => ({ current: null as ReturnType<typeof makeFakeDb> | null }))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => authDb.current }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
import {
  RateLimiter,
  assertProjectScope,
  assertSafeOutboundUrl,
  hostMatchesAllowlist,
  inventoryAppAllowHosts,
  isPrivateOrSpecialHost,
  pickCrawlBaseUrl,
  safeFetch,
  stripCredentialsOnCrossHost,
  type ScopeContext,
} from '../../supabase/functions/_shared/inventory-guards.ts'

// ---------------------------------------------------------------------------
// pickCrawlBaseUrl — which URL the cloud crawler uses
// ---------------------------------------------------------------------------

describe('pickCrawlBaseUrl', () => {
  // glot.it's inventory, 2026-10-07: every crawl went to the developer's machine.
  const glot = { base_url: 'https://kensaur.us/glot-it', preview_url: 'http://localhost:3000' }

  it('passes over a localhost preview for the production base_url', () => {
    expect(pickCrawlBaseUrl(null, glot)).toEqual({
      url: 'https://kensaur.us/glot-it',
      source: 'base_url',
      skipped: ['preview_url http://localhost:3000 is a local or private address a cloud crawler cannot reach'],
    })
  })

  it('needs https for a preview only; a public http production URL still counts', () => {
    const choice = pickCrawlBaseUrl(null, { preview_url: 'http://pr-3.preview.example.com', base_url: 'http://legacy.example.com' })
    expect(choice).toEqual({
      url: 'http://legacy.example.com',
      source: 'base_url',
      skipped: ['preview_url http://pr-3.preview.example.com is not https'],
    })
  })

  it('keeps a real https preview ahead of staging and production', () => {
    const app = { base_url: 'https://app.example.com', staging_url: 'https://staging.example.com', preview_url: 'https://pr-12.preview.example.com' }
    expect(pickCrawlBaseUrl(null, app)).toMatchObject({ url: 'https://pr-12.preview.example.com', source: 'preview_url', skipped: [] })
  })

  it.each([
    'http://127.0.0.1:3000',
    'https://192.168.1.20',
    'https://10.0.0.5:8443',
    'https://myapp.localhost',
    'https://devbox.local',
    'http://preview.example.com',
    'not a url',
  ])('rejects %s as a preview and falls through to staging', (preview) => {
    const choice = pickCrawlBaseUrl(null, { preview_url: preview, staging_url: 'https://staging.example.com', base_url: 'https://example.com' })
    expect(choice).toMatchObject({ url: 'https://staging.example.com', source: 'staging_url' })
    expect(choice.skipped).toHaveLength(1)
  })

  it('lets an explicit crawler_base_url win as set', () => {
    expect(pickCrawlBaseUrl(' https://kensaur.us/glot-it ', glot)).toEqual({
      url: 'https://kensaur.us/glot-it',
      source: 'crawler_base_url',
      skipped: [],
    })
  })

  it('returns no URL, with the reasons, when nothing is reachable', () => {
    expect(pickCrawlBaseUrl('', { preview_url: 'http://localhost:3000', base_url: 'ftp://files.example.com' })).toEqual({
      url: null,
      skipped: [
        'preview_url http://localhost:3000 is a local or private address a cloud crawler cannot reach',
        'base_url ftp://files.example.com is not an http(s) URL',
      ],
    })
    expect(pickCrawlBaseUrl(null, null)).toEqual({ url: null, skipped: [] })
  })
})

// ---------------------------------------------------------------------------
// assertSafeOutboundUrl + isPrivateOrSpecialHost + hostMatchesAllowlist
// ---------------------------------------------------------------------------

describe('assertSafeOutboundUrl', () => {
  it('accepts a vanilla https public host', () => {
    const r = assertSafeOutboundUrl('https://example.com/path')
    expect(r.ok).toBe(true)
  })

  it('rejects http:// by default (BAD_SCHEME)', () => {
    const r = assertSafeOutboundUrl('http://example.com/')
    expect(r).toEqual({ ok: false, reason: 'BAD_SCHEME' })
  })

  it('accepts http:// when explicitly allowed', () => {
    const r = assertSafeOutboundUrl('http://example.com/', { allowHttp: true })
    expect(r.ok).toBe(true)
  })

  it('rejects non-http/https schemes (BAD_SCHEME)', () => {
    expect(assertSafeOutboundUrl('file:///etc/passwd').ok).toBe(false)
    expect(assertSafeOutboundUrl('gopher://x.example.com/').ok).toBe(false)
    expect(assertSafeOutboundUrl('javascript:alert(1)').ok).toBe(false)
  })

  it('rejects malformed URLs (INVALID_URL)', () => {
    expect(assertSafeOutboundUrl('not-a-url')).toEqual({
      ok: false,
      reason: 'INVALID_URL',
    })
  })

  it('rejects URLs with embedded credentials (EMBEDDED_CREDENTIALS)', () => {
    const r = assertSafeOutboundUrl('https://user:pass@example.com/')
    expect(r).toEqual({ ok: false, reason: 'EMBEDDED_CREDENTIALS' })
  })

  it('rejects blocked ports', () => {
    expect(assertSafeOutboundUrl('https://example.com:22/').ok).toBe(false)
    expect(assertSafeOutboundUrl('https://example.com:5432/').ok).toBe(false)
    expect(assertSafeOutboundUrl('https://example.com:6379/').ok).toBe(false)
  })

  it('accepts non-blocked custom ports', () => {
    expect(assertSafeOutboundUrl('https://example.com:8443/').ok).toBe(true)
    expect(assertSafeOutboundUrl('https://example.com:443/').ok).toBe(true)
  })

  describe('private-IP blocklist (RFC1918, loopback, link-local, CGNAT)', () => {
    const cases: Array<[string, string]> = [
      ['https://127.0.0.1/', '127.0.0.0/8 loopback'],
      ['https://10.0.0.1/', '10.0.0.0/8'],
      ['https://10.255.255.255/', '10.0.0.0/8 high'],
      ['https://172.16.0.1/', '172.16.0.0/12 low'],
      ['https://172.31.255.255/', '172.16.0.0/12 high'],
      ['https://192.168.1.1/', '192.168.0.0/16'],
      // Cloud metadata IPs — AWS, Azure, DigitalOcean, OpenStack all
      // share 169.254.169.254 (AWS IMDS / Azure / DO metadata).
      ['https://169.254.169.254/', '169.254.0.0/16 cloud metadata'],
      ['https://169.254.1.2/', '169.254.0.0/16 link-local'],
      // CGNAT — could be hit on IPv4-bound runtimes that share the carrier.
      ['https://100.64.0.1/', '100.64.0.0/10 CGNAT low'],
      ['https://100.127.255.255/', '100.64.0.0/10 CGNAT high'],
      ['https://0.0.0.0/', '0.0.0.0/8 unspecified'],
      ['https://224.0.0.1/', '224.0.0.0/4 multicast'],
    ]
    it.each(cases)('rejects %s (%s)', (url) => {
      expect(assertSafeOutboundUrl(url)).toEqual({ ok: false, reason: 'PRIVATE_HOST' })
    })

    it('does NOT reject the just-outside-CGNAT 100.63.x.x', () => {
      expect(assertSafeOutboundUrl('https://100.63.255.255/').ok).toBe(true)
    })

    it('does NOT reject 172.32.x.x (just outside RFC1918)', () => {
      expect(assertSafeOutboundUrl('https://172.32.0.1/').ok).toBe(true)
    })
  })

  describe('private-IPv6 blocklist', () => {
    const cases = [
      ['https://[::1]/', 'IPv6 loopback'],
      ['https://[::]/', 'IPv6 unspecified'],
      ['https://[fc00::1]/', 'fc00::/7 ULA'],
      ['https://[fd12:3456::1]/', 'fd00::/8 ULA'],
      ['https://[fe80::1]/', 'fe80::/10 link-local'],
      ['https://[ff02::1]/', 'ff00::/8 multicast'],
      // IPv4-mapped IPv6 must be re-classified on the embedded v4.
      ['https://[::ffff:127.0.0.1]/', 'IPv4-mapped loopback'],
      ['https://[::ffff:169.254.169.254]/', 'IPv4-mapped cloud metadata'],
    ]
    it.each(cases)('rejects %s (%s)', (url) => {
      expect(assertSafeOutboundUrl(url).ok).toBe(false)
    })
  })

  describe('DNS landmines', () => {
    it('rejects localhost as a hostname', () => {
      expect(assertSafeOutboundUrl('https://localhost/').ok).toBe(false)
    })
    it('rejects metadata.google.internal', () => {
      expect(assertSafeOutboundUrl('https://metadata.google.internal/').ok).toBe(false)
    })
    it('rejects bare `metadata`', () => {
      expect(assertSafeOutboundUrl('https://metadata/').ok).toBe(false)
    })
  })

  describe('host allowlist mode', () => {
    it('accepts an exact-match host', () => {
      const r = assertSafeOutboundUrl('https://app.example.com/x', {
        allowHosts: ['app.example.com'],
      })
      expect(r.ok).toBe(true)
    })

    it('rejects an off-allowlist host even if public', () => {
      const r = assertSafeOutboundUrl('https://other.example.com/', {
        allowHosts: ['app.example.com'],
      })
      expect(r).toEqual({ ok: false, reason: 'HOST_NOT_ALLOWED' })
    })

    it('rejects a private IP even when allowlist is set, when it does not match', () => {
      // The allowlist only opens up the listed hosts; nothing else.
      const r = assertSafeOutboundUrl('https://127.0.0.1/', {
        allowHosts: ['app.example.com'],
      })
      expect(r).toEqual({ ok: false, reason: 'HOST_NOT_ALLOWED' })
    })

    it('wildcard *.example.com matches subdomain but NOT bare apex', () => {
      const allow = ['*.example.com']
      expect(assertSafeOutboundUrl('https://app.example.com/', { allowHosts: allow }).ok).toBe(true)
      expect(assertSafeOutboundUrl('https://example.com/', { allowHosts: allow }).ok).toBe(false)
    })
  })
})

describe('hostMatchesAllowlist', () => {
  it('is case-insensitive', () => {
    expect(hostMatchesAllowlist('APP.example.com', ['app.example.COM'])).toBe(true)
  })
  it('does not let *.example.com match attacker.example.com.evil.com', () => {
    expect(hostMatchesAllowlist('attacker.example.com.evil.com', ['*.example.com'])).toBe(false)
  })
  it('handles empty allowlist as deny-all', () => {
    expect(hostMatchesAllowlist('example.com', [])).toBe(false)
  })
})

describe('isPrivateOrSpecialHost (direct)', () => {
  it('returns false for a normal public DNS name (no IP literal)', () => {
    expect(isPrivateOrSpecialHost('example.com')).toBe(false)
    expect(isPrivateOrSpecialHost('api.acme.io')).toBe(false)
  })
  it('returns true for empty/whitespace input (fail-closed)', () => {
    expect(isPrivateOrSpecialHost('')).toBe(true)
    expect(isPrivateOrSpecialHost('   ')).toBe(true)
  })
})

describe('inventoryAppAllowHosts', () => {
  it('extracts hostnames from base/preview/staging URLs and dedupes', () => {
    const hosts = inventoryAppAllowHosts({
      base_url: 'https://app.example.com/',
      preview_url: 'https://preview.example.com/foo',
      staging_url: 'https://app.example.com/already-seen',
    })
    expect(hosts.sort()).toEqual(['app.example.com', 'preview.example.com'])
  })
  it('skips malformed entries silently', () => {
    const hosts = inventoryAppAllowHosts({
      base_url: 'not a url',
      preview_url: 'https://ok.example.com/',
    })
    expect(hosts).toEqual(['ok.example.com'])
  })
})

// ---------------------------------------------------------------------------
// safeFetch — redirect handling + Authorization stripping
// ---------------------------------------------------------------------------

describe('safeFetch', () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('passes through to fetch on a single hop', async () => {
    const fetchMock = vi.fn(async () => new Response('ok', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const res = await safeFetch(
      'https://example.com/',
      { headers: { Authorization: 'Bearer secret' } },
      { url: { allowHosts: ['example.com'] } },
    )
    expect(res.status).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const init = fetchMock.mock.calls[0]![1] as RequestInit
    const headers = new Headers(init.headers ?? {})
    expect(headers.get('Authorization')).toBe('Bearer secret')
    expect(init.redirect).toBe('manual')
  })

  it('throws outbound-blocked when initial URL is private', async () => {
    vi.stubGlobal('fetch', vi.fn())
    await expect(
      safeFetch('https://127.0.0.1/', {}, { url: {} }),
    ).rejects.toThrow(/outbound-blocked: PRIVATE_HOST/)
  })

  describe('looks each name up first, like publicFetch', () => {
    const answers = (table: Record<string, string[]>) => vi.fn(async (host: string) => table[host] ?? ['93.184.216.34'])

    it.each([
      ['no allowlist', {}],
      ['a host the inventory names', { allowHosts: ['app.example.com'] }],
    ])('a name with a private address is not called: %s', async (_label, url) => {
      const fetchMock = vi.fn()
      vi.stubGlobal('fetch', fetchMock)
      for (const address of ['10.0.0.5', 'fd00:ec2::254']) {
        await expect(safeFetch('https://app.example.com/', {}, { url, resolve: answers({ 'app.example.com': ['93.184.216.34', address] }) })).rejects.toThrow('outbound-blocked: PRIVATE_HOST app.example.com')
      }
      expect(fetchMock).not.toHaveBeenCalled()
    })

    it('a redirect is looked up too', async () => {
      const fetchMock = vi.fn(async () => new Response(null, { status: 302, headers: { Location: 'https://next.example.com/' } }))
      vi.stubGlobal('fetch', fetchMock)
      const resolve = answers({ 'next.example.com': ['10.0.0.5'] })
      await expect(safeFetch('https://app.example.com/', {}, { url: {}, resolve })).rejects.toThrow('outbound-blocked: PRIVATE_HOST next.example.com')
      expect(resolve.mock.calls.map((c) => c[0])).toEqual(['app.example.com', 'next.example.com'])
      expect(fetchMock).toHaveBeenCalledTimes(1)
    })

    it('an address in the allowlist still has to be public', async () => {
      const fetchMock = vi.fn()
      vi.stubGlobal('fetch', fetchMock)
      await expect(safeFetch('https://10.0.0.5/', {}, { url: { allowHosts: ['10.0.0.5'] } })).rejects.toThrow('outbound-blocked: PRIVATE_HOST')
      expect(fetchMock).not.toHaveBeenCalled()
    })

    it('uses the lookup of the runtime, and a public name goes through', async () => {
      const fetchMock = vi.fn(async () => new Response('ok'))
      vi.stubGlobal('fetch', fetchMock)
      vi.stubGlobal('Deno', { resolveDns: async (host: string, type: string) => (type === 'A' ? [host === 'inside.example.com' ? '10.0.0.5' : '93.184.216.34'] : []) })
      expect((await safeFetch('https://app.example.com/', {}, { url: {} })).status).toBe(200)
      await expect(safeFetch('https://inside.example.com/', {}, { url: {} })).rejects.toThrow('PRIVATE_HOST')
      expect(fetchMock).toHaveBeenCalledTimes(1)
    })

    describe('a lookup that fails', () => {
      const failure = (name: string) => Object.assign(new Error(`${name} for this test`), { name })
      const runtime = (a: string[] | Error, aaaa: string[] | Error) =>
        vi.stubGlobal('Deno', { resolveDns: async (_host: string, type: string) => {
          const answer = type === 'A' ? a : aaaa
          if (answer instanceof Error) throw answer
          return answer
        } })

      it.each([
        ['both fail', failure('TimedOut'), failure('TimedOut'), 1],
        ['no A record, and AAAA fails', failure('NotFound'), failure('TimedOut'), 1],
        ['no such name', failure('NotFound'), failure('NotFound'), 0],
        ['A answers, and AAAA fails', ['93.184.216.34'], failure('TimedOut'), 0],
      ])('%s: the request goes out', async (_label, a, aaaa, warnings) => {
        const warn = vi.spyOn(log, 'warn').mockImplementation(() => {})
        vi.stubGlobal('fetch', vi.fn(async () => new Response('ok')))
        runtime(a, aaaa)
        expect((await safeFetch('https://app.example.com/', {}, { url: {} })).status).toBe(200)
        expect(warn).toHaveBeenCalledTimes(warnings)
        if (warnings) expect(warn).toHaveBeenCalledWith(expect.stringContaining('lookup failed'), expect.objectContaining({ host: 'app.example.com' }))
      })

      it('A gives a private address, and AAAA fails: still refused', async () => {
        vi.stubGlobal('fetch', vi.fn())
        runtime(['10.0.0.5'], failure('TimedOut'))
        await expect(safeFetch('https://app.example.com/', {}, { url: {} })).rejects.toThrow('PRIVATE_HOST')
      })
    })

    it('a local test server needs allowPrivateHosts', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => new Response('ok')))
      const resolve = answers({ 'app.example.com': ['127.0.0.1'] })
      expect((await safeFetch('https://app.example.com/', {}, { url: { allowPrivateHosts: true }, resolve })).status).toBe(200)
    })

    describe('MUSHI_ALLOW_PRIVATE_APP_HOSTS, for a server that checks apps in its own network', () => {
      const setting = (value?: string) => vi.stubGlobal('Deno', { env: { get: (name: string) => (name === 'MUSHI_ALLOW_PRIVATE_APP_HOSTS' ? value : undefined) } })
      const inside = answers({ 'app.example.com': ['10.0.0.5'] })
      const listed = { allowHosts: ['app.example.com', '10.0.0.5'] }

      it.each([[undefined], ['0'], ['true'], ['']])('off (%s): a listed host has to be public', async (value) => {
        setting(value)
        const fetchMock = vi.fn()
        vi.stubGlobal('fetch', fetchMock)
        for (const url of ['https://app.example.com/', 'https://10.0.0.5/']) {
          await expect(safeFetch(url, {}, { url: listed, resolve: inside })).rejects.toThrow('outbound-blocked: PRIVATE_HOST')
        }
        expect(fetchMock).not.toHaveBeenCalled()
      })

      it('on: a listed host may have a private address, read at each call', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response('ok')))
        setting('1')
        for (const url of ['https://app.example.com/', 'https://10.0.0.5/']) {
          expect((await safeFetch(url, {}, { url: listed, resolve: inside })).status).toBe(200)
        }
        setting(undefined)
        await expect(safeFetch('https://app.example.com/', {}, { url: listed, resolve: inside })).rejects.toThrow('PRIVATE_HOST')
      })

      it.each([['no allowlist', {}], ['an empty allowlist', { allowHosts: [] }]])('on: with %s the address still has to be public', async (_label, url) => {
        setting('1')
        const fetchMock = vi.fn()
        vi.stubGlobal('fetch', fetchMock)
        for (const target of ['https://app.example.com/', 'https://10.0.0.5/']) {
          await expect(safeFetch(target, {}, { url, resolve: inside })).rejects.toThrow('outbound-blocked: PRIVATE_HOST')
        }
        expect(fetchMock).not.toHaveBeenCalled()
      })

      it('on: a redirect to a host that is not listed is not followed', async () => {
        setting('1')
        const fetchMock = vi.fn(async () => new Response(null, { status: 302, headers: { Location: 'https://10.0.0.6/' } }))
        vi.stubGlobal('fetch', fetchMock)
        await expect(safeFetch('https://app.example.com/', {}, { url: listed, resolve: inside })).rejects.toThrow('outbound-blocked: HOST_NOT_ALLOWED')
        expect(fetchMock).toHaveBeenCalledTimes(1)
      })
    })

    describe('the time limit covers the lookup', () => {
      const never = () => new Promise<string[]>(() => {})

      it('a lookup that never answers fails as DNS_FAILED, and nothing is called', async () => {
        const fetchMock = vi.fn()
        vi.stubGlobal('fetch', fetchMock)
        await expect(safeFetch('https://app.example.com/', {}, { url: {}, resolve: never, timeoutMs: 20 })).rejects.toThrow('outbound-blocked: DNS_FAILED app.example.com')
        vi.stubGlobal('Deno', { resolveDns: never })
        await expect(safeFetch('https://app.example.com/', {}, { url: {}, timeoutMs: 20 })).rejects.toThrow('outbound-blocked: DNS_FAILED app.example.com')
        expect(fetchMock).not.toHaveBeenCalled()
      }, 2_000)

      it('the lookup and the request share one limit', async () => {
        vi.useFakeTimers()
        try {
          let aborted = false
          vi.stubGlobal('fetch', vi.fn((_u: URL, init: RequestInit) => new Promise<Response>((_res, rej) => {
            init.signal?.addEventListener('abort', () => { aborted = true; rej(new Error('aborted')) })
          })))
          const resolve = () => new Promise<string[]>((res) => setTimeout(() => res(['93.184.216.34']), 60))
          const call = expect(safeFetch('https://app.example.com/', {}, { url: {}, resolve, timeoutMs: 100 })).rejects.toThrow('aborted')
          await vi.advanceTimersByTimeAsync(99)
          expect(aborted).toBe(false)
          await vi.advanceTimersByTimeAsync(1)
          expect(aborted).toBe(true)
          await call
          expect(vi.getTimerCount()).toBe(0)
        } finally {
          vi.useRealTimers()
        }
      })
    })
  })

  it('strips Authorization on cross-host redirect (CVE-2025-21620 mitigation)', async () => {
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(
        async () =>
          new Response(null, {
            status: 302,
            headers: { Location: 'https://evil.example.com/' },
          }),
      )
      .mockImplementationOnce(async () => new Response('ok', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const res = await safeFetch(
      'https://app.example.com/',
      { headers: { Authorization: 'Bearer secret', Cookie: 'sess=abc' } },
      { url: { allowHosts: ['app.example.com', 'evil.example.com'] } },
    )

    expect(res.status).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(2)

    const secondInit = fetchMock.mock.calls[1]![1] as RequestInit
    const headers = new Headers(secondInit.headers ?? {})
    expect(headers.get('Authorization')).toBeNull()
    expect(headers.get('Cookie')).toBeNull()
  })

  it('keeps Authorization on same-origin redirect', async () => {
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(
        async () =>
          new Response(null, {
            status: 302,
            headers: { Location: 'https://app.example.com/landing' },
          }),
      )
      .mockImplementationOnce(async () => new Response('ok', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    await safeFetch(
      'https://app.example.com/',
      { headers: { Authorization: 'Bearer secret' } },
      { url: { allowHosts: ['app.example.com'] } },
    )
    const secondInit = fetchMock.mock.calls[1]![1] as RequestInit
    const headers = new Headers(secondInit.headers ?? {})
    expect(headers.get('Authorization')).toBe('Bearer secret')
  })

  it('refuses to follow a redirect into a private IP', async () => {
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(
        async () =>
          new Response(null, {
            status: 302,
            headers: { Location: 'http://169.254.169.254/latest/meta-data/' },
          }),
      )
    vi.stubGlobal('fetch', fetchMock)
    await expect(
      safeFetch(
        'https://app.example.com/',
        {},
        { url: { allowHosts: ['app.example.com'] } },
      ),
    ).rejects.toThrow(/outbound-blocked/)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('caps redirect chain depth', async () => {
    let n = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        n++
        return new Response(null, {
          status: 301,
          headers: { Location: `https://app.example.com/hop${n}` },
        })
      }),
    )
    await expect(
      safeFetch(
        'https://app.example.com/',
        {},
        { url: { allowHosts: ['app.example.com'] }, maxRedirects: 2 },
      ),
    ).rejects.toThrow(/TOO_MANY_REDIRECTS/)
    // 1 initial hop + 2 follow-ups = 3 fetches before we give up.
    expect(n).toBe(3)
  })
})

describe('stripCredentialsOnCrossHost', () => {
  it('keeps headers untouched on same-origin', () => {
    const out = stripCredentialsOnCrossHost(
      { headers: { Authorization: 'Bearer x', Cookie: 'a=b' } },
      true,
    )
    const h = new Headers(out.headers ?? {})
    expect(h.get('Authorization')).toBe('Bearer x')
    expect(h.get('Cookie')).toBe('a=b')
  })
  it('drops Authorization + Cookie + Proxy-Authorization on cross-origin', () => {
    const out = stripCredentialsOnCrossHost(
      {
        headers: {
          Authorization: 'Bearer x',
          Cookie: 'a=b',
          'Proxy-Authorization': 'Basic Y',
          'X-Custom': 'kept',
        },
      },
      false,
    )
    const h = new Headers(out.headers ?? {})
    expect(h.get('Authorization')).toBeNull()
    expect(h.get('Cookie')).toBeNull()
    expect(h.get('Proxy-Authorization')).toBeNull()
    expect(h.get('X-Custom')).toBe('kept')
  })
})

// ---------------------------------------------------------------------------
// RateLimiter — token-bucket math
// ---------------------------------------------------------------------------

describe('RateLimiter', () => {
  it('allows up to `burst` immediate requests', () => {
    const rl = new RateLimiter({ tokensPerMinute: 60, burst: 5 })
    const t0 = 1_000_000
    for (let i = 0; i < 5; i++) {
      const v = rl.consume('p1', t0)
      expect(v.allowed).toBe(true)
    }
    const denied = rl.consume('p1', t0)
    expect(denied.allowed).toBe(false)
    expect(denied.retryAfterSeconds).toBeGreaterThan(0)
  })

  it('refills 1 token per second when configured at 60/min', () => {
    const rl = new RateLimiter({ tokensPerMinute: 60, burst: 1 })
    const t0 = 1_000_000
    expect(rl.consume('p1', t0).allowed).toBe(true)
    expect(rl.consume('p1', t0).allowed).toBe(false)
    // 1 second later → 1 token refilled.
    expect(rl.consume('p1', t0 + 1000).allowed).toBe(true)
  })

  it('keys are isolated across projects', () => {
    const rl = new RateLimiter({ tokensPerMinute: 60, burst: 1 })
    const t0 = 1_000_000
    expect(rl.consume('a', t0).allowed).toBe(true)
    expect(rl.consume('a', t0).allowed).toBe(false)
    // Different project still has its own bucket.
    expect(rl.consume('b', t0).allowed).toBe(true)
  })

  it('reports a Retry-After ≥ 1 even on a near-full bucket so 429 callers can shape headers safely', () => {
    const rl = new RateLimiter({ tokensPerMinute: 60, burst: 1 })
    const t0 = 1_000_000
    rl.consume('p', t0)
    const denied = rl.consume('p', t0 + 100) // 100ms later — barely refilled.
    expect(denied.retryAfterSeconds).toBeGreaterThanOrEqual(1)
  })
})

// ---------------------------------------------------------------------------
// assertProjectScope — auth-method branching
// ---------------------------------------------------------------------------

describe('assertProjectScope', () => {
  function fakeContext(values: Record<string, unknown>): {
    ctx: ScopeContext
    json: ReturnType<typeof vi.fn>
  } {
    const json = vi.fn((body: unknown, status?: number) => {
      // Returning the body shape lets us assert on it directly.
      return new Response(JSON.stringify(body), { status: status ?? 200 })
    })
    const ctx = {
      get: ((key: string) => values[key]) as ScopeContext['get'],
      json,
    } as ScopeContext
    return { ctx, json }
  }

  /**
   * Membership rows `accessibleProjectIds` reads. Only `projects` rows whose
   * `owner_id` equals the queried user are returned; any other `.eq()` is empty.
   */
  function projectsDb(ownedIds: string[], ownerId = 'owner') {
    const projects: Array<Record<string, unknown>> = ownedIds.map((id) => ({ id, owner_id: ownerId }))
    return {
      from(table: string) {
        const rows = table === 'projects' ? projects : []
        return {
          select: () => ({
            eq: (column: string, value: unknown) => ({
              data: rows.filter((row) => row[column] === value),
              error: null,
            }),
          }),
        }
      },
    }
  }

  it('rejects with 401 when no userId is on context', async () => {
    const { ctx } = fakeContext({})
    const r = await assertProjectScope(ctx, 'p1', {} as never)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.response.status).toBe(401)
  })

  it('rejects API-key calls when the key project does not match :projectId', async () => {
    const { ctx, json } = fakeContext({
      userId: 'u',
      projectId: 'pA',
      authMethod: 'apiKey',
    })
    const r = await assertProjectScope(ctx, 'pB', {} as never)
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.response.status).toBe(403)
      const body = json.mock.calls[0]![0] as { error: { code: string } }
      expect(body.error.code).toBe('PROJECT_MISMATCH')
    }
  })

  it('accepts API-key calls when the key project matches :projectId', async () => {
    const { ctx } = fakeContext({
      userId: 'u',
      projectId: 'pA',
      authMethod: 'apiKey',
    })
    const r = await assertProjectScope(ctx, 'pA', {} as never)
    expect(r).toEqual({ ok: true, userId: 'u', authMethod: 'apiKey' })
  })

  // requireFeature writes a project id onto the context before inventory
  // routes (map_user_stories, generate_tdd_from_story, approve_qa_story)
  // call this. That pin is the plan's project, not the account key's binding.
  it('lets an account key act on another project its owner can reach', async () => {
    const { ctx } = fakeContext({
      userId: 'owner',
      projectId: 'pA',
      authMethod: 'apiKey',
      isOrgScopedKey: true,
    })
    const r = await assertProjectScope(ctx, 'pB', projectsDb(['pA', 'pB']) as never)
    expect(r).toEqual({ ok: true, userId: 'owner', authMethod: 'apiKey' })
  })

  it('refuses an account key for a project outside the account', async () => {
    const { ctx, json } = fakeContext({
      userId: 'owner',
      projectId: 'pA',
      authMethod: 'apiKey',
      isOrgScopedKey: true,
    })
    const r = await assertProjectScope(ctx, 'pOut', projectsDb(['pA', 'pB']) as never)
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.response.status).toBe(403)
      const body = json.mock.calls[0]![0] as { error: { code: string } }
      expect(body.error.code).toBe('FORBIDDEN')
    }
  })

  it('keeps a limited account key inside allowed_project_ids', async () => {
    const { ctx, json } = fakeContext({
      userId: 'owner',
      projectId: 'pA',
      authMethod: 'apiKey',
      isOrgScopedKey: true,
    })
    const db = projectsDb(['pA', 'pB'])
    const allowed = await runWithKeyProjectScope('owner', ['pB'], () =>
      assertProjectScope(ctx, 'pB', db as never),
    )
    expect(allowed).toEqual({ ok: true, userId: 'owner', authMethod: 'apiKey' })

    const denied = await runWithKeyProjectScope('owner', ['pA'], () =>
      assertProjectScope(ctx, 'pB', db as never),
    )
    expect(denied.ok).toBe(false)
    if (!denied.ok) {
      expect(denied.response.status).toBe(403)
      const body = json.mock.calls.at(-1)![0] as { error: { code: string } }
      expect(body.error.code).toBe('FORBIDDEN')
    }
  })

  it('refuses an account key when the project rows belong to someone else', async () => {
    const { ctx, json } = fakeContext({
      userId: 'stranger',
      projectId: 'pA',
      authMethod: 'apiKey',
      isOrgScopedKey: true,
    })
    const r = await assertProjectScope(ctx, 'pB', projectsDb(['pA', 'pB'], 'owner') as never)
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.response.status).toBe(403)
      const body = json.mock.calls[0]![0] as { error: { code: string } }
      expect(body.error.code).toBe('FORBIDDEN')
    }
  })

  it('keeps a project-bound key pinned even when its owner can reach the other project', async () => {
    const { ctx, json } = fakeContext({
      userId: 'owner',
      projectId: 'pA',
      authMethod: 'apiKey',
      isOrgScopedKey: false,
    })
    const r = await assertProjectScope(ctx, 'pB', projectsDb(['pA', 'pB']) as never)
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.response.status).toBe(403)
      const body = json.mock.calls[0]![0] as { error: { code: string } }
      expect(body.error.code).toBe('PROJECT_MISMATCH')
    }
  })

  it('falls back to accessibleProjectIds for JWT callers', async () => {
    const { ctx, json } = fakeContext({ userId: 'u', authMethod: 'jwt' })
    // accessibleProjectIds reads three tables — mock them as empty so the
    // user has no access. We pass a thin db stub that returns no rows.
    const fakeDb = {
      from: () => ({
        select: () => ({
          eq: () => ({ data: [], error: null }),
        }),
      }),
    }
    const r = await assertProjectScope(ctx, 'pX', fakeDb as never)
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.response.status).toBe(403)
      const body = json.mock.calls[0]![0] as { error: { code: string } }
      expect(body.error.code).toBe('FORBIDDEN')
    }
  })

  // requireFeature pins the plan's project onto the context after auth.
  // That pin is what used to 403 PROJECT_MISMATCH for an account key.
  it('lets an account key through adminOrApiKey act on a second owned project', async () => {
    const raw = 'mushi_accountkey0123456789abcdef'
    const owner = 'owner'
    authDb.current = makeFakeDb({
      project_api_keys: [
        {
          id: 'k-account',
          key_hash: await hashApiKey(raw),
          key_prefix: raw.slice(0, 12),
          project_id: null,
          is_org_scoped: true,
          allowed_project_ids: null,
          is_active: true,
          scopes: ['mcp:read'],
          owner_user_id: owner,
          last_seen_origin: null,
          browser_seen_at: null,
          projects: null,
        },
      ],
      projects: [
        { id: 'pA', owner_id: owner },
        { id: 'pB', owner_id: owner },
      ],
      organization_members: [],
      project_members: [],
    })
    const { adminOrApiKey } = await import('../../supabase/functions/_shared/auth.ts')
    const vars: Record<string, unknown> = {}
    const c = {
      get: (key: string) => vars[key],
      set: (key: string, value: unknown) => {
        vars[key] = value
      },
      req: {
        header: (name: string) => (name.toLowerCase() === 'x-mushi-api-key' ? raw : undefined),
        path: '/v1/admin/projects/pB/stories/map',
        url: 'https://api.test/v1/admin/projects/pB/stories/map',
      },
      json: (body: unknown, status?: number) => new Response(JSON.stringify(body), { status: status ?? 200 }),
      header: () => {},
    }
    let scope: Awaited<ReturnType<typeof assertProjectScope>> | undefined
    const out = await adminOrApiKey({ scope: 'mcp:read' })(c as never, async () => {
      expect(c.get('isOrgScopedKey')).toBe(true)
      c.set('projectId', 'pA')
      scope = await assertProjectScope(c as unknown as ScopeContext, 'pB', authDb.current as never)
    })
    expect(out).toBeUndefined()
    expect(scope).toEqual({ ok: true, userId: owner, authMethod: 'apiKey' })
  })
})
