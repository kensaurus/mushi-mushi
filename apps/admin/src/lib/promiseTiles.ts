/**
 * FILE: apps/admin/src/lib/promiseTiles.ts
 * PURPOSE: The seven promise tiles on Home and the Promises table (owner's North Star UI spec,
 *          2026-12-14, §3.1, §3.2, G3, T1, T3, T6, T8). Pure: it reads the Promise health answer
 *          (GET /v1/admin/projects/:id/promise-health, typed in lib/promiseHealth.ts, read only here)
 *          and says, per promise, one of eight states and at most two numbers:
 *
 *            meets           Meets target          every number with a target is measured and meets it
 *            partly_checked  Partly checked        those measured meet; some with a target are not
 *                                                  measured yet ("1 of 3 checked · that one meets")
 *            needs_you       Needs you             a number misses its target, its nightly job
 *                                                  stopped, or the owner has not set its target yet
 *            no_target       Measured, no target   measured, but no number has a target
 *            cant_tell       Can't tell yet        a share whose 95% interval straddles its target, a
 *                                                  value on too few rows (lib/uncertainty.ts), or one
 *                                                  that met its target on data that is old by now
 *            not_measured    Not measured: reason  nothing measured, or not the number with the target; the
 *                                                  reason is required (T6)
 *            planned         Planned               nothing computes any of its numbers yet
 *            predicted       Predicted             estimated from code, never a measurement
 *
 *          Review r4 P0-2 (2026-12-15): "Meets target" used to need only the measured numbers to
 *          meet, so N4 read green with one of its three numbers measured while the Judge page said
 *          "Not checked". Home, Promises and Judge now all take the state from promiseTile(), and a
 *          promise is green only when every number with a target was measured (T13).
 *
 *          Predicted numbers (§1.5: Health › Code size's counts for N4) come beside the promises
 *          (`predicted` on the answer), are shown apart in purple, and never count toward a state.
 *
 *          A planned number never counts toward a state (T8). Stale: the newest data behind a
 *          number is older than half its window (STALE_FRACTION), "now - last_computed_at >
 *          window / 2" in the spec; the server sends the newest row behind each value as `lastAt`,
 *          so that is what is measured here and what the tile names ("newest data 7 Dec"), never
 *          the time the page loaded (M2).
 *
 *          Which numbers have a target is not in the answer yet: METRIC_TARGETS repeats the bars
 *          written in packages/server/supabase/functions/_shared/promise-health.ts (its header and
 *          each `metric(…, passes)` call). A server `target` field should replace it.
 */

import type { SignalTone } from '../components/signal/StatusGlyph'
import { FACTS, factWords, supervisionDebt, type FactId, type FactValue } from './facts'
import { agedOutWords, type AttentionSummary } from './attention'
import { isPlanned, isVisitVital, metricFact, metricLabel, metricPopulation, metricShortLabel, msWords, PROMISE_NAME, unconfirmedWords, VISITS_OFF, visitVitalMissing, type PredictedMetric, type PromiseHealthMetric, type PromiseHealthRow } from './promiseHealth'
import { countsReports, populationWords, windowWords, type Population, type WindowFrom } from './population'
import { consoleDate } from './format'
import { isMushiSelfProject } from './projectMushiEnv'
import { unknownKnownRows } from './unknownKnowns'
import { judgeShare, SHARE_VERDICT_WORDS, successesOf } from './uncertainty'
import { isStaleAt } from './freshness'
import { VISIT_VITAL_GOOD, vitalBarWords } from './vitalTargets'

type PromiseId = PromiseHealthRow['promise']

export type TileState = 'meets' | 'partly_checked' | 'needs_you' | 'no_target' | 'cant_tell' | 'not_measured' | 'planned' | 'predicted'

/** The state's words. Not measured also says why, after a colon (tileStateWords). */
export const TILE_STATE_TEXT: Record<TileState, string> = {
  meets: 'Meets target',
  partly_checked: 'Partly checked',
  needs_you: 'Needs you',
  no_target: 'Measured, no target',
  // Review 2026-12-16: the words the Judge header and the weekly bars use too (lib/uncertainty.ts).
  cant_tell: SHARE_VERDICT_WORDS.cant_tell,
  not_measured: 'Not measured',
  planned: 'Planned',
  predicted: 'Predicted',
}

