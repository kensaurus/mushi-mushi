/**
 * FILE: packages/server/src/__tests__/promise-health.test.ts
 * PURPOSE: Promise health (owner's review 2026-12-09, P1-8; ADR 0131). Every promise N1–N7 lists
 *          its metrics; a metric nothing computes says so and is never OK; a computed metric with no
 *          value in the last 7 days is Not checked; a missed bar is Needs you. The route answers a
 *          member only, in the shape the Judge page reads.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import {
  buildPromiseHealth,
  percentile,
  promiseState,
  toldFixedBeforeLive,
  type HealthCloseRow,
  type HealthRepairRow,
  type PromiseHealthInputs,
} from '../../supabase/functions/_shared/promise-health.ts'

const NOW = new Date('2026-12-09T12:00:00Z')
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString()

const EMPTY: PromiseHealthInputs = {
  reports: [],
  reportsWindowDays: 7,
  repair: [],
  repairWindowDays: 30,
  supervision: null,
  highRisk: null,
  decisionsLastAt: null,
  breakdownGrades: [],
  judgeGrades: [],
  judgeWindowDays: 14,
  userCloses: [],
  closeWindowDays: 30,
  strata: null,
  ambiguousRefusal: null,
}

function metricOf(h: ReturnType<typeof buildPromiseHealth>, id: string) {
  for (const p of h.promises) for (const m of p.metrics) if (m.id === id) return { promise: p, metric: m }
  throw new Error(`no metric ${id}`)
}

describe('buildPromiseHealth', () => {
  it('lists N1–N7, each with metrics; nothing computed or measured reads Not checked, never OK', () => {
    const h = buildPromiseHealth(EMPTY, NOW)
    expect(h.promises.map((p) => p.promise)).toEqual(['N1', 'N2', 'N3', 'N4', 'N5', 'N6', 'N7'])
    for (const p of h.promises) {
      expect(p.metrics.length).toBeGreaterThan(0)
      expect(p.state).toBe('not_checked')
      expect(p.measured).toBe(0)
      for (const m of p.metrics) if (!m.computed) expect(m).toMatchObject({ value: null, producedLately: false, state: 'not_checked' })
    }
    // Computed since D26, but with no read of sessions there is nothing to show.
    expect(metricOf(h, 'rage_clicks_per_1000_sessions').metric).toMatchObject({ computed: true, value: null, state: 'not_checked' })
    expect(metricOf(h, 'journey_completion').metric.computed).toBe(false)
  })

  it('breakdown coverage under 80% is Needs you, with the counts it was measured on', () => {
    const reports = [
      ...Array.from({ length: 3 }, (_, i) => ({ eb_primary: i === 0 ? 'mis' : 'dead', intent: 'Pay (expected: paid)', created_at: daysAgo(1) })),
      ...Array.from({ length: 53 }, () => ({ eb_primary: null, intent: null, created_at: daysAgo(2) })),
    ]
    const h = buildPromiseHealth({ ...EMPTY, reports }, NOW)
    const { metric, promise } = metricOf(h, 'breakdown_coverage')
    expect(metric).toMatchObject({ computed: true, value: 0.054, of: 56, producedLately: true, state: 'needs_you' })
    expect(promise.promise).toBe('N7')
    expect(promise.state).toBe('needs_you')
    // A code count is out of the diagnosed reports, so its zero is a measured zero.
    expect(metricOf(h, 'mismatch_reports').metric).toMatchObject({ value: 1, of: 3, state: 'ok' })
    expect(metricOf(h, 'body_reports').metric).toMatchObject({ value: 0, of: 3, state: 'ok' })
    expect(metricOf(h, 'intent_share').metric.state).toBe('needs_you')
  })

  it('a code count with nothing diagnosed is Not checked, not a zero', () => {
    const h = buildPromiseHealth({ ...EMPTY, reports: [{ eb_primary: null, intent: null, created_at: daysAgo(1) }] }, NOW)
    expect(metricOf(h, 'mismatch_reports').metric).toMatchObject({ value: null, of: 0, state: 'not_checked' })
  })

  it('a failed read is computed but Not checked', () => {
    const h = buildPromiseHealth({ ...EMPTY, reports: null, repair: null, breakdownGrades: null }, NOW)
    expect(metricOf(h, 'breakdown_coverage').metric).toMatchObject({ computed: true, value: null, state: 'not_checked' })
    expect(metricOf(h, 'told_fixed_before_live').metric).toMatchObject({ computed: true, state: 'not_checked' })
  })

  it('a reporter told "fixed" before the fix was live is Needs you (N4)', () => {
    const early: HealthRepairRow = { initiator: 'user', path: 'agent_fix', visibility: 'narrated', repaired_at: daysAgo(2), shipped_at: daysAgo(3), live_at: daysAgo(1), told_fixed_at: daysAgo(2) }
    const onTime: HealthRepairRow = { ...early, live_at: daysAgo(3), told_fixed_at: daysAgo(2) }
    const h = buildPromiseHealth({ ...EMPTY, repair: [early, onTime] }, NOW)
    expect(metricOf(h, 'told_fixed_before_live').metric).toMatchObject({ value: 1, of: 2, state: 'needs_you' })
    expect(metricOf(h, 'reporter_told').metric).toMatchObject({ value: 1, of: 2, state: 'ok' })
    expect(metricOf(h, 'repair_paths').metric).toMatchObject({ value: 2, detail: { agent_fix: 2, owner_fix: 0, none: 0 } })
  })

  it('the 7-day notice for an app with no deploy signal, and a hand fix, are not early', () => {
    const fallback: HealthRepairRow = { initiator: 'user', path: 'agent_fix', visibility: 'narrated', repaired_at: daysAgo(10), shipped_at: daysAgo(10), live_at: null, told_fixed_at: daysAgo(3) }
    expect(toldFixedBeforeLive(fallback)).toBe(false)
    expect(toldFixedBeforeLive({ ...fallback, told_fixed_at: daysAgo(8) })).toBe(true)
    expect(toldFixedBeforeLive({ ...fallback, path: 'owner_fix', told_fixed_at: daysAgo(9) })).toBe(false)
    expect(toldFixedBeforeLive({ ...fallback, initiator: 'system', told_fixed_at: daysAgo(9) })).toBe(false)
  })

  it('a high-risk fix merged with nobody reading it is Needs you (ADR 0132); none shipped is a measured 0', () => {
    const sup = { days: 30, shipped: 4, byKind: { person: 1, fold_agent: 3, mushi_policy: 0, external: 0 }, byAuthor: null }
    const h = buildPromiseHealth({ ...EMPTY, supervision: sup, highRisk: { shipped: 2, unread: 1 }, decisionsLastAt: daysAgo(1) }, NOW)
    expect(metricOf(h, 'high_risk_unread').metric).toMatchObject({ value: 1, of: 2, state: 'needs_you' })
    expect(metricOf(h, 'decisions_by_person').metric).toMatchObject({ value: 0.25, of: 4, state: 'ok' })
    const none = buildPromiseHealth({ ...EMPTY, supervision: sup, highRisk: { shipped: 0, unread: 0 }, decisionsLastAt: daysAgo(1) }, NOW)
    expect(metricOf(none, 'high_risk_unread').metric).toMatchObject({ value: 0, state: 'ok' })
    // Decisions older than 7 days: a miss inside the 30-day window is still a miss (2026-12-09)…
    const stale = buildPromiseHealth({ ...EMPTY, supervision: sup, highRisk: { shipped: 2, unread: 1 }, decisionsLastAt: daysAgo(12) }, NOW)
    expect(metricOf(stale, 'high_risk_unread').metric).toMatchObject({ value: 1, producedLately: false, state: 'needs_you' })
    // …but a pass with nothing produced lately is not OK.
    const stalePass = buildPromiseHealth({ ...EMPTY, supervision: sup, highRisk: { shipped: 2, unread: 0 }, decisionsLastAt: daysAgo(12) }, NOW)
    expect(metricOf(stalePass, 'high_risk_unread').metric.state).toBe('not_checked')
  })

  it('AI against hand regression is compared only once both sides have enough watched fixes', () => {
    const sup = (handWatched: number) => ({
      days: 30, shipped: 40, byKind: { person: 0, fold_agent: 0, mushi_policy: 0, external: 0 },
      byAuthor: { ai: { shipped: 30, watched: 20, regressed: 4 }, hand: { shipped: handWatched, watched: handWatched, regressed: 1 } },
    })
    const few = buildPromiseHealth({ ...EMPTY, supervision: sup(2), decisionsLastAt: daysAgo(1) }, NOW)
    expect(metricOf(few, 'ai_vs_hand_regression').metric).toMatchObject({ value: 0.2, state: 'not_checked' })
    const enough = buildPromiseHealth({ ...EMPTY, supervision: sup(10), decisionsLastAt: daysAgo(1) }, NOW)
    expect(metricOf(enough, 'ai_vs_hand_regression').metric).toMatchObject({ value: 0.2, state: 'needs_you', detail: { hand_rate: 0.1 } })
  })

  it("reads the nightly fit's freshness and Stage 2's ambiguous veto evidence (ADR 0134)", () => {
    const evidence = { windowDays: 60, confident: { n: 427, shippedOk: 175, rate: 0.41, lower95: 0.363 }, ambiguous: { n: 25, shippedOk: 3, rate: 0.12, upper95: 0.312 }, holds: true }
    const h = buildPromiseHealth({ ...EMPTY, strata: { kinds: 9, fittedAt: daysAgo(1) }, ambiguousRefusal: { evidence, at: daysAgo(1) } }, NOW)
    expect(metricOf(h, 'shipped_clean_by_kind').metric).toMatchObject({ value: 9, allApps: true, state: 'ok' })
    expect(metricOf(h, 'ambiguous_veto').metric).toMatchObject({ value: 0.312, of: 25, state: 'ok' })
    const drop = buildPromiseHealth({ ...EMPTY, ambiguousRefusal: { evidence: { ...evidence, holds: false }, at: daysAgo(1) } }, NOW)
    expect(metricOf(drop, 'ambiguous_veto').metric.state).toBe('needs_you')
    const before = buildPromiseHealth({ ...EMPTY, ambiguousRefusal: { evidence: null, at: daysAgo(1) } }, NOW)
    expect(metricOf(before, 'ambiguous_veto').metric.state).toBe('not_checked')
  })

  it('a measured zero is a value: 0 of 40 reports with an intent is 0%, Needs you, never Not checked', () => {
    const reports = Array.from({ length: 40 }, (_, i) => ({ eb_primary: 'mis', intent: i % 2 ? '' : null, created_at: daysAgo(1 + (i % 5)) }))
    const h = buildPromiseHealth({ ...EMPTY, reports }, NOW)
    const { metric, promise } = metricOf(h, 'intent_share')
    expect(metric).toMatchObject({ computed: true, value: 0, of: 40, producedLately: true, state: 'needs_you' })
    expect(promise).toMatchObject({ promise: 'N1', state: 'needs_you', measured: 1 })
    // An empty window is not a zero: nothing was measured.
    expect(metricOf(buildPromiseHealth(EMPTY, NOW), 'intent_share').metric).toMatchObject({ value: null, of: 0, state: 'not_checked' })
  })

  it('a promise with some numbers OK and others without a value is Partly checked; an unbuilt number keeps it from OK', () => {
    const reports = Array.from({ length: 10 }, () => ({ eb_primary: 'mis', intent: 'Pay (expected: paid)', created_at: daysAgo(1) }))
    const h = buildPromiseHealth({ ...EMPTY, reports }, NOW)
    // N1: intent share 100% is OK, but journey completion is not computed yet.
    expect(metricOf(h, 'intent_share').metric.state).toBe('ok')
    expect(h.promises.find((p) => p.promise === 'N1')).toMatchObject({ state: 'partly_checked', measured: 1, total: 2 })
    // N5: both code counts measured, task time not computed.
    expect(h.promises.find((p) => p.promise === 'N5')!.state).toBe('partly_checked')
  })

  it('promise state: OK only when every number is OK, Needs you wins over everything', () => {
    expect(promiseState([{ state: 'ok' }, { state: 'ok' }])).toBe('ok')
    expect(promiseState([{ state: 'ok' }, { state: 'not_checked' }])).toBe('partly_checked')
    expect(promiseState([{ state: 'not_checked' }, { state: 'not_checked' }])).toBe('not_checked')
    expect(promiseState([{ state: 'needs_you' }, { state: 'not_checked' }])).toBe('needs_you')
    expect(promiseState([{ state: 'ok' }, { state: 'needs_you' }, { state: 'not_checked' }])).toBe('needs_you')
    expect(promiseState([])).toBe('not_checked')
  })

  it("N7 reads the Judge page's agreement: 0 of 15 graded in 14 days is 0%, Needs you", () => {
    const judgeGrades = Array.from({ length: 15 }, (_, i) => ({ created_at: daysAgo(1 + (i % 13)), classification_agreed: false }))
    const h = buildPromiseHealth({ ...EMPTY, judgeGrades }, NOW)
    const { metric, promise } = metricOf(h, 'diagnosis_agreement')
    expect(metric).toMatchObject({ computed: true, value: 0, of: 15, windowDays: 14, producedLately: true, state: 'needs_you' })
    expect(promise.promise).toBe('N7')
    expect(promise.state).toBe('needs_you')
    // The EBT grade stays its own number.
    expect(metricOf(h, 'breakdown_agreement').metric).toMatchObject({ value: null, of: 0, state: 'not_checked' })
  })

  it('a grade with no verdict counts as agreed, as on the Judge page; 80% meets the bar', () => {
    const judgeGrades = [
      ...Array.from({ length: 7 }, () => ({ created_at: daysAgo(2), classification_agreed: true })),
      { created_at: daysAgo(2), classification_agreed: null },
      { created_at: daysAgo(3), classification_agreed: false },
      { created_at: daysAgo(3), classification_agreed: false },
    ]
    expect(metricOf(buildPromiseHealth({ ...EMPTY, judgeGrades }, NOW), 'diagnosis_agreement').metric).toMatchObject({ value: 0.8, of: 10, state: 'ok' })
    expect(metricOf(buildPromiseHealth({ ...EMPTY, judgeGrades: null }, NOW), 'diagnosis_agreement').metric).toMatchObject({ computed: true, value: null, state: 'not_checked' })
    // Grades that stopped 9 days ago: under the bar is still Needs you, as Home's row says.
    const stopped = Array.from({ length: 12 }, () => ({ created_at: daysAgo(9), classification_agreed: false }))
    expect(metricOf(buildPromiseHealth({ ...EMPTY, judgeGrades: stopped }, NOW), 'diagnosis_agreement').metric).toMatchObject({ value: 0, of: 12, producedLately: false, state: 'needs_you' })
    // A stale pass is not OK.
    const stalePass = Array.from({ length: 12 }, () => ({ created_at: daysAgo(9), classification_agreed: true }))
    expect(metricOf(buildPromiseHealth({ ...EMPTY, judgeGrades: stalePass }, NOW), 'diagnosis_agreement').metric.state).toBe('not_checked')
  })

  it('N3 counts end users\' reports closed without a fix and without a word to the reporter; bar none', () => {
    const close = (over: Partial<HealthCloseRow>): HealthCloseRow => ({ closed_reason: 'false_alarm', closed_at: daysAgo(3), told: false, ...over })
    const userCloses = [
      close({ closed_reason: 'expired_no_progress' }),
      close({ closed_reason: 'expired_no_progress', closed_at: daysAgo(20) }),
      close({}),
      close({ closed_reason: 'working_as_intended', told: true }),
      close({ closed_reason: 'spam' }), // spam: no one to tell, never counted
      close({ closed_at: daysAgo(40) }), // outside the 30 days
    ]
    const h = buildPromiseHealth({ ...EMPTY, userCloses }, NOW)
    const { metric, promise } = metricOf(h, 'closed_untold')
    expect(metric).toMatchObject({ computed: true, value: 3, of: 4, windowDays: 30, state: 'needs_you', detail: { expired: 2, false_alarm: 1, other: 0 } })
    expect(promise.promise).toBe('N3')
    const allTold = buildPromiseHealth({ ...EMPTY, userCloses: [close({ told: true })] }, NOW)
    expect(metricOf(allTold, 'closed_untold').metric).toMatchObject({ value: 0, of: 1, state: 'ok' })
    // The only untold close is 12 days old: still a miss in the 30 days, never Not checked.
    const oldMiss = buildPromiseHealth({ ...EMPTY, userCloses: [close({ closed_at: daysAgo(12) })] }, NOW)
    expect(metricOf(oldMiss, 'closed_untold').metric).toMatchObject({ value: 1, of: 1, producedLately: false, state: 'needs_you' })
    // No closes in the window: nothing measured, not a zero.
    expect(metricOf(buildPromiseHealth(EMPTY, NOW), 'closed_untold').metric).toMatchObject({ value: null, state: 'not_checked' })
  })

  it('N2: the slowest tap response is the p95 of the INP the window\'s reports carried', () => {
    const reports = [120, 40, 56, 200, 80].map((inp, i) => ({ eb_primary: null, intent: null, inp: i === 0 ? String(inp) : inp, created_at: daysAgo(1) }))
    const h = buildPromiseHealth({ ...EMPTY, reports: [...reports, { eb_primary: null, intent: null, inp: null, created_at: daysAgo(1) }] }, NOW)
    expect(metricOf(h, 'inp_p95').metric).toMatchObject({ computed: true, unit: 'ms', value: percentile([120, 40, 56, 200, 80], 0.95), of: 5, state: 'ok' })
    expect(percentile([120, 40, 56, 200, 80], 0.95)).toBe(184)
    expect(metricOf(buildPromiseHealth({ ...EMPTY, reports: [{ eb_primary: null, intent: null, created_at: daysAgo(1) }] }, NOW), 'inp_p95').metric).toMatchObject({ value: null, of: 0, state: 'not_checked' })
  })

  it('N2: rage clicks per 1,000 sessions, over only the sessions that counted them; no bar', () => {
    const rage = (sessions: number, rageClicks: number, lastAt: string | null = daysAgo(1)) =>
      metricOf(buildPromiseHealth({ ...EMPTY, rageSessions: { windowDays: 7, sessions, rageClicks, lastAt } }, NOW), 'rage_clicks_per_1000_sessions').metric
    // 13 rage clicks over 3,100 sessions: 4.2 per 1,000, shown with what it rests on.
    expect(rage(3100, 13)).toMatchObject({ computed: true, unit: 'rate', value: 4.2, of: 3100, windowDays: 7, producedLately: true, state: 'ok', detail: { rage_clicks: 13 } })
    // No bar yet: a high rate is still only a value, never Needs you.
    expect(rage(10, 40).state).toBe('ok')
    // A session that counted and saw none is a measured zero.
    expect(rage(25, 0)).toMatchObject({ value: 0, of: 25, state: 'ok' })
    // No session counted (no SDK sends it yet): nothing measured, not a zero.
    expect(rage(0, 0, null)).toMatchObject({ value: null, of: 0, state: 'not_checked' })
    // The read failed.
    expect(metricOf(buildPromiseHealth({ ...EMPTY, rageSessions: null }, NOW), 'rage_clicks_per_1000_sessions').metric).toMatchObject({ computed: true, value: null, state: 'not_checked' })
  })

  it("the judge's breakdown agreement is a share of the last 7 days' grades", () => {
    const h = buildPromiseHealth({ ...EMPTY, breakdownGrades: [{ created_at: daysAgo(1), agreed: true }, { created_at: daysAgo(2), agreed: false }] }, NOW)
    expect(metricOf(h, 'breakdown_agreement').metric).toMatchObject({ value: 0.5, of: 2, state: 'ok' })
  })
})

// ── The route ───────────────────────────────────────────────────────────────

let role = 'member'
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => ({}) }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ jwtAuth: async (_c: unknown, next: () => Promise<void>) => next() }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/promise-health-db.ts', () => ({
  loadPromiseHealthInputs: async () => ({ ...EMPTY, reports: [{ eb_primary: 'mis', intent: 'Pay', created_at: new Date().toISOString() }] }),
}))
vi.mock('../../supabase/functions/api/shared.ts', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  userCanAccessProject: async () => ({ allowed: role !== 'none', role }),
}))

let routes: typeof import('../../supabase/functions/api/routes/promise-health.ts')
let HonoCtor: typeof import('hono').Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => process.env[k] } }
  routes = await import('../../supabase/functions/api/routes/promise-health.ts')
  HonoCtor = (await import('hono')).Hono
})

function app() {
  const a = new HonoCtor()
  a.use('*', async (c, next) => {
    c.set('userId' as never, 'user-a' as never)
    await next()
  })
  routes.registerPromiseHealthRoutes(a as never)
  return a
}
const P = '3000000c-0000-4000-8000-0000000000aa'

describe('GET /v1/admin/projects/:id/promise-health', () => {
  it('answers a member with N1–N7, each metric with its value, freshness and state', async () => {
    role = 'member'
    const res = await app().request(`/v1/admin/projects/${P}/promise-health`)
    expect(res.status).toBe(200)
    const body = (await res.json()) as { ok: boolean; data: { projectId: string; freshDays: number; promises: Array<{ promise: string; state: string; metrics: Array<Record<string, unknown>> }> } }
    expect(body.ok).toBe(true)
    expect(body.data.projectId).toBe(P)
    expect(body.data.freshDays).toBe(7)
    expect(body.data.promises.map((p) => p.promise)).toEqual(['N1', 'N2', 'N3', 'N4', 'N5', 'N6', 'N7'])
    const n7 = body.data.promises.find((p) => p.promise === 'N7')!
    expect(n7.metrics[0]).toMatchObject({ id: 'breakdown_coverage', computed: true, value: 1, of: 1, producedLately: true, state: 'ok' })
    for (const p of body.data.promises) {
      for (const m of p.metrics) expect(Object.keys(m)).toEqual(expect.arrayContaining(['id', 'computed', 'value', 'producedLately', 'state']))
    }
  })

  it('a stranger gets 404 and a bad id 400', async () => {
    role = 'none'
    expect((await app().request(`/v1/admin/projects/${P}/promise-health`)).status).toBe(404)
    role = 'member'
    expect((await app().request('/v1/admin/projects/nope/promise-health')).status).toBe(400)
  })
})
