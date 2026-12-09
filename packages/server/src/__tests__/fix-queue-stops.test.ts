/**
 * FILE: packages/server/src/__tests__/fix-queue-stops.test.ts
 * PURPOSE: The Fixes queue's andon (ADR 0092): open safety stops grouped by cause, with a count
 *          and the oldest trip, most stops first; a database without the table reads as none.
 */
import { describe, expect, it } from 'vitest'

import { groupHeldFixes, groupOpenStops, loadHeldByCheck, loadOpenStopsByCause } from '../../supabase/functions/_shared/fix-queue-stops.ts'

describe('groupOpenStops', () => {
  it('groups by cause, counts, keeps the oldest trip, most stops first', () => {
    expect(
      groupOpenStops([
        { cause: 'spend_spike', tripped_at: '2026-12-07T10:00:00Z' },
        { cause: 'regressions', tripped_at: '2026-12-06T09:00:00Z' },
        { cause: 'regressions', tripped_at: '2026-12-05T08:00:00Z' },
        { cause: '', tripped_at: '2026-12-05T08:00:00Z' },
      ]),
    ).toEqual([
      { cause: 'regressions', count: 2, since: '2026-12-05T08:00:00Z' },
      { cause: 'spend_spike', count: 1, since: '2026-12-07T10:00:00Z' },
    ])
  })

  it('is empty with no open stop', () => {
    expect(groupOpenStops([])).toEqual([])
  })
})

describe('loadOpenStopsByCause', () => {
  const db = (result: { data: unknown; error: { code?: string; message: string } | null }) => {
    const calls: Array<[string, unknown[]]> = []
    const q: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'is', 'order']) q[m] = (...a: unknown[]) => (calls.push([m, a]), q)
    q.limit = (...a: unknown[]) => (calls.push(['limit', a]), Promise.resolve(result))
    return { client: { from: () => q } as never, calls }
  }

  it('reads open stops only, for one app', async () => {
    const { client, calls } = db({ data: [{ cause: 'failure_streak', tripped_at: '2026-12-08T00:00:00Z' }], error: null })
    expect(await loadOpenStopsByCause(client, 'p1')).toEqual([{ cause: 'failure_streak', count: 1, since: '2026-12-08T00:00:00Z' }])
    expect(calls).toContainEqual(['eq', ['project_id', 'p1']])
    expect(calls).toContainEqual(['is', ['reset_at', null]])
  })

  it('reads a missing table as no stops and any other failure as unknown', async () => {
    expect(await loadOpenStopsByCause(db({ data: null, error: { code: '42P01', message: 'relation does not exist' } }).client, 'p1')).toEqual([])
    expect(await loadOpenStopsByCause(db({ data: null, error: { code: '57014', message: 'timeout' } }).client, 'p1')).toBeNull()
  })
})

describe('groupHeldFixes', () => {
  const fail = (id: string, advisory = false) => ({ id, status: 'fail', ...(advisory ? { advisory: true } : {}) })
  const row = (attempt: string, at: string, over: Record<string, unknown> = {}) => ({
    fix_attempt_id: attempt,
    verdict: 'hold',
    checks: [fail('screens'), { id: 'model', status: 'pass' }],
    approved_at: null,
    evaluated_at: at,
    fix_attempts: { report_id: `r-${attempt}` },
    ...over,
  })

  it('counts each open fix once, by its latest verdict, under every check that failed', () => {
    expect(
      groupHeldFixes([
        // Newest first, as the loader reads them.
        row('a1', '2026-12-08T10:00:00Z', { checks: [fail('screens'), fail('design_rules'), fail('guard', true)] }),
        row('a2', '2026-12-07T10:00:00Z', { fix_attempts: [{ report_id: 'r-a2' }] }),
        // a3's latest head ships: its older hold does not count.
        row('a3', '2026-12-06T10:00:00Z', { verdict: 'ship', checks: [] }),
        row('a3', '2026-12-05T10:00:00Z'),
        // A person approved a4's hold.
        row('a4', '2026-12-04T10:00:00Z', { approved_at: '2026-12-04T11:00:00Z' }),
        // A hold that names no failed check.
        row('a5', '2026-12-03T10:00:00Z', { checks: null }),
        // a1's older head.
        row('a1', '2026-12-01T10:00:00Z', { checks: [fail('title')] }),
      ]),
    ).toEqual([
      { check: 'screens', count: 2, since: '2026-12-07T10:00:00Z', reportId: 'r-a2' },
      { check: 'other', count: 1, since: '2026-12-03T10:00:00Z', reportId: 'r-a5' },
      { check: 'design_rules', count: 1, since: '2026-12-08T10:00:00Z', reportId: 'r-a1' },
    ])
  })

  it('is empty with nothing held', () => {
    expect(groupHeldFixes([])).toEqual([])
  })
})

describe('loadHeldByCheck', () => {
  const db = (result: { data: unknown; error: { code?: string; message: string } | null }) => {
    const calls: Array<[string, unknown[]]> = []
    const q: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'is', 'in', 'order']) q[m] = (...a: unknown[]) => (calls.push([m, a]), q)
    q.limit = (...a: unknown[]) => (calls.push(['limit', a]), Promise.resolve(result))
    return { client: { from: (t: string) => (calls.push(['from', [t]]), q) } as never, calls }
  }

  it('reads open, unmerged fixes of one app, newest verdict first', async () => {
    const { client, calls } = db({ data: [{ fix_attempt_id: 'a1', verdict: 'hold', checks: [{ id: 'journey', status: 'fail' }], approved_at: null, evaluated_at: '2026-12-08T00:00:00Z', fix_attempts: { report_id: 'r1' } }], error: null })
    expect(await loadHeldByCheck(client, 'p1')).toEqual([{ check: 'journey', count: 1, since: '2026-12-08T00:00:00Z', reportId: 'r1' }])
    expect(calls).toContainEqual(['from', ['fix_quality_checks']])
    expect(calls).toContainEqual(['eq', ['project_id', 'p1']])
    expect(calls).toContainEqual(['is', ['fix_attempts.merged_at', null]])
    expect(calls).toContainEqual(['in', ['fix_attempts.pr_state', ['open', 'draft']]])
    expect(calls).toContainEqual(['order', ['evaluated_at', { ascending: false }]])
  })

  it('reads a missing table as nothing held and any other failure as unknown', async () => {
    expect(await loadHeldByCheck(db({ data: null, error: { code: 'PGRST205', message: 'no table' } }).client, 'p1')).toEqual([])
    expect(await loadHeldByCheck(db({ data: null, error: { code: '57014', message: 'timeout' } }).client, 'p1')).toBeNull()
  })
})
