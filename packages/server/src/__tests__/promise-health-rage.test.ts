/**
 * FILE: packages/server/src/__tests__/promise-health-rage.test.ts
 * PURPOSE: N2's "Rage clicks per 1,000 sessions" (review r3 P2-1, decision D26, lead on the
 *          owner's delegation) reads end_user_sessions as the activity RPCs count sessions: started
 *          in the last 7 days, not bots. Only sessions whose SDK counted rage clicks
 *          (rage_clicks not null) are in the denominator, so an older SDK never reads as a
 *          session with no rage.
 */
import { describe, expect, it } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'
import { loadPromiseHealthInputs } from '../../supabase/functions/_shared/promise-health-db.ts'
import { buildPromiseHealth } from '../../supabase/functions/_shared/promise-health.ts'

const P = '4000000d-0000-4000-8000-000000000000'
const OTHER = '4000000d-0000-4000-8000-0000000000ff'
const NOW = new Date('2026-12-10T12:00:00Z')
const at = (daysAgo: number) => new Date(NOW.getTime() - daysAgo * 86_400_000).toISOString()

let n = 0
const session = (over: Record<string, unknown>) => ({
  id: `s${++n}`,
  project_id: P,
  session_id: `sess-${n}`,
  started_at: at(1),
  is_bot: false,
  rage_clicks: 0,
  ...over,
})

const SEED = [
  session({ rage_clicks: 3, started_at: at(0.5) }),
  session({ rage_clicks: 1 }),
  session({}),
  session({}),
  // Left out: an older SDK (null), a bot, a session older than the window, another app.
  session({ rage_clicks: null }),
  session({ rage_clicks: 9, is_bot: true }),
  session({ rage_clicks: 9, started_at: at(8) }),
  session({ rage_clicks: 9, project_id: OTHER }),
]

describe('promise health: rage clicks per 1,000 sessions from end_user_sessions', () => {
  it('sums the counted sessions of the last 7 days, without bots or sessions that did not count', async () => {
    const db = makeFakeDb({ end_user_sessions: SEED })
    const inputs = await loadPromiseHealthInputs(db as never, P, NOW)
    // allSessions: every app session this week, the older-SDK one too (Signals' "of N sessions").
    expect(inputs.rageSessions).toEqual({ windowDays: 7, sessions: 4, allSessions: 5, rageClicks: 4, lastAt: at(0.5) })
    const m = buildPromiseHealth(inputs, NOW).promises.find((p) => p.promise === 'N2')!.metrics.find((x) => x.id === 'rage_clicks_per_1000_sessions')!
    expect(m).toMatchObject({ id: 'rage_clicks_per_1000_sessions', value: 1000, of: 4, state: 'ok' })
  })

  it('review r8 #13: counts the week Signals and Home count (UTC midnight, today included), not the last 168 hours', async () => {
    // 2026-12-03T18:00Z is inside the last 168 hours of 2026-12-10T12:00Z but before this week's start, 2026-12-04T00:00Z.
    const edge = [session({ rage_clicks: 2, started_at: '2026-12-03T18:00:00Z' }), session({ rage_clicks: 1, started_at: '2026-12-04T00:00:00Z' })]
    const db = makeFakeDb({ end_user_sessions: edge })
    const inputs = await loadPromiseHealthInputs(db as never, P, NOW)
    expect(inputs.rageSessions).toMatchObject({ sessions: 1, allSessions: 1, rageClicks: 1 })
    const m = buildPromiseHealth(inputs, NOW).promises.find((p) => p.promise === 'N2')!.metrics.find((x) => x.id === 'rage_clicks_per_1000_sessions')!
    expect(m.detail).toMatchObject({ all_sessions: 1 })
  })

  it('a failed read is null (Not checked), never a zero', async () => {
    const db = makeFakeDb({ end_user_sessions: SEED }, { failRead: (t) => (t === 'end_user_sessions' ? 'boom' : null) })
    expect((await loadPromiseHealthInputs(db as never, P, NOW)).rageSessions).toBeNull()
  })
})

describe('promise health: page vitals of ordinary visits (owner recheck, 2026-12-16)', () => {
  const n2 = (inputs: Parameters<typeof buildPromiseHealth>[0]) => buildPromiseHealth(inputs, NOW).promises.find((p) => p.promise === 'N2')!.metrics
  const find = (ms: ReturnType<typeof n2>, id: string) => ms.find((m) => m.id === id)!

  it('takes the 75th percentile of the human visits that measured them, with no report needed', async () => {
    const db = makeFakeDb({
      end_user_sessions: [
        ...[1000, 2000, 3000, 4000, 5000].map((lcp_ms) => session({ lcp_ms, cls: '0.040', inp_ms: null })),
        session({ lcp_ms: null, cls: 0, inp_ms: 120 }),
        // Left out: an older SDK, a bot, an old visit, another app.
        session({ lcp_ms: null, cls: null, inp_ms: null }),
        session({ lcp_ms: 99_000, cls: 9, inp_ms: 9000, is_bot: true }),
        session({ lcp_ms: 99_000, started_at: at(8) }),
        session({ lcp_ms: 99_000, project_id: OTHER }),
      ],
    })
    const ms = n2(await loadPromiseHealthInputs(db as never, P, NOW))
    expect(find(ms, 'visit_lcp_p75')).toMatchObject({ value: 4000, of: 5, unit: 'ms', windowFrom: 'visited', population: 'all_activity', detail: { all_sessions: 7, measured: 6 } })
    expect(find(ms, 'visit_cls_p75')).toMatchObject({ value: 0.04, of: 6, unit: 'score' })
    expect(find(ms, 'visit_inp_p75')).toMatchObject({ value: 120, of: 1 })
    // Nobody reported: the reporters' own numbers stay empty, apart.
    expect(find(ms, 'lcp_p75')).toMatchObject({ value: null, of: 0 })
  })

  it('an app whose SDK sends none is not measured, and a failed read is not a zero', async () => {
    const none = n2(await loadPromiseHealthInputs(makeFakeDb({ end_user_sessions: [session({})] }) as never, P, NOW))
    expect(find(none, 'visit_lcp_p75')).toMatchObject({ value: null, of: 0, state: 'not_checked', notMeasuredReason: 'empty_window' })
    const failed = n2(await loadPromiseHealthInputs(makeFakeDb({ end_user_sessions: [] }, { failRead: (t) => (t === 'end_user_sessions' ? 'boom' : null) }) as never, P, NOW))
    expect(find(failed, 'visit_lcp_p75')).toMatchObject({ value: null, of: null, notMeasuredReason: 'read_failed' })
  })
})
