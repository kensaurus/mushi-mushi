/**
 * FILE: packages/server/src/__tests__/work-wake-queued-fix.test.ts
 * PURPOSE: A report queued to a lane a moment ago ("Fix it", "Ask for changes") wakes that lane at
 *          the next heartbeat instead of after its 15-minute idle wait (2026-12-05: a redo waited
 *          14 min on a healthy worker). Only lanes that would take it now are woken, and an old row
 *          is left to the lane's own check. Made-up ids.
 */

import { beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => { throw new Error('no real db') } }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))

let wake: typeof import('../../supabase/functions/api/routes/work-fresh-eyes-wake.ts')
beforeAll(async () => {
  wake = await import('../../supabase/functions/api/routes/work-fresh-eyes-wake.ts')
})

const NOW = new Date('2026-12-05T14:22:00Z')
const ago = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString()
const P = 'p-1'
const on = { paused: false, drain: false, stop_at: '2026-12-06T04:00:00Z' }

describe('lanesToWake for queued fixes', () => {
  it('wakes a lane with a report queued a moment ago, and only lanes that would take it now', async () => {
    const db = makeFakeDb({
      work_queue: [
        { lane_id: 'fresh', report_id: 'r1', created_at: ago(1) },
        { lane_id: 'old', report_id: 'r2', created_at: ago(30) },
        { lane_id: 'paused', report_id: 'r3', created_at: ago(1) },
        { lane_id: 'draining', report_id: 'r4', created_at: ago(1) },
        { lane_id: 'stopped', report_id: 'r5', created_at: ago(1) },
        { lane_id: 'no-sandbox', report_id: 'r6', created_at: ago(1) },
      ],
      ux_runs: [],
    })
    const lanes = [
      { id: 'fresh', projectId: P, config: on },
      { id: 'old', projectId: P, config: on },
      { id: 'paused', projectId: P, config: { ...on, paused: true } },
      { id: 'draining', projectId: P, config: { ...on, drain: true } },
      { id: 'stopped', projectId: P, config: { ...on, stop_at: ago(60) } },
      { id: 'no-sandbox', projectId: P, config: on, capturesOnly: true },
      { id: 'empty', projectId: P, config: on },
    ]
    expect(await wake.lanesToWake(db as never, lanes, [], NOW)).toEqual(['fresh'])
  })

  it('keeps waking for a first-time user test as before, alongside a queued fix', async () => {
    const db = makeFakeDb({
      work_queue: [{ lane_id: 'a', report_id: 'r1', created_at: ago(2) }],
      ux_runs: [{ project_id: 'p-tests', kind: 'fresh_eyes', status: 'queued', started_at: ago(5), current_progress: null }],
    })
    const lanes = [
      { id: 'a', projectId: P, config: on },
      { id: 'b', projectId: 'p-tests', config: on },
    ]
    expect((await wake.lanesToWake(db as never, lanes, ['fresh_eyes'], NOW)).sort()).toEqual(['a', 'b'])
  })

  it('an older caller without lane settings wakes nobody for queued fixes', async () => {
    const db = makeFakeDb({ work_queue: [{ lane_id: 'a', report_id: 'r1', created_at: ago(1) }], ux_runs: [] })
    expect(await wake.lanesToWake(db as never, [{ id: 'a', projectId: P }], [], NOW)).toEqual([])
  })
})
