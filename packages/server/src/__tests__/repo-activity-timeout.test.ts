/**
 * GET /v1/admin/repo/activity reads fix_events for the newest attempts with
 * project_id = $p AND fix_attempt_id = ANY($ids) ORDER BY at DESC LIMIT 2000.
 * Postgres has answered that from the project index and cancelled it
 * (57014), which the route returns as HTTP 500. One attempt is an index
 * lookup. A list is the scan that timed out. The read has to stay limited
 * to this project: an event row can carry a selected attempt id and another
 * project's id.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb, type Row } from './__stubs__/fake-supabase.ts'

const P = '1000000a-0000-4000-8000-000000000000'
const Q = '2000000a-0000-4000-8000-000000000000'
const F1 = '4000000a-0000-4000-8000-000000000001'
const F2 = '4000000a-0000-4000-8000-000000000002'

const TIMEOUT = { code: '57014', message: 'canceling statement due to statement timeout' }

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

let db: FakeDb
let app: Hono
let loadRepoActivityEvents: (db: unknown, projectId: string, attemptIds: string[]) => Promise<{
  rows: Array<{ label: string; at: string }>
  error: { message?: string } | null
}>

interface Recorded {
  eqs: Array<[string, unknown]>
  ins: Array<[string, unknown[]]>
  orders: string[]
}

function attempt(id: string, createdAt: string): Row {
  return {
    id,
    project_id: P,
    report_id: `report-${id}`,
    branch: `mushi/${id.slice(0, 8)}`,
    pr_url: null,
    pr_number: null,
    status: 'completed',
    check_run_status: null,
    check_run_conclusion: null,
    commit_sha: null,
    started_at: createdAt,
    completed_at: createdAt,
    created_at: createdAt,
    check_run_updated_at: null,
  }
}

/**
 * The list read (fix_attempt_id = ANY of more than one id, ordered by `at`)
 * is the statement that times out. A read of one attempt id is not.
 */
function watchEventReads(base: FakeDb, opts: { timeoutOnBulk: boolean }): Recorded[] {
  const recorded: Recorded[] = []
  const origFrom = base.from.bind(base)
  base.from = ((table: string) => {
    const q = origFrom(table)
    if (table !== 'fix_events') return q
    const rec: Recorded = { eqs: [], ins: [], orders: [] }
    recorded.push(rec)
    const eq = q.eq.bind(q)
    const inn = q.in.bind(q)
    const order = q.order.bind(q)
    q.eq = ((key: string, value: unknown) => {
      rec.eqs.push([key, value])
      return eq(key, value)
    }) as typeof q.eq
    q.in = ((key: string, values: unknown[]) => {
      rec.ins.push([key, values as unknown[]])
      return inn(key, values)
    }) as typeof q.in
    q.order = ((key: string, opts?: { ascending?: boolean }) => {
      rec.orders.push(key)
      return order(key, opts)
    }) as typeof q.order
    if (!opts.timeoutOnBulk) return q
    const originalThen = q.then.bind(q)
    q.then = ((onfulfilled, onrejected) => {
      const bulk = rec.ins.some(([key, ids]) => key === 'fix_attempt_id' && ids.length > 1)
      if (bulk) return Promise.resolve({ data: null, error: TIMEOUT, count: null }).then(onfulfilled, onrejected)
      return originalThen(onfulfilled, onrejected)
    }) as typeof q.then
    return q
  }) as typeof base.from
  return recorded
}

/** The limit each fix_events read asked for. */
function recordLimits(base: FakeDb): number[] {
  const limits: number[] = []
  const origFrom = base.from.bind(base)
  base.from = ((table: string) => {
    const q = origFrom(table)
    if (table !== 'fix_events') return q
    const limit = q.limit.bind(q)
    q.limit = ((n: number) => {
      limits.push(n)
      return limit(n)
    }) as typeof q.limit
    return q
  }) as typeof base.from
  return limits
}

