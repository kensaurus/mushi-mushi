import { beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

let q: typeof import('../../supabase/functions/_shared/recipe-collector-queue.ts')

beforeAll(async () => {
  q = await import('../../supabase/functions/_shared/recipe-collector-queue.ts')
})

const P1 = '1000000a-0000-4000-8000-000000000000'
const P2 = '1000000b-0000-4000-8000-000000000000'
const P3 = '1000000c-0000-4000-8000-000000000000'
const INST_LIVE = '2000000a-0000-4000-8000-000000000001'
const INST_REMOVED_BIND = '2000000a-0000-4000-8000-000000000002'
const INST_DISCONNECTED = '2000000a-0000-4000-8000-000000000003'
const T0 = new Date('2026-12-16T03:35:00Z')

function seed(extra: Record<string, unknown[]> = {}) {
  return makeFakeDb(
    {
      project_repos: [
        { project_id: P1, is_primary: true },
        { project_id: P2, is_primary: true },
      ],
      project_settings: [
        { project_id: P1, supabase_project_ref: 'ref-p1', sentry_org_slug: null, sentry_auth_token_ref: null },
        { project_id: P2, supabase_project_ref: 'ref-p2', sentry_org_slug: null, sentry_auth_token_ref: null },
      ],
      connector_bindings: [{ connector_instance_id: INST_LIVE, project_id: P3 }],
      connector_instances: [
        { id: INST_LIVE, project_id: null, status: 'connected' },
        { id: INST_REMOVED_BIND, project_id: null, status: 'connected' },
        { id: INST_DISCONNECTED, project_id: P1, status: 'not_connected' },
      ],
      app_recipe_snapshots: [
        { project_id: P1, is_current: true, captured_at: '2026-12-15T03:35:00Z' },
        { project_id: P2, is_current: true, captured_at: '2026-12-15T03:36:00Z' },
      ],
      connector_snapshots: [
        // P2 has the oldest connector snapshot (stale since Dec 14) even though its recipe snapshot is newer.
        { project_id: P2, connector_instance_id: null, kind: 'supabase', is_current: true, observed_at: '2026-12-14T03:41:00Z' },
        { project_id: P1, connector_instance_id: null, kind: 'supabase', is_current: true, observed_at: '2026-12-15T03:40:00Z' },
      ],
      recipe_collection_jobs: [],
      ...extra,
    } as never,
    { autoId: true },
  )
}

describe('recipe-collector durable per-project queue', () => {
  // mushi-report: 186662b9-0612-452e-a30f-4d2dce7e256a
  it('enqueues one job per project (oldest snapshot first) plus one finalize job, idempotently', async () => {
    const db = seed()
    const first = await q.enqueueDailyJobs(db as never, T0)
    expect(first).toEqual({ ok: true, enqueued: 3, runDate: '2026-12-16' })

    const second = await q.enqueueDailyJobs(db as never, T0)
    expect(second).toEqual({ ok: true, enqueued: 0, runDate: '2026-12-16' })

    const projectJobs = db.table('recipe_collection_jobs').filter((r) => r.kind === 'project')
    expect(projectJobs).toHaveLength(3)
    // P3 has no snapshots at all (oldest), then P2 (Dec 14 connector snapshot), then P1 (Dec 15).
    expect(projectJobs.map((r) => r.project_id)).toEqual([P3, P2, P1])
    expect(db.table('recipe_collection_jobs').filter((r) => r.kind === 'finalize')).toHaveLength(1)
  })

  // mushi-report: 186662b9-0612-452e-a30f-4d2dce7e256a
  it('claims one job at a time, refuses overlapping runs while a lease is active, retries only failed projects, and finalizes last', async () => {
    const db = seed()
    await q.enqueueDailyJobs(db as never, T0)

    const c1 = await q.claimNextJob(db as never, T0, 300, { useRpc: false })
    expect(c1.ok && c1.job?.project_id).toBe(P3)
    expect(c1.ok && c1.job?.attempts).toBe(1)

    const overlap = await q.claimNextJob(db as never, new Date(T0.getTime() + 60_000), 300, { useRpc: false })
    expect(overlap).toEqual({ ok: true, job: null })

    expect(await q.completeJob(db as never, c1.ok ? c1.job! : ({} as never), { ok: true, result: { ok: true } }, new Date(T0.getTime() + 70_000))).toEqual({ status: 'done' })

    const t2 = new Date(T0.getTime() + 80_000)
    const c2 = await q.claimNextJob(db as never, t2, 300, { useRpc: false })
    expect(c2.ok && c2.job?.project_id).toBe(P2)

    const tAfterLease = new Date(t2.getTime() + 301_000)
    const c3 = await q.claimNextJob(db as never, tAfterLease, 300, { useRpc: false })
    expect(c3.ok && c3.job?.project_id).toBe(P1)
    const p2Row = db.table('recipe_collection_jobs').find((r) => r.project_id === P2)!
    expect(p2Row.status).toBe('queued')
    expect(p2Row.attempts).toBe(1)
    expect(Date.parse(String(p2Row.run_after))).toBe(tAfterLease.getTime() + q.RETRY_BACKOFF_MS)

    await q.completeJob(db as never, c3.ok ? c3.job! : ({} as never), { ok: true, result: {} }, new Date(tAfterLease.getTime() + 10_000))
    const tooEarlyFinalize = await q.claimNextJob(db as never, new Date(tAfterLease.getTime() + 20_000), 300, { useRpc: false })
    expect(tooEarlyFinalize).toEqual({ ok: true, job: null })

    const tRetry = new Date(tAfterLease.getTime() + q.RETRY_BACKOFF_MS + 1_000)
    const cRetry = await q.claimNextJob(db as never, tRetry, 300, { useRpc: false })
    expect(cRetry.ok && cRetry.job?.project_id).toBe(P2)
    expect(cRetry.ok && cRetry.job?.attempts).toBe(2)
    expect(await q.completeJob(db as never, cRetry.ok ? cRetry.job! : ({} as never), { ok: false, error: 'supabase mcp 504' }, tRetry)).toEqual({ status: 'failed' })

    const cFin = await q.claimNextJob(db as never, new Date(tRetry.getTime() + 1_000), 300, { useRpc: false })
    expect(cFin.ok && cFin.job?.kind).toBe('finalize')
    await q.completeJob(db as never, cFin.ok ? cFin.job! : ({} as never), { ok: true, result: { orgs: 1 } }, new Date(tRetry.getTime() + 5_000))

    expect(await q.claimNextJob(db as never, new Date(tRetry.getTime() + 10_000), 300, { useRpc: false })).toEqual({ ok: true, job: null })
  })

  // mushi-report: 186662b9-0612-452e-a30f-4d2dce7e256a
  it('orders stale connector snapshots oldest first and skips removed bindings, disconnected instances, and cleared settings', async () => {
    const db = seed({
      connector_snapshots: [
        // Active legacy Supabase snapshot (Dec 14) -> alerts (2nd oldest).
        { id: 's1', project_id: P2, connector_instance_id: null, kind: 'supabase', is_current: true, observed_at: '2026-12-14T03:41:00Z' },
        // Active bound RevenueCat snapshot (Dec 12) -> alerts (1st oldest).
        { id: 's2', project_id: P3, connector_instance_id: INST_LIVE, kind: 'revenuecat', is_current: true, observed_at: '2026-12-12T03:00:00Z' },
        // Binding removed from P2 -> must be skipped.
        { id: 's3', project_id: P2, connector_instance_id: INST_REMOVED_BIND, kind: 'revenuecat', is_current: true, observed_at: '2026-12-10T00:00:00Z' },
        // Instance marked not_connected -> must be skipped.
        { id: 's4', project_id: P1, connector_instance_id: INST_DISCONNECTED, kind: 'llm_usage', is_current: true, observed_at: '2026-12-10T00:00:00Z' },
        // Legacy Sentry with no Sentry settings configured -> must be skipped.
        { id: 's5', project_id: P1, connector_instance_id: null, kind: 'sentry', is_current: true, observed_at: '2026-12-10T00:00:00Z' },
        // Fresh snapshot -> must be skipped.
        { id: 's6', project_id: P1, connector_instance_id: null, kind: 'supabase', is_current: true, observed_at: '2026-12-15T20:00:00Z' },
      ],
    })
    const emitted: Array<{ projectId: string; dedupeKey: string | undefined }> = []
    const count = await q.alertStaleConnectorSnapshots(db as never, T0, async (projectId, input) => {
      emitted.push({ projectId, dedupeKey: input.dedupeKey })
    })
    expect(count).toBe(2)
    expect(emitted).toEqual([
      { projectId: P3, dedupeKey: `connector-stale:${P3}:revenuecat:2026-12-16` },
      { projectId: P2, dedupeKey: `connector-stale:${P2}:supabase:2026-12-16` },
    ])
  })

  // mushi-report: 186662b9-0612-452e-a30f-4d2dce7e256a
  it('emits a deduped ops alert when a project collection job ends failed', async () => {
    const emit = vi.fn(async () => {})
    await q.emitRecipeJobFailed(emit, P2, '2026-12-16', 'WORKER_RESOURCE_LIMIT')
    expect(emit).toHaveBeenCalledWith(
      P2,
      expect.objectContaining({
        kind: 'recipe_collector.failed',
        severity: 'warn',
        dedupeKey: `recipe-collector-failed:${P2}:2026-12-16`,
      }),
    )
  })

  // mushi-report: 186662b9-0612-452e-a30f-4d2dce7e256a
  it('uses the table claim only when useRpc is false, and treats a non-array RPC answer as an error', async () => {
    const db = seed()
    await q.enqueueDailyJobs(db as never, T0)

    const tableClaim = await q.claimNextJob(db as never, T0, 300, { useRpc: false })
    expect(tableClaim.ok && tableClaim.job?.project_id).toBe(P3)

    const queued = seed()
    await q.enqueueDailyJobs(queued as never, T0)
    const rpcDb = {
      from: queued.from.bind(queued),
      rpc: async () => ({ data: { id: 'not-an-array' }, error: null }),
    }
    const quirk = await q.claimNextJob(rpcDb as never, T0, 300)
    expect(quirk).toEqual({ ok: false, error: 'claim_next_recipe_collection_job returned a non-array' })
    expect(queued.table('recipe_collection_jobs').every((r) => r.status === 'queued')).toBe(true)

    const emptyRpc = {
      from: queued.from.bind(queued),
      rpc: async () => ({ data: [], error: null }),
    }
    expect(await q.claimNextJob(emptyRpc as never, T0, 300)).toEqual({ ok: true, job: null })
  })

  // mushi-report: 186662b9-0612-452e-a30f-4d2dce7e256a
  it('pages past 100 disconnected stale snapshots so a later live connector still alerts', async () => {
    const dead = Array.from({ length: 100 }, (_, i) => ({
      id: `dead-${i}`,
      project_id: P1,
      connector_instance_id: INST_DISCONNECTED,
      kind: 'llm_usage',
      is_current: true,
      observed_at: `2026-12-01T00:${String(i).padStart(2, '0')}:00Z`,
    }))
    const db = seed({
      connector_snapshots: [
        ...dead,
        { id: 'live-late', project_id: P2, connector_instance_id: null, kind: 'supabase', is_current: true, observed_at: '2026-12-14T03:41:00Z' },
      ],
    })
    const emitted: string[] = []
    const count = await q.alertStaleConnectorSnapshots(db as never, T0, async (projectId) => {
      emitted.push(projectId)
    })
    expect(count).toBe(1)
    expect(emitted).toEqual([P2])
  })

  // mushi-report: 186662b9-0612-452e-a30f-4d2dce7e256a
  it('treats PGRST202 / 42883 missing-function errors as missing queue for deploy-before-migration safety', () => {
    expect(q.isMissingQueueTableError({ code: 'PGRST202', message: 'Could not find the function public.claim_next_recipe_collection_job' })).toBe(true)
    expect(q.isMissingQueueTableError({ code: '42883', message: 'function public.claim_next_recipe_collection_job(integer) does not exist' })).toBe(true)
    expect(q.isMissingQueueTableError({ code: '42P01', message: 'relation "recipe_collection_jobs" does not exist' })).toBe(true)
    expect(q.isMissingQueueTableError({ code: 'PGRST205', message: 'table not found' })).toBe(true)
    expect(q.isMissingQueueTableError({ code: '57014', message: 'statement timeout' })).toBe(false)
  })
})
