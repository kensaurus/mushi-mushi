/**
 * FILE: web-fetch-provider.test.ts
 * PURPOSE: Who reads public pages for Mushi Mushi (owner 2026-12-09: "let
 *          the user change or host it"): the capability table, the person's
 *          own server address (never private, never http, never an odd port,
 *          never a redirect, checked again with DNS on every call), and the
 *          screenshot address a provider answers with (read only inline or
 *          from a public https address).
 */

import { describe, expect, it } from 'vitest'
import {
  assertProviderAddress,
  canDo,
  checkProviderAddress,
  FIRECRAWL_CLOUD_BASE,
  firecrawlServerAddress,
  isProviderUrl,
  providerCannotMessage,
  providerCaps,
  providerFetch,
  requireCap,
  webFetchProviderOf,
} from '../../supabase/functions/_shared/web-fetch-provider.ts'
import { readScreenshot } from '../../supabase/functions/_shared/screenshot-read.ts'
import { prepareByokSecret } from '../../supabase/functions/_shared/byok-key-rules.ts'
import { probeByokKey } from '../../supabase/functions/_shared/byok-validation.ts'

const publicDns = async () => ['203.0.114.10']
const privateDns = async (_h: string, t: 'A' | 'AAAA') => (t === 'A' ? ['10.0.0.5'] : [])
const png = (bytes = 4) => new Response(new Uint8Array(bytes), { status: 200, headers: { 'content-type': 'image/png' } })

describe('the capability table', () => {
  it('the cloud does everything; a self-hosted Firecrawl maps, reads and searches, with no screenshots, actions, monitors or credits', () => {
    const cloud = webFetchProviderOf(null)
    const own = webFetchProviderOf('https://firecrawl.example.org/')
    expect(cloud).toEqual({ kind: 'firecrawl', baseUrl: FIRECRAWL_CLOUD_BASE })
    expect(own).toEqual({ kind: 'firecrawl_compatible', baseUrl: 'https://firecrawl.example.org' })
    expect(webFetchProviderOf('https://api.firecrawl.dev/').kind).toBe('firecrawl')
    expect(providerCaps('firecrawl')).toEqual(['map', 'scrape', 'batch', 'search', 'screenshot', 'actions', 'monitor', 'credits'])
    expect(providerCaps('firecrawl_compatible')).toEqual(['map', 'scrape', 'batch', 'search'])
    for (const cap of ['screenshot', 'actions', 'monitor', 'credits'] as const) expect(canDo(own, cap)).toBe(false)
    expect(() => requireCap(own, 'screenshot')).toThrow(/cannot take screenshots.*your own computer/)
    expect(() => requireCap(cloud, 'screenshot')).not.toThrow()
    expect(providerCannotMessage('monitor')).toBe('Your Firecrawl server cannot watch pages for changes: its self-hosted version has no engine for it.')
  })
})

