/**
 * GET /v1/reports/:id/status and /v1/reports/by-trace answer any project key.
 * The SDK's key ships inside the app, so it gets a report's status and never
 * what the report is about. The real routes run on a stand-in that returns
 * only the columns a query asks for, as PostgREST does.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'

type Row = Record<string, unknown>
const REPORT: Row = {
  id: '3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f', status: 'classified', category: 'bug', severity: 'high',
  summary: 'words of another reporter', created_at: '2026-12-23T00:00:00Z',
}

/** Any chain of filters ends in REPORT, cut to the selected columns. */
function reportsQuery(): unknown {
  let columns: string[] = []
  const cut = () => Object.fromEntries(columns.map((k) => [k, REPORT[k]]))
  const q: unknown = new Proxy({}, {
    get: (_t, k) => {
      if (k === 'select') return (list: string) => { columns = list.split(',').map((x) => x.trim()); return q }
      if (k === 'single') return async () => ({ data: cut(), error: null })
      if (k === 'then') return (done: (v: unknown) => void) => done({ data: [cut()], error: null })
      return () => q
    },
  })
  return q
}

let key: { scopes: string[]; signals: Row }

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => ({ from: () => reportsQuery() }) }))
vi.mock('../../supabase/functions/_shared/auth.ts', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('../../supabase/functions/_shared/auth.ts')),
  apiKeyAuth: async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('projectId', 'p')
    c.set('apiKeyScopes', key.scopes)
    c.set('apiKeyBrowserSignals', key.signals)
    await next()
  },
}))
vi.mock('../../supabase/functions/_shared/storage.ts', () => ({ getStorageAdapter: async () => ({}), getStorageSettings: async () => null }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const { registerPublicRoutes } = await import('../../supabase/functions/api/routes/public.ts')
  app = new Hono()
  registerPublicRoutes(app as never)
}, 30_000)

const get = async (path: string, headers: Record<string, string> = {}) => ((await (await app.request(path, { headers })).json()) as { data: Row }).data
const STATUS = `/v1/reports/${String(REPORT.id)}/status`
const TRACE = `/v1/reports/by-trace?traceId=${'a'.repeat(32)}`
const never = { last_seen_origin: null, browser_seen_at: null }

describe('what a project key reads of a report', () => {
  it.each([
    ['the SDK key, also one that no browser has sent yet', { scopes: ['report:write'], signals: never }, {}],
    ['an agent key that a browser has sent before', { scopes: ['report:write', 'mcp:read'], signals: { ...never, browser_seen_at: '2026-12-01' } }, {}],
    ['an agent key sent by a web page', { scopes: ['report:write', 'mcp:read'], signals: never }, { Origin: 'https://example.com' }],
  ])('%s: the status, not what it is about', async (_name, k, headers) => {
    key = k
    expect(await get(STATUS, headers)).toEqual({ status: 'classified' })
    expect(await get(TRACE, headers)).toEqual({ reports: [{ id: REPORT.id, status: 'classified', created_at: REPORT.created_at }] })
  })

  it('a private agent key: also the category, severity and summary', async () => {
    key = { scopes: ['report:write', 'mcp:read'], signals: never }
    expect(await get(STATUS)).toEqual({ status: 'classified', category: 'bug', severity: 'high', summary: REPORT.summary })
    expect(await get(TRACE)).toEqual({ reports: [REPORT] })
  })
})
