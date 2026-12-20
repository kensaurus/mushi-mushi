/**
 * FILE: run-meter-ends.test.ts
 * PURPOSE: A run takes its share of an account's meter rise only while it ran (ADR 0140 amendment,
 *          2026-12-17). Four runs whose end nobody stored had taken 74 points of two accounts.
 *            - a run with no stored end counts for two hours at most, then is closed and noted;
 *            - a noted share is never read as what a model costs, and takes no pacing step;
 *            - changes a person asked for and review changes take their own share;
 *            - a skipped review stops the Cursor run it still has and closes its decision;
 *            - a cancelled fix closes its writer's and its planner's decision;
 *            - the cap saved for a key holds when the key was chosen by name.
 */
import { describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type Row } from './__stubs__/fake-supabase.ts'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
const { RUN_COUNTS_MS, storeMeasuredShares } = await import('../../supabase/functions/_shared/model-router-meter.ts')
const { loadMeasuredCosts } = await import('../../supabase/functions/_shared/model-router-db.ts')
const { endCursorReview } = await import('../../supabase/functions/_shared/cursor-review-db.ts')
const { pastSavedCap } = await import('../../supabase/functions/_shared/cursor-usage.ts')

const KEY = '7000000f-0000-4000-8000-0000000000aa'
const at = (hhmm: string, day = 16) => `2026-12-${day}T${hhmm}:00.000Z`
const reading = (time: string, first: number, other: number) => ({ at: time, first, other, total: null, resetAt: at('07:00', 19), onDemand: null, firstModels: null, plan: null, prev: null })
const run = (over: Row): Row => ({ key_id: KEY, pool: 'other', role: 'review', model_id: 'm', run_agent_id: 'bc-1', measured_pct: null, measure_note: null, created_at: over.run_started_at, run_finished_at: null, cost_usd_prior: 1, ...over })
const find = (rows: Row[], id: string) => rows.find((r) => r.id === id)!

describe('storeMeasuredShares', () => {
  it('a run with no end stops counting after two hours, is closed and noted, and the rise goes to what ran', async () => {
    const db = makeFakeDb({
      model_router_decisions: [run({ id: 'lost', run_started_at: at('01:00'), measured_pct: 5 }), run({ id: 'real', run_started_at: at('10:00'), run_finished_at: at('10:30') })],
      fix_change_requests: [], fix_review_followups: [], model_router_pacing: [],
    })
    await storeMeasuredShares(db as never, KEY, reading(at('10:00'), 0, 10), reading(at('11:00'), 0, 14))
    const rows = db.table('model_router_decisions')
    expect(find(rows, 'real').measured_pct).toBe(4)
    expect(find(rows, 'lost')).toMatchObject({ measured_pct: 5, measure_note: 'end_unknown', run_finished_at: at('03:00') })
    // One pacing step, for the run whose cost is known.
    expect(db.table('model_router_pacing')).toEqual([expect.objectContaining({ pool: 'other', updates: 1 })])
    expect(RUN_COUNTS_MS).toBe(7_200_000)
  })

  it('a run that is still going keeps its share, and is not closed', async () => {
    const db = makeFakeDb({ model_router_decisions: [run({ id: 'a', run_started_at: at('10:30') })], fix_change_requests: [], fix_review_followups: [], model_router_pacing: [] })
    await storeMeasuredShares(db as never, KEY, reading(at('10:00'), 0, 10), reading(at('11:00'), 0, 12))
    expect(db.table('model_router_decisions')[0]).toMatchObject({ measured_pct: 2, run_finished_at: null, measure_note: null })
  })

  it('an ask and a review change take their share, in the pool their model bills', async () => {
    const other = (over: Row): Row => ({ key_id: KEY, cursor_agent_id: 'bc-2', finished_at: null, measured_pct: null, ...over })
    const db = makeFakeDb({
      model_router_decisions: [run({ id: 'review', run_started_at: at('10:00'), run_finished_at: at('11:00') })],
      fix_change_requests: [other({ id: 'ask', model: 'grok-4.7?context=500k', dispatched_at: at('10:00'), finished_at: at('10:20') })],
      fix_review_followups: [other({ id: 'change', model: 'gpt-6.3-astra', dispatched_at: at('10:00'), finished_at: at('11:00') }), other({ id: 'old', model: 'gpt-6.3-astra', dispatched_at: at('05:00') })],
      model_router_pacing: [],
    })
    await storeMeasuredShares(db as never, KEY, reading(at('10:00'), 50, 10), reading(at('11:00'), 53, 14))
    expect(db.table('fix_change_requests')[0]!.measured_pct).toBe(3)
    expect(find(db.table('fix_review_followups'), 'change').measured_pct).toBe(2)
    expect(find(db.table('fix_review_followups'), 'old').measured_pct).toBeNull()
    expect(db.table('model_router_decisions')[0]!.measured_pct).toBe(2)
  })
})

