/**
 * FILE: retention-sweep-audit.test.ts
 * PURPOSE: The retention sweep leaves one audit row per project per run,
 *          including a day with nothing to delete and a project on legal
 *          hold (SOC 2 C1.2 evidence; ADR 0090). Before this, a quiet day
 *          wrote no row, so the control left no proof that it ran.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => ({}) }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, audit: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/telemetry.ts', () => ({
  startCronRun: async () => ({ finish: async () => {}, fail: async () => {} }),
}))
const reportError = vi.fn()
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({
  withSentry: (_name: string, handler: unknown) => handler,
  reportError: (...args: unknown[]) => reportError(...args),
}))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ requireServiceRoleAuth: () => null }))
vi.mock('../../supabase/functions/_shared/plans.ts', () => ({ listPlans: async () => [] }))

const P_QUIET = '11111111-1111-4111-8111-111111111111'
const P_OLD = '22222222-2222-4222-8222-222222222222'
const P_HOLD = '33333333-3333-4333-8333-333333333333'

vi.mock('../../supabase/functions/_shared/retention-policy.ts', () => ({
  resolveProjectRetention: async (_db: unknown, projectId: string) => ({
    retention_days: 30,
    plan_id: 'studio',
    source: 'override',
    legal_hold: projectId === P_HOLD,
  }),
}))

const { runSweep } = await import('../../supabase/functions/retention-sweep/index.ts')

const longAgo = new Date(Date.now() - 400 * 24 * 60 * 60 * 1000).toISOString()
const recent = new Date().toISOString()
let db: FakeDb
let auditDown = false

beforeEach(() => {
  auditDown = false
  reportError.mockClear()
  db = makeFakeDb(
    {
      projects: [{ id: P_QUIET }, { id: P_OLD }, { id: P_HOLD }],
      reports: [
        { id: 'r-new', project_id: P_QUIET, created_at: recent },
        { id: 'r-old-1', project_id: P_OLD, created_at: longAgo },
        { id: 'r-old-2', project_id: P_OLD, created_at: longAgo },
        { id: 'r-held', project_id: P_HOLD, created_at: longAgo },
      ],
      audit_logs: [],
    },
    { failWrite: (table, op) => (auditDown && table === 'audit_logs' && op === 'insert' ? 'connection reset' : null) },
  )
})

const sweepRows = () => (db.table('audit_logs') as Array<Record<string, unknown>>).filter((r) => r.action === 'retention.sweep')
const rowFor = (projectId: string) => sweepRows().find((r) => r.project_id === projectId)!

describe('retention sweep audit rows', () => {
  it('writes one row per project per run, also when nothing expired and under legal hold', async () => {
    await runSweep(db as never)
    expect(sweepRows()).toHaveLength(3)
    expect(rowFor(P_QUIET).metadata).toMatchObject({ deleted_count: 0, outcome: 'swept', retention_days: 30, source: 'override' })
    expect(rowFor(P_OLD).metadata).toMatchObject({ deleted_count: 2, outcome: 'swept' })
    expect(rowFor(P_HOLD).metadata).toMatchObject({ deleted_count: 0, outcome: 'legal_hold', legal_hold: true })
    expect(rowFor(P_QUIET)).toMatchObject({ actor_type: 'system', resource_type: 'reports' })
    expect((db.table('reports') as Array<{ id: string }>).map((r) => r.id).sort()).toEqual(['r-held', 'r-new'])
  })

  it('reports a row it cannot write to Sentry instead of dropping it silently', async () => {
    auditDown = true
    await runSweep(db as never)
    expect(sweepRows()).toHaveLength(0)
    expect(reportError).toHaveBeenCalled()
  })
})
