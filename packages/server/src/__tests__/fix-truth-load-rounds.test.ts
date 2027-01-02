/**
 * FILE: fix-truth-load-rounds.test.ts
 * PURPOSE: The `fixes` stage of GET /admin/projects (loadRecentFixTruths) was 427-1116 ms of a
 *          616-1389 ms response (Server-Timing, 2026-12-05) while its queries took 2-16 ms each:
 *          the time went on round trips made one after another (window read, report reads,
 *          projects, key scopes, owners' keys, review verdicts). The key-health reads depend only
 *          on the projects, so they now run beside the window and report reads.
 *
 *          The stand-in database answers every query that is waiting at once, one round at a
 *          time, so the test counts round trips on the critical path, not milliseconds.
 */
import { describe, expect, it } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

;(globalThis as typeof globalThis & { Deno?: { env: { get: (k: string) => string | undefined } } }).Deno ??= {
  env: { get: (key: string) => process.env[key] },
}

const { loadRecentFixTruths, loadReportFixTruths } = await import('../../supabase/functions/_shared/fix-report-truth-load.ts')

type Row = Record<string, unknown>

const ORG = '0a000000-0000-4000-8000-000000000001'
const OWNER = '0b000000-0000-4000-8000-000000000001'
const P1 = '10000000-0000-4000-8000-000000000001'
const P2 = '10000000-0000-4000-8000-000000000002'
const R1 = '20000000-0000-4000-8000-000000000001'
const R2 = '20000000-0000-4000-8000-000000000002'
const NOW = new Date('2026-12-05T04:00:00.000Z')

function seed(): Record<string, Row[]> {
  const attempt = (id: string, report_id: string, project_id: string, extra: Row = {}) => ({
    id,
    report_id,
    project_id,
    status: 'failed',
    pr_url: null,
    pr_number: null,
    pr_state: null,
    merged_at: null,
    merged_via_pr_number: null,
    check_run_conclusion: null,
    ci_infra: null,
    failure_category: 'credentials',
    error: 'anthropic: 401 invalid x-api-key',
    created_at: '2026-12-04T10:00:00.000Z',
    started_at: '2026-12-04T10:00:00.000Z',
    live_at: null,
    updated_at: '2026-12-04T10:05:00.000Z',
    ...extra,
  })
  return {
    fix_attempts: [
      attempt('30000000-0000-4000-8000-000000000001', R1, P1),
      attempt('30000000-0000-4000-8000-000000000002', R2, P2, {
        status: 'completed',
        failure_category: null,
        error: null,
        pr_url: 'https://example.test/pr/4210',
        pr_number: 4210,
        pr_state: 'open',
      }),
    ],
    reports: [
      { id: R1, project_id: P1, status: 'fixing', summary: 'Checkout button does nothing', description: null, sentry_issue_url: null, component: null },
      { id: R2, project_id: P2, status: 'fixing', summary: 'Search drops the last letter', description: null, sentry_issue_url: null, component: null },
    ],
    projects: [
      { id: P1, organization_id: ORG },
      { id: P2, organization_id: ORG },
    ],
    organization_members: [{ organization_id: ORG, user_id: OWNER, role: 'owner' }],
    byok_keys: [
      { project_id: P1, organization_id: null, owner_user_id: null, provider_slug: 'anthropic', status: 'active', test_status: 'ok' },
      { project_id: null, organization_id: null, owner_user_id: OWNER, provider_slug: 'openai', status: 'active', test_status: 'ok' },
    ],
    fix_reviews: [
      { fix_attempt_id: '30000000-0000-4000-8000-000000000002', verdict: 'merge', created_at: '2026-12-04T10:06:00.000Z' },
    ],
  }
}

/** A PostgREST stand-in whose answers wait until the test releases the current round. */
function roundDb(tables: Record<string, Row[]>) {
  const waiting: Array<() => void> = []
  const builder = (table: string) => {
    let rows = tables[table] ?? []
    const b: Record<string, unknown> = {
      select: () => b,
      in: (col: string, values: unknown[]) => {
        rows = rows.filter((r) => values.includes(r[col]))
        return b
      },
      eq: (col: string, value: unknown) => {
        rows = rows.filter((r) => r[col] === value)
        return b
      },
      gte: () => b,
      or: () => b,
      order: () => b,
      limit: () => b,
      range: () => b,
      then: (ok: (v: unknown) => unknown, fail?: (e: unknown) => unknown) =>
        new Promise((resolve) => waiting.push(() => resolve({ data: rows, error: null, count: rows.length }))).then(ok, fail),
    }
    return b
  }
  return { db: { from: builder } as never, waiting }
}

