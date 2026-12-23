/**
 * Three routes the public SDK key may call. GET /v1/reputation has a call
 * budget and takes the reporter token in a header. The feature board and its
 * vote answer only for an app its owner published, as the public roadmap does,
 * and neither shows the console page a request was written on.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import { publicIdeaBody } from '../../supabase/functions/_shared/public-ideas.ts'

const P = '10000000-0000-4000-8000-000000000001'
const IDEA = '20000000-0000-4000-8000-000000000001'
let db: FakeDb
let limited: string | null

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/storage.ts', () => ({ getStorageAdapter: async () => ({}), getStorageSettings: async () => null }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/auth.ts', async () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => { c.set('projectId', P); await next() }
  return { ...(await vi.importActual<Record<string, unknown>>('../../supabase/functions/_shared/auth.ts')), apiKeyAuth: pass, jwtAuth: pass, adminOrApiKey: () => pass }
})

let app: Hono
let storedKey: string
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const { registerPublicRoutes } = await import('../../supabase/functions/api/routes/public.ts')
  const { registerTesterMarketplaceRoutes } = await import('../../supabase/functions/api/routes/tester-marketplace.ts')
  storedKey = await (await import('../../supabase/functions/_shared/reporter-token.ts')).reporterKey('my-token')
  app = new Hono()
  registerPublicRoutes(app as never)
  registerTesterMarketplaceRoutes(app as never)
}, 30_000)

beforeEach(() => {
  limited = null
  db = makeFakeDb({
    published_apps: [{ id: 'a1', project_id: P, slug: 'shop', name: 'Shop', visibility: 'public' }],
    feature_requests_with_stats: [{ id: IDEA, project_id: P, subject: 'Dark mode', body: '[Feature Request]\n\nAt night.\n\n---\nPage: /reports?status=new', status: 'open', vote_count: 2, comment_count: 0, created_at: '2026-12-01T00:00:00Z', shipped_at: null, shipped_note: null }],
    support_tickets: [{ id: IDEA, project_id: P, category: 'feature' }],
    feature_request_reporter_votes: [],
    reporter_reputation: [{ project_id: P, reporter_token_hash: storedKey, reputation_score: 2, total_points: 70, confirmed_bugs: 3, total_reports: 4 }],
  }, {
    rpc: () => 1,
    rpcError: () => (limited && db.rpcCalls.at(-1)?.args.p_scope === limited ? { code: 'P0001', message: 'rate_limit_exceeded' } : null),
  })
})

const TOKEN = { 'X-Reporter-Token': 'my-token' }
const call = async (path: string, headers: Record<string, string> = {}, method = 'GET') => {
  const res = await app.request(path, { method, headers })
  return { status: res.status, retry: res.headers.get('Retry-After'), json: (await res.json()) as Record<string, any> }
}

describe('GET /v1/reputation', () => {
  it('reads the token from the header, and still from the address', async () => {
    const header = await call('/v1/reputation', TOKEN)
    expect(header.json.data).toEqual({ reputation: 2, totalPoints: 70, confirmedBugs: 3, totalReports: 4 })
    expect(await call('/v1/reputation?reporterToken=my-token')).toEqual(header)
    expect(await call('/v1/reputation')).toMatchObject({ status: 400, json: { error: { code: 'MISSING_TOKEN' } } })
  })

  it.each(['sdk_reputation', 'sdk_reputation_ip'])('has a call budget (%s)', async (scope) => {
    limited = scope
    const res = await call('/v1/reputation', { ...TOKEN, 'cf-connecting-ip': '203.0.113.7' })
    expect(res).toMatchObject({ status: 429, retry: '60', json: { error: { code: 'RATE_LIMITED' } } })
  })
})

describe('the feature board in the widget', () => {
  const vote = () => call(`/v1/reporter/feature-board/${IDEA}/vote`, TOKEN, 'POST')

  it('a published app: ideas and votes work', async () => {
    expect((await call('/v1/reporter/feature-board', TOKEN)).json.data.tickets).toMatchObject([{ id: IDEA, subject: 'Dark mode', my_vote: false }])
    expect(await vote()).toMatchObject({ status: 200, json: { data: { voted: true } } })
  })

  it.each([['paused', () => { db.tables.published_apps![0]!.visibility = 'paused' }], ['never published', () => { db.tables.published_apps = [] }]])('%s: an empty list, and a vote is a 404', async (_c, change) => {
    change()
    expect(await call('/v1/reporter/feature-board', TOKEN)).toMatchObject({ status: 200, json: { ok: true, data: { tickets: [] } } })
    expect(await vote()).toMatchObject({ status: 404, json: { error: { code: 'NOT_FOUND' } } })
    expect(db.tables.feature_request_reporter_votes).toEqual([])
  })

  it('a failed read is an error, not an empty board', async () => {
    db.options.failRead = (t) => (t === 'published_apps' ? 'connection reset' : null)
    expect((await call('/v1/reporter/feature-board', TOKEN)).status).toBe(500)
    expect((await vote()).status).toBe(500)
  })

  it('neither the widget nor the public roadmap shows the console page', async () => {
    const seen = [(await call('/v1/reporter/feature-board', TOKEN)).json.data.tickets[0].body, (await call('/v1/public/roadmap/shop')).json.tickets[0].body]
    expect(seen).toEqual(['At night.', 'At night.'])
  })
})

describe('publicIdeaBody', () => {
  it.each([
    ['[Feature Request]\n\nAt night.\n\n---\nPage: /reports?a=1\n', 'At night.'],
    ['[Feature Request]\n\n(no description provided)\n\n---\nPage: /x', ''],
    ['A list\n---\nPage: one\nPage: two', 'A list\n---\nPage: one\nPage: two'],
    [null, ''],
  ])('%j reads %j', (stored, seen) => {
    expect(publicIdeaBody(stored)).toBe(seen)
  })

  it('stays fast on 5,000 blank lines', () => {
    const started = performance.now()
    for (let i = 0; i < 100; i++) expect(publicIdeaBody(`a${'\n'.repeat(5000)}b`)).toHaveLength(5002)
    expect(performance.now() - started).toBeLessThan(200)
  })
})