/**
 * Each state's look: a top rule and the state's ink. Planned is dotted; Not measured grey and
 * solid, so a number nobody measured never looks like a measured zero (G4).
 */
export const TILE_TONE: Record<TileState, { rule: string; ink: string; mark: string }> = {
  meets: { rule: 'border-ok', ink: 'text-ok-foreground', mark: '✓' },
  // Weaker than Needs you's amber (r4 P0-2): the checked part meets, the rest is not checked yet.
  partly_checked: { rule: 'border-ok border-dashed', ink: 'text-fg', mark: '◐' },
  needs_you: { rule: 'border-warn', ink: 'text-warn-foreground', mark: '◷' },
  no_target: { rule: 'border-info', ink: 'text-info-foreground', mark: '●' },
  cant_tell: { rule: 'border-edge border-dashed', ink: 'text-fg-secondary', mark: '…' },
  not_measured: { rule: 'border-edge', ink: 'text-fg-secondary', mark: '○' },
  planned: { rule: 'border-edge border-dotted', ink: 'text-fg-secondary', mark: '┄' },
  // Purple (the accent hue, 280), as the spec's Predicted (§3.1): estimated from code, never measured.
  predicted: { rule: 'border-accent', ink: 'text-accent-foreground', mark: '◌' },
}

/** Its shape: a state of its own keeps a shape of its own ("Can't tell yet" and "Planned" were both ○). */
export const TILE_CHAR: Record<TileState, string> = {
  meets: '●',
  partly_checked: '◐',
  needs_you: '◆',
  no_target: '■',
  cant_tell: '◇',
  not_measured: '○',
  planned: '☐',
  predicted: '◌',
}

/** Its colour, on Home and on Promises alike. */
export const TILE_SIGN: Record<TileState, SignalTone> = {
  meets: 'ok',
  partly_checked: 'ok',
  needs_you: 'warn',
  no_target: 'info',
  cant_tell: 'off',
  not_measured: 'off',
  planned: 'off',
  predicted: 'off',
}

/** @internal Stale when the newest data is older than this share of the number's window (spec §3.1). */
export const STALE_FRACTION = 0.5
/** @internal At most this many numbers on a tile (spec §3.1). */
export const TILE_NUMBERS_MAX = 2
/** The window of a nightly number (no window of its own): the server's "produced lately" days. */
const NIGHTLY_WINDOW_DAYS = 7

const DAY_MS = 86_400_000

/** A number's target: its words, and the check when it is a plain bound (null: only the server can tell). */
interface MetricTarget {
  words: string
  passes: ((v: number) => boolean) | null
  /** "At least this share": the value is a sample, judged by its 95% interval (lib/uncertainty.ts). */
  atLeast?: number
  /** Held to exactly this. */
  bound?: 0
}

const AT_LEAST_80: MetricTarget = { words: 'at least 80%', passes: (v) => v >= 0.8, atLeast: 0.8 }
/** Held to zero, in the words of what is counted: "none" read as no target at all (review 2026-12-23). */
const zero = (what: string): MetricTarget => ({ words: `0 ${what}`, passes: (v) => v === 0, bound: 0 })

/**
 * The target each number is held to, from the bars in `_shared/promise-health.ts`. A number
 * missing here has no target yet ("Measured, no target").
 */
const METRIC_TARGETS: Readonly<Record<string, MetricTarget>> = {
  intent_share: AT_LEAST_80,
  breakdown_coverage: AT_LEAST_80,
  diagnosis_agreement: AT_LEAST_80,
  told_fixed_before_live: zero('reports'),
  closed_untold: zero('reports'),
  mushi_own_displays: zero('screens'),
  high_risk_unread: zero('fixes'),
  held_shipped_without_person: zero('fixes'),
  ai_vs_hand_regression: { words: 'no more often than fixes by hand', passes: null },
  // N2 (console review 2026-12-18): web.dev's "good" line at the 75th percentile, the same bars the
  // server judges by. Before, the label said "Good is 2.5 s" and a 4.0 s row read "Measured, no target".
  visit_lcp_p75: { words: `${vitalBarWords('visit_lcp_p75')} or less for 3 of 4 visits`, passes: (v) => v <= VISIT_VITAL_GOOD.visit_lcp_p75 },
  visit_inp_p75: { words: `${vitalBarWords('visit_inp_p75')} or less for 3 of 4 visits`, passes: (v) => v <= VISIT_VITAL_GOOD.visit_inp_p75 },
  visit_cls_p75: { words: `${vitalBarWords('visit_cls_p75')} or less for 3 of 4 visits`, passes: (v) => v <= VISIT_VITAL_GOOD.visit_cls_p75 },
  // r4 P1-9: "Fixes for unclear diagnoses that shipped" had "its evidence still holds", which nobody
  // could check; it has no target now, and how close it is to the clear rate is said as a finding.
}

