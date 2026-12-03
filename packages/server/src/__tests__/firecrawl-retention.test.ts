/**
 * FILE: packages/server/src/__tests__/firecrawl-retention.test.ts
 * PURPOSE: Firecrawl keeps no copy of customer pages or report-derived
 *          results (ADR 0096): every scrape, batch scrape and search result
 *          scrape sends `storeInCache: false`. A project that turns on
 *          firecrawl_zdr also sends Firecrawl's zero-retention fields
 *          (`zeroDataRetention`, search `enterprise: ['zdr']`). A search
 *          query (often report text) never goes to Langfuse; only its length
 *          and a hash do, and a scraped URL goes without its query string.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as typeof globalThis & { Deno?: { env: { get: (k: string) => string | undefined } } }).Deno ??= {
  env: { get: (key: string) => process.env[key] },
}

vi.mock('../../supabase/functions/_shared/byok.ts', () => ({
  resolveLlmKey: vi.fn(async () => ({ key: 'fc-test', source: 'env', hint: 'test' })),
  markKeyUsed: vi.fn(async () => {}),
}))
const traces: Array<{ name: string; meta: Record<string, unknown> }> = []
vi.mock('../../supabase/functions/_shared/observability.ts', () => ({
  createTrace: (name: string, meta: Record<string, unknown>) => {
    traces.push({ name, meta })
    return { id: 't', span: () => ({ end: () => {} }), end: async () => {} }
  },
}))

const fc = await import('../../supabase/functions/_shared/firecrawl.ts')
const { monitorScrapeBody } = await import('../../supabase/functions/_shared/monitor-url.ts')

let zdr = false
function makeDb() {
  return {
    from(table: string) {
      const q: Record<string, unknown> = {}
      q.select = () => q
      q.eq = () => q
      q.gt = () => q
      q.maybeSingle = async () =>
        table === 'project_settings'
          ? { data: { firecrawl_allowed_domains: ['docs.example.org'], firecrawl_max_pages_per_call: 5, firecrawl_zdr: zdr }, error: null }
          : { data: null, error: null }
      q.upsert = async () => ({ error: null })
      return q
    },
  } as never
}

let bodies: Array<Record<string, unknown>>
beforeEach(() => {
  zdr = false
  bodies = []
  traces.length = 0
  vi.stubEnv('SUPABASE_ENV', 'production')
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)))
    return new Response(JSON.stringify({ success: true, id: 'batch-1', data: { web: [], markdown: '# a', metadata: { statusCode: 200 } } }), { status: 200 })
  }))
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('Firecrawl keeps no copy', () => {
  it('scrapes and batch scrapes send storeInCache:false and, by default, no ZDR field', async () => {
    await fc.firecrawlScrapeOwnSite(makeDb(), 'p1', 'https://app.example/a?token=abc', 'https://app.example')
    await fc.firecrawlScrape(makeDb(), 'p1', 'https://docs.example.org/x')
    await fc.firecrawlBatchScrapeOwnSite(makeDb(), 'p1', ['https://app.example/b'], 'https://app.example')
    expect(bodies).toHaveLength(3)
    for (const b of bodies) {
      expect(b.storeInCache).toBe(false)
      expect(b).not.toHaveProperty('zeroDataRetention')
    }
    // The trace keeps the URL without its query string.
    expect(traces[0].meta.url).toBe('https://app.example/a')
  })

  it('search result pages are not cached, and the query stays out of the trace', async () => {
    const query = 'TypeError at checkout for jane@example.com'
    await fc.firecrawlSearch(makeDb(), 'p1', query, { bypassCache: true })
    expect((bodies[0].scrapeOptions as Record<string, unknown>).storeInCache).toBe(false)
    expect(bodies[0]).not.toHaveProperty('enterprise')
    expect(JSON.stringify(traces[0].meta)).not.toContain('checkout')
    expect(traces[0].meta).toMatchObject({ queryLength: query.length, queryHash: expect.stringMatching(/^[0-9a-f]{8}$/) })
  })

  it('firecrawl_zdr on: zeroDataRetention on scrapes, enterprise zdr on search', async () => {
    zdr = true
    await fc.firecrawlScrapeOwnSite(makeDb(), 'p1', 'https://app.example/a', 'https://app.example')
    await fc.firecrawlBatchScrapeOwnSite(makeDb(), 'p1', ['https://app.example/b'], 'https://app.example')
    await fc.firecrawlSearch(makeDb(), 'p1', 'q', { bypassCache: true })
    expect(bodies[0]).toMatchObject({ storeInCache: false, zeroDataRetention: true })
    expect(bodies[1]).toMatchObject({ storeInCache: false, zeroDataRetention: true })
    expect(bodies[2].enterprise).toEqual(['zdr'])
  })

  it('every customer page load built by monitorScrapeBody carries storeInCache:false, unless the caller set it', () => {
    expect(monitorScrapeBody('audit', { url: 'https://app.example' }).storeInCache).toBe(false)
    expect(monitorScrapeBody('audit', { url: 'https://app.example', storeInCache: true }).storeInCache).toBe(true)
  })
})
