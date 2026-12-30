/**
 * The promise tiles' six states (owner's North Star UI spec, 2026-12-14, §3.1): Meets target,
 * Needs you (a miss or stale), Measured with no target, Not measured with a reason (T6), Planned
 * (never counted toward a state: T8), Predicted (never derived from a measurement). Stale: the
 * newest data is older than half the window (T3). At most two numbers per tile, each with whose,
 * n, window and how new (G3, T1).
 */
import { describe, expect, it } from 'vitest'
import type { PredictedMetric, PromiseHealthMetric, PromiseHealthRow } from './promiseHealth'
import {
  isStale,
  leadNumber,
  numberScopeBrief,
  numberScopeWords,
  predictedWords,
  promiseTile,
  promiseTiles,
  STALE_FRACTION,
  TILE_NUMBERS_MAX,
  TILE_TONE,
  tileState,
  tileStateWords,
  type TileState,
  restsOnWords,
} from './promiseTiles'

const NOW = Date.parse('2026-12-14T12:00:00Z')
const daysAgo = (d: number) => new Date(NOW - d * 86_400_000).toISOString()

const metric = (over: Partial<PromiseHealthMetric>): PromiseHealthMetric => ({
  id: 'intent_share',
  computed: true,
  planned: false,
  unit: 'share',
  // 190 of 200: its 95% interval (91–97%) is above 80%, so it meets (review 2026-12-16).
  value: 0.95,
  of: 200,
  windowDays: 7,
  lastAt: daysAgo(1),
  producedLately: true,
  state: 'ok',
  ...over,
})
const planned = (id: string): PromiseHealthMetric =>
  metric({ id, computed: false, planned: true, value: null, of: null, windowDays: null, lastAt: null, producedLately: false, state: 'not_checked' })
const row = (promise: PromiseHealthRow['promise'], metrics: PromiseHealthMetric[]): PromiseHealthRow => ({
  promise,
  state: 'ok',
  measured: 0,
  total: metrics.length,
  metrics,
})

/** Numbers for tileState: a met one has a target; pass objects for anything else (r4 P0-2). */
const st = (...xs: Array<TileState | { state: TileState; targeted: boolean }>) => xs.map((x) => (typeof x === 'string' ? { state: x, targeted: x === 'meets' } : x))