/**
 * Its target: one fixed in code (METRIC_TARGETS), or the owner's own (r4 P1-6, `ownerTarget`, a share;
 * null when the owner has not set one). Null: no target.
 */
function targetOf(m: Pick<PromiseHealthMetric, 'id' | 'ownerTarget'>): MetricTarget | null {
  if (m.ownerTarget !== undefined) {
    const bar = m.ownerTarget
    return bar == null ? { words: 'set by the owner: not set yet', passes: null } : { words: `at least ${pct(bar)}, set by the owner`, passes: (v) => v >= bar, atLeast: bar }
  }
  return METRIC_TARGETS[m.id] ?? null
}

function hasTarget(m: Pick<PromiseHealthMetric, 'id' | 'ownerTarget'>): boolean {
  return targetOf(m) !== null
}

/**
 * The numbers a tile shows, most telling first (at most TILE_NUMBERS_MAX). N6 leads with the
 * share of decisions a verified person made: the held-fix count Home's sign-off line shows is a
 * different population, so the tile does not repeat a look-alike high-risk count beside it.
 */
const TILE_METRICS: Readonly<Record<PromiseId, readonly string[]>> = {
  N1: ['intent_share', 'journey_completion'],
  // Owner's recheck, 2026-12-16: ordinary visits, not only people who sent a report.
  N2: ['visit_lcp_p75', 'visit_inp_p75', 'visit_cls_p75', 'rage_clicks_per_1000_sessions'],
  N3: ['closed_untold', 'reporter_told'],
  // ADR 0139 (owner's console audit, 2026-12-16): "is it really fixed" sits beside "told too early".
  N4: ['told_fixed_before_live', 'confirmed_after_ship', 'mushi_own_displays', 'mismatch_reports'],
  N5: ['body_reports', 'habit_reports'],
  N6: ['decisions_by_person', 'held_shipped_without_person'],
  N7: ['diagnosis_agreement', 'breakdown_coverage'],
}

/** A number as the tile shows it: its value, and who, how many, over what and how new (G3). */
export interface TileNumber {
  id: string
  label: string
  /** The name shown on a tile, at most five words (metricShortLabel); `label` is its tooltip. */
  short: string
  /** The value in a few words ("79%", "3 of 4"), or null when there is none. */
  value: string | null
  /** The value without where it was counted, for a narrow column; absent when it says no more. */
  brief?: string
  /** What the value leaves out, in a few words (unconfirmedWords); absent for most numbers. */
  rest?: string | null
  /** Whose, in population.ts's words (populationWords). */
  population: string
  /** The same, as a value (r4 P0-3): the Promises table merges its two columns for all_activity. */
  populationKind: Population
  /** What the window counts back from (r4 P0-3). */
  windowFrom: WindowFrom | null
  /** What the number rests on (reports, decisions, visits); null when the answer does not say. */
  n: number | null
  /** Every visit in the window, for a number counted over the visits that measured it. */
  visits?: number | null
  windowDays: number | null
  /** The newest data behind the number (`lastAt`); null when there was none. */
  newestAt: string | null
  stale: boolean
  /** Its own state: the tile's state is made from these. */
  state: TileState
  reason: string | null
  target: string | null
  /**
   * Where the value and its target sit between 0 and 1, for a bar. A share is itself; a visit time has its
   * "good" line in the middle and ends at twice that. Null when neither: a bar never invents a scale.
   */
  meter: { value: number; target: number | null } | null
  /** It has a target (fixed in code or the owner's): only these decide Meets target (r4 P0-2). */
  targeted: boolean
  /** The registered fact it is (lib/facts.ts): every page words and tags it the same. */
  fact: { id: FactId; value: FactValue } | null
  /**
   * Its scope in words, when the usual "whose · window · newest data" would not be true (the supervision
   * debt: read now, over two windows). Absent for every other number.
   */
  scope?: { short: string; words: string }
}

