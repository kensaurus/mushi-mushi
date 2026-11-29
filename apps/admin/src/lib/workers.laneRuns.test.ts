/**
 * laneRuns brings a busy lane's run durations up to now. Since 2026-11-29 the
 * server rewrites a busy lane only when a run's stage or log changed, or every
 * few minutes, so the stored ageSec / stageSec are as of lastSeenAt.
 */
import { describe, expect, it } from 'vitest'
import { laneRuns } from './workers'

const run = { runId: 'c1', kind: 'fix', reportId: 'r1', ageSec: 300, stage: 'agent' as const, stageSec: 60, model: null, log: [] }
const lane = { status: { inflight: [run] }, lastSeenAt: '2026-11-29T05:00:00.000Z' }

describe('laneRuns', () => {
  it('adds the time since the row was written to each run', () => {
    const now = Date.parse('2026-11-29T05:02:30.000Z')
    expect(laneRuns(lane, now)).toEqual([{ ...run, ageSec: 450, stageSec: 210 }])
  })

  it('returns the stored values without a now (an offline machine) or a readable lastSeenAt', () => {
    expect(laneRuns(lane)).toEqual([run])
    expect(laneRuns({ ...lane, lastSeenAt: 'not a date' }, Date.now())).toEqual([run])
  })

  it('never moves a duration backwards when the clock is behind the row', () => {
    expect(laneRuns(lane, Date.parse('2026-11-29T04:59:00.000Z'))).toEqual([run])
  })

  it('is empty without runs in flight', () => {
    expect(laneRuns({ status: {} }, Date.now())).toEqual([])
  })
})
