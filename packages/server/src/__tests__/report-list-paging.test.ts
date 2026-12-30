/**
 * FILE: report-list-paging.test.ts
 * PURPOSE: GET /v1/admin/reports never repeats a bug on the next page or leaves one out. Severity has four
 *          values, and Postgres may return equal rows in any order, a different one on each read, so
 *          sorting by it alone gave page 2 some of page 1's bugs (found 2026-12-18 on All apps). Ties go
 *          by newest first, then id, under every sort. The stored rows are reshuffled before each read
 *          here, which is what the database is free to do.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const P = '1000000e-0000-4000-8000-000000000001'
const Q = '1000000e-0000-4000-8000-000000000002'
const ORG = '9000000e-0000-4000-8000-000000000001'
const USER = '3000000e-0000-4000-8000-000000000001'
let db: FakeDb

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', USER)
    c.set('authMethod', 'jwt')
    await next()
  }
  return { jwtAuth: pass, adminOrApiKey: () => pass, apiKeyAuth: pass }
})

const RANK: Record<string, number> = { critical: 4, high: 3, medium: 2, low: 1 }
const id = (n: number) => `2000000e-0000-4000-8000-${String(n).padStart(12, '0')}`
/** Three bugs a minute, so `created_at` has ties of its own. */
const bug = (n: number, severity: string | null, project = P) => ({
  id: id(n), project_id: project, source: 'widget', lane: 'bug', status: 'classified', severity, severity_rank: severity ? RANK[severity] : null,
  description: `bug ${n}`, component: 'cart', confidence: 0.9, reporter_token_hash: 'rk1_person',
  created_at: new Date(Date.UTC(2026, 11, 1, 0, Math.floor(n / 3))).toISOString(),
})
const HIGH = Array.from({ length: 70 }, (_, i) => bug(i + 1, 'high'))
const ALL = [...HIGH, bug(101, 'low'), bug(102, null), bug(103, 'critical'), bug(104, 'medium'), bug(105, null)]
/** All apps: a second app whose high bugs share their minutes with the first app's. */
const OTHER = Array.from({ length: 40 }, (_, i) => bug(201 + i, 'high', Q))

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: { env: { get: (k: string) => string | undefined } } }).Deno = {
    env: { get: (k: string) => (k === 'SUPABASE_URL' ? 'https://x.supabase.co' : k === 'SUPABASE_SERVICE_ROLE_KEY' ? 'srk' : undefined) },
  }
  const { registerReportsRoutes } = await import('../../supabase/functions/api/routes/reports.ts')
  app = new Hono()
  registerReportsRoutes(app as never)
})

/** The same rows, stored in another order on each read. */
function store(turn: number) {
  const rows = [...ALL, ...OTHER].sort((a, b) => ((Number(a.id.slice(-4)) * (turn * 37 + 11)) % 101) - ((Number(b.id.slice(-4)) * (turn * 37 + 11)) % 101))
  db = makeFakeDb({
    organization_members: [{ user_id: USER, organization_id: ORG, role: 'owner' }],
    project_members: [],
    projects: [
      { id: P, name: 'App', organization_id: ORG, owner_id: USER, created_at: '2020-01-01T00:00:00.000Z' },
      { id: Q, name: 'Other', organization_id: ORG, owner_id: USER, created_at: '2021-01-01T00:00:00.000Z' },
    ],
    reports: rows,
  })
  db.rpc = ((fn: string) => {
    const result = { data: fn === 'project_access_role' ? 'owner' : null, error: null }
    return Object.assign(Promise.resolve(result), { maybeSingle: () => Promise.resolve(result) })
  }) as never
}

/** One page of 50; `allApps` asks with no app pinned, as the console does for All apps. */
async function page(query: string, n: number, allApps = false): Promise<Array<{ id: string; severity: string | null; project_id?: string }>> {
  store(n)
  const res = await app.request(`/v1/admin/reports?${query}&limit=50&offset=${n * 50}`, { headers: allApps ? {} : { 'X-Mushi-Project-Id': P } })
  const json = (await res.json()) as { ok: boolean; data?: { reports: Array<{ id: string; severity: string | null }> }; error?: unknown }
  expect(json.ok, JSON.stringify(json.error)).toBe(true)
  return json.data!.reports
}

describe('GET /v1/admin/reports over two pages', () => {
  it.each(['sort=severity&dir=desc', 'sort=severity&dir=asc', 'sort=status&dir=asc', 'sort=component&dir=asc', 'sort=confidence&dir=desc', 'sort=created_at&dir=desc', 'sort=created_at&dir=asc'])(
    '%s: every bug once',
    async (query) => {
      const ids = [...(await page(query, 0)), ...(await page(query, 1))].map((r) => r.id)
      expect(ids).toHaveLength(ALL.length)
      expect(new Set(ids).size).toBe(ALL.length)
    },
  )

  // Found on All apps, where the first row changed between two loads: 110 high bugs over two apps.
  it.each(['sort=severity&dir=desc', 'sort=created_at&dir=desc', 'sort=status&dir=asc'])('All apps, %s: three pages, every bug of both apps once', async (query) => {
    const rows = [...(await page(query, 0, true)), ...(await page(query, 1, true)), ...(await page(query, 2, true))]
    expect(new Set(rows.map((r) => r.project_id))).toEqual(new Set([P, Q]))
    expect(rows).toHaveLength(ALL.length + OTHER.length)
    expect(new Set(rows.map((r) => r.id)).size).toBe(ALL.length + OTHER.length)
  })

  it('worst first by rank, not by letter, newest first inside a severity, and unrated last', async () => {
    const rows = [...(await page('sort=severity&dir=desc', 0)), ...(await page('sort=severity&dir=desc', 1))]
    expect([...new Set(rows.map((r) => r.severity))]).toEqual(['critical', 'high', 'medium', 'low', null])
    const high = rows.filter((r) => r.severity === 'high').map((r) => r.id)
    // 69 and 70 share a minute, then 66, 67 and 68: the minute is newest first, the id settles the rest.
    expect(high.slice(0, 5)).toEqual([69, 70, 66, 67, 68].map(id))
    // Mildest first still leaves the unrated for the end.
    const mild = [...(await page('sort=severity&dir=asc', 0)), ...(await page('sort=severity&dir=asc', 1))]
    expect([...new Set(mild.map((r) => r.severity))]).toEqual(['low', 'medium', 'high', 'critical', null])
  })
})

describe('GET /v1/admin/reports by status', () => {
  it.each(['resolved', 'fixed'])('%s finds every bug that is fixed, whatever word is stored', async (status) => {
    store(0)
    db.table('reports').push(...['fixed', 'resolved', 'completed', 'verified'].map((s, i) => ({ ...bug(301 + i, 'high'), status: s })))
    const res = await app.request(`/v1/admin/reports?status=${status}&facets=1`, { headers: { 'X-Mushi-Project-Id': P } })
    const { data } = (await res.json()) as { data: { reports: Array<{ status: string }>; total: number; facets: { bySourceKind: Record<string, number> } } }
    expect(data.reports.map((r) => r.status).sort()).toEqual(['completed', 'fixed', 'resolved'])
    expect(data.total).toBe(3)
    // The chip counts read the same filter.
    expect(Object.values(data.facets.bySourceKind).reduce((a, b) => a + b, 0)).toBe(3)
  })
})
