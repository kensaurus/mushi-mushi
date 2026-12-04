/**
 * GET /v1/admin/repo/activity read fix_events with
 * project_id = $p AND fix_attempt_id IN (...) ORDER BY at DESC LIMIT 2000.
 * That plan walks the project's history and the 8s statement_timeout cancels
 * it (57014), so the route answers 500. The route now asks
 * fix_events_for_activity for the same newest-by-at rows. Until that
 * function is installed it reads one attempt at a time on (fix_attempt_id, at).
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import {
  createFakeDb,
  findQueries,
  hasFilter,
  type FakeQuery,
  type FakeResult,
} from './__stubs__/fake-query-recorder.ts'

const P = '1000000a-0000-4000-8000-000000000000'
const A = '4000000a-0000-4000-8000-00000000000a'
const B = '4000000a-0000-4000-8000-00000000000b'

const attempts = [
  {
    id: A,
    report_id: 'r1',
    branch: 'mushi/fix-a',
    pr_url: null,
    pr_number: null,
    status: 'completed',
    check_run_status: null,
    check_run_conclusion: null,
    commit_sha: null,
    started_at: '2026-10-01T00:01:00Z',
    completed_at: '2026-10-01T00:05:00Z',
    created_at: '2026-10-01T00:00:00Z',
    check_run_updated_at: null,
  },
  {
    id: B,
    report_id: 'r2',
    branch: 'mushi/fix-b',
    pr_url: null,
    pr_number: null,
    status: 'completed',
    check_run_status: null,
    check_run_conclusion: null,
    commit_sha: null,
    started_at: '2020-01-01T00:01:00Z',
    completed_at: '2020-01-01T00:05:00Z',
    created_at: '2026-12-01T00:00:00Z',
    check_run_updated_at: null,
  },
]

const byEventTime = [
  {
    fix_attempt_id: A,
    kind: 'ci_started',
    status: 'pending',
    label: 'newest by event time',
    detail: null,
    at: '2026-12-04T00:00:00Z',
  },
  {
    fix_attempt_id: B,
    kind: 'ci_started',
    status: 'ok',
    label: 'older event stored later',
    detail: null,
    at: '2020-01-02T00:00:00Z',
  },
]

let mode: 'function' | 'missing' = 'function'
let queries: FakeQuery[] = []
let app: Hono

function projectWide(q: FakeQuery): boolean {
  return hasFilter(q, 'eq', 'project_id') || hasFilter(q, 'in', 'fix_attempt_id')
}

function resolve(q: FakeQuery): FakeResult {
  if (q.table === 'fix_attempts') return { data: attempts }
  if (q.op === 'rpc' && q.table === 'fix_events_for_activity') {
    if (mode === 'missing') {
      return { error: { code: 'PGRST202', message: 'Could not find the function public.fix_events_for_activity' } }
    }
    return { data: byEventTime }
  }
  if (q.table === 'fix_events') {
    // The reported 500: one read filtered by project and attempt list.
    if (projectWide(q)) {
      return { error: { code: '57014', message: 'canceling statement due to statement timeout' } }
    }
    const id = q.filters.find((f) => f.method === 'eq' && f.args[0] === 'fix_attempt_id')?.args[1]
    return { data: byEventTime.filter((row) => row.fix_attempt_id === id) }
  }
  return { data: [] }
}

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', 'user-1')
    c.set('authMethod', 'jwt')
    await next()
  }
  return { jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass }
})
vi.mock('../../supabase/functions/api/shared.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  callerCanAccessProject: async () => ({ allowed: true, role: 'owner' }),
}))

let db: ReturnType<typeof createFakeDb>['db']

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const fake = createFakeDb((q) => resolve(q))
  db = fake.db
  queries = fake.queries
  const { registerQueryFixesRepoRoutes } = await import('../../supabase/functions/api/routes/query-fixes-repo.ts')
  app = new Hono()
  registerQueryFixesRepoRoutes(app as never)
})

beforeEach(() => {
  queries.length = 0
  mode = 'function'
})

async function feed() {
  const res = await app.request(`/v1/admin/repo/activity?project_id=${P}&limit=10`)
  const body = (await res.json()) as { data?: { events: Array<{ label: string; at: string }> } }
  return { status: res.status, events: body.data?.events ?? [] }
}

describe('GET /v1/admin/repo/activity stored events', () => {
  it('returns stored events by event time when the project-wide read times out', async () => {
    const { status, events } = await feed()
    expect(status).toBe(200)
    expect(events[0]?.label).toBe('newest by event time')
    expect(events.map((e) => e.label)).toContain('older event stored later')
    const rpc = findQueries(queries, 'fix_events_for_activity', 'rpc')
    expect(rpc).toHaveLength(1)
    expect(rpc[0]?.payload).toMatchObject({ p_project_id: P, p_attempt_ids: [A, B], p_limit: 2000 })
    expect(findQueries(queries, 'fix_events')).toHaveLength(0)
  })

  it('reads one attempt on event time when the function is not installed', async () => {
    mode = 'missing'
    const { status, events } = await feed()
    expect(status).toBe(200)
    expect(events[0]?.label).toBe('newest by event time')
    const reads = findQueries(queries, 'fix_events')
    expect(reads.map((q) => q.filters.find((f) => f.method === 'eq' && f.args[0] === 'fix_attempt_id')?.args[1]).sort()).toEqual([A, B])
    for (const q of reads) {
      expect(projectWide(q)).toBe(false)
      expect(q.filters).toContainEqual({ method: 'order', args: ['at', { ascending: false }] })
      expect(q.filters).toContainEqual({ method: 'limit', args: [2000] })
    }
  })
})