export interface PromiseTile {
  promise: PromiseId
  name: string
  state: TileState
  /** Required when the state is not_measured (T6); otherwise the line under the numbers, if any. */
  reason: string | null
  numbers: TileNumber[]
  /** Estimated from code (spec §1.5), shown apart; never in `state`. Empty when there are none. */
  predicted: PredictedNumber[]
  /**
   * r4 P0-2: the code predicts trouble for a promise that reads green or partly checked (a predicted
   * count above zero: each counts a way the code hides a failure). Shown as a line; never a state.
   */
  predictsTrouble: string | null
}

/** A predicted number in words: Health › Code size's own label (lib/unknownKnowns.ts). */
export interface PredictedNumber {
  key: string
  label: string
  value: number
  /** When CI counted it. */
  countedAt: string
}

/** The one number a Home row leads with: the one that decides the promise's state, else its first. */
export function leadNumber(t: Pick<PromiseTile, 'state' | 'numbers'>): TileNumber | null {
  return t.numbers.find((n) => n.state === t.state && n.value != null) ?? t.numbers[0] ?? null
}

/** A promise's predicted numbers, in Code size's order. */
export function predictedNumbers(promise: PromiseId, predicted: readonly PredictedMetric[] | null | undefined): PredictedNumber[] {
  const series: Record<string, Array<{ ts: string; value: number }>> = {}
  for (const p of predicted ?? []) if (p.promise === promise) (series[p.key] ??= []).push({ ts: p.lastComputedAt, value: p.value })
  return unknownKnownRows(series).map((r) => ({ key: r.kind, label: r.label, value: r.value, countedAt: r.at }))
}

/** "Predicted, estimated from code, not measured · counted 12 Dec" (G3: what, and how new). */
export function predictedWords(numbers: readonly PredictedNumber[]): string {
  const newest = numbers.map((n) => n.countedAt).sort().at(-1)
  // r4 P2-11: named for where it comes from, CI's code count, so it is never read as Signals' code audit.
  return `${TILE_STATE_TEXT.predicted} from CI's code count, not measured${newest ? ` · counted ${consoleDate(newest)}` : ''}`
}

const pct = (v: number) => `${Math.round(v * 100)}%`


/** @internal T3: a value whose newest data is older than half its window. A number with no value is never stale. */
export function isStale(m: Pick<PromiseHealthMetric, 'value' | 'lastAt' | 'windowDays'>, now: number): boolean {
  if (m.value == null || !m.lastAt) return false
  // The one freshness rule (lib/freshness.ts): a number may be half its window old.
  return isStaleAt(m.lastAt, (m.windowDays ?? NIGHTLY_WINDOW_DAYS) * STALE_FRACTION * DAY_MS, now)
}


/** The value in a few words: the tile has no room for metricValue's full sentence. */
function shortValue(m: PromiseHealthMetric): string | null {
  if (m.value == null) return null
  const fact = metricFact(m)
  if (fact) return factWords(fact.id, fact.value)
  if (m.id === 'rage_clicks_per_1000_sessions') return `${m.value} per 1,000 visits`
  if (m.id === 'confirmed_after_ship') return m.of != null ? `${m.detail?.confirmed ?? 0} of ${m.of}` : null
  if (m.id === 'ai_vs_hand_regression') return `AI ${pct(m.value)}`
  if (m.id === 'ambiguous_veto') return `at most ${pct(m.value)}`
  switch (m.unit) {
    case 'share':
      return pct(m.value)
    case 'rate':
      return pct(m.value)
    case 'ms':
      return msWords(m.value)
    case 'score':
      return m.value.toFixed(2)
    case 'kinds':
      return `${m.value} kinds`
    default:
      return m.of != null ? `${m.value} of ${m.of}` : `${m.value}`
  }
}

/**
 * Why a computed number has nothing it can be held to (T6: never a bare "Not measured"). The
 * wording follows lib/promiseHealth.ts metricValue, which the Judge page shows.
 */
