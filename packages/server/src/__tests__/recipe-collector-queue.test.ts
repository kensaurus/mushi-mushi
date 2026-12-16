import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

let q: typeof import('../../supabase/functions/_shared/recipe-collector-queue.ts')

beforeAll(async () => {
  q = await import('../../supabase/functions/_shared/recipe-collector-queue.ts')
})

const P1 = '1000000a-0000-4000-8000-000000000000'
const P2 = '1000000b-0000-4000-8000-000000000000'
const P3 = '1000000c-0000-4000-8000-000000000000'
const T0 = new Date('2026-12-16T03:35:00Z')

function seed(extra: Record<string, unknown[]> = {}) {
  return makeFakeDb(
    {
      project_repos: [
        { project_id: P1, is_primary: true },
        { project_id: P2, is_primary: true },
      ],
      connector_bindings: [{ project_id: P3 }],
      connector_instances: [],
      app_recipe_snapshots: [
        { project_id: P1, is_current: true, captured_at: '2026-12-15T03:35:00Z' },
        { project_id: P2, is_current: true, captured_at: '2026-12-15T03:36:00Z' },
      ],
      connector_snapshots: [
        // P2 has the oldest connector snapshot (stale since Dec 14) even though its recipe snapshot is newer.
        { project_id: P2, kind: 'supabase', is_current: true, observed_at: '2026-12-14T03:41:00Z' },
        { project_id: P1, kind: 'supabase', is_current: true, observed_at: '2026-12-15T03:40:00Z' },
      ],
      recipe_collection_jobs: [],
      ...extra,
    } as never,
    { autoId: true },
  )
}