describe('the server address', () => {
  it('takes a public https address on the default port, trailing slash dropped', () => {
    expect(checkProviderAddress('https://firecrawl.example.org/')).toEqual({ ok: true, value: 'https://firecrawl.example.org' })
    expect(checkProviderAddress('https://example.org/firecrawl/')).toEqual({ ok: true, value: 'https://example.org/firecrawl' })
    expect(firecrawlServerAddress('https://api.firecrawl.dev')).toEqual({ ok: true, value: null })
  })

  it('refuses http, a private address, an odd port, user:password, a query, and junk', () => {
    const refused = (raw: unknown, re: RegExp) => {
      const r = checkProviderAddress(raw)
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.message).toMatch(re)
    }
    refused('http://firecrawl.example.org', /https/)
    refused('https://10.0.0.5', /private or local/)
    refused('https://169.254.169.254', /private or local/)
    refused('https://localhost', /private or local/)
    refused('https://[::1]', /private or local/)
    refused('https://firecrawl.internal', /private or local/)
    refused('https://firecrawl.example.org:3002', /port 443/)
    refused('https://u:p@firecrawl.example.org', /user name/)
    refused('https://firecrawl.example.org/?x=1', /after \?/)
    refused('', /https address/)
    refused(42, /https address/)
  })

  it('checks DNS on every call: a name that now points to a private network is refused, the cloud is not looked up', async () => {
    const own = webFetchProviderOf('https://firecrawl.example.org')
    await expect(assertProviderAddress(own, publicDns)).resolves.toBeUndefined()
    await expect(assertProviderAddress(own, privateDns)).rejects.toThrow(/private or local network/)
    await expect(assertProviderAddress(webFetchProviderOf(null), privateDns)).resolves.toBeUndefined()
  })

  it('calls the provider with the key, never following a redirect, and only after the DNS check', async () => {
    const own = webFetchProviderOf('https://firecrawl.example.org')
    const calls: Array<[string, RequestInit]> = []
    const fetchImpl = (async (u: string, init: RequestInit) => (calls.push([u, init]), new Response('{}', { status: 302, headers: { location: 'http://169.254.169.254/' } }))) as unknown as typeof fetch
    const res = await providerFetch(own, '/v2/map', { key: 'k', body: { url: 'https://app.example.org' } }, { fetchImpl, resolver: publicDns })
    expect(res.status).toBe(302)
    expect(calls).toHaveLength(1)
    expect(calls[0]![0]).toBe('https://firecrawl.example.org/v2/map')
    expect(calls[0]![1]).toMatchObject({ method: 'POST', redirect: 'manual', headers: { Authorization: 'Bearer k' } })
    await expect(providerFetch(own, '/v2/map', { key: 'k' }, { fetchImpl, resolver: privateDns })).rejects.toThrow(/private/)
    expect(calls).toHaveLength(1)
    expect(isProviderUrl(own, 'https://firecrawl.example.org/v2/batch/scrape/1?skip=10')).toBe(true)
    expect(isProviderUrl(own, 'https://evil.example.org/v2/batch/scrape/1')).toBe(false)
  })

  it('takes any key format for a self-hosted server, and the cloud format otherwise', () => {
    expect(prepareByokSecret('firecrawl', 'my-own-server-key', { baseUrl: 'https://firecrawl.example.org' }).ok).toBe(true)
    expect(prepareByokSecret('firecrawl', 'my-own-server-key').ok).toBe(false)
    expect(prepareByokSecret('firecrawl', 'my-own-server-key', { baseUrl: 'https://api.firecrawl.dev' }).ok).toBe(false)
  })

  it('tests a self-hosted key on its own server, and refuses a private address without sending the key', async () => {
    const seen: string[] = []
    const fetcher = (async (u: string) => (seen.push(u), new Response('{}', { status: 200 }))) as unknown as typeof fetch
    expect((await probeByokKey('firecrawl', 'fc-cloud', undefined, fetcher)).status).toBe('ok')
    expect(seen.pop()).toBe('https://api.firecrawl.dev/v2/team/credit-usage')
    expect((await probeByokKey('firecrawl', 'own-key-123', 'https://firecrawl.example.org', fetcher)).status).toBe('ok')
    expect(seen.pop()).toBe('https://firecrawl.example.org/v2/map')
    const refused = await probeByokKey('firecrawl', 'own-key-123', 'https://10.0.0.5', fetcher)
    expect(refused).toMatchObject({ status: 'error_network', keyStatus: 'pending_validation' })
    expect(seen).toHaveLength(0)
  })
})

describe('the screenshot a provider answers with', () => {
  it('reads an inline picture', async () => {
    const r = await readScreenshot(`data:image/png;base64,${btoa('\x89PNG')}`, { maxBytes: 100 })
    expect(r).toMatchObject({ ok: true, type: 'image/png' })
    if (r.ok) expect(r.bytes.byteLength).toBe(4)
  })

  it('reads a public https address once, no redirect', async () => {
    let n = 0
    const fetchImpl = (async () => (n++, png())) as unknown as typeof fetch
    expect(await readScreenshot('https://storage.googleapis.com/x.png', { maxBytes: 100, fetchImpl, resolver: publicDns })).toMatchObject({ ok: true, type: 'image/png' })
    expect(n).toBe(1)
  })

  it('refuses http, the metadata address, a private DNS answer, a redirect, a non-image and an oversize picture', async () => {
    let n = 0
    const fetchImpl = (async () => (n++, png())) as unknown as typeof fetch
    expect(await readScreenshot('http://storage.googleapis.com/x.png', { maxBytes: 100, fetchImpl })).toMatchObject({ ok: false })
    expect(await readScreenshot('https://169.254.169.254/latest/meta-data', { maxBytes: 100, fetchImpl })).toMatchObject({ ok: false })
    expect(await readScreenshot('https://shots.example.org/x.png', { maxBytes: 100, fetchImpl, resolver: privateDns })).toMatchObject({ ok: false })
    expect(n).toBe(0)
    const redirect = (async () => new Response(null, { status: 302, headers: { location: 'https://storage.googleapis.com/y.png' } })) as unknown as typeof fetch
    expect(await readScreenshot('https://shots.example.org/x.png', { maxBytes: 100, fetchImpl: redirect, resolver: publicDns })).toMatchObject({ ok: false, why: expect.stringMatching(/redirected/) })
    const html = (async () => new Response('<html>', { status: 200, headers: { 'content-type': 'text/html' } })) as unknown as typeof fetch
    expect(await readScreenshot('https://shots.example.org/x.png', { maxBytes: 100, fetchImpl: html, resolver: publicDns })).toMatchObject({ ok: false })
    expect(await readScreenshot('https://shots.example.org/x.png', { maxBytes: 2, fetchImpl, resolver: publicDns })).toMatchObject({ ok: false, why: 'The screenshot is too big.' })
  })
})