function notMeasuredReason(m: PromiseHealthMetric): string {
  const days = m.windowDays ?? NIGHTLY_WINDOW_DAYS
  if (m.value == null) {
    if (m.notMeasuredReason === 'visits_off') return VISITS_OFF
    if (m.audience === 'users' && m.reports === 0) return `no reports from your users in ${days} days`
    if (m.id === 'mushi_own_displays' && m.detail?.signed_in_checks === 0) return 'needs a signed-in Screens check'
    if (isVisitVital(m.id) && m.of === 0) return visitVitalMissing(m)
    if (m.of === 0) return `nothing to count in ${days} days`
    return 'Mushi Mushi could not read it'
  }
  if (isVisitVital(m.id) && m.notMeasuredReason === 'too_few') return 'too few visits measured yet'
  if (m.id === 'ai_vs_hand_regression' || m.notMeasuredReason === 'too_few') return 'too few watched fixes to compare yet'
  if (m.id === 'high_risk_unread' && (m.detail?.unclassified ?? 0) > 0) return 'risk unknown for some unread fixes'
  return 'too little checked to hold it to its target'
}

/**
 * The server withholds OK from a value it has not seen new data for in 7 days; the spec's rule is
 * half the window (isStale). A plain bound the value meets, not stale by that rule, meets its
 * target. Not for unread fixes of unknown risk: their 0 passes `passes`, but it is no measurement.
 */
function withheldOnlyForAge(m: PromiseHealthMetric): boolean {
  const passes = targetOf(m)?.passes
  if (!passes || m.value == null || m.producedLately) return false
  if (m.id === 'high_risk_unread' && (m.detail?.unclassified ?? 0) > 0) return false
  return passes(m.value)
}

/**
 * A share held to "at least X" with the rows it rests on: Meets, Needs you or Can't tell yet from its
 * 95% Wilson interval (lib/uncertainty.ts). Null for any other number (a count held to none is a fact,
 * not a sample) and for one with no rows.
 */
function shareJudgement(m: Pick<PromiseHealthMetric, 'id' | 'ownerTarget' | 'unit' | 'value' | 'of'>) {
  const bar = targetOf(m)?.atLeast
  if (bar == null || m.unit !== 'share' || m.value == null || m.of == null || m.of <= 0) return null
  return judgeShare(successesOf(m.value, m.of), m.of, bar)
}

/** One number's own state (T8: a planned number is Planned and counts for nothing). */
function numberState(m: PromiseHealthMetric, now: number): { state: TileState; reason: string | null; stale: boolean } {
  if (isPlanned(m)) return { state: 'planned', reason: 'nothing computes it yet', stale: false }
  const stale = isStale(m, now)
  // r4 P1-6: the owner's number with no target set is Needs you, and says so.
  if (m.notMeasuredReason === 'no_owner_target') return { state: 'needs_you', reason: 'no target set by the owner', stale }
  // Review 2026-12-16: a share held to "at least X" is a sample. Its 95% interval decides, the same rule
  // on every page: 12 of 15 and 11 of 14 against 80% both read Can't tell yet, never a colour flip.
  const sample = shareJudgement(m)
  if (stale) {
    // Old data is neither good nor bad, and says how old it is (2026-12-30: "0 of 11 told too early" read
    // Needs you in a quiet app). A miss stays a miss, and so does a nightly job that stopped (the server's state).
    const misses = sample ? sample.verdict === 'needs_you' : m.state === 'needs_you'
    return { state: misses ? 'needs_you' : hasTarget(m) ? 'cant_tell' : 'no_target', reason: `no new data since ${consoleDate(m.lastAt)}`, stale }
  }
  if (sample) return { state: sample.verdict, reason: sample.verdict === 'meets' ? null : sample.reason, stale }
  if (m.state === 'needs_you') return { state: 'needs_you', reason: null, stale }
  // r4 P1-8: a value on too few rows is Can't tell yet, never "Not measured".
  if (m.value != null && m.notMeasuredReason === 'too_few') return { state: 'cant_tell', reason: notMeasuredReason(m), stale }
  if (m.value != null && !hasTarget(m)) return { state: 'no_target', reason: null, stale }
  if (m.value != null && m.state === 'ok') return { state: 'meets', reason: null, stale }
  if (m.value != null && withheldOnlyForAge(m)) return { state: 'meets', reason: null, stale }
  return { state: 'not_measured', reason: notMeasuredReason(m), stale }
}

/**
 * A share of a known whole, 0 to 1, with its bound: "at least 80%" at 0.8, "0 reports" at 0. A visit time
 * (N2) on a scale that ends at twice its "good" line: past the tick is slower than good.
 */
