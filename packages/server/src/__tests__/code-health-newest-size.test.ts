/**
 * GET /v1/admin/code-health names the date of the newest size CI sent, also when it is older
 * than the days the charts reach. The weekly unknown-knowns counts are not sizes.
 */
import { beforeAll, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const PROJECT = '1000000a-0000-4000-8000-000000000000'
const state = vi.hoisted(() => ({ db: null as unknown }))
const logger = vi.hoisted(() => {
  const l: Record<string, unknown> = {}
  for (const level of ['debug', 'info', 'warn', 'error']) l[level] = () => undefined
  l.child = () => l
  return l
})

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ adminOrApiKey: () => undefined }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => ({ log: logger }))
vi.mock('../../supabase/functions/api/shared.ts', () => ({ resolveOwnedProject: async () => ({ project: { id: PROJECT, name: 'Shop' } }), dbError: () => 'DB_ERROR' }))

type Handler = (c: unknown) => Promise<{ data: { latestSizeAt: string | null; trends: { web: unknown[] } } }>
const handlers: Record<string, Handler> = {}

beforeAll(async () => {
  const { registerCodeHealthRoutes } = await import('../../supabase/functions/api/routes/code-health.ts')
  registerCodeHealthRoutes({ get: (path: string, _auth: unknown, h: Handler) => { handlers[path] = h } } as never)
})

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString()
const metric = (metric_name: string, ts: string) => ({ project_id: PROJECT, metric_name, dimension: 'todo', value: 5, ts })

async function read(metrics: unknown[]) {
  const db: FakeDb = makeFakeDb({ metric_series: metrics as never, gate_runs: [], gate_findings: [] })
  state.db = db
  const res = await handlers['/v1/admin/code-health']!({
    get: () => 'user',
    req: { query: (k: string) => (k === 'project_id' ? PROJECT : undefined) },
    json: (body: unknown) => body,
  })
  return res.data
}

it('names the newest size inside the window', async () => {
  const at = daysAgo(3)
  expect((await read([metric('bundle.web.gzip_kb', daysAgo(20)), metric('bundle.web.gzip_kb', at)])).latestSizeAt).toBe(at)
})

it('still names it when every size is older than the charts reach', async () => {
  const at = daysAgo(161)
  const data = await read([metric('bundle.web.gzip_kb', daysAgo(170)), metric('bundle.web.gzip_kb', at)])
  expect(data.trends.web).toEqual([])
  expect(data.latestSizeAt).toBe(at)
})

it('does not take the weekly counts for a size', async () => {
  expect((await read([metric('code_health.unknown_knowns', daysAgo(2))])).latestSizeAt).toBeNull()
})

it('findings that could not be read are an error, not an app without findings', async () => {
  const run = { id: 'run', project_id: PROJECT, gate: 'code_health', completed_at: daysAgo(1) }
  const stats = (down: boolean) => {
    state.db = makeFakeDb({ gate_runs: [run], gate_findings: [{ id: 'f', gate_run_id: 'run', severity: 'error', allowlisted: false }] }, { failRead: (t) => (down && t === 'gate_findings' ? 'down' : null) })
    return handlers['/v1/admin/code-health/stats']!({ get: () => 'user', req: { query: () => PROJECT }, json: (body: unknown) => body })
  }
  expect((await stats(false)).data).toMatchObject({ hasRun: true, errorCount: 1 })
  expect(await stats(true)).toBe('DB_ERROR')
})