async function roundTrips<T>(run: (db: never) => Promise<T>, tables = seed()): Promise<{ rounds: number; result: T }> {
  const { db, waiting } = roundDb(tables)
  let result: T | undefined
  let done = false
  const p = run(db).then((r) => {
    result = r
    done = true
  })
  let rounds = 0
  for (;;) {
    // Let every query that can start in this round start.
    await new Promise((r) => setTimeout(r, 0))
    if (done) break
    if (waiting.length === 0) throw new Error('loader is stuck with no query waiting')
    rounds += 1
    for (const release of waiting.splice(0)) release()
  }
  await p
  return { rounds, result: result as T }
}

describe('loadRecentFixTruths round trips', () => {
  it('reads key health beside the window and report reads: 3 round trips, was 6', async () => {
    const { rounds } = await roundTrips((db) => loadRecentFixTruths(db, [P1, P2], NOW, { reviews: true }))
    // Before: window, reports+attempts, projects, own/org keys+owners, owners' keys, reviews = 6.
    expect(rounds).toBe(3)
  })

  it('without reviews it is 3 round trips too, was 5', async () => {
    const { rounds } = await roundTrips((db) => loadRecentFixTruths(db, [P1, P2], NOW))
    expect(rounds).toBe(3)
  })

  it('a report with no summary reads its description beside the other reads: still 3 round trips (egress, 2026-12-02)', async () => {
    const t = seed()
    t.reports = t.reports.map((r) => (r.id === R1 ? { ...r, summary: null, description: 'Checkout button does nothing on Safari' } : r))
    // Which columns each read asks for is checked in nav-meta-key-status-reads.test.ts (this stand-in ignores select).
    const { rounds } = await roundTrips((db) => loadRecentFixTruths(db, [P1, P2], NOW, { reviews: true }), t)
    expect(rounds).toBe(3)
  })

  it('derives the same truths and review verdicts as reading the reports directly', async () => {
    const { result: recent } = await roundTrips((db) => loadRecentFixTruths(db, [P1, P2], NOW, { reviews: true }))
    const { result: direct } = await roundTrips((db) => loadReportFixTruths(db, [R1, R2], { reviews: true }))
    expect([...recent.truths.entries()]).toEqual([...direct.truths.entries()])
    expect([...(recent.reviewVerdicts ?? new Map()).entries()]).toEqual([['30000000-0000-4000-8000-000000000002', 'merge']])
    expect([...(direct.reviewVerdicts ?? new Map()).entries()]).toEqual([...(recent.reviewVerdicts ?? new Map()).entries()])
    expect(recent.truths.size).toBe(2)
  })

  it('marks the fixes of an app with no live site, from the read it already makes', async () => {
    const t = seed()
    t.projects = t.projects!.map((p) => (p.id === P2 ? { ...p, no_live_site: true } : p))
    const { rounds, result } = await roundTrips((db) => loadRecentFixTruths(db, [P1, P2], NOW), t)
    expect(rounds).toBe(3)
    expect(result.attemptsByReport.get(R2)![0]!.no_live_site).toBe(true)
    expect(result.attemptsByReport.get(R1)![0]!.no_live_site).toBeUndefined()
  })

  it('reads key health itself for a report in a project the caller did not list', async () => {
    // The report row sits in P2 while its attempt says P1: the early read (P1 only) cannot answer.
    // P2 has a working key for the provider that failed, so the answer changes the truth.
    const tables = () => {
      const t = seed()
      t.reports = t.reports.map((r) => (r.id === R1 ? { ...r, project_id: P2 } : r))
      t.byok_keys = [
        ...t.byok_keys,
        { project_id: P2, organization_id: null, owner_user_id: null, provider_slug: 'anthropic', status: 'active', test_status: 'ok' },
      ]
      return t
    }
    const { result: recent } = await roundTrips((db) => loadRecentFixTruths(db, [P1], NOW), tables())
    const { result: direct } = await roundTrips((db) => loadReportFixTruths(db, [R1]), tables())
    expect(recent.truths.has(R1)).toBe(true)
    expect(recent.truths.get(R1)).toEqual(direct.truths.get(R1))
  })
})

describe('loadRecentFixTruths on a page of many apps', () => {
  it('counts an app whose attempts lie behind the first 1,000 of a busier one', async () => {
    const tables = seed()
    const [quiet] = tables.fix_attempts!
    // The server sends 1,000 rows at most, whatever the limit asks for.
    const busy = Array.from({ length: 1200 }, (_, i) => ({ ...quiet, id: `1${String(i).padStart(7, '0')}-0000-4000-8000-000000000000`, report_id: `4${String(i % 300).padStart(7, '0')}-0000-4000-8000-000000000000`, project_id: P2, created_at: '2026-12-05T01:00:00.000Z' }))
    const db = makeFakeDb({ ...tables, fix_attempts: [...busy, quiet!] }, { maxRows: 1000 })
    const { truths } = await loadRecentFixTruths(db as never, [P1, P2], NOW)
    expect(truths.get(R1)?.state).toBe('failed')
  })
})