describe('promise tile states', () => {
  it('Meets target: every measured number with a target meets it', () => {
    const t = promiseTile(row('N1', [metric({}), planned('journey_completion')]), NOW)
    expect(t.state).toBe('meets')
    expect(tileStateWords(t)).toBe('Meets target')
  })

  it('Needs you: a number misses its target', () => {
    const t = promiseTile(row('N3', [metric({ id: 'closed_untold', unit: 'count', value: 3, of: 4, windowDays: 30, state: 'needs_you' })]), NOW)
    expect(t.state).toBe('needs_you')
    expect(t.numbers[0]!.value).toBe('3 of 4')
  })

  // 2026-12-30: "0 of 11 told too early" and "100% agreed" read Needs you in an app that was only quiet.
  it("Can't tell yet: a number that met its target on data that is old by now (T3), and it says since when", () => {
    // 14-day window, newest grade 8 days old: past half the window. An older server still sends needs_you.
    for (const state of ['not_checked', 'needs_you'] as const) {
      const t = promiseTile(row('N7', [metric({ id: 'diagnosis_agreement', value: 1, of: 40, windowDays: 14, lastAt: daysAgo(8), producedLately: false, stale: true, state })]), NOW)
      expect(t.state).toBe('cant_tell')
      expect(t.numbers[0]!.stale).toBe(true)
      expect(tileStateWords(t)).toMatch(/^Can't tell yet: no new data since /)
    }
    const told = promiseTile(row('N4', [metric({ id: 'told_fixed_before_live', unit: 'count', value: 0, of: 11, windowDays: 30, lastAt: daysAgo(24), producedLately: false, state: 'not_checked' })]), NOW)
    expect(told.state).toBe('cant_tell')
    const noTarget = promiseTile(row('N2', [metric({ id: 'rage_clicks_per_1000_sessions', unit: 'rate', value: 0, of: 20, lastAt: daysAgo(5), state: 'ok' })]), NOW)
    expect(noTarget.state).toBe('no_target')
    expect(noTarget.numbers[0]!.reason).toMatch(/^no new data since /)
  })

  it('Needs you: an old number that missed its target, or whose nightly job stopped', () => {
    const old = { lastAt: daysAgo(20), producedLately: false, state: 'needs_you' } as const
    expect(promiseTile(row('N3', [metric({ id: 'closed_untold', unit: 'count', value: 3, of: 4, windowDays: 30, ...old })]), NOW).state).toBe('needs_you')
    expect(promiseTile(row('N7', [metric({ id: 'diagnosis_agreement', value: 0.5, of: 40, windowDays: 14, ...old })]), NOW).state).toBe('needs_you')
    expect(promiseTile(row('N6', [metric({ id: 'shipped_clean_by_kind', unit: 'kinds', value: 4, of: null, windowDays: null, stale: true, computedBy: 'nightly', ...old })]), NOW).state).toBe('needs_you')
  })

  it('Measured, no target: a number with a value and no target yet', () => {
    const t = promiseTile(row('N2', [metric({ id: 'rage_clicks_per_1000_sessions', unit: 'rate', value: 0, of: 136, state: 'ok', detail: { rage_clicks: 0, all_sessions: 216 } })]), NOW)
    expect(t.state).toBe('no_target')
    expect(tileStateWords(t)).toBe('Measured, no target')
    expect(t.numbers[0]!.value).toBe('0 per 1,000 visits')
  })

  it('N2 leads with ordinary visits, never with the people who reported', () => {
    const t = promiseTile(row('N2', [
      metric({ id: 'visit_lcp_p75', unit: 'ms', value: 2440, of: 151, detail: { all_sessions: 206 } }),
      metric({ id: 'visit_inp_p75', unit: 'ms', value: 96, of: 120, detail: { all_sessions: 206 } }),
      metric({ id: 'lcp_p75', unit: 'ms', value: 4800, of: 8 }),
    ]), NOW)
    expect(t.numbers.map((n) => [n.short, n.value])).toEqual([['Page load', '2.4 s'], ['Answer to a tap', '96 ms']])
  })

  // Console review 2026-12-18: the label said "Good is 2.5 s" and a 4.0 s row read "Measured, no target".
  it('N2 page load is held to its good line: over it needs you, under it meets, too few visits says so', () => {
    const tile = (over: Partial<PromiseHealthMetric>) => promiseTile(row('N2', [metric({ id: 'visit_lcp_p75', unit: 'ms', of: 54, windowFrom: 'visited', ...over })]), NOW)
    expect(tileStateWords(tile({ value: 4000, state: 'needs_you' }))).not.toBe('Measured, no target')
    expect(tile({ value: 4000, state: 'needs_you' }).state).toBe('needs_you')
    expect(tile({ value: 1900, state: 'ok' }).state).toBe('meets')
    const few = tile({ value: 6000, of: 6, state: 'not_checked', notMeasuredReason: 'too_few' })
    expect(few.state).toBe('cant_tell')
    expect(tileStateWords(few)).toContain('too few visits measured yet')
  })

  it('N2 has a ruler: its good line in the middle, twice that at the end', () => {
    const meter = (id: string, unit: 'ms' | 'score', value: number | null) => promiseTile(row('N2', [metric({ id, unit, value, of: 54, windowFrom: 'visited' })]), NOW).numbers[0]!.meter
    expect(meter('visit_lcp_p75', 'ms', 4000)).toEqual({ value: 0.8, target: 0.5 })
    expect(meter('visit_inp_p75', 'ms', 200)).toEqual({ value: 0.5, target: 0.5 })
    expect(meter('visit_cls_p75', 'score', 0.05)).toEqual({ value: 0.25, target: 0.5 })
    expect(meter('visit_lcp_p75', 'ms', 9000)).toEqual({ value: 1, target: 0.5 })
    expect(meter('visit_lcp_p75', 'ms', null)).toBeNull()
  })

  it('N2 in an app whose SDK sends no page vitals says what it needs', () => {
    const t = promiseTile(row('N2', [metric({ id: 'visit_lcp_p75', unit: 'ms', value: null, of: 0, lastAt: null, producedLately: false, state: 'not_checked', notMeasuredReason: 'empty_window' })]), NOW)
    expect(tileStateWords(t)).toBe('Not measured: only websites on @mushi-mushi/web 1.48 or later send it')
  })

  // Live walk 2026-12-17: an app on the newest SDK was told to update it, because nobody had tapped.
  it('N2 blames the SDK only when no visit was measured', () => {
    const missing = (id: string, detail: Record<string, number>) => promiseTile(row('N2', [metric({ id, unit: 'ms', value: null, of: 0, lastAt: null, producedLately: false, state: 'not_checked', notMeasuredReason: 'empty_window', windowFrom: 'visited', detail })]), NOW).numbers[0]!.reason
    expect(missing('visit_inp_p75', { all_sessions: 339, measured: 18 })).toBe('nobody tapped in the visits measured')
    expect(missing('visit_lcp_p75', { all_sessions: 339, measured: 18 })).toBe('the browsers of these visits do not measure it')
    expect(missing('visit_inp_p75', { all_sessions: 339, measured: 0 })).toBe('only websites on @mushi-mushi/web 1.48 or later send it')
    expect(missing('visit_inp_p75', { all_sessions: 0, measured: 0 })).toBe('no visits in 7 days')
  })

  it('N2 says how many of all visits it rests on', () => {
    const n = promiseTile(row('N2', [metric({ id: 'visit_lcp_p75', unit: 'ms', value: 1900, of: 18, windowFrom: 'visited', population: 'all_activity', detail: { all_sessions: 339, measured: 18 } })]), NOW).numbers[0]!
    expect(restsOnWords(n)).toBe('from 18 of 339 visits')
    expect(numberScopeBrief(n)).toBe('from 18 of 339 visits, 7 days')
  })

  it('Confirmed after shipping says which of the rest came back, were looked at, or had no chance', () => {
    const shipped = (detail: Record<string, number>) => promiseTile(row('N4', [metric({ id: 'confirmed_after_ship', value: 0.068, of: 74, windowDays: 30, detail })]), NOW).numbers[0]!
    expect(shipped({ confirmed: 5, shipped: 74, came_back: 6, not_seen: 37, no_chance: 26, asked: 10 })).toMatchObject({ value: '5 of 74', rest: '6 came back · 37 checked, not seen again · 26 too new to check' })
    expect(shipped({ confirmed: 5, shipped: 74, came_back: 0, not_seen: 0, no_chance: 69, asked: 0 }).rest).toBe('69 too new to check')
    expect(shipped({ confirmed: 74, shipped: 74, came_back: 0, not_seen: 0, no_chance: 0, asked: 0 }).rest).toBeNull()
    // An older server sends no split: nothing is guessed.
    expect(shipped({ confirmed: 5, shipped: 74 }).rest).toBeNull()
  })

  it('Not measured always says why (T6)', () => {
    const t = promiseTile(row('N1', [metric({ value: null, of: 0, audience: 'users', reports: 0, lastAt: null, producedLately: false, state: 'not_checked' }), planned('journey_completion')]), NOW)
    expect(t.state).toBe('not_measured')
    expect(t.reason).toBe('no reports from your users in 7 days')
    expect(tileStateWords(t)).toBe('Not measured: no reports from your users in 7 days')
    // Every not-measured number has a reason, a failed read included.
    const failed = promiseTile(row('N3', [metric({ id: 'closed_untold', unit: 'count', value: null, of: null, lastAt: null, producedLately: false, state: 'not_checked' })]), NOW)
    expect(failed.reason).toBe('Mushi Mushi could not read it')
  })

  it('Planned only when every number is planned, and a planned number never decides a state (T8)', () => {
    expect(promiseTile(row('N5', [planned('task_time')]), NOW).state).toBe('planned')
    // A planned number beside a met one: Meets target, not Planned and not Not measured.
    expect(promiseTile(row('N1', [planned('journey_completion'), metric({})]), NOW).state).toBe('meets')
    expect(tileState(st('planned', 'planned'))).toBe('planned')
    expect(tileState(st('planned', 'meets'))).toBe('meets')
  })

  it('Predicted is a state of its own and is never made from a measurement', () => {
    expect(tileState(st('predicted'))).toBe('predicted')
    expect(tileStateWords({ state: 'predicted', reason: null })).toBe('Predicted')
    const all = promiseTiles(
      [row('N4', [metric({ id: 'told_fixed_before_live', unit: 'count', value: 0, of: 12, windowDays: 30, state: 'ok' })])],
      NOW,
    )
    expect(all[0]!.state).not.toBe('predicted')
  })

  it('a miss outranks everything; a met target outranks a number with no target', () => {
    expect(tileState(st('meets', 'needs_you', 'no_target'))).toBe('needs_you')
    expect(tileState(st('no_target', 'meets'))).toBe('meets')
    expect(tileState(st('not_measured', 'no_target'))).toBe('no_target')
  })

  // Review r4 P0-2: N4 read Meets target with one of three numbers measured.
  it('Meets target only when every number with a target was measured; otherwise Partly checked', () => {
    expect(tileState(st('meets', { state: 'not_measured', targeted: true }))).toBe('partly_checked')
    expect(tileState(st('meets', { state: 'not_measured', targeted: false }))).toBe('meets')
    // 2026-12-30: this read "Measured, no target" over a goal whose target nobody could check yet.
    expect(tileState(st({ state: 'not_measured', targeted: true }, 'no_target'))).toBe('not_measured')
    expect(tileState(st({ state: 'not_measured', targeted: true }, { state: 'cant_tell', targeted: true }, 'no_target'))).toBe('cant_tell')
    const n4 = promiseTile(
      row('N4', [
        metric({ id: 'told_fixed_before_live', unit: 'count', value: 0, of: 38, windowDays: 30, state: 'ok' }),
        metric({ id: 'mushi_own_displays', unit: 'count', value: null, of: null, lastAt: null, producedLately: false, state: 'not_checked', detail: { signed_in_checks: 0 } }),
      ]),
      NOW,
    )
    expect(n4.state).toBe('partly_checked')
    expect(tileStateWords(n4)).toBe('Partly checked: 1 of 2 meets · 1 not measured')
  })

  // 2026-12-30: "Does everyone who reports a bug get an answer?" has the target "0 reports" and nothing was
  // closed in 30 days, but 89 repairs were counted (a number with no target) and named the whole goal.
  it('a goal with a target is never "Measured, no target": nothing counted for its target reads Not measured, with why', () => {
    const n3 = promiseTile(
      row('N3', [
        metric({ id: 'repair_paths', unit: 'count', value: 89, of: null, windowDays: 30, state: 'ok' }),
        metric({ id: 'reporter_told', value: null, of: 0, windowDays: 30, lastAt: null, producedLately: false, state: 'not_checked', notMeasuredReason: 'empty_window' }),
        metric({ id: 'closed_untold', unit: 'count', value: null, of: 0, windowDays: 30, lastAt: null, producedLately: false, state: 'not_checked', notMeasuredReason: 'empty_window' }),
      ]),
      NOW,
    )
    expect(tileStateWords(n3)).toBe('Not measured: nothing to count in 30 days')
    expect(leadNumber(n3)).toMatchObject({ id: 'closed_untold', value: null, target: '0 reports' })
    // The speed goal: rage taps counted, no page load measured. The reason is the targeted number's own.
    const n2 = promiseTile(
      row('N2', [
        metric({ id: 'rage_clicks_per_1000_sessions', unit: 'rate', value: 4, of: 120, state: 'ok' }),
        metric({ id: 'visit_lcp_p75', unit: 'ms', value: null, of: 0, lastAt: null, producedLately: false, state: 'not_checked', notMeasuredReason: 'visits_off' }),
      ]),
      NOW,
    )
    expect(n2.state).toBe('not_measured')
    expect(n2.reason).toBe(n2.numbers.find((n) => n.id === 'visit_lcp_p75')!.reason)
    // A counted 0 is a value: it meets a target of 0.
    expect(promiseTile(row('N3', [metric({ id: 'closed_untold', unit: 'count', value: 0, of: 4, windowDays: 30, state: 'ok' })]), NOW).state).toBe('meets')
  })

  it("Can't tell yet: a value on too few rows, never \"Not measured\" (r4 P1-8)", () => {
    const t = promiseTile(row('N6', [metric({ id: 'ai_vs_hand_regression', unit: 'rate', value: 0.06, of: 17, windowDays: 30, state: 'not_checked', notMeasuredReason: 'too_few', detail: { hand_rate: null } })]), NOW)
    expect(t.state).toBe('cant_tell')
    expect(tileStateWords(t)).toBe("Can't tell yet: too few watched fixes to compare yet")
  })

  // Review 2026-12-16: 12 of 15 read green and 11 of 14 amber. Both are within noise of 80%.
  it("a share is judged by its 95% interval: 12 of 15 and 11 of 14 against 80% both read Can't tell yet", () => {
    for (const [value, of] of [[12 / 15, 15], [11 / 14, 14]] as const) {
      const t = promiseTile(row('N7', [metric({ id: 'diagnosis_agreement', value, of, windowDays: 14, state: value >= 0.8 ? 'ok' : 'needs_you' })]), NOW)
      expect(t.state).toBe('cant_tell')
      expect(t.numbers[0]!.state).toBe('cant_tell')
      expect(tileStateWords(t)).toMatch(/^Can't tell yet: could be \d+% to \d+% \(target at least 80%\)$/)
    }
    // The whole interval below the target: Needs you, whatever the server said.
    expect(promiseTile(row('N7', [metric({ id: 'diagnosis_agreement', value: 0.5, of: 40, windowDays: 14, state: 'ok' })]), NOW).state).toBe('needs_you')
    // The whole interval at or above it: Meets.
    expect(promiseTile(row('N7', [metric({ id: 'diagnosis_agreement', value: 0.95, of: 200, windowDays: 14, state: 'needs_you' })]), NOW).state).toBe('meets')
    // A count held to "none" is a fact, not a sample: 3 of 4 closed untold still needs you.
    expect(promiseTile(row('N3', [metric({ id: 'closed_untold', unit: 'count', value: 3, of: 4, windowDays: 30, state: 'needs_you' })]), NOW).state).toBe('needs_you')
  })

  it("the owner's target: unset reads Needs you; set, it is held to it (r4 P1-6)", () => {
    const unset = promiseTile(row('N6', [metric({ id: 'decisions_by_person', unit: 'share', value: 0, of: 20, windowDays: 30, state: 'needs_you', ownerTarget: null, notMeasuredReason: 'no_owner_target' })]), NOW)
    expect(unset.state).toBe('needs_you')
    expect(unset.numbers[0]!.reason).toBe('no target set by the owner')
    expect(unset.numbers[0]!.target).toBe('set by the owner: not set yet')
    const set = promiseTile(row('N6', [metric({ id: 'decisions_by_person', unit: 'share', value: 0.95, of: 200, windowDays: 30, state: 'ok', ownerTarget: 0.8 })]), NOW)
    expect(set.state).toBe('meets')
    expect(set.numbers[0]!.target).toBe('at least 80%, set by the owner')
  })

  it('the unclear-diagnosis number has no target (r4 P1-9)', () => {
    const t = promiseTile(row('N6', [metric({ id: 'ambiguous_veto', unit: 'rate', value: 0.45, of: 25, windowDays: 60, state: 'ok', detail: { confident_rate: 0.47 } })]), NOW)
    expect(t.state).toBe('no_target')
  })

  it('a value the server held back only for its 7-day freshness meets a plain target when it is not stale by half the window', () => {
    // 30-day window, newest data 10 days old: not stale (10 < 15), and 0 meets "none".
    const t = promiseTile(row('N4', [metric({ id: 'told_fixed_before_live', unit: 'count', value: 0, of: 12, windowDays: 30, lastAt: daysAgo(10), producedLately: false, state: 'not_checked' })]), NOW)
    expect(t.state).toBe('meets')
    // Unread fixes of unknown risk: a 0 that is no measurement.
    const unknown = promiseTile(
      row('N6', [metric({ id: 'high_risk_unread', unit: 'count', value: 0, of: 5, windowDays: 30, lastAt: daysAgo(10), producedLately: false, state: 'not_checked', detail: { unclassified: 2 } })]),
      NOW,
    )
    expect(unknown.state).toBe('not_measured')
    expect(unknown.reason).toBe('risk unknown for some unread fixes')
  })
})

describe('staleness (T3)', () => {
  it('is past half the window, and a nightly number uses the 7-day window', () => {
    expect(STALE_FRACTION).toBe(0.5)
    expect(isStale({ value: 1, lastAt: daysAgo(3.4), windowDays: 7 }, NOW)).toBe(false)
    expect(isStale({ value: 1, lastAt: daysAgo(3.6), windowDays: 7 }, NOW)).toBe(true)
    expect(isStale({ value: 1, lastAt: daysAgo(14.9), windowDays: 30 }, NOW)).toBe(false)
    expect(isStale({ value: 1, lastAt: daysAgo(15.1), windowDays: 30 }, NOW)).toBe(true)
    expect(isStale({ value: 4, lastAt: daysAgo(3.6), windowDays: null }, NOW)).toBe(true)
    // No value: not measured, never stale.
    expect(isStale({ value: null, lastAt: daysAgo(40), windowDays: 7 }, NOW)).toBe(false)
  })
})

describe('tile numbers', () => {
  it('at most two numbers, the tile list first, each saying whose, n, window and how new (G3)', () => {
    const t = promiseTile(
      row('N6', [
        metric({ id: 'high_risk_unread', unit: 'count', value: 25, of: 25, windowDays: 30, state: 'needs_you' }),
        metric({ id: 'held_shipped_without_person', unit: 'count', value: 61, of: 75, windowDays: 30, state: 'needs_you' }),
        metric({ id: 'decisions_by_person', unit: 'share', value: 0, of: 20, windowDays: 30, state: 'ok' }),
        metric({ id: 'shipped_clean_by_kind', unit: 'kinds', value: 4, of: null, windowDays: null, allApps: true, state: 'ok' }),
      ]),
      NOW,
    )
    expect(t.numbers.length).toBeLessThanOrEqual(TILE_NUMBERS_MAX)
    expect(t.numbers.map((n) => n.id)).toEqual(['decisions_by_person', 'held_shipped_without_person'])
    expect(t.state).toBe('needs_you')
    // r4 P0-3: a number not counted from reports says so, with what its window counts back from.
    expect(numberScopeWords(t.numbers[0]!)).toMatch(/^All activity in this app · based on 20 · last 30 days · newest data /)
    const decided = promiseTile(row('N6', [metric({ id: 'decisions_by_person', unit: 'share', value: 0, of: 20, windowDays: 30, state: 'ok', population: 'all_activity', windowFrom: 'decided' })]), NOW)
    expect(numberScopeWords(decided.numbers[0]!)).toMatch(/^All activity in this app · based on 20 · decided in the last 30 days · /)
  })

  it('a number counted from reports says whose and how many reports (T1)', () => {
    const t = promiseTile(row('N1', [metric({ audience: 'users', reports: 36 })]), NOW)
    expect(numberScopeWords(t.numbers[0]!)).toMatch(/^Your users · 36 reports · last 7 days · newest data /)
  })

  it('a miss in a number the tile does not show is named in words', () => {
    const t = promiseTile(
      row('N6', [
        metric({ id: 'high_risk_unread', unit: 'count', value: 25, of: 25, windowDays: 30, state: 'needs_you' }),
        metric({ id: 'decisions_by_person', unit: 'share', value: 0.5, of: 20, windowDays: 30, state: 'ok' }),
      ]),
      NOW,
    )
    expect(t.state).toBe('needs_you')
    expect(t.reason).toBe('High-risk fixes merged with nobody reading the diff: misses its target (0 fixes)')
  })
})

// North Star spec 2026-12-14, §1.5, §3.1: numbers estimated from code (Health › Code size) show as
// Predicted for N4, apart from the measured numbers, and never count toward a tile's state.
describe('predicted numbers', () => {
  const predicted: PredictedMetric[] = [
    { promise: 'N4', key: 'skippedTests', value: 109, lastComputedAt: '2026-12-12T08:23:48.807Z', state: 'predicted', source: 'predicted' },
    { promise: 'N4', key: 'emptyCatch', value: 387, lastComputedAt: '2026-12-12T08:23:48.807Z', state: 'predicted', source: 'predicted' },
  ]

  it('a predicted number never changes the state, whatever the measured or planned ones say', () => {
    for (const states of [['planned'], ['meets'], ['needs_you'], ['no_target'], ['not_measured'], ['planned', 'meets'], ['not_measured', 'meets']] as TileState[][]) {
      expect(tileState(st(...states, 'predicted'))).toBe(tileState(st(...states)))
      expect(tileState(st('predicted', 'predicted', ...states))).toBe(tileState(st(...states)))
    }
  })

  it('N4 keeps its measured state; the predictions sit apart, in App weight words and order', () => {
    const r = row('N4', [metric({ id: 'told_fixed_before_live', unit: 'count', value: 0, of: 38, windowDays: 30, state: 'ok' })])
    const without = promiseTile(r, NOW)
    const withPredicted = promiseTile(r, NOW, predicted)
    expect(withPredicted.state).toBe(without.state)
    expect(withPredicted.state).toBe('meets')
    expect(withPredicted.numbers).toEqual(without.numbers)
    expect(withPredicted.predicted.map((p) => [p.label, p.value])).toEqual([
      ['Errors caught and dropped', 387],
      ['Tests skipped', 109],
    ])
    expect(predictedWords(withPredicted.predicted)).toMatch(/^Predicted from CI's code count, not measured · counted 12 Dec/)
  })

  it('only the promise they are for, and nothing when CI never counted the app or the read failed', () => {
    expect(promiseTile(row('N1', [metric({})]), NOW, predicted).predicted).toEqual([])
    expect(promiseTile(row('N4', [metric({})]), NOW, []).predicted).toEqual([])
    expect(promiseTile(row('N4', [metric({})]), NOW, null).predicted).toEqual([])
  })

  it('Predicted is purple (the accent hue), not the pink of rose', () => {
    expect(TILE_TONE.predicted.rule).toBe('border-accent')
    expect(TILE_TONE.predicted.ink).toBe('text-accent-foreground')
  })
})

// Owner's console audit, 2026-12-16: N6 leads with the supervision debt, held against the owner's
// weekly reading time. Unset, it needs them; within it, it meets; over it, it needs them.
describe('supervision debt (N6 first number)', () => {
  const attention = (budgetMinutes: number | null, minutes: number | null) => ({
    gateOn: true,
    budgetMinutes,
    debt: minutes == null ? null : { minutes, heldShippedMinutes: minutes, openHeldMinutes: 0, openHeld: 0, apps: 2 },
    waiting: 0,
    record: null,
    canSet: true,
  })
  const n6 = row('N6', [metric({ id: 'decisions_by_person', unit: 'share', value: 0.95, of: 200, windowDays: 30, ownerTarget: 0.8 }), metric({ id: 'held_shipped_without_person', unit: 'count', value: 0, of: 74, windowDays: 30, state: 'ok' })])

  it('unset: Needs you, "set your weekly reading time", and the tile leads with it', () => {
    const t = promiseTile(n6, NOW, null, attention(null, 510))
    expect(t.numbers.map((n) => n.id)).toEqual(['supervision_debt', 'decisions_by_person'])
    // Said apart from Home's this-app reading time (live walk 2026-12-16: "8½ hours" beside "29½ hours").
    expect(t.numbers[0]).toMatchObject({ value: 'at least 8½ hours across your 2 apps', state: 'needs_you', reason: 'set your weekly reading time', target: 'your weekly reading time: not set yet' })
    // Read now, over two windows: never a "newest data" date or one window it does not have.
    expect(numberScopeBrief(t.numbers[0]!)).toBe('read now')
    expect(numberScopeWords(t.numbers[0]!)).toMatch(/30 days.*60 days.*read when this page loaded$/)
    expect(t.numbers[0]!.fact).toEqual({ id: 'supervision.debt_minutes', value: { value: 510 } })
    expect(t.state).toBe('needs_you')
  })

  it('a pile is never set against the weekly time: it needs you until nothing is left, and says what got old (ADR 0142)', () => {
    for (const budget of [120, 600]) {
      const n = promiseTile(n6, NOW, null, attention(budget, 510)).numbers[0]!
      expect(n).toMatchObject({ state: 'needs_you', target: 'nothing left to read', reason: null })
    }
    expect(promiseTile(n6, NOW, null, attention(120, 0)).numbers[0]).toMatchObject({ state: 'meets' })
    const old = attention(120, 510)
    const aged = { ...old, debt: { ...old.debt!, agedOutCount: 5, agedOutMinutes: 180 } }
    expect(promiseTile(n6, NOW, null, aged).numbers[0]!.reason).toBe('5 unread for over 30 days, across your 2 apps')
    // The name on the row says the scope too; with one app there is nothing to tell apart.
    expect(promiseTile(n6, NOW, null, aged).numbers[0]!.short).toBe('Waiting for you to read, across your 2 apps')
    const one = promiseTile(n6, NOW, null, { ...aged, debt: { ...aged.debt, apps: 1 } }).numbers[0]!
    expect([one.short, one.reason]).toEqual(['Waiting for you to read', '5 unread for over 30 days'])
  })

  it('a debt that could not be read is Not measured, never 0; other promises never show it', () => {
    // Its reason is never another number's: "could be 35% to 65%" stood beside a number of hours (2026-12-25).
    const unsure = row('N6', [metric({ id: 'decisions_by_person', value: 0.5, of: 40, ownerTarget: 0.8, state: 'needs_you' })])
    expect(promiseTile(unsure, NOW, null, attention(120, 510)).reason).toBeNull()
    expect(promiseTile(n6, NOW, null, attention(120, null)).numbers[0]).toMatchObject({ state: 'not_measured', value: null })
    expect(promiseTile(row('N3', [metric({ id: 'closed_untold', unit: 'count', value: 0, of: 4, windowDays: 30 })]), NOW, null, attention(120, 510)).numbers.map((n) => n.id)).toEqual(['closed_untold'])
    // No attention from an older server: N6 is as before.
    expect(promiseTile(n6, NOW).numbers.map((n) => n.id)).toEqual(['decisions_by_person', 'held_shipped_without_person'])
  })
})
