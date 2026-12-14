/**
 * FILE: firecrawl-v2.test.ts
 * PURPOSE: The shared Firecrawl client speaks API v2: search groups results
 *          under `data.web`, takes `includeDomains` and `categories`, and map
 *          returns link objects. Reading a v2 reply with the v1 shape would
 *          return nothing and look like "no results".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as typeof globalThis & { Deno?: { env: { get: (k: string) => string | undefined } } }).Deno ??= {
  env: { get: (key: string) => process.env[key] },
}

vi.mock('../../supabase/functions/_shared/byok.ts', () => ({
  resolveLlmKey: vi.fn(async () => ({ key: 'fc-test', source: 'env', hint: '…test' })),
  markKeyUsed: vi.fn(async () => {}),
}))

const { firecrawlSearch, firecrawlMapOwnSite, firecrawlScrapeOwnSite } = await import('../../supabase/functions/_shared/firecrawl.ts')

function makeDb() {
  return {
    from(table: string) {
      const q: Record<string, unknown> = {}
      q.select = () => q
      q.eq = () => q
      q.gt = () => q
      q.maybeSingle = async () =>
        table === 'project_settings'
          ? { data: { firecrawl_allowed_domains: [], firecrawl_max_pages_per_call: 5 }, error: null }
          : { data: null, error: null }
      q.upsert = async () => ({ error: null })
      return q
    },
  } as never
}

let fetchMock: ReturnType<typeof vi.fn>
const sent = () => {
  const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit]
  return { url, body: JSON.parse(String(init.body)) as Record<string, unknown> }
}
function reply(json: unknown) {
  fetchMock = vi.fn(async () => new Response(JSON.stringify(json), { status: 200 }))
  vi.stubGlobal('fetch', fetchMock)
}

describe('firecrawl v2 client', () => {
  beforeEach(() => vi.stubEnv('SUPABASE_ENV', 'production'))
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('search reads data.web and passes domains as includeDomains', async () => {
    reply({
      success: true,
      data: {
        web: [
          { url: 'https://github.com/a/b/issues/1', title: 'Issue', description: 'same error' },
          { url: 'https://evil.example/x', title: 'Off-domain', description: 'x' },
        ],
      },
    })
    const res = await firecrawlSearch(makeDb(), 'p1', 'TypeError: x is undefined', {
      domains: ['github.com', 'https://stackoverflow.com/'],
      bypassCache: true,
    })
    const { url, body } = sent()
    expect(url).toBe('https://api.firecrawl.dev/v2/search')
    expect(body).toMatchObject({ query: 'TypeError: x is undefined', includeDomains: ['github.com', 'stackoverflow.com'] })
    expect(body).not.toHaveProperty('categories')
    expect(res.map((r) => r.url)).toEqual(['https://github.com/a/b/issues/1'])
    expect(res[0]!.snippet).toBe('same error')
  })

  it('the developer index is a category, not combined with domains, and can skip page fetches', async () => {
    reply({ data: { web: [{ url: 'https://github.com/o/r/pull/9', title: 'fix', description: 'merged', category: 'developer' }] } })
    const res = await firecrawlSearch(makeDb(), 'p1', 'Request was aborted', {
      category: 'developer',
      domains: ['github.com'],
      scrape: false,
      bypassCache: true,
    })
    const { body } = sent()
    expect(body.categories).toEqual(['developer'])
    expect(body).not.toHaveProperty('includeDomains')
    expect(body).not.toHaveProperty('scrapeOptions')
    expect(res).toHaveLength(1)
  })

  it('still reads a v1-shaped flat array', async () => {
    reply({ data: [{ url: 'https://github.com/a/b', title: 't', description: 'd' }] })
    const res = await firecrawlSearch(makeDb(), 'p1', 'some query here', { bypassCache: true })
    expect(res).toHaveLength(1)
  })

  it('maps the app itself (not its subdomains) and returns URLs from v2 link objects', async () => {
    reply({ success: true, links: [{ url: 'https://app.example/a', title: 'A' }, 'https://app.example/b'] })
    const links = await firecrawlMapOwnSite(makeDb(), 'p1', 'https://app.example')
    expect(sent().url).toBe('https://api.firecrawl.dev/v2/map')
    expect(sent().body).toMatchObject({ url: 'https://app.example', includeSubdomains: false })
    expect(links).toEqual(['https://app.example/a', 'https://app.example/b'])
  })

  it('the own-site scrape is a live fetch with a Firecrawl timeout under the abort', async () => {
    reply({ data: { markdown: '# Home', metadata: { title: 'Home' } } })
    const page = await firecrawlScrapeOwnSite(makeDb(), 'p1', 'https://www.app.example/pricing', 'https://app.example')
    expect(sent().body).toMatchObject({ maxAge: 0, timeout: 15000 })
    // A page of the customer's app: marked as Mushi's QA traffic, the result keeps the bare URL.
    expect(sent().body.url).toBe('https://www.app.example/pricing?mushi_monitor=qa&utm_source=mushi-monitor&utm_medium=qa')
    expect((sent().body.headers as Record<string, string>)['User-Agent']).toMatch(/MushiSiteWatch\/1\.0/)
    expect(page.url).toBe('https://www.app.example/pricing')
    // The site with or without www passes; another site does not.
    await expect(firecrawlScrapeOwnSite(makeDb(), 'p1', 'https://other.example/x', 'https://app.example')).rejects.toThrow(
      'FIRECRAWL_DOMAIN_NOT_ALLOWED',
    )
  })

  // Completion review 2026-12-14: no credits came back as FIRECRAWL_HTTP_402, so the Screens site check
  // read it as one page not captured and went on. It is the account's state: one code for every caller.
  it('the own-site scrape says the account is out of credits (HTTP 402 or its error code), and a refused key', async () => {
    for (const [status, body, code] of [
      [402, '{"error":"Payment required"}', 'FIRECRAWL_NO_CREDITS'],
      [400, '{"code":"insufficient_credits"}', 'FIRECRAWL_NO_CREDITS'],
      [401, '{}', 'FIRECRAWL_AUTH_FAILED'],
      [500, '{}', 'FIRECRAWL_HTTP_500'],
    ] as const) {
      fetchMock = vi.fn(async () => new Response(body, { status }))
      vi.stubGlobal('fetch', fetchMock)
      await expect(firecrawlScrapeOwnSite(makeDb(), 'p1', 'https://app.example/pricing', 'https://app.example')).rejects.toThrow(code)
    }
  })

  it('a project allow-list still filters developer-index results', async () => {
    reply({ data: { web: [{ url: 'https://github.com/a/b/pull/1', title: 'fix' }, { url: 'https://evil.example/x', title: 'x' }] } })
    const db = {
      from(table: string) {
        const q: Record<string, unknown> = {}
        q.select = () => q
        q.eq = () => q
        q.gt = () => q
        q.maybeSingle = async () =>
          table === 'project_settings'
            ? { data: { firecrawl_allowed_domains: ['*.github.com:443', 'github.com'], firecrawl_max_pages_per_call: 5 }, error: null }
            : { data: null, error: null }
        q.upsert = async () => ({ error: null })
        return q
      },
    } as never
    const res = await firecrawlSearch(db, 'p1', 'Request was aborted', { category: 'developer', scrape: false, bypassCache: true })
    expect(res.map((r) => r.url)).toEqual(['https://github.com/a/b/pull/1'])
  })

  it('allow-list entries become bare hostnames for includeDomains', async () => {
    reply({ data: { web: [] } })
    await firecrawlSearch(makeDb(), 'p1', 'some error text here', { domains: ['*.example.com', 'docs.example.org:8443'], bypassCache: true })
    expect(sent().body.includeDomains).toEqual(['example.com', 'docs.example.org'])
  })

  it('search and map load no customer page and are not marked; the own-site scrape is (monitor-url.ts)', async () => {
    const bodies: string[] = []
    for (const run of [
      () => firecrawlSearch(makeDb(), 'p1', 'some error text here', { bypassCache: true }),
      () => firecrawlMapOwnSite(makeDb(), 'p1', 'https://app.example'),
      () => firecrawlScrapeOwnSite(makeDb(), 'p1', 'https://app.example/pricing', 'https://app.example'),
    ]) {
      reply({ success: true, data: { web: [], markdown: '' }, links: [] })
      await run()
      const [, init] = fetchMock.mock.calls[0]! as [string, RequestInit]
      bodies.push(String(init.body) + JSON.stringify(init.headers ?? {}))
    }
    expect(bodies).toHaveLength(3)
    const [search, map, ownSite] = bodies
    for (const b of [search, map]) {
      expect(b).not.toContain('MushiSiteWatch')
      expect(b).not.toContain('mushi_monitor')
    }
    expect(ownSite).toContain('MushiSiteWatch')
    expect(ownSite).toContain('mushi_monitor=qa')
  })
})