const MISSING_FN = {
  rpcError: (fn: string) => (fn === 'repo_activity_events' ? { code: 'PGRST202', message: 'Could not find the function public.repo_activity_events' } : null),
}

function attemptId(n: number): string {
  return `5000000a-0000-4000-8000-${n.toString(16).padStart(12, '0')}`
}

function seed(): Record<string, Row[]> {
  return {
    fix_attempts: [attempt(F1, '2026-10-02T00:00:00Z'), attempt(F2, '2026-10-01T00:00:00Z')],
    fix_events: [
      { id: 'e1', project_id: P, fix_attempt_id: F1, kind: 'ci_started', status: 'pending', label: 'CI started', detail: null, at: '2026-10-02T00:05:00Z' },
      { id: 'e-other', project_id: Q, fix_attempt_id: F1, kind: 'commit', status: 'ok', label: 'other project', detail: 'secret', at: '2026-10-02T00:09:00Z' },
    ],
  }
}

function projectEvents(args: Record<string, unknown>): Row[] {
  const ids = new Set((args.p_attempt_ids as string[]) ?? [])
  const cap = Number(args.p_limit ?? 2000)
  return (db.table('fix_events') as Row[])
    .filter((e) => e.project_id === args.p_project_id && ids.has(String(e.fix_attempt_id)))
    .sort((a, b) => String(b.at).localeCompare(String(a.at)))
    .slice(0, cap)
    .map((e) => ({
      fix_attempt_id: e.fix_attempt_id,
      kind: e.kind,
      status: e.status ?? null,
      label: e.label,
      detail: e.detail ?? null,
      at: e.at,
    }))
}

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const mod = await import('../../supabase/functions/api/routes/query-fixes-repo.ts')
  loadRepoActivityEvents = mod.loadRepoActivityEvents
  app = new Hono()
  mod.registerQueryFixesRepoRoutes(app as never)
})