function meterOf(m: PromiseHealthMetric): TileNumber['meter'] {
  if (isPlanned(m) || m.value == null) return null
  if (m.id in VISIT_VITAL_GOOD) {
    const good = VISIT_VITAL_GOOD[m.id as keyof typeof VISIT_VITAL_GOOD]
    return { value: Math.min(1, Math.max(0, m.value / (2 * good))), target: 0.5 }
  }
  const value = m.unit === 'share' ? m.value : m.unit === 'count' && m.of ? m.value / m.of : null
  if (value == null || value < 0 || value > 1) return null
  const t = targetOf(m)
  return { value, target: t?.atLeast ?? t?.bound ?? null }
}

export function tileNumber(m: PromiseHealthMetric, now: number): TileNumber {
  const s = numberState(m, now)
  return {
    id: m.id,
    label: metricLabel(m.id),
    short: metricShortLabel(m.id),
    value: isPlanned(m) ? null : shortValue(m),
    rest: unconfirmedWords(m),
    population: populationWords(metricPopulation(m), { allApps: m.allApps }),
    populationKind: metricPopulation(m),
    windowFrom: m.windowFrom ?? null,
    n: typeof m.reports === 'number' ? m.reports : m.of,
    visits: m.windowFrom === 'visited' && m.detail?.all_sessions != null ? m.detail.all_sessions : null,
    windowDays: m.windowDays,
    newestAt: m.lastAt,
    stale: s.stale,
    state: s.state,
    reason: s.reason,
    target: targetOf(m)?.words ?? null,
    meter: meterOf(m),
    targeted: hasTarget(m),
    fact: isPlanned(m) ? null : metricFact(m),
  }
}

/** What a promise's state is worked out from: each number's own state, and whether it has a target. */
type StateInput = Pick<TileNumber, 'state' | 'targeted'>

/**
 * A promise's state from its numbers (review r4 P0-2: the one rule Home, Promises and Judge use).
 * Planned and predicted numbers count for nothing (T8, §3.1). Then, in order:
 *   - Needs you when any number misses its target, or waits for the owner's target;
 *   - with numbers that have a target: Meets target only when every one of them was measured and
 *     meets it; Partly checked when those measured meet and the rest are not measured yet;
 *   - Can't tell yet; Measured, no target (only when no number has a target); Not measured.
 * Only a promise with nothing but predictions reads Predicted; with nothing counted, Planned.
 * @internal Exported for tests.
 */
export function tileState(numbers: readonly StateInput[]): TileState {
  const states = numbers.map((n) => n.state)
  const counted = numbers.filter((n) => n.state !== 'planned' && n.state !== 'predicted')
  if (counted.length === 0) return states.length > 0 && states.every((s) => s === 'predicted') ? 'predicted' : 'planned'
  if (counted.some((n) => n.state === 'needs_you')) return 'needs_you'
  const targeted = counted.filter((n) => n.targeted)
  const met = targeted.filter((n) => n.state === 'meets').length
  if (targeted.length > 0 && met === targeted.length) return 'meets'
  if (met > 0) return 'partly_checked'
  // A goal with a target is judged by the numbers held to it (2026-12-30): 89 counted repairs, a number with
  // no target, read "Measured, no target" over a target of "0 reports" that had nothing to count.
  const judged = targeted.length > 0 ? targeted : counted
  // A share that cannot be told yet says more than a number not measured beside it.
  for (const s of ['cant_tell', 'no_target', 'not_measured'] as const) {
    if (judged.some((n) => n.state === s)) return s
  }
  return 'not_measured'
}

/** "1 of 3 meet · 1 can't tell yet · 1 not measured" (Partly checked, r4 P0-2; review 2026-12-16). */
function partlyWords(numbers: readonly StateInput[]): string {
  const targeted = numbers.filter((n) => n.targeted && n.state !== 'planned' && n.state !== 'predicted')
  const met = targeted.filter((n) => n.state === 'meets').length
  const unsure = targeted.filter((n) => n.state === 'cant_tell').length
  const rest = targeted.length - met - unsure
  return [`${met} of ${targeted.length} ${met === 1 ? 'meets' : 'meet'}`, unsure > 0 ? `${unsure} can't tell yet` : null, rest > 0 ? `${rest} not measured` : null].filter(Boolean).join(' · ')
}

/** "Not measured: no reports from your users in 7 days" — the state, and why when it needs one. */
export function tileStateWords(t: Pick<PromiseTile, 'state' | 'reason'>): string {
  if ((t.state === 'not_measured' || t.state === 'partly_checked' || t.state === 'cant_tell') && t.reason) return `${TILE_STATE_TEXT[t.state]}: ${t.reason}`
  return TILE_STATE_TEXT[t.state]
}

