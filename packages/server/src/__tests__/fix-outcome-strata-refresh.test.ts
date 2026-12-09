/**
 * FILE: packages/server/src/__tests__/fix-outcome-strata-refresh.test.ts
 * PURPOSE: ADR 0134. The nightly fit (refreshFixOutcomeStrata) and judge-batch's strata-only call
 *          (`{ "mode": "strata_only" }`), which refits the kinds right after a deploy with no LLM
 *          judging. The fit reads the counts function, upserts one row per kind, never throws, and
 *          says what it certified.
 */
import { describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop: Record<string, unknown> = {}
  for (const level of ['debug', 'info', 'warn', 'error', 'fatal', 'audit']) noop[level] = () => {}
  noop.child = () => noop
  return { log: noop, createLogger: () => noop }
})

const { refreshFixOutcomeStrata, loadFixOutcomeStrata, wantsStrataOnly } = await import('../../supabase/functions/_shared/fix-outcome-strata-db.ts')

const group = (method: string, source_kind: string, project_id: string, n: number, shipped_ok: number) => ({ method, source_kind, project_id, p_raw: 0.9, recent: true, n, shipped_ok })
const COUNTS = [
  group('stage2', 'check', 'a', 31, 24), group('stage2', 'check', 'b', 20, 14), group('stage2', 'check', 'c', 12, 9), group('stage2', 'check', 'd', 10, 6),
  group('stage2', 'sentry', 'a', 43, 6), group('stage2', 'sentry', 'b', 30, 6), group('stage2', 'sentry', 'c', 16, 4),
]

describe('wantsStrataOnly', () => {
  it('is only the explicit strata-only body', () => {
    expect(wantsStrataOnly({ mode: 'strata_only' })).toBe(true)
    expect(wantsStrataOnly({ mode: 'strata_only', trigger: 'manual' })).toBe(true)
    for (const body of [{}, null, undefined, 'strata_only', { mode: 'judge' }, { projectId: 'x' }]) expect(wantsStrataOnly(body)).toBe(false)
  })
})

describe('refreshFixOutcomeStrata', () => {
  it('fits the kinds from the counts function, stores one row per kind and says what it certified', async () => {
    const db = makeFakeDb({}, { rpc: (fn) => (fn === 'fix_outcome_strata_counts' ? COUNTS : null) })
    const result = await refreshFixOutcomeStrata(db as never, 'manual')
    expect(db.rpcCalls).toEqual([{ fn: 'fix_outcome_strata_counts', args: { p_window_days: 60, p_recent_days: 28 } }])
    expect(result).toEqual({ ok: true, kinds: 2, autoCertified: ['stage2:check'], spendCertified: ['stage2:check'], lookFirst: ['stage2:sentry'] })
    const rows = db.table('fix_outcome_strata')
    expect(rows.map((r) => `${r.method}:${r.source_kind}`).sort()).toEqual(['stage2:check', 'stage2:sentry'])
    // The gates read what it stored.
    const strata = await loadFixOutcomeStrata(db as never)
    expect(strata.get('stage2:check')?.auto_certified).toBe(true)
    expect(strata.get('stage2:sentry')?.look_first).toBe(true)
    // It records its own cron run.
    expect(db.table('cron_runs').some((r) => r.job_name === 'fix-outcome-strata')).toBe(true)
  })

  it("stores the ambiguous veto's evidence on its cron run for the monthly re-measure (ADR 0134)", async () => {
    const counts = [...COUNTS, { method: 'stage2', source_kind: 'widget', project_id: 'a', p_raw: 0.3, recent: true, n: 25, shipped_ok: 3 }]
    const db = makeFakeDb({}, { autoId: true, rpc: (fn) => (fn === 'fix_outcome_strata_counts' ? counts : null) })
    await refreshFixOutcomeStrata(db as never, 'manual')
    const run = db.table('cron_runs').find((r) => r.job_name === 'fix-outcome-strata') as { metadata?: { ambiguousRefusal?: { ambiguous: { n: number; upper95: number }; holds: boolean } } }
    expect(run.metadata?.ambiguousRefusal?.ambiguous).toMatchObject({ n: 25, upper95: 0.312 })
    expect(run.metadata?.ambiguousRefusal?.holds).toBe(true)
  })

  it('never throws: a missing counts function (migration not applied) answers ok false and stores nothing', async () => {
    const db = makeFakeDb({}, { rpcError: () => ({ code: 'PGRST202', message: 'Could not find the function' }) })
    const result = await refreshFixOutcomeStrata(db as never, 'manual')
    expect(result).toEqual({ ok: false, kinds: 0, autoCertified: [], spendCertified: [], lookFirst: [] })
    expect(db.table('fix_outcome_strata')).toEqual([])
  })
})
