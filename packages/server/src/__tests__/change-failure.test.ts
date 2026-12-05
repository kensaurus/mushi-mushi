/**
 * Change failure rate per model and report source (ADR 0122): a shipped fix
 * fails when a regression is filed within 7 days of shipping; fixes still in
 * their watch are left out of the rate; a fix a batch changed is not its
 * model's; a failed read is null, never a rate of 0.
 */
import { describe, expect, it } from 'vitest'
import { changeFailureFor, changeFailureRows } from '../../supabase/functions/_shared/change-failure.ts'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

const NOW = new Date('2026-12-06T00:00:00Z')
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 24 * 3600_000).toISOString()
const fix = (id: string, model: string | null, shipped: number, over: Partial<{ ownDiff: boolean; source: string | null }> = {}) =>
  ({ id, model, ownDiff: true, shippedAt: daysAgo(shipped), source: 'sentry', ...over })

describe('changeFailureRows', () => {
  it('counts a regression within 7 days of shipping, leaves fixes still watched out of the rate', () => {
    const rows = changeFailureRows(
      [fix('a', 'grok-4.7', 20), fix('b', 'grok-4.7', 15), fix('c', 'grok-4.7', 2), fix('d', 'grok-4.7', 25)],
      [
        { fix_attempt_id: 'a', created_at: daysAgo(18) },
        // Later than 7 days after it shipped: not this fix's failure.
        { fix_attempt_id: 'd', created_at: daysAgo(10) },
      ],
      NOW,
    )
    expect(rows).toEqual([{ model: 'grok-4.7', source: 'sentry', shipped: 4, failed: 1, watching: 1, rate: 1 / 3 }])
  })

  it('splits by source, names unknown models and batch-changed fixes, worst first', () => {
    const rows = changeFailureRows(
      [fix('a', null, 20, { source: null }), fix('b', 'composer-2.5', 20, { ownDiff: false }), fix('c', 'grok-4.7', 20)],
      [{ fix_attempt_id: 'a', created_at: daysAgo(19) }],
      NOW,
    )
    expect(rows.map((r) => [r.model, r.source, r.rate])).toEqual([
      ['unknown', 'widget', 1],
      ['changed in a batch', 'sentry', 0],
      ['grok-4.7', 'sentry', 0],
    ])
  })
})

describe('changeFailureFor', () => {
  it('reads shipped fixes, their reports and regressions for the app', async () => {
    const db = makeFakeDb({
      fix_attempts: [
        { id: 'a', project_id: 'p1', llm_model: 'grok-4.7', shipped_at: daysAgo(20), merged_at: daysAgo(20), shipped_as_is: false, report_id: 'r1' },
        { id: 'b', project_id: 'p1', llm_model: 'grok-4.7', shipped_at: daysAgo(40), merged_at: daysAgo(40), shipped_as_is: false, report_id: 'r1' },
        { id: 'x', project_id: 'p2', llm_model: 'grok-4.7', shipped_at: daysAgo(20), merged_at: daysAgo(20), shipped_as_is: false, report_id: 'r1' },
      ],
      reports: [{ id: 'r1', source: 'widget' }],
      fix_regressions: [{ fix_attempt_id: 'a', project_id: 'p1', created_at: daysAgo(19) }],
    } as never)
    expect(await changeFailureFor(db as never, 'p1', NOW)).toEqual({
      windowDays: 30,
      watchDays: 7,
      rows: [{ model: 'grok-4.7', source: 'widget', shipped: 1, failed: 1, watching: 0, rate: 1 }],
    })
  })
})