/**
 * N6's first number (owner's console audit, 2026-12-16): what waits for the app owner to read, held
 * against their weekly reading time. Unset, it needs them ("set your weekly reading time"); within it,
 * it meets; over it, it needs them. Not read, it says so. The gate holding automatic fixes reads the
 * same sum (attention-budget-db.ts).
 */
export function debtNumber(a: AttentionSummary): TileNumber {
  const v = supervisionDebt(a)
  const budget = a.budgetMinutes
  const apps = a.debt?.apps ?? 1
  // Said apart from Home's "at least 8½ hours to read these 16" (this app's held fixes): this one is every app.
  const where = apps > 1 ? `across your ${apps} apps` : 'in this app'
  // On the row too: Home shows this beside its own app's "Fixes nobody has read" (2026-12-29).
  const agedOut = agedOutWords(a)
  const state: TileState = !v ? 'not_measured' : budget == null ? 'needs_you' : v.value === 0 ? 'meets' : 'needs_you'
  const reason = !v
    ? 'Mushi Mushi could not add up what waits for you'
    : budget == null
      ? 'set your weekly reading time'
      : agedOut && apps > 1 ? `${agedOut}, ${where}` : agedOut
  return {
    id: 'supervision_debt',
    label: `${FACTS['supervision.debt_minutes'].name}: ${FACTS['supervision.debt_minutes'].scope}`,
    short: apps > 1 ? `${FACTS['supervision.debt_minutes'].name}, ${where}` : FACTS['supervision.debt_minutes'].name,
    value: v ? `${factWords('supervision.debt_minutes', v)} ${where}` : null,
    brief: v ? factWords('supervision.debt_minutes', v) : undefined,
    population: populationWords('all_activity', { allApps: (a.debt?.apps ?? 1) > 1 }),
    populationKind: 'all_activity',
    windowFrom: null,
    n: null,
    windowDays: 30,
    // Read when the page loaded: the scope says so, never a "newest data" date it does not have.
    newestAt: null,
    stale: false,
    state,
    reason,
    // A pile, never compared with the week's time (ADR 0142; "more than your 1 hour a week" was misread).
    target: budget == null ? 'your weekly reading time: not set yet' : 'nothing left to read',
    meter: null,
    targeted: true,
    fact: v ? { id: 'supervision.debt_minutes', value: v } : null,
    // The value already says where ("… across your 11 apps"); the scope never repeats it.
    scope: {
      short: 'read now',
      words: `held high-risk fixes shipped in the last 30 days and nobody read since, plus open pull requests the AI review held, from the last 60 days · read when this page loaded`,
    },
  }
}

/**
 * One promise's tile: its state from every measured number, the numbers it shows (TILE_METRICS),
 * and, apart, what the code predicts for it (never part of the state). N6 leads with the
 * supervision debt when the answer carries it (`attention`).
 */
export function promiseTile(row: PromiseHealthRow, now: number, predicted?: readonly PredictedMetric[] | null, attention?: AttentionSummary | null): PromiseTile {
  const debt = row.promise === 'N6' && attention ? debtNumber(attention) : null
  const all = [...(debt ? [debt] : []), ...row.metrics.map((m) => tileNumber(m, now))]
  const state = tileState(all)
  const wanted = [...(debt ? [debt.id] : []), ...(TILE_METRICS[row.promise] ?? [])]
  const byId = new Map(all.map((n) => [n.id, n] as const))
  const numbers = wanted.map((id) => byId.get(id)).filter((n): n is TileNumber => n != null).slice(0, TILE_NUMBERS_MAX)
  // The reason is the shown number's own: N6 said "could be 35% to 65%" beside a number of hours (2026-12-25).
  const own = numbers.find((n) => n.state === state && n.value != null) ?? numbers.find((n) => n.state === state)
  let reason: string | null = null
  if (state === 'not_measured') {
    // Why the number held to a target has no value: the shown one first, as `leadNumber` leads with it.
    const missing = [...numbers, ...all].filter((n) => n.state === 'not_measured')
    reason = (missing.find((n) => n.targeted) ?? missing[0])?.reason ?? 'nothing measured yet'
  } else if (state === 'partly_checked') {
    reason = partlyWords(all)
  } else if (state === 'cant_tell') {
    reason = (own ?? all.find((n) => n.state === 'cant_tell'))?.reason ?? null
  } else if (state === 'needs_you' && !own) {
    // The miss is in a number the tile does not show: name it in words, no third number.
    const miss = all.find((n) => n.state === 'needs_you')
    if (miss) reason = `${miss.label}: ${miss.reason ?? `misses its target (${miss.target ?? 'none set'})`}`
  } else if (state === 'needs_you') {
    reason = own?.reason ?? null
  }
  const forecast = predictedNumbers(row.promise, predicted)
  return { promise: row.promise, name: PROMISE_NAME[row.promise], state, reason, numbers, predicted: forecast, predictsTrouble: troubleWords(state, forecast) }
}