describe('GET /v1/admin/repo/activity when the project event scan times out', () => {
  it('returns this project\'s events through the attempt read', async () => {
    db = makeFakeDb(seed(), {
      rpc: (fn, args) => (fn === 'repo_activity_events' ? projectEvents(args) : null),
    })
    watchEventReads(db, { timeoutOnBulk: true })
    const res = await app.request(`/v1/admin/repo/activity?project_id=${P}`)
    expect(res.status).toBe(200)
    const { data } = (await res.json()) as { data: { events: Array<{ label: string }> } }
    const labels = data.events.map((e) => e.label)
    expect(labels).toContain('CI started')
    expect(labels).not.toContain('other project')
    expect(db.rpcCalls[0]).toMatchObject({
      fn: 'repo_activity_events',
      args: { p_project_id: P, p_attempt_ids: [F1, F2], p_limit: 2000 },
    })
  })

  it('answers from one attempt at a time when the function is not deployed and the list read times out', async () => {
    db = makeFakeDb(seed(), {
      rpcError: (fn) => (fn === 'repo_activity_events' ? { code: 'PGRST202', message: 'Could not find the function public.repo_activity_events' } : null),
    })
    const recorded = watchEventReads(db, { timeoutOnBulk: true })
    const res = await app.request(`/v1/admin/repo/activity?project_id=${P}`)
    expect(res.status).toBe(200)
    const { data } = (await res.json()) as { data: { events: Array<{ label: string }> } }
    const labels = data.events.map((e) => e.label)
    expect(labels).toContain('CI started')
    expect(labels).not.toContain('other project')
    const eventReads = recorded.filter((r) => r.eqs.length > 0 || r.ins.length > 0)
    expect(eventReads.length).toBeGreaterThan(0)
    for (const read of eventReads) {
      expect(read.ins).toEqual([])
      expect(read.eqs).toContainEqual(['project_id', P])
      expect(read.eqs.map(([key]) => key)).toContain('fix_attempt_id')
      expect(read.orders).toEqual(['at'])
    }
  })

  it('keeps the project filter when the function is not deployed yet', async () => {
    db = makeFakeDb(seed(), {
      rpcError: (fn) => (fn === 'repo_activity_events' ? { code: 'PGRST202', message: 'Could not find the function public.repo_activity_events' } : null),
    })
    // No timeout here. A project filter on one attempt is not the scan that
    // failed, and this test only checks that the fallback still has one.
    const recorded = watchEventReads(db, { timeoutOnBulk: false })
    const res = await app.request(`/v1/admin/repo/activity?project_id=${P}`)
    expect(res.status).toBe(200)
    const { data } = (await res.json()) as { data: { events: Array<{ label: string }> } }
    const labels = data.events.map((e) => e.label)
    expect(labels).toContain('CI started')
    expect(labels).not.toContain('other project')
    const eventReads = recorded.filter((r) => r.eqs.length > 0 || r.ins.length > 0)
    expect(eventReads.length).toBeGreaterThan(0)
    for (const read of eventReads) {
      expect(read.eqs).toContainEqual(['project_id', P])
      expect(read.orders).toEqual(['at'])
    }
  })

  it('pages 200 attempts and keeps the newer sub-millisecond event at the cutoff', async () => {
    const ids = Array.from({ length: 200 }, (_, n) => attemptId(n))
    const events: Row[] = []
    for (let i = 0; i < 1999; i++) {
      events.push({
        project_id: P,
        fix_attempt_id: ids[i % 200],
        kind: 'commit',
        status: 'ok',
        label: `fill-${i}`,
        detail: null,
        at: new Date(Date.UTC(2026, 1, 1, 0, 0, i)).toISOString(),
      })
    }
    // Same millisecond. Attempt 0 is read first, so a millisecond sort that
    // keeps the original order retains older-us and drops newer-us.
    events.push({
      project_id: P,
      fix_attempt_id: ids[0],
      kind: 'commit',
      status: 'ok',
      label: 'older-us',
      detail: null,
      at: '2026-01-01T00:00:00.001100Z',
    })
    events.push({
      project_id: P,
      fix_attempt_id: ids[199],
      kind: 'commit',
      status: 'ok',
      label: 'newer-us',
      detail: null,
      at: '2026-01-01T00:00:00.001200Z',
    })
    events.push({
      project_id: Q,
      fix_attempt_id: ids[0],
      kind: 'commit',
      status: 'ok',
      label: 'other-project',
      detail: 'secret',
      at: '2026-03-01T00:00:00.000Z',
    })
    db = makeFakeDb({ fix_events: events }, MISSING_FN)
    const limits = recordLimits(db)
    const { rows, error } = await loadRepoActivityEvents(db, P, ids)
    expect(error).toBeNull()
    expect(rows).toHaveLength(2000)
    expect(rows.some((r) => r.label === 'newer-us')).toBe(true)
    expect(rows.some((r) => r.label === 'older-us')).toBe(false)
    expect(rows.some((r) => r.label === 'other-project')).toBe(false)
    expect(limits).toHaveLength(200)
    expect(new Set(limits)).toEqual(new Set([32]))
  })

  it('reads the next page when one attempt has more events than the page', async () => {
    const id = attemptId(0)
    const events: Row[] = []
    for (let i = 0; i < 40; i++) {
      events.push({
        project_id: P,
        fix_attempt_id: id,
        kind: 'commit',
        status: 'ok',
        label: `deep-${i}`,
        detail: null,
        at: new Date(Date.UTC(2026, 3, 1, 0, 0, i)).toISOString(),
      })
    }
    db = makeFakeDb({ fix_events: events }, MISSING_FN)
    const limits = recordLimits(db)
    const { rows, error } = await loadRepoActivityEvents(db, P, [id])
    expect(error).toBeNull()
    expect(rows).toHaveLength(40)
    expect(rows[0].label).toBe('deep-39')
    expect(rows[39].label).toBe('deep-0')
    expect(limits.length).toBeGreaterThan(1)
    expect(new Set(limits)).toEqual(new Set([32]))
  })
})
