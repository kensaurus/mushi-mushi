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
} from './promiseTiles'

const NOW = Date.parse('2026-12-14T12:00:00Z')
const daysAgo = (d: number) => new Date(NOW - d * 86_400_000).toISOString()

const metric = (over: Partial<PromiseHealthMetric>): PromiseHealthMetric => ({
  id: 'intent_share',
  computed: true,
  planned: false,
  unit: 'share',
  value: 0.9,
  of: 40,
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

  it('Needs you: a stale number, however good its value (T3), and it says since when', () => {
    // 14-day window, newest grade 8 days old: past half the window.
    const t = promiseTile(row('N7', [metric({ id: 'diagnosis_agreement', value: 0.9, windowDays: 14, lastAt: daysAgo(8), producedLately: false, state: 'not_checked' })]), NOW)
    expect(t.state).toBe('needs_you')
    expect(t.numbers[0]!.stale).toBe(true)
    expect(t.reason).toMatch(/^no new data since /)
  })

  it('Measured, no target: a number with a value and no target yet', () => {
    const t = promiseTile(row('N2', [metric({ id: 'rage_clicks_per_1000_sessions', unit: 'rate', value: 0, of: 136, state: 'ok', detail: { rage_clicks: 0, all_sessions: 216 } })]), NOW)
    expect(t.state).toBe('no_target')
    expect(tileStateWords(t)).toBe('Measured, no target')
    expect(t.numbers[0]!.value).toBe('0 per 1,000 visits')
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
    expect(tileState(['planned', 'planned'])).toBe('planned')
    expect(tileState(['planned', 'meets'])).toBe('meets')
  })

  it('Predicted is a state of its own and is never made from a measurement', () => {
    expect(tileState(['predicted'])).toBe('predicted')
    expect(tileStateWords({ state: 'predicted', reason: null })).toBe('Predicted')
    const all = promiseTiles(
      [row('N4', [metric({ id: 'told_fixed_before_live', unit: 'count', value: 0, of: 12, windowDays: 30, state: 'ok' })])],
      NOW,
    )
    expect(all[0]!.state).not.toBe('predicted')
  })

  it('a miss outranks everything; a met target outranks a number with no target', () => {
    expect(tileState(['meets', 'needs_you', 'no_target'])).toBe('needs_you')
    expect(tileState(['no_target', 'meets'])).toBe('meets')
    expect(tileState(['not_measured', 'no_target'])).toBe('no_target')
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
    expect(numberScopeWords(t.numbers[0]!)).toMatch(/^this app · n 20 · 30 days · newest data /)
  })

  it('a number counted from reports says whose and how many reports (T1)', () => {
    const t = promiseTile(row('N1', [metric({ audience: 'users', reports: 36 })]), NOW)
    expect(numberScopeWords(t.numbers[0]!)).toMatch(/^your users · n 36 · 7 days · newest data /)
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
    expect(t.reason).toBe('High-risk fixes merged with nobody reading the diff: misses its target (none)')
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
      expect(tileState([...states, 'predicted'])).toBe(tileState(states))
      expect(tileState(['predicted', 'predicted', ...states])).toBe(tileState(states))
    }
  })

  it('N4 keeps its measured state; the predictions sit apart, in Code size words and order', () => {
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
    expect(predictedWords(withPredicted.predicted)).toMatch(/^Predicted, estimated from code, not measured · counted 12 Dec/)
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
