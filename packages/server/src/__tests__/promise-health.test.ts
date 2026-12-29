/**
 * FILE: packages/server/src/__tests__/promise-health.test.ts
 * PURPOSE: Promise health (owner's review 2026-12-09, P1-8; ADR 0131). Every promise N1–N7 lists
 *          its metrics; a metric nothing computes is planned: listed, never OK, never counted
 *          (D15 rev 2, lead on the owner's delegation, 2026-12-10); a computed metric with no value in
 *          the last 7 days is Not checked; a missed bar is Needs you. Breakdown counts carry their
 *          split into first reads and checked ones, and are held to checked rows only (review r3
 *          P0-1.3). The route answers a member only, in the shape the Judge page reads.
 *          Review r7: report-based numbers count Your users (stored reporter_kind end_user) by
 *          default and Everyone on request, each saying how many reports it rests on, and an
 *          audience with no reports reads not measured (S2); N4 counts Mushi Mushi's own displays
 *          only when asked (S1).
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import {
  buildPromiseHealth,
  isStale,
  NIGHTLY_STALE_DAYS,
  percentile,
  promiseState,
  shippedPastHoldUnseen,
  sourceSplit,
  toldFixedBeforeLive,
  type HealthCloseRow,
  type HealthRepairRow,
  type HealthShipRow,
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
  heldShips: [],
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
      for (const m of p.metrics) if (!m.computed) expect(m).toMatchObject({ planned: true, value: null, producedLately: false, state: 'not_checked' })
      for (const m of p.metrics) if (m.computed) expect(m.planned).toBe(false)
      expect(p.planned).toBe(p.metrics.filter((m) => !m.computed).length)
    }
    // Computed since D26, but with no read of sessions there is nothing to show.
    expect(metricOf(h, 'rage_clicks_per_1000_sessions').metric).toMatchObject({ computed: true, value: null, state: 'not_checked' })
    expect(metricOf(h, 'journey_completion').metric.computed).toBe(false)
  })

  it('a finding worked out from code is in no count, for either audience (ADR 0143)', () => {
    const row = (reporter_kind: string, known_by: string | null, intent: string | null) => ({ reporter_kind, known_by, eb_primary: 'dead', eb_source: 'stage2', intent, created_at: daysAgo(1) })
    const reports = [row('end_user', 'lived', 'Pay'), row('machine', null, 'Pay'), row('agent', 'inferred', null), row('agent', 'inferred', null)]
    const breakdownGrades = [{ created_at: daysAgo(1), agreed: true, source: 'stage2', reporter_kind: 'machine', known_by: null }, { created_at: daysAgo(1), agreed: false, source: 'stage2', reporter_kind: 'agent', known_by: 'inferred' }]
    expect(metricOf(buildPromiseHealth({ ...EMPTY, reports }, NOW), 'intent_share').metric).toMatchObject({ value: 1, of: 1 })
    const everyone = buildPromiseHealth({ ...EMPTY, reports, breakdownGrades }, NOW, 'everyone')
    expect(metricOf(everyone, 'intent_share').metric).toMatchObject({ value: 1, of: 2 })
    expect(metricOf(everyone, 'breakdown_agreement').metric).toMatchObject({ value: 1, of: 1 })
  })

  it('breakdown coverage under 80% is Needs you, with the counts it was measured on', () => {
    const reports = [
      ...Array.from({ length: 3 }, (_, i) => ({ reporter_kind: 'end_user', eb_primary: i === 0 ? 'mis' : 'dead', eb_source: 'stage2', intent: 'Pay (expected: paid)', created_at: daysAgo(1) })),
      ...Array.from({ length: 53 }, () => ({ reporter_kind: 'end_user', eb_primary: null, intent: null, created_at: daysAgo(2) })),
    ]
    const h = buildPromiseHealth({ ...EMPTY, reports }, NOW)
    const { metric, promise } = metricOf(h, 'breakdown_coverage')
    expect(metric).toMatchObject({ computed: true, value: 0.054, of: 56, producedLately: true, state: 'needs_you' })
    expect(promise.promise).toBe('N7')
    expect(promise.state).toBe('needs_you')
    // A code count is out of the diagnosed reports, so its zero is a measured zero.
    expect(metricOf(h, 'mismatch_reports').metric).toMatchObject({ value: 1, of: 3, state: 'ok', detail: { first_read: 0, checked: 1 } })
    expect(metricOf(h, 'body_reports').metric).toMatchObject({ value: 0, of: 3, state: 'ok' })
    expect(metricOf(h, 'intent_share').metric.state).toBe('needs_you')
  })

  it('a code count with nothing diagnosed is Not checked, not a zero', () => {
    const h = buildPromiseHealth({ ...EMPTY, reports: [{ reporter_kind: 'end_user', eb_primary: null, intent: null, created_at: daysAgo(1) }] }, NOW)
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
    expect(metricOf(h, 'repair_paths').metric).toMatchObject({ value: 2, detail: { agent_fix: 2, owner_fix: 0, none: 0, with_fix: 2 } })
  })

  // r8 #1: the bugs with a fix are the Timeline's number (report-repair.ts withFixInWindow); a dismissal is not one.
  it('repair_paths says how many of its closes had a fix, by the Timeline\'s rule', () => {
    const row = (path: string, d: number): HealthRepairRow => ({ initiator: 'user', path, visibility: 'silent', repaired_at: daysAgo(d), shipped_at: null, live_at: null, told_fixed_at: null })
    const h = buildPromiseHealth({ ...EMPTY, repair: [row('agent_fix', 1), row('owner_fix', 2), row('none', 3), row('agent_fix', 40)] }, NOW)
    expect(metricOf(h, 'repair_paths').metric).toMatchObject({ value: 3, detail: { agent_fix: 1, owner_fix: 1, none: 1, with_fix: 2 } })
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

  it('review r3: an unread shipped fix of unknown risk keeps the high-risk count from reading a measured 0', () => {
    const sup = { days: 30, shipped: 4, byKind: { person: 0, fold_agent: 4, mushi_policy: 0, external: 0 }, byAuthor: null }
    const at = { ...EMPTY, supervision: sup, decisionsLastAt: daysAgo(1) }
    // No high-risk fix, but 2 unread fixes with no contract and no file list: Not checked, numbers shown.
    expect(metricOf(buildPromiseHealth({ ...at, highRisk: { shipped: 0, unread: 0, unclassified: 2 } }, NOW), 'high_risk_unread').metric)
      .toMatchObject({ value: 0, of: 0, state: 'not_checked', detail: { unclassified: 2 } })
    // A real miss still wins: Needs you.
    expect(metricOf(buildPromiseHealth({ ...at, highRisk: { shipped: 3, unread: 1, unclassified: 2 } }, NOW), 'high_risk_unread').metric)
      .toMatchObject({ value: 1, of: 3, state: 'needs_you' })
    // Every shipped fix classified (or the unknown ones read): a measured 0 is OK.
    expect(metricOf(buildPromiseHealth({ ...at, highRisk: { shipped: 3, unread: 0, unclassified: 0 } }, NOW), 'high_risk_unread').metric)
      .toMatchObject({ value: 0, of: 3, state: 'ok', detail: { unclassified: 0 } })
    // An older reader without the field reads as before.
    expect(metricOf(buildPromiseHealth({ ...at, highRisk: { shipped: 3, unread: 0 } }, NOW), 'high_risk_unread').metric.state).toBe('ok')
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
    // r4 P1-9: "its evidence still holds" is no target anybody can check: the number has none, so a
    // dropped veto no longer turns it Needs you; how close it is to the clear rate is the finding.
    const drop = buildPromiseHealth({ ...EMPTY, ambiguousRefusal: { evidence: { ...evidence, holds: false }, at: daysAgo(1) } }, NOW)
    expect(metricOf(drop, 'ambiguous_veto').metric.state).toBe('ok')
    const before = buildPromiseHealth({ ...EMPTY, ambiguousRefusal: { evidence: null, at: daysAgo(1) } }, NOW)
    expect(metricOf(before, 'ambiguous_veto').metric.state).toBe('not_checked')
  })

  it('a measured zero is a value: 0 of 40 reports with an intent is 0%, Needs you, never Not checked', () => {
    const reports = Array.from({ length: 40 }, (_, i) => ({ reporter_kind: 'end_user', eb_primary: 'mis', intent: i % 2 ? '' : null, created_at: daysAgo(1 + (i % 5)) }))
    const h = buildPromiseHealth({ ...EMPTY, reports }, NOW)
    const { metric, promise } = metricOf(h, 'intent_share')
    expect(metric).toMatchObject({ computed: true, value: 0, of: 40, producedLately: true, state: 'needs_you' })
    expect(promise).toMatchObject({ promise: 'N1', state: 'needs_you', measured: 1 })
    // An empty window is not a zero: nothing was measured.
    expect(metricOf(buildPromiseHealth(EMPTY, NOW), 'intent_share').metric).toMatchObject({ value: null, of: 0, state: 'not_checked' })
  })

  it('D15 rev 2: a planned number is left out, so every computed number OK reads OK; a computed number without a value still blocks it', () => {
    const reports = Array.from({ length: 10 }, () => ({ reporter_kind: 'end_user', eb_primary: 'mis', eb_source: 'stage2', intent: 'Pay (expected: paid)', created_at: daysAgo(1) }))
    const h = buildPromiseHealth({ ...EMPTY, reports }, NOW)
    // N1: intent share 100% is OK and journey completion is planned: OK, with 1 planned.
    expect(metricOf(h, 'intent_share').metric.state).toBe('ok')
    expect(metricOf(h, 'journey_completion').metric).toMatchObject({ computed: false, planned: true })
    expect(h.promises.find((p) => p.promise === 'N1')).toMatchObject({ state: 'ok', measured: 1, total: 2, planned: 1 })
    // N5: both code counts measured on checked breakdowns, task time planned: OK.
    expect(h.promises.find((p) => p.promise === 'N5')).toMatchObject({ state: 'ok', measured: 2, total: 3, planned: 1 })
    // N7: coverage OK, but the grader's numbers have nothing graded: some OK, the rest without a value.
    expect(h.promises.find((p) => p.promise === 'N7')).toMatchObject({ state: 'partly_checked', measured: 1, total: 5, planned: 2 })
    // N1 at 94% with journeys planned is OK (review r3 P1-3), never Not checked.
    const most = Array.from({ length: 50 }, (_, i) => ({ reporter_kind: 'end_user', eb_primary: 'mis', eb_source: 'stage2', intent: i < 47 ? 'Pay (expected: paid)' : null, created_at: daysAgo(1) }))
    expect(h.promises.find((p) => p.promise === 'N1')!.state).toBe('ok')
    expect(buildPromiseHealth({ ...EMPTY, reports: most }, NOW).promises.find((p) => p.promise === 'N1')).toMatchObject({ state: 'ok' })
  })

  it('promise state: OK when every computed number is OK, planned ones left out; Needs you wins; no computed number is never OK', () => {
    expect(promiseState([{ state: 'ok' }, { state: 'ok' }])).toBe('ok')
    expect(promiseState([{ state: 'ok' }, { state: 'not_checked' }])).toBe('partly_checked')
    expect(promiseState([{ state: 'not_checked' }, { state: 'not_checked' }])).toBe('not_checked')
    expect(promiseState([{ state: 'needs_you' }, { state: 'not_checked' }])).toBe('needs_you')
    expect(promiseState([{ state: 'ok' }, { state: 'needs_you' }, { state: 'not_checked' }])).toBe('needs_you')
    expect(promiseState([])).toBe('not_checked')
    // Planned numbers (D15 rev 2).
    expect(promiseState([{ state: 'ok' }, { state: 'not_checked', planned: true }])).toBe('ok')
    expect(promiseState([{ state: 'ok' }, { state: 'not_checked' }, { state: 'not_checked', planned: true }])).toBe('partly_checked')
    expect(promiseState([{ state: 'needs_you' }, { state: 'not_checked', planned: true }])).toBe('needs_you')
    expect(promiseState([{ state: 'not_checked', planned: true }, { state: 'not_checked', planned: true }])).toBe('not_checked')
    expect(promiseState([{ state: 'not_checked' }, { state: 'not_checked', planned: true }])).toBe('not_checked')
  })

  it('P0-1.3: a breakdown count says how many are first reads, and one made of first reads alone is Not checked, numbers still shown', () => {
    const first = (code: string) => ({ reporter_kind: 'end_user', eb_primary: code, eb_source: 'stage1', intent: null, created_at: daysAgo(1) })
    const checked = (code: string, source: string) => ({ reporter_kind: 'end_user', eb_primary: code, eb_source: source, intent: null, created_at: daysAgo(2) })
    const onlyFirst = buildPromiseHealth({ ...EMPTY, reports: [first('mis'), first('mis'), first('dead'), first('none')] }, NOW)
    expect(metricOf(onlyFirst, 'mismatch_reports').metric).toMatchObject({ value: 2, of: 4, state: 'not_checked', detail: { first_read: 2, checked: 0 } })
    expect(metricOf(onlyFirst, 'body_reports').metric).toMatchObject({ value: 0, of: 4, state: 'not_checked' })
    // N5 on first reads alone is not OK.
    expect(onlyFirst.promises.find((p) => p.promise === 'N5')!.state).toBe('not_checked')
    // Check findings (`none` by fixed rule) are checked, but never show that a `mis` or `body` count was.
    const checksOnly = buildPromiseHealth({ ...EMPTY, reports: [first('mis'), first('body'), checked('none', 'check_rule'), checked('none', 'check_rule')] }, NOW)
    expect(metricOf(checksOnly, 'mismatch_reports').metric).toMatchObject({ value: 1, of: 4, state: 'not_checked', detail: { first_read: 1, checked: 0 } })
    expect(checksOnly.promises.find((p) => p.promise === 'N5')!.state).toBe('not_checked')
    expect(metricOf(checksOnly, 'breakdown_coverage').metric).toMatchObject({ value: 1, state: 'ok', detail: { first_read: 2, checked: 2 } })
    // A missing or unknown source is a first read, never checked.
    const mixed = buildPromiseHealth({ ...EMPTY, reports: [first('mis'), { reporter_kind: 'end_user', eb_primary: 'mis', intent: null, created_at: daysAgo(1) }, { ...checked('mis', 'mystery') }, checked('mis', 'stage2'), checked('none', 'check_rule'), checked('dead', 'person')] }, NOW)
    expect(metricOf(mixed, 'mismatch_reports').metric).toMatchObject({ value: 4, of: 6, state: 'ok', detail: { first_read: 3, checked: 1 } })
    expect(metricOf(mixed, 'dead_control_reports').metric).toMatchObject({ value: 1, state: 'ok', detail: { first_read: 0, checked: 1 } })
    // Breakdown coverage keeps its bar on every row and adds the same split.
    expect(metricOf(mixed, 'breakdown_coverage').metric).toMatchObject({ value: 1, of: 6, state: 'ok', detail: { first_read: 3, checked: 3 } })
    // Every checked source counts as checked.
    expect(sourceSplit(['stage2', 'person', 'reporter', 'check_rule', 'signal_rule', 'stage1', null, 'x'].map((source) => ({ source })))).toEqual({ first_read: 3, checked: 5 })
  })

  it("P0-1.3: the grader's breakdown agreement carries the split of what it graded", () => {
    const g = (agreed: boolean, source: string | null) => ({ created_at: daysAgo(1), agreed, source, reporter_kind: 'end_user' })
    const h = buildPromiseHealth({ ...EMPTY, breakdownGrades: [g(true, 'stage1'), g(false, 'stage1'), g(false, 'stage1'), g(true, 'stage2'), g(false, null)] }, NOW)
    expect(metricOf(h, 'breakdown_agreement').metric).toMatchObject({ value: 0.4, of: 5, detail: { first_read: 4, checked: 1 } })
  })

  it('N6: a held fix shipped inside a batch with no person deciding is Needs you; bar none, 30 days, out of every fix shipped', () => {
    const ship = (over: Partial<HealthShipRow>): HealthShipRow => ({ attemptId: 'a', prNumber: 10, mergedViaPrNumber: 99, shippedAt: daysAgo(2), verdict: 'hold', headSha: 'h1', decision: null, ...over })
    // D22: only a person's "fine" from a console session on the shipped head, before it shipped, counts.
    const fine = (at: string, over: Partial<NonNullable<HealthShipRow['decision']>> = {}) => ({ outcome: 'fine' as const, evidence: 'person_verified', headSha: 'h1', decidedAt: at, ...over })
    expect(shippedPastHoldUnseen(ship({}))).toBe(true)
    expect(shippedPastHoldUnseen(ship({ verdict: 'fix_first' }))).toBe(true)
    expect(shippedPastHoldUnseen(ship({ decision: fine(daysAgo(3)) }))).toBe(false)
    expect(shippedPastHoldUnseen(ship({ decision: fine(daysAgo(1)) }))).toBe(true) // read after it shipped
    expect(shippedPastHoldUnseen(ship({ decision: fine(daysAgo(3), { headSha: 'older' }) }))).toBe(true)
    expect(shippedPastHoldUnseen(ship({ decision: fine(daysAgo(3), { outcome: 'needs_fix' }) }))).toBe(true)
    expect(shippedPastHoldUnseen(ship({ mergedViaPrNumber: null }))).toBe(false)
    expect(shippedPastHoldUnseen(ship({ mergedViaPrNumber: 10 }))).toBe(false)
    expect(shippedPastHoldUnseen(ship({ prNumber: null }))).toBe(true) // a null pr_number is another PR
    expect(shippedPastHoldUnseen(ship({ verdict: 'approve' }))).toBe(false)
    expect(shippedPastHoldUnseen(ship({ verdict: null }))).toBe(false)
    const heldShips = [
      ship({}),
      ship({ verdict: 'fix_first', shippedAt: daysAgo(20) }),
      ship({ decision: fine(daysAgo(3)) }),
      ship({ mergedViaPrNumber: null }),
      ship({ verdict: 'approve' }),
      ship({ shippedAt: daysAgo(40) }), // outside the 30 days
    ]
    const h = buildPromiseHealth({ ...EMPTY, heldShips }, NOW)
    const { metric, promise } = metricOf(h, 'held_shipped_without_person')
    expect(metric).toMatchObject({ computed: true, planned: false, value: 2, of: 5, windowDays: 30, producedLately: true, state: 'needs_you', detail: { in_batch: 4 } })
    expect(promise).toMatchObject({ promise: 'N6', state: 'needs_you' })
    // Fixes shipped, none past a hold: a measured 0, OK.
    expect(metricOf(buildPromiseHealth({ ...EMPTY, heldShips: [ship({ mergedViaPrNumber: null })] }, NOW), 'held_shipped_without_person').metric).toMatchObject({ value: 0, of: 1, state: 'ok' })
    // Nothing shipped: nothing measured. A failed read: Not checked.
    expect(metricOf(buildPromiseHealth(EMPTY, NOW), 'held_shipped_without_person').metric).toMatchObject({ value: null, of: 0, state: 'not_checked' })
    expect(metricOf(buildPromiseHealth({ ...EMPTY, heldShips: null }, NOW), 'held_shipped_without_person').metric).toMatchObject({ computed: true, value: null, state: 'not_checked' })
    // The only miss is 25 days old: still a miss in the 30 days.
    expect(metricOf(buildPromiseHealth({ ...EMPTY, heldShips: [ship({ shippedAt: daysAgo(25) })] }, NOW), 'held_shipped_without_person').metric).toMatchObject({ value: 1, producedLately: false, state: 'needs_you' })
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
    // A stale pass is not OK, and nobody has to act on it: graded 9 days ago, over half the 14-day
    // window, it is Not checked and says so (2026-12-30; Needs you before).
    const stalePass = Array.from({ length: 12 }, () => ({ created_at: daysAgo(9), classification_agreed: true }))
    expect(metricOf(buildPromiseHealth({ ...EMPTY, judgeGrades: stalePass }, NOW), 'diagnosis_agreement').metric).toMatchObject({ state: 'not_checked', notMeasuredReason: 'not_lately', stale: true, lastComputedAt: daysAgo(9) })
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
    const reports = [120, 40, 56, 200, 80].map((inp, i) => ({ reporter_kind: 'end_user', eb_primary: null, intent: null, inp: i === 0 ? String(inp) : inp, created_at: daysAgo(1) }))
    const h = buildPromiseHealth({ ...EMPTY, reports: [...reports, { reporter_kind: 'end_user', eb_primary: null, intent: null, inp: null, created_at: daysAgo(1) }] }, NOW)
    expect(metricOf(h, 'inp_p95').metric).toMatchObject({ computed: true, unit: 'ms', value: percentile([120, 40, 56, 200, 80], 0.95), of: 5, state: 'ok' })
    expect(percentile([120, 40, 56, 200, 80], 0.95)).toBe(184)
    expect(metricOf(buildPromiseHealth({ ...EMPTY, reports: [{ reporter_kind: 'end_user', eb_primary: null, intent: null, created_at: daysAgo(1) }] }, NOW), 'inp_p95').metric).toMatchObject({ value: null, of: 0, state: 'not_checked' })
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

  it("the judge's breakdown agreement is a share of the grader's window (14 days, as the Judge header; review r8)", () => {
    const h = buildPromiseHealth({ ...EMPTY, breakdownGrades: [{ created_at: daysAgo(1), agreed: true, reporter_kind: 'end_user' }, { created_at: daysAgo(10), agreed: false, reporter_kind: 'end_user' }] }, NOW)
    expect(metricOf(h, 'breakdown_agreement').metric).toMatchObject({ value: 0.5, of: 2, state: 'ok', windowDays: 14 })
    expect(metricOf(h, 'diagnosis_agreement').metric.windowDays).toBe(metricOf(h, 'breakdown_agreement').metric.windowDays)
  })
})

describe('whose reports (review r7 S2): Your users by default, Everyone on request', () => {
  const r = (kind: string | null, over: Record<string, unknown> = {}) =>
    ({ reporter_kind: kind, eb_primary: 'mis', eb_source: 'stage2', intent: null, created_at: daysAgo(1), ...over })
  const reports = [
    r('end_user', { intent: 'Pay (expected: paid)', inp: 120 }),
    r('operator', { intent: 'Save (expected: saved)', eb_primary: 'dead', inp: 400 }),
    r('operator', { intent: 'Open (expected: opened)', eb_primary: 'dead' }),
    r('agent'),
    r('machine', { eb_primary: null }),
    r(null),
  ]

  it("counts only end users' reports by default and every report for Everyone, saying how many", () => {
    const users = buildPromiseHealth({ ...EMPTY, reports }, NOW)
    expect(users.audience).toBe('users')
    expect(metricOf(users, 'intent_share').metric).toMatchObject({ value: 1, of: 1, audience: 'users', reports: 1, state: 'ok' })
    expect(metricOf(users, 'mismatch_reports').metric).toMatchObject({ value: 1, of: 1, audience: 'users', reports: 1 })
    expect(metricOf(users, 'dead_control_reports').metric).toMatchObject({ value: 0, of: 1 })
    expect(metricOf(users, 'inp_p95').metric).toMatchObject({ value: 120, of: 1, audience: 'users', reports: 1 })
    expect(metricOf(users, 'breakdown_coverage').metric).toMatchObject({ value: 1, of: 1, audience: 'users', reports: 1 })

    const all = buildPromiseHealth({ ...EMPTY, reports }, NOW, 'everyone')
    expect(all.audience).toBe('everyone')
    expect(metricOf(all, 'intent_share').metric).toMatchObject({ value: 0.5, of: 6, audience: 'everyone', reports: 6, state: 'needs_you' })
    expect(metricOf(all, 'dead_control_reports').metric).toMatchObject({ value: 2, of: 5 })
    expect(metricOf(all, 'breakdown_coverage').metric).toMatchObject({ of: 6, audience: 'everyone' })
  })

  it('Your users with no reports in the window is not measured, never 0%', () => {
    const team = [r('operator', { intent: 'Pay (expected: paid)' }), r('agent'), r('machine')]
    const users = buildPromiseHealth({ ...EMPTY, reports: team }, NOW)
    for (const id of ['intent_share', 'breakdown_coverage', 'mismatch_reports', 'inp_p95']) {
      expect({ id, ...metricOf(users, id).metric }).toMatchObject({ id, value: null, reports: 0, audience: 'users', state: 'not_checked' })
    }
    expect(users.promises.find((p) => p.promise === 'N1')!.state).toBe('not_checked')
    // The same week counted for Everyone has values.
    expect(metricOf(buildPromiseHealth({ ...EMPTY, reports: team }, NOW, 'everyone'), 'intent_share').metric).toMatchObject({ value: 0.333, of: 3, reports: 3 })
  })

  it("the grader's breakdown agreement counts grades of the audience's reports; an unread report's grade only for Everyone", () => {
    const g = (agreed: boolean, kind: string | null) => ({ created_at: daysAgo(1), agreed, source: 'stage2', reporter_kind: kind })
    const breakdownGrades = [g(true, 'end_user'), g(false, 'operator'), g(false, null)]
    expect(metricOf(buildPromiseHealth({ ...EMPTY, breakdownGrades }, NOW), 'breakdown_agreement').metric).toMatchObject({ value: 1, of: 1, audience: 'users', reports: 1 })
    expect(metricOf(buildPromiseHealth({ ...EMPTY, breakdownGrades }, NOW, 'everyone'), 'breakdown_agreement').metric).toMatchObject({ value: 0.333, of: 3, audience: 'everyone', reports: 3 })
  })

  it('numbers not counted from reports carry no audience and read the same either way', () => {
    const input: PromiseHealthInputs = {
      ...EMPTY,
      reports,
      judgeGrades: [{ created_at: daysAgo(1), classification_agreed: true }],
      userCloses: [{ closed_reason: 'false_alarm', closed_at: daysAgo(2), told: false }],
    }
    const users = buildPromiseHealth(input, NOW)
    const all = buildPromiseHealth(input, NOW, 'everyone')
    for (const id of ['diagnosis_agreement', 'closed_untold', 'told_fixed_before_live', 'held_shipped_without_person', 'rage_clicks_per_1000_sessions']) {
      expect(metricOf(users, id).metric.audience).toBeUndefined()
      expect(metricOf(users, id).metric).toEqual(metricOf(all, id).metric)
    }
  })
})

describe("N4: Mushi Mushi's own displays (review r7 S1)", () => {
  const run = { localRunId: '20261210-063248-abcd', at: daysAgo(2), findings: 12 }
  const n4 = (h: ReturnType<typeof buildPromiseHealth>) => h.promises.find((p) => p.promise === 'N4')!

  it('is not listed unless asked for (every app but Mushi Mushi itself)', () => {
    expect(n4(buildPromiseHealth(EMPTY, NOW)).metrics.map((m) => m.id)).not.toContain('mushi_own_displays')
  })

  it('without a signed-in Screens check whose causes were grouped in 14 days: not measured, never 0', () => {
    const m = metricOf(buildPromiseHealth({ ...EMPTY, ownDisplays: { run: null, openMismatch: 0 } }, NOW), 'mushi_own_displays').metric
    expect(m).toMatchObject({ computed: true, planned: false, value: null, of: null, windowDays: 14, state: 'not_checked', detail: { signed_in_checks: 0 } })
  })

  it('open "numbers don\'t agree" findings from that check are Needs you; none is a measured 0', () => {
    const miss = metricOf(buildPromiseHealth({ ...EMPTY, ownDisplays: { run, openMismatch: 2, split: { first_read: 1, checked: 1 } } }, NOW), 'mushi_own_displays')
    expect(miss.metric).toMatchObject({ value: 2, of: 12, lastAt: run.at, state: 'needs_you', detail: { first_read: 1, checked: 1 } })
    expect(miss.promise).toMatchObject({ promise: 'N4', state: 'needs_you' })
    expect(metricOf(buildPromiseHealth({ ...EMPTY, ownDisplays: { run, openMismatch: 0 } }, NOW), 'mushi_own_displays').metric).toMatchObject({ value: 0, state: 'ok' })
  })

  it('P0-1.3: open findings that are all first reads are Not checked, numbers still shown', () => {
    const m = metricOf(buildPromiseHealth({ ...EMPTY, ownDisplays: { run, openMismatch: 3, split: { first_read: 3, checked: 0 } } }, NOW), 'mushi_own_displays').metric
    expect(m).toMatchObject({ value: 3, of: 12, state: 'not_checked', detail: { first_read: 3, checked: 0 } })
  })

  it('a failed read is computed but Not checked', () => {
    expect(metricOf(buildPromiseHealth({ ...EMPTY, ownDisplays: null }, NOW), 'mushi_own_displays').metric).toMatchObject({ computed: true, value: null, state: 'not_checked' })
  })
})

// ── The route ───────────────────────────────────────────────────────────────

let role = 'member'
const seen = vi.hoisted(() => ({ opts: null as unknown }))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => ({}) }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ jwtAuth: async (_c: unknown, next: () => Promise<void>) => next() }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/promise-health-db.ts', () => ({
  loadPromiseHealthInputs: async (_db: unknown, _p: string, _now: Date, opts: unknown) => {
    seen.opts = opts
    return {
      ...EMPTY,
      reports: [
        { reporter_kind: 'end_user', eb_primary: 'mis', intent: 'Pay', created_at: new Date().toISOString() },
        { reporter_kind: 'operator', eb_primary: null, intent: null, created_at: new Date().toISOString() },
      ],
    }
  },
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
    // Your users by default: the operator's report is left out.
    expect(n7.metrics[0]).toMatchObject({ id: 'breakdown_coverage', computed: true, value: 1, of: 1, producedLately: true, state: 'ok', audience: 'users', reports: 1 })
    for (const p of body.data.promises) {
      for (const m of p.metrics) expect(Object.keys(m)).toEqual(expect.arrayContaining(['id', 'computed', 'value', 'producedLately', 'state']))
    }
  })

  it('sends Everyone beside it, from the same read', async () => {
    role = 'member'
    const body = (await (await app().request(`/v1/admin/projects/${P}/promise-health`)).json()) as {
      data: { audience: string; everyone: Array<{ promise: string; metrics: Array<Record<string, unknown>> }> }
    }
    expect(body.data.audience).toBe('users')
    const cov = body.data.everyone.find((p) => p.promise === 'N7')!.metrics[0]
    expect(cov).toMatchObject({ id: 'breakdown_coverage', value: 0.5, of: 2, audience: 'everyone', reports: 2 })
  })

  it("reads Mushi Mushi's own displays only when the console asks", async () => {
    role = 'member'
    await app().request(`/v1/admin/projects/${P}/promise-health`)
    expect(seen.opts).toEqual({ ownDisplays: false })
    await app().request(`/v1/admin/projects/${P}/promise-health?own_displays=1`)
    expect(seen.opts).toEqual({ ownDisplays: true })
  })

  it('a stranger gets 404 and a bad id 400', async () => {
    role = 'none'
    expect((await app().request(`/v1/admin/projects/${P}/promise-health`)).status).toBe(404)
    role = 'member'
    expect((await app().request('/v1/admin/projects/nope/promise-health')).status).toBe(400)
  })
})

// Review 2026-12-14 M1, M2, M5 (North Star G3; T1, T3, T6): every number says whose rows it counts,
// how many, and when it was worked out; a nightly number gone stale is Needs you; nothing is "Not
// measured" without a reason.
describe('who, when and why for every number', () => {
  const FULL: PromiseHealthInputs = {
    ...EMPTY,
    reports: [{ eb_primary: 'mis', eb_source: 'stage2', intent: 'pay', reporter_kind: 'operator', created_at: daysAgo(1) }],
    judgeGrades: [{ created_at: daysAgo(4), classification_agreed: true }],
    breakdownGrades: [{ created_at: daysAgo(4), agreed: true, source: 'stage2', reporter_kind: 'operator' }],
    strata: { kinds: 3, fittedAt: daysAgo(1) },
    ownDisplays: { run: null, openMismatch: 0 },
  }

  it('T1: every metric has a population, an n and when it was computed', () => {
    for (const audience of ['users', 'everyone'] as const) {
      const h = buildPromiseHealth(FULL, NOW, audience)
      for (const p of h.promises) {
        for (const m of p.metrics) {
          expect(['your_users', 'everyone', 'all_activity']).toContain(m.population)
          expect(typeof m.windowFrom).toBe('string')
          expect(typeof m.n).toBe('number')
          // Counted now: always a time. A job's number with no run to read (a failed read) has none,
          // and then it is not checked, with why.
          if (m.computed && m.computedBy === 'request') expect(m.lastComputedAt).not.toBeNull()
          if (m.computed && m.lastComputedAt == null) expect(m).toMatchObject({ state: 'not_checked', notMeasuredReason: expect.any(String) })
          expect(m).toHaveProperty('lastComputedAt')
        }
      }
    }
  })

  it('M1: the same number over two populations says which; numbers not from reports say their own', () => {
    const users = buildPromiseHealth(FULL, NOW)
    const all = buildPromiseHealth(FULL, NOW, 'everyone')
    expect(metricOf(users, 'breakdown_agreement').metric).toMatchObject({ population: 'your_users', value: null, n: 0, notMeasuredReason: 'no_user_reports' })
    expect(metricOf(all, 'breakdown_agreement').metric).toMatchObject({ population: 'everyone', value: 1, n: 1 })
    // The Judge header's number: every grade, whichever switch is on.
    expect(metricOf(users, 'diagnosis_agreement').metric.population).toBe('everyone')
    expect(metricOf(users, 'closed_untold').metric.population).toBe('your_users')
    expect(metricOf(all, 'closed_untold').metric.population).toBe('your_users')
    // r4 P0-3: not counted from reports at all, said apart from Everyone; the window says what it counts from.
    expect(metricOf(users, 'held_shipped_without_person').metric).toMatchObject({ population: 'all_activity', windowFrom: 'shipped' })
    expect(metricOf(users, 'closed_untold').metric.windowFrom).toBe('closed')
    expect(metricOf(users, 'intent_share').metric.windowFrom).toBe('reported')
  })

  // Review r4 P1-6 and P0-1.
  it("the owner's targets: unset reads Needs you; set, the numbers are held to them", () => {
    const sup = { days: 30, shipped: 20, byKind: { person: 0, agent: 0, fold_agent: 0, mushi_policy: 20, external: 0 }, byAuthor: null }
    const unset = buildPromiseHealth({ ...EMPTY, supervision: sup, decisionsLastAt: daysAgo(1), ownerTargets: { high: null, other: null } }, NOW)
    expect(metricOf(unset, 'decisions_by_person').metric).toMatchObject({ value: 0, state: 'needs_you', ownerTarget: null, notMeasuredReason: 'no_owner_target' })
    const set = buildPromiseHealth({ ...EMPTY, supervision: sup, decisionsLastAt: daysAgo(1), ownerTargets: { high: 1, other: 0.8 } }, NOW)
    expect(metricOf(set, 'decisions_by_person').metric).toMatchObject({ state: 'needs_you', ownerTarget: 0.8 })
    expect(metricOf(set, 'decisions_by_person').metric.notMeasuredReason).toBeUndefined()
    // Targets not read: nothing is said about them.
    expect(metricOf(buildPromiseHealth({ ...EMPTY, supervision: sup, decisionsLastAt: daysAgo(1) }, NOW), 'decisions_by_person').metric.ownerTarget).toBeUndefined()
  })

  it('counts the high-risk "fine" decisions made after opening the diff', () => {
    const fines = [{ decided_at: daysAgo(1), read: true }, { decided_at: daysAgo(2), read: false }]
    const h = buildPromiseHealth({ ...EMPTY, highRiskFines: fines, ownerTargets: { high: 1, other: 0.8 } }, NOW)
    expect(metricOf(h, 'high_risk_fine_read').metric).toMatchObject({ value: 0.5, of: 2, state: 'needs_you', population: 'all_activity', windowFrom: 'decided', detail: { read: 1, acknowledged: 1 } })
  })

  it('M2: a number counted now says now; the grader\'s says when it last graded, never the page load', () => {
    const h = buildPromiseHealth(FULL, NOW)
    expect(metricOf(h, 'intent_share').metric).toMatchObject({ computedBy: 'request', lastComputedAt: NOW.toISOString() })
    expect(metricOf(h, 'diagnosis_agreement').metric).toMatchObject({ computedBy: 'grader', lastComputedAt: daysAgo(4), stale: false, state: 'ok' })
    // The breakdown agreement was worked out when the grader last ran for the app, even under Your users.
    expect(metricOf(h, 'breakdown_agreement').metric).toMatchObject({ computedBy: 'grader', lastComputedAt: daysAgo(4) })
    expect(metricOf(h, 'shipped_clean_by_kind').metric).toMatchObject({ computedBy: 'nightly', lastComputedAt: daysAgo(1), stale: false })
  })

  it('T3: an old grade is Not checked unless it misses its bar; a nightly job that stopped is Needs you', () => {
    const h = buildPromiseHealth({ ...FULL, judgeGrades: [{ created_at: daysAgo(8), classification_agreed: true }] }, NOW)
    const { metric, promise } = metricOf(h, 'diagnosis_agreement')
    expect(metric).toMatchObject({ value: 1, stale: true, state: 'not_checked', lastComputedAt: daysAgo(8) })
    expect(promise.state).not.toBe('needs_you')
    const miss = metricOf(buildPromiseHealth({ ...FULL, judgeGrades: [{ created_at: daysAgo(8), classification_agreed: false }] }, NOW), 'diagnosis_agreement')
    expect(miss.metric).toMatchObject({ value: 0, stale: true, state: 'needs_you' })
    expect(miss.promise.state).toBe('needs_you')
    const nightly = buildPromiseHealth({ ...FULL, strata: { kinds: 3, fittedAt: daysAgo(NIGHTLY_STALE_DAYS + 0.5) } }, NOW)
    expect(metricOf(nightly, 'shipped_clean_by_kind').metric).toMatchObject({ stale: true, state: 'needs_you' })
  })

  it('isStale is now minus the last computation over half the window; nothing to say without either', () => {
    const now = NOW.getTime()
    expect(isStale(daysAgo(7.1), 14, now)).toBe(true)
    expect(isStale(daysAgo(6.9), 14, now)).toBe(false)
    expect(isStale(null, 14, now)).toBe(false)
    expect(isStale(daysAgo(30), null, now)).toBe(false)
  })

  it('T6: every metric that is not checked says why', () => {
    for (const input of [EMPTY, FULL, { ...EMPTY, reports: null, judgeGrades: null, breakdownGrades: null, repair: null, userCloses: null, heldShips: null }]) {
      for (const audience of ['users', 'everyone'] as const) {
        for (const p of buildPromiseHealth(input, NOW, audience).promises) {
          for (const m of p.metrics) {
            if (m.state === 'not_checked') expect(m.notMeasuredReason, `${m.id} (${audience})`).toBeTruthy()
            else expect(m.notMeasuredReason).toBeUndefined()
          }
        }
      }
    }
  })

  it('M5: the reasons are the true ones', () => {
    const h = buildPromiseHealth(FULL, NOW)
    expect(metricOf(h, 'mushi_own_displays').metric.notMeasuredReason).toBe('no_signed_in_check')
    expect(metricOf(h, 'journey_completion').metric.notMeasuredReason).toBe('planned')
    expect(metricOf(buildPromiseHealth({ ...FULL, ownDisplays: null }, NOW), 'mushi_own_displays').metric.notMeasuredReason).toBe('read_failed')
    expect(metricOf(buildPromiseHealth(EMPTY, NOW, 'everyone'), 'intent_share').metric.notMeasuredReason).toBe('empty_window')
    expect(metricOf(buildPromiseHealth(FULL, NOW), 'intent_share').metric.notMeasuredReason).toBe('no_user_reports')
  })
})