describe('recipe-collector durable per-project queue', () => {
  // mushi-report: 186662b9-0612-452e-a30f-4d2dce7e256a
  it('enqueues one staggered job per project (oldest snapshot first) plus one finalize job, idempotently', async () => {
    const db = seed()
    const first = await q.enqueueDailyJobs(db as never, T0, 45)
    expect(first).toEqual({ ok: true, enqueued: 3, runDate: '2026-12-16' })

    // Re-running enqueue for the same UTC day inserts no duplicates.
    const second = await q.enqueueDailyJobs(db as never, T0, 45)
    expect(second).toEqual({ ok: true, enqueued: 0, runDate: '2026-12-16' })

    const projectJobs = db.table('recipe_collection_jobs').filter((r) => r.kind === 'project')
    expect(projectJobs).toHaveLength(3)
    // P3 has no snapshots at all (oldest), then P2 (Dec 14 connector snapshot), then P1 (Dec 15).
    expect(projectJobs.map((r) => r.project_id)).toEqual([P3, P2, P1])
    // Staggered by 45 s each.
    expect(Date.parse(String(projectJobs[1].run_after)) - Date.parse(String(projectJobs[0].run_after))).toBe(45_000)
    expect(Date.parse(String(projectJobs[2].run_after)) - Date.parse(String(projectJobs[1].run_after))).toBe(45_000)
    expect(db.table('recipe_collection_jobs').filter((r) => r.kind === 'finalize')).toHaveLength(1)
  })

  // mushi-report: 186662b9-0612-452e-a30f-4d2dce7e256a
  it('claims one project at a time, refuses overlapping runs while a lease is active, retries only failed projects, and finalizes last', async () => {
    const db = seed()
    await q.enqueueDailyJobs(db as never, T0, 0)

    // Tick 1: claims P3 (1 project only).
    const c1 = await q.claimNextJob(db as never, T0, 300, { useRpc: false })
    expect(c1.ok && c1.job?.project_id).toBe(P3)
    expect(c1.ok && c1.job?.attempts).toBe(1)

    // Concurrent/overlapping tick while P3's lease is active: claims NOTHING.
    const overlap = await q.claimNextJob(db as never, new Date(T0.getTime() + 60_000), 300, { useRpc: false })
    expect(overlap).toEqual({ ok: true, job: null })

    // P3 completes.
    expect(await q.completeJob(db as never, c1.ok ? c1.job! : ({} as never), { ok: true, result: { ok: true } }, new Date(T0.getTime() + 70_000))).toEqual({ status: 'done' })

    // Tick 2: resumes with P2 (never re-runs P3). Simulate a worker crash / 546 leaving P2's lease to expire.
    const t2 = new Date(T0.getTime() + 80_000)
    const c2 = await q.claimNextJob(db as never, t2, 300, { useRpc: false })
    expect(c2.ok && c2.job?.project_id).toBe(P2)

    // After P2's 300 s lease expires, the next tick reclaims P2 for a delayed retry (ONLY P2) and claims P1 immediately.
    const tAfterLease = new Date(t2.getTime() + 301_000)
    const c3 = await q.claimNextJob(db as never, tAfterLease, 300, { useRpc: false })
    expect(c3.ok && c3.job?.project_id).toBe(P1)
    const p2Row = db.table('recipe_collection_jobs').find((r) => r.project_id === P2)!
    expect(p2Row.status).toBe('queued')
    expect(p2Row.attempts).toBe(1)
    expect(Date.parse(String(p2Row.run_after))).toBe(tAfterLease.getTime() + q.RETRY_BACKOFF_MS)

    // Finish P1. Finalize must NOT run yet while P2 is waiting for its retry.
    await q.completeJob(db as never, c3.ok ? c3.job! : ({} as never), { ok: true, result: {} }, new Date(tAfterLease.getTime() + 10_000))
    const tooEarlyFinalize = await q.claimNextJob(db as never, new Date(tAfterLease.getTime() + 20_000), 300, { useRpc: false })
    expect(tooEarlyFinalize).toEqual({ ok: true, job: null })

    // After backoff, P2 retries (attempt 2 of 2) and fails permanently.
    const tRetry = new Date(tAfterLease.getTime() + q.RETRY_BACKOFF_MS + 1_000)
    const cRetry = await q.claimNextJob(db as never, tRetry, 300, { useRpc: false })
    expect(cRetry.ok && cRetry.job?.project_id).toBe(P2)
    expect(cRetry.ok && cRetry.job?.attempts).toBe(2)
    expect(await q.completeJob(db as never, cRetry.ok ? cRetry.job! : ({} as never), { ok: false, error: 'supabase mcp 504' }, tRetry)).toEqual({ status: 'failed' })

    // Now every project job for the day is settled (P3 done, P1 done, P2 failed) -> finalize is claimed!
    const cFin = await q.claimNextJob(db as never, new Date(tRetry.getTime() + 1_000), 300, { useRpc: false })
    expect(cFin.ok && cFin.job?.kind).toBe('finalize')
    await q.completeJob(db as never, cFin.ok ? cFin.job! : ({} as never), { ok: true, result: { orgs: 1 } }, new Date(tRetry.getTime() + 5_000))

    // Queue is now empty.
    expect(await q.claimNextJob(db as never, new Date(tRetry.getTime() + 10_000), 300, { useRpc: false })).toEqual({ ok: true, job: null })
  })

  // mushi-report: 186662b9-0612-452e-a30f-4d2dce7e256a
  it('alerts once per (project, kind, day) for current connector snapshots older than 30 h', async () => {
    const db = seed({
      connector_snapshots: [
        { id: 's1', project_id: P2, kind: 'supabase', is_current: true, observed_at: '2026-12-14T03:41:00Z' },
        { id: 's2', project_id: P1, kind: 'supabase', is_current: true, observed_at: '2026-12-15T20:00:00Z' },
        { id: 's3', project_id: P1, kind: 'github', is_current: false, observed_at: '2026-12-10T00:00:00Z' },
      ],
    })
    const emit = vi.fn(async () => {})
    const count = await q.alertStaleConnectorSnapshots(db as never, T0, emit)
    expect(count).toBe(1)
    expect(emit).toHaveBeenCalledWith(
      P2,
      expect.objectContaining({
        kind: 'connector.stale',
        severity: 'warn',
        dedupeKey: `connector-stale:${P2}:supabase:2026-12-16`,
      }),
    )
  })

  // mushi-report: 186662b9-0612-452e-a30f-4d2dce7e256a
  it('recipe-collector records cron_runs and claims one queued job per tick instead of looping all projects', () => {
    const fnSrc = readFileSync(resolve(__dirname, '../../supabase/functions/recipe-collector/index.ts'), 'utf8')
    expect(fnSrc).toContain("startCronRun(db, 'recipe-collector'")
    expect(fnSrc).toContain('claimNextJob(')
    expect(fnSrc).not.toContain('MAX_PROJECTS')

    const sql = readFileSync(resolve(__dirname, '../../supabase/migrations/20261217150000_recipe_collector_queue.sql'), 'utf8')
    expect(sql).toContain('mushi.enqueue_daily_recipe_collection')
    expect(sql).toContain('mushi.recipe_collector_has_work')
    expect(sql).toContain('mushi-recipe-collector-tick')
  })
})
