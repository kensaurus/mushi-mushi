/**
 * POST /v1/sdk/events (api/routes/events.ts): a 200 that says accepted ≥ 1 means the rows are in
 * product_events, and a batch that stores fewer events than it carried leaves one log line with the
 * counts per reason (never event names or properties). A fully stored batch logs nothing.
 * (2026-12-07: a day went on 200s that only carried identify.)
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const P = '1000000a-0000-4000-8000-00000000abcd'
let db: FakeDb
const lines: Array<{ msg: string; fields: Record<string, unknown> }> = []

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const logger: Record<string, unknown> = {
    info: (msg: string, fields: Record<string, unknown> = {}) => lines.push({ msg, fields }),
    warn: () => {},
    error: () => {},
    debug: () => {},
  }
  logger.child = () => logger
  return { log: logger, createLogger: () => logger }
})
vi.mock('../../supabase/functions/api/routes/ingest-budget.ts', () => ({ claimIngestBudget: async () => 'ok', clientIp: () => null }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  apiKeyAuth: async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('projectId', P)
    c.set('apiKeyScopes', ['report:write'])
    await next()
  },
}))

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const { registerEventRoutes } = await import('../../supabase/functions/api/routes/events.ts')
  app = new Hono()
  registerEventRoutes(app as never)
}, 60_000)

beforeEach(() => {
  lines.length = 0
  db = makeFakeDb(
    { projects: [{ id: P, organization_id: null }], project_settings: [{ project_id: P, product_events_enabled: true }], product_events: [] },
    { rpc: () => [] },
  )
})

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'
const post = async (events: Array<Record<string, unknown>>, ua = UA) => {
  const res = await app.request('/v1/sdk/events', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': ua },
    body: JSON.stringify({ anon_id: 'a-1', surface: 'web', events }),
  })
  return { status: res.status, body: (await res.json()) as { data?: { accepted: number; dropped: number } } }
}
const ts = () => new Date().toISOString()
const dropLines = () => lines.filter((l) => l.msg === 'events: batch not fully stored')

describe('POST /v1/sdk/events', () => {
  it('a 200 with accepted ≥ 1 means the rows are stored, and logs nothing', async () => {
    // Distinct dedup keys: the fake treats two null keys as one conflict, Postgres does not.
    const res = await post([{ name: 'probe_event', ts: ts(), properties: {}, dedup_key: 'd-1' }, { name: 'probe_two', ts: ts(), properties: { a: 1 }, dedup_key: 'd-2' }])
    expect(res.status).toBe(200)
    expect(res.body.data?.accepted).toBe(2)
    expect(db.table('product_events').map((r) => r.event_name).sort()).toEqual(['probe_event', 'probe_two'])
    expect(dropLines()).toEqual([])
  })

  it('an identify-only batch stores nothing and says so once, with counts only', async () => {
    const res = await post([{ name: 'identify', ts: ts(), properties: {} }])
    expect(res.body.data).toEqual({ accepted: 0, dropped: 0 })
    expect(db.table('product_events')).toEqual([])
    expect(dropLines()).toEqual([{ msg: 'events: batch not fully stored', fields: { project: 'abcd', received: 1, accepted: 0, identify: 1 } }])
  })

  it('names the reason for each event it did not store, and never an event name', async () => {
    await post([
      { name: 'kept_event', ts: ts(), properties: {} },
      { name: 'project_created', ts: ts(), properties: {} },
      { name: 'identify', ts: ts(), properties: {} },
    ])
    expect(db.table('product_events').map((r) => r.event_name)).toEqual(['kept_event'])
    const [line] = dropLines()
    expect(line.fields).toEqual({ project: 'abcd', received: 3, accepted: 1, server_owned: 1, identify: 1 })
    expect(JSON.stringify(line)).not.toMatch(/kept_event|project_created/)
  })

  it('an automated browser is answered 200, stores nothing and is logged as such', async () => {
    const res = await post([{ name: 'probe_event', ts: ts(), properties: {} }], 'Mozilla/5.0 HeadlessChrome/140.0')
    expect(res.body.data).toMatchObject({ accepted: 0, dropped: 1 })
    expect(db.table('product_events')).toEqual([])
    expect(dropLines()[0].fields).toEqual({ project: 'abcd', received: 1, accepted: 0, automated_agent: 1 })
  })
})
