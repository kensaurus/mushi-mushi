/**
 * FILE: packages/server/src/__tests__/fix-queue-stops.test.ts
 * PURPOSE: The Fixes queue's andon (ADR 0092): open safety stops grouped by cause, with a count
 *          and the oldest trip, most stops first; a database without the table reads as none.
 */
import { describe, expect, it } from 'vitest'

import { groupOpenStops, loadOpenStopsByCause } from '../../supabase/functions/_shared/fix-queue-stops.ts'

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
