/**
 * FILE: packages/server/src/__tests__/site-front-page.test.ts
 * PURPOSE: The plain "does the site answer" request (_shared/site-front-page.ts), and the hourly
 *          poll that makes it for a watch with no Firecrawl key: the counts of the last real check,
 *          its time and its "did not run" reason all stay as they were.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'
import { checkFrontPage } from '../../supabase/functions/_shared/site-front-page.ts'

const h = vi.hoisted(() => ({ handler: null as null | ((req: Request) => Promise<Response>), db: null as unknown }))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => h.db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ requireServiceRoleAuth: () => null }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn(), withSentry: (_n: string, fn: unknown) => fn }))
vi.mock('../../supabase/functions/_shared/firecrawl.ts', () => ({ resolveFirecrawl: async () => null, firecrawlMapOwnSite: vi.fn() }))
vi.mock('../../supabase/functions/_shared/edge-canary.ts', () => ({ runEdgeCanaries: async () => ({ checked: 0 }) }))
vi.mock('../../supabase/functions/_shared/report-classification.ts', () => ({ queueReportClassification: vi.fn() }))

const NOW = new Date('2027-01-01T12:00:00Z')
function ask(...answers: Array<number | string>) {
  const sleep = vi.fn(async () => {})
  const get = vi.fn(async () => {
    const a = answers[Math.min(get.mock.calls.length, answers.length) - 1]
    if (typeof a === 'string') throw new Error(a)
    return { status: a }
  })
  return { get, run: () => checkFrontPage('https://shop.example', { get, sleep, now: () => NOW }) }
}

describe('checkFrontPage', () => {
  it('up on an answer, without a second request', async () => {
    const a = ask(200)
    expect(await a.run()).toEqual({ state: 'up', status: 200, at: NOW.toISOString() })
    expect(a.get).toHaveBeenCalledTimes(1)
  })

  it('down only when two requests fail', async () => {
    expect(await ask(503, 200).run()).toMatchObject({ state: 'up' })
    expect(await ask(503, 502).run()).toMatchObject({ state: 'down', status: 502 })
    expect(await ask(404).run()).toMatchObject({ state: 'down', status: 404 })
    expect(await ask('connection reset').run()).toMatchObject({ state: 'down', status: null })
    expect(await ask('outbound-blocked: DNS_FAILED shop.example').run()).toMatchObject({ state: 'down', status: null })
  })

  it('a refused request is not down, and an address Mushi may not ask gives no answer at all', async () => {
    for (const status of [400, 401, 403, 405, 429, 451]) expect(await ask(status).run()).toMatchObject({ state: 'refused', status })
    expect(await ask('outbound-blocked: PRIVATE_HOST shop.example').run()).toBeNull()
  })
})

describe('site-watch-poll without a Firecrawl key', () => {
  beforeAll(async () => {
    vi.stubGlobal('Deno', { serve: (fn: typeof h.handler) => { h.handler = fn }, env: { get: () => undefined } })
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html></html>', { status: 200 })))
    await import('../../supabase/functions/site-watch-poll/index.ts')
  })

  it('stores the front page answer beside the last real check, and keeps saying the watch did not run', async () => {
    const db = makeFakeDb({
      site_watches: [{ id: 'w1', project_id: 'p1', base_url: 'https://shop.example', page_limit: 25, schedule_cron: '30 1 * * *', status: 'active', firecrawl_monitor_id: 'm1', last_check_id: 'c1', last_checked_at: '2026-12-12T01:00:00Z', last_summary: { totalPages: 29 }, last_error: null }],
    })
    h.db = db
    const res = await h.handler!(new Request('https://x.test', { method: 'POST' }))
    expect(res.status).toBe(200)
    expect(db.table('site_watches')[0]).toMatchObject({
      last_checked_at: '2026-12-12T01:00:00Z',
      last_error: 'No Firecrawl key for this app.',
      last_summary: { totalPages: 29, frontPage: { state: 'up', status: 200 } },
    })
  })
})