describe('what a model costs', () => {
  it('leaves noted runs out', async () => {
    const day = new Date().toISOString()
    const ended = (over: Row) => run({ run_started_at: day, run_finished_at: day, ...over })
    const db = makeFakeDb({ model_router_decisions: [ended({ id: 'a', measured_pct: 1 }), ended({ id: 'b', measured_pct: 33, measure_note: 'end_unknown' }), ended({ id: 'c', measured_pct: 0.1, measure_note: 'shared_window' })] })
    expect((await loadMeasuredCosts(db as never)).measured).toEqual([{ role: 'review', model_id: 'm', pool: 'other', runs: 1, pct_per_run: 1 }])
  })
})

describe('endCursorReview', () => {
  const state = { status: 'running', model: 'm', key_id: KEY, agent_id: 'bc-1', run_id: 'run-1', head_sha: 'h1', started_at: at('10:00'), decision_id: 'd1', n: 1 }
  const input = { reviewId: 'rv1', attemptId: 'a1', projectId: 'p1', now: new Date(at('10:10')) }
  it('stops the run and closes its decision at that moment', async () => {
    const cancel = vi.fn(async () => {})
    const db = makeFakeDb({ fix_reviews: [{ id: 'rv1', cursor_review: state }], model_router_decisions: [run({ id: 'd1', run_started_at: at('10:00') })] })
    await endCursorReview(db as never, input, { keyFor: async () => 'k', cancel })
    expect(cancel).toHaveBeenCalledWith('k', 'bc-1', 'run-1')
    expect(db.table('model_router_decisions')[0]!.run_finished_at).toBe(at('10:10'))
    expect(db.table('fix_reviews')[0]!.cursor_review).toMatchObject({ status: 'fallback', why: 'the review was skipped' })
  })
  it('does nothing when no run is going, and closes the decision even when Cursor cannot be told', async () => {
    const cancel = vi.fn(async () => { throw new Error('down') })
    const idle = makeFakeDb({ fix_reviews: [{ id: 'rv1', cursor_review: { ...state, status: 'answered' } }], model_router_decisions: [run({ id: 'd1', run_started_at: at('10:00') })] })
    await endCursorReview(idle as never, input, { keyFor: async () => 'k', cancel })
    expect(cancel).not.toHaveBeenCalled()
    const db = makeFakeDb({ fix_reviews: [{ id: 'rv1', cursor_review: state }], model_router_decisions: [run({ id: 'd1', run_started_at: at('10:00') })] })
    await endCursorReview(db as never, input, { keyFor: async () => 'k', cancel })
    expect(db.table('model_router_decisions')[0]!.run_finished_at).toBe(at('10:10'))
  })
})

describe('a cancelled fix', () => {
  it("closes its writer's and its planner's decision", async () => {
    const { cancelCloudAgentAttempt } = await import('../../supabase/functions/_shared/agent-adapters.ts')
    const db = makeFakeDb({
      fix_attempts: [{ id: 'a1', status: 'running', fix_plan: null }],
      model_router_decisions: [run({ id: 'w', role: 'write', fix_attempt_id: 'a1', run_started_at: at('10:00') }), run({ id: 'x', role: 'write', fix_attempt_id: 'a2', run_started_at: at('10:00') })],
    })
    await cancelCloudAgentAttempt(db as never, { attemptId: 'a1', projectId: 'p1', kind: 'cursor_cloud' })
    expect(find(db.table('model_router_decisions'), 'w').run_finished_at).not.toBeNull()
    expect(find(db.table('model_router_decisions'), 'x').run_finished_at).toBeNull()
  })
})

describe('the cap saved for a key', () => {
  const now = new Date(at('11:00'))
  const row = (first: number, other: number, caps: Row = { usage_cap_first: 97, usage_cap_other: 98 }) => ({ usage_reading: reading(at('10:50'), first, other), ...caps })
  it('holds per pool, and a Cursor pool past its cap does not spill before it is used up', () => {
    expect(pastSavedCap(row(50, 99), 'gpt-6.3-astra', now)).toBe(true)
    expect(pastSavedCap(row(50, 97), 'gpt-6.3-astra', now)).toBe(false)
    expect(pastSavedCap(row(98, 10), 'grok-4.7', now)).toBe(true)
    expect(pastSavedCap(row(100, 10), 'grok-4.7', now)).toBe(false)
    expect(pastSavedCap(row(100, 98), 'grok-4.7', now)).toBe(true)
  })
  it('never stops a key with no saved cap, or with no fresh reading', () => {
    expect(pastSavedCap(row(99, 99, {}), 'grok-4.7', now)).toBe(false)
    expect(pastSavedCap({ usage_reading: null, usage_cap_first: 97 }, 'grok-4.7', now)).toBe(false)
  })
})
