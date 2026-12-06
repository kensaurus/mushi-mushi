/**
 * FILE: screens-capture-budget.test.ts
 * PURPOSE: g17 through queueWorkerCapture: "Capture again" for an app with no
 *          page visits holds budget for the screens its last phone capture
 *          took (hhtp 2026-12-05: held 1, took 25, 23 never scored), and a
 *          month too short for that still starts the capture on the plan.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const state = vi.hoisted(() => ({ asked: [] as number[], refuseOver: null as number | null }))

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const l = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => l }
  return { log: l }
})
vi.mock('../../supabase/functions/_shared/screens-capture-io.ts', () => ({ expireQueuedCaptures: async () => {}, openWorkerCapture: async () => null }))
vi.mock('../../supabase/functions/_shared/llm-reservations.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../supabase/functions/_shared/llm-reservations.ts')>()
  return {
    ...real,
    releaseRunBudget: async () => 0,
    reserveRunBudget: async (_db: unknown, input: { usd: number }) => {
      state.asked.push(input.usd)
      if (state.refuseOver != null && input.usd > state.refuseOver) return { ok: false, code: 'RUN_BUDGET_RESERVED', message: 'no room', status: 402 }
      return { ok: true, reservationId: 'res', reservedUsd: input.usd }
    },
  }
})

const P = '1a000000-0000-4000-8000-000000000000'
const NOW = new Date('2026-12-05T10:10:00Z')

let db: FakeDb
beforeEach(() => {
  state.asked = []
  state.refuseOver = null
  db = makeFakeDb({
    session_page_views: [],
    project_settings: [],
    ux_runs: [
      { id: 'r-old', project_id: P, kind: 'scorecard', platform: 'android', status: 'done', counts: { pages: 25 }, current_progress: null, started_at: '2026-12-05T06:17:06Z' },
      { id: 'r-branch', project_id: P, kind: 'scorecard', platform: 'android', status: 'done', counts: { pages: 3 }, current_progress: { kind: 'branch_capture' }, started_at: '2026-12-05T09:00:00Z' },
    ],
  })
})

async function queue() {
  const { queueWorkerCapture } = await import('../../supabase/functions/_shared/screens-capture-plan.ts')
  const { scorecardReserveUsd } = await import('../../supabase/functions/_shared/llm-reservations.ts')
  const r = await queueWorkerCapture(db as never, { projectId: P, userId: 'u1', repo: 'o/hhtp', hostname: 'k', now: NOW })
  return { r, scorecardReserveUsd }
}

describe('Capture again holds budget for the screens the app has', () => {
  it('an app with no visits holds for its last capture (25), not 1 screen; a branch capture never counts', async () => {
    const { r, scorecardReserveUsd } = await queue()
    expect(r.ok).toBe(true)
    expect(state.asked).toEqual([scorecardReserveUsd(25)])
  })

  it('a month too short for them all still captures on the plan; the rest wait for Score the rest', async () => {
    const { scorecardReserveUsd } = await import('../../supabase/functions/_shared/llm-reservations.ts')
    state.refuseOver = scorecardReserveUsd(1)
    const { r } = await queue()
    expect(r.ok).toBe(true)
    expect(state.asked).toEqual([scorecardReserveUsd(25), scorecardReserveUsd(1)])
  })

  it('an app never captured holds for its plan', async () => {
    db.table('ux_runs').splice(0)
    const { r, scorecardReserveUsd } = await queue()
    expect(r.ok).toBe(true)
    expect(state.asked).toEqual([scorecardReserveUsd(1)])
  })
})