/**
 * r4 P0-2: "Code predicts trouble: 387 errors caught and dropped" over a promise that reads Meets target
 * or Partly checked while its code counts ways a failure is hidden. Each predicted count counts such a
 * way (Health › Code size), so above zero is the wrong direction. Null otherwise; never a state.
 */
function troubleWords(state: TileState, forecast: readonly PredictedNumber[]): string | null {
  if (state !== 'meets' && state !== 'partly_checked') return null
  const worst = [...forecast].filter((n) => n.value > 0).sort((a, b) => b.value - a.value)[0]
  if (!worst) return null
  return `Code predicts trouble: ${worst.value.toLocaleString('en-US')} ${worst.label.toLowerCase()} (counted ${consoleDate(worst.countedAt)})`
}

/** The seven tiles, N1 to N7, in the answer's order. */
export function promiseTiles(rows: readonly PromiseHealthRow[], now: number, predicted?: readonly PredictedMetric[] | null, attention?: AttentionSummary | null): PromiseTile[] {
  return rows.map((r) => promiseTile(r, now, predicted, attention))
}

/**
 * What a number rests on, in words (review 2026-12-16: "n0" and "n3" were codes): "36 reports" or
 * "no reports yet" for a number counted from reports, "based on 20" for decisions, fixes or visits.
 */
export function restsOnWords(n: Pick<TileNumber, 'n' | 'populationKind' | 'visits'>): string | null {
  if (n.n == null) return null
  const count = n.n.toLocaleString('en-US')
  // The visits that measured it, out of every visit: 18 of 339 is a thin sample, and says so.
  if (n.visits != null) return `from ${count} of ${n.visits.toLocaleString('en-US')} ${n.visits === 1 ? 'visit' : 'visits'}`
  if (countsReports(n.populationKind)) return n.n === 0 ? 'no reports yet' : `${count} ${n.n === 1 ? 'report' : 'reports'}`
  return `based on ${count}`
}

/** "Your users · 36 reports · last 30 days · newest data 7 Dec" (G3: who, how many, window, when). */
export function numberScopeWords(n: Pick<TileNumber, 'population' | 'populationKind' | 'n' | 'visits' | 'windowDays' | 'windowFrom' | 'newestAt' | 'scope'>): string {
  if (n.scope) return n.scope.words
  const parts = [n.population]
  const rests = restsOnWords(n)
  if (rests) parts.push(rests)
  parts.push(windowWords(n.windowDays, n.windowFrom))
  parts.push(n.newestAt ? `newest data ${consoleDate(n.newestAt)}` : 'no data yet')
  return parts.join(' · ')
}

/**
 * The scope on one line of Home's table, in words, never codes (review 2026-12-16: "7d · n3" read as codes):
 * "4 reports, 30 days". Whose, and how new, are in numberScopeWords, its tooltip and screen-reader text.
 */
export function numberScopeBrief(n: Pick<TileNumber, 'n' | 'populationKind' | 'visits' | 'windowDays' | 'scope'>): string {
  if (n.scope) return n.scope.short
  return [restsOnWords(n), typeof n.windowDays === 'number' ? `${n.windowDays} ${n.windowDays === 1 ? 'day' : 'days'}` : null].filter(Boolean).join(', ')
}

/**
 * The Promise health read, as the Judge page's section asks for it (components/judge/
 * PromiseHealthSection.tsx): on the Mushi Mushi app itself N4 also counts its own screens.
 */
export function promiseHealthPath(projectId: string | null): string | null {
  return projectId ? `/v1/admin/projects/${projectId}/promise-health${isMushiSelfProject(projectId) ? '?own_displays=1' : ''}` : null
}
