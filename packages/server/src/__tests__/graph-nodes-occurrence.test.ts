/**
 * /v1/admin/graph/nodes sizes page and component nodes by how many reports
 * name them.
 *
 * - The reports read selected a `url` column that reports does not have, so
 *   it failed and every node showed 0 occurrences. The page URL is
 *   environment.url (`url:environment->>url`).
 * - The read had no order or limit: it loaded every report of every project
 *   the caller can see. It now reads the newest GRAPH_OCCURRENCE_REPORT_LIMIT.
 */
import { Hono } from 'hono'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { createFakeDb, type FakeQuery, type FakeResult } from './__stubs__/fake-query-recorder.ts'

let resolver: (q: FakeQuery) => FakeResult = () => ({ data: [] })
const fake = createFakeDb((q) => resolver(q))

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => fake.db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  jwtAuth: async (_c: unknown, next: () => Promise<void>) => next(),
  adminOrApiKey: () => async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/api/shared.ts', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, callerProjectIds: async () => ['p1'] }
})

let app: Hono
let graph: typeof import('../../supabase/functions/api/routes/graph-query.ts')

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  graph = await import('../../supabase/functions/api/routes/graph-query.ts')
  app = new Hono()
  graph.registerGraphQueryRoutes(app as never)
})

describe('GET /v1/admin/graph/nodes occurrence counts', () => {
  it('reads the page URL from environment and only the newest reports', async () => {
    const nodes = [
      { id: 'n1', project_id: 'p1', node_type: 'page', label: '/checkout', metadata: {}, last_traversed_at: null, created_at: '2026-12-01T00:00:00Z' },
      { id: 'n2', project_id: 'p1', node_type: 'component', label: 'CartButton', metadata: null, last_traversed_at: null, created_at: '2026-12-01T00:00:00Z' },
    ]
    // Rows as PostgREST returns them for the aliased select.
    const reports = [
      { component: 'CartButton', url: 'https://shop.example/checkout?step=2', project_id: 'p1' },
      { component: null, url: '/checkout', project_id: 'p1' },
      { component: 'CartButton', url: null, project_id: 'p1' },
    ]
    resolver = (q) => {
      if (q.table === 'graph_nodes') return { data: nodes, count: 2 } as FakeResult
      if (q.table === 'reports') return { data: reports }
      return { data: [] }
    }
    fake.queries.length = 0

    const res = await app.request('/v1/admin/graph/nodes')
    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: { nodes: Array<{ id: string; metadata: { occurrence_count: number } }> } }
    const occ = Object.fromEntries(body.data.nodes.map((n) => [n.id, n.metadata.occurrence_count]))
    expect(occ).toEqual({ n1: 2, n2: 2 })

    const read = fake.queries.find((q) => q.table === 'reports')!
    expect(read.columns).toBe('component, url:environment->>url, project_id')
    expect(read.filters).toContainEqual({ method: 'order', args: ['created_at', { ascending: false }] })
    expect(read.filters).toContainEqual({ method: 'limit', args: [graph.GRAPH_OCCURRENCE_REPORT_LIMIT] })
    expect(graph.GRAPH_OCCURRENCE_REPORT_LIMIT).toBeLessThanOrEqual(1000)
  })
})
