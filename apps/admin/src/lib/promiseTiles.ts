/**
 * FILE: apps/admin/src/lib/promiseTiles.ts
 * PURPOSE: The seven promise tiles on Home and the Promises table (owner's North Star UI spec,
 *          2026-12-14, §3.1, §3.2, G3, T1, T3, T6, T8). Pure: it reads the Promise health answer
 *          (GET /v1/admin/projects/:id/promise-health, typed in lib/promiseHealth.ts, read only here)
 *          and says, per promise, one of six states and at most two numbers:
 *
 *            meets         Meets target          every measured number with a target meets it
 *            needs_you     Needs you             a number misses its target, or is stale
 *            no_target     Measured, no target   measured, but no number has a target yet
 *            not_measured  Not measured: reason  nothing measured; the reason is required (T6)
 *            planned       Planned               nothing computes any of its numbers yet
 *            predicted     Predicted             estimated from code, never a measurement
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

import { isPlanned, metricLabel, PROMISE_NAME, type PredictedMetric, type PromiseHealthMetric, type PromiseHealthRow } from './promiseHealth'
import { consoleDate } from './format'
import { isMushiSelfProject } from './projectMushiEnv'
import { unknownKnownRows } from './unknownKnowns'

type PromiseId = PromiseHealthRow['promise']

export type TileState = 'meets' | 'needs_you' | 'no_target' | 'not_measured' | 'planned' | 'predicted'

/** The state's words. Not measured also says why, after a colon (tileStateWords). */
export const TILE_STATE_TEXT: Record<TileState, string> = {
  meets: 'Meets target',
  needs_you: 'Needs you',
  no_target: 'Measured, no target',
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
  needs_you: { rule: 'border-warn', ink: 'text-warn-foreground', mark: '◷' },
  no_target: { rule: 'border-info', ink: 'text-info-foreground', mark: '●' },
  not_measured: { rule: 'border-edge', ink: 'text-fg-secondary', mark: '○' },
  planned: { rule: 'border-edge border-dotted', ink: 'text-fg-secondary', mark: '┄' },
  // Purple (the accent hue, 280), as the spec's Predicted (§3.1): estimated from code, never measured.
  predicted: { rule: 'border-accent', ink: 'text-accent-foreground', mark: '◌' },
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
}

const AT_LEAST_80: MetricTarget = { words: 'at least 80%', passes: (v) => v >= 0.8 }
const NONE: MetricTarget = { words: 'none', passes: (v) => v === 0 }

/**
 * The target each number is held to, from the bars in `_shared/promise-health.ts`. A number
 * missing here has no target yet ("Measured, no target").
 */
const METRIC_TARGETS: Readonly<Record<string, MetricTarget>> = {
  intent_share: AT_LEAST_80,
  breakdown_coverage: AT_LEAST_80,
  diagnosis_agreement: AT_LEAST_80,
  told_fixed_before_live: NONE,
  closed_untold: NONE,
  mushi_own_displays: NONE,
  high_risk_unread: NONE,
  held_shipped_without_person: NONE,
  ai_vs_hand_regression: { words: 'no more often than fixes by hand', passes: null },
  ambiguous_veto: { words: 'its evidence still holds', passes: null },
}

function hasTarget(id: string): boolean {
  return Object.hasOwn(METRIC_TARGETS, id)
}

/**
 * The numbers a tile shows, most telling first (at most TILE_NUMBERS_MAX). N6 leads with the
 * share of decisions a verified person made: the held-fix count Home's sign-off line shows is a
 * different population, so the tile does not repeat a look-alike high-risk count beside it.
 */
const TILE_METRICS: Readonly<Record<PromiseId, readonly string[]>> = {
  N1: ['intent_share', 'journey_completion'],
  N2: ['rage_clicks_per_1000_sessions', 'inp_p95'],
  N3: ['closed_untold', 'reporter_told'],
  N4: ['told_fixed_before_live', 'mushi_own_displays', 'mismatch_reports'],
  N5: ['body_reports', 'habit_reports'],
  N6: ['decisions_by_person', 'held_shipped_without_person'],
  N7: ['diagnosis_agreement', 'breakdown_coverage'],
}

/** A number as the tile shows it: its value, and who, how many, over what and how new (G3). */
export interface TileNumber {
  id: string
  label: string
  /** The value in a few words ("79%", "3 of 4"), or null when there is none. */
  value: string | null
  /** Whose: "your users", "everyone", "all apps", "this app". */
  population: string
  /** What the number rests on (reports, decisions, visits); null when the answer does not say. */
  n: number | null
  windowDays: number | null
  /** The newest data behind the number (`lastAt`); null when there was none. */
  newestAt: string | null
  stale: boolean
  /** Its own state: the tile's state is made from these. */
  state: TileState
  reason: string | null
  target: string | null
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
}

/** A predicted number in words: Health › Code size's own label (lib/unknownKnowns.ts). */
export interface PredictedNumber {
  key: string
  label: string
  value: number
  /** When CI counted it. */
  countedAt: string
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
  return `${TILE_STATE_TEXT.predicted}, estimated from code, not measured${newest ? ` · counted ${consoleDate(newest)}` : ''}`
}

const pct = (v: number) => `${Math.round(v * 100)}%`

/** The newest data's age in days, or null when it has none or it does not parse. */
function ageDays(at: string | null, now: number): number | null {
  if (!at) return null
  const t = Date.parse(at)
  return Number.isFinite(t) ? (now - t) / DAY_MS : null
}

/** @internal T3: a value whose newest data is older than half its window. A number with no value is never stale. */
export function isStale(m: Pick<PromiseHealthMetric, 'value' | 'lastAt' | 'windowDays'>, now: number): boolean {
  if (m.value == null) return false
  const age = ageDays(m.lastAt, now)
  return age != null && age > (m.windowDays ?? NIGHTLY_WINDOW_DAYS) * STALE_FRACTION
}

function population(m: PromiseHealthMetric): string {
  if (m.audience === 'users') return 'your users'
  if (m.audience === 'everyone') return 'everyone'
  return m.allApps ? 'all apps' : 'this app'
}

/** The value in a few words: the tile has no room for metricValue's full sentence. */
function shortValue(m: PromiseHealthMetric): string | null {
  if (m.value == null) return null
  if (m.id === 'rage_clicks_per_1000_sessions') return `${m.value} per 1,000 visits`
  if (m.id === 'ai_vs_hand_regression') return `AI ${pct(m.value)}`
  if (m.id === 'ambiguous_veto') return `at most ${pct(m.value)}`
  switch (m.unit) {
    case 'share':
      return pct(m.value)
    case 'rate':
      return pct(m.value)
    case 'ms':
      return `${Math.round(m.value)} ms`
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
    if (m.audience === 'users' && m.reports === 0) return `no reports from your users in ${days} days`
    if (m.id === 'mushi_own_displays' && m.detail?.signed_in_checks === 0) return 'needs a signed-in Screens check'
    if (m.of === 0) return `nothing to count in ${days} days`
    return 'Mushi Mushi could not read it'
  }
  if (m.id === 'ai_vs_hand_regression') return 'too few watched fixes to compare'
  if (m.id === 'high_risk_unread' && (m.detail?.unclassified ?? 0) > 0) return 'risk unknown for some unread fixes'
  return 'too little checked to hold it to its target'
}

/**
 * The server withholds OK from a value it has not seen new data for in 7 days; the spec's rule is
 * half the window (isStale). A plain bound the value meets, not stale by that rule, meets its
 * target. Not for unread fixes of unknown risk: their 0 passes `passes`, but it is no measurement.
 */
function withheldOnlyForAge(m: PromiseHealthMetric): boolean {
  const passes = METRIC_TARGETS[m.id]?.passes
  if (!passes || m.value == null || m.producedLately) return false
  if (m.id === 'high_risk_unread' && (m.detail?.unclassified ?? 0) > 0) return false
  return passes(m.value)
}

/** One number's own state (T8: a planned number is Planned and counts for nothing). */
function numberState(m: PromiseHealthMetric, now: number): { state: TileState; reason: string | null; stale: boolean } {
  if (isPlanned(m)) return { state: 'planned', reason: 'nothing computes it yet', stale: false }
  const stale = isStale(m, now)
  if (m.state === 'needs_you') return { state: 'needs_you', reason: null, stale }
  if (stale) return { state: 'needs_you', reason: `no new data since ${consoleDate(m.lastAt)}`, stale }
  if (m.value != null && !hasTarget(m.id)) return { state: 'no_target', reason: null, stale }
  if (m.value != null && m.state === 'ok') return { state: 'meets', reason: null, stale }
  if (m.value != null && withheldOnlyForAge(m)) return { state: 'meets', reason: null, stale }
  return { state: 'not_measured', reason: notMeasuredReason(m), stale }
}

export function tileNumber(m: PromiseHealthMetric, now: number): TileNumber {
  const s = numberState(m, now)
  return {
    id: m.id,
    label: metricLabel(m.id),
    value: isPlanned(m) ? null : shortValue(m),
    population: population(m),
    n: typeof m.reports === 'number' ? m.reports : m.of,
    windowDays: m.windowDays,
    newestAt: m.lastAt,
    stale: s.stale,
    state: s.state,
    reason: s.reason,
    target: METRIC_TARGETS[m.id]?.words ?? null,
  }
}

/**
 * A promise's state from its numbers' states, in this order: Needs you, Meets target, Measured
 * with no target, Not measured, Planned. Planned only when every counted number is planned (T8).
 * A predicted number counts for nothing, like a planned one (spec §3.1: Predicted is its own
 * state, estimated from code and shown as not measured), so adding one to a promise that has any
 * measured or planned number never changes its state. Only a promise with nothing but predictions
 * reads Predicted.
 * @internal Exported for tests.
 */
export function tileState(states: readonly TileState[]): TileState {
  const counted = states.filter((s) => s !== 'planned' && s !== 'predicted')
  if (counted.length === 0) return states.length > 0 && states.every((s) => s === 'predicted') ? 'predicted' : 'planned'
  for (const s of ['needs_you', 'meets', 'no_target', 'not_measured'] as const) {
    if (counted.includes(s)) return s
  }
  return 'not_measured'
}

/** "Not measured: no reports from your users in 7 days" — the state, and why when it needs one. */
export function tileStateWords(t: Pick<PromiseTile, 'state' | 'reason'>): string {
  return t.state === 'not_measured' && t.reason ? `${TILE_STATE_TEXT.not_measured}: ${t.reason}` : TILE_STATE_TEXT[t.state]
}

/**
 * One promise's tile: its state from every measured number, the numbers it shows (TILE_METRICS),
 * and, apart, what the code predicts for it (never part of the state).
 */
export function promiseTile(row: PromiseHealthRow, now: number, predicted?: readonly PredictedMetric[] | null): PromiseTile {
  const all = row.metrics.map((m) => tileNumber(m, now))
  const state = tileState(all.map((n) => n.state))
  const wanted = TILE_METRICS[row.promise] ?? []
  const byId = new Map(all.map((n) => [n.id, n] as const))
  const numbers = wanted.map((id) => byId.get(id)).filter((n): n is TileNumber => n != null).slice(0, TILE_NUMBERS_MAX)
  let reason: string | null = null
  if (state === 'not_measured') {
    reason = all.find((n) => n.state === 'not_measured')?.reason ?? 'nothing measured yet'
  } else if (state === 'needs_you' && !numbers.some((n) => n.state === 'needs_you')) {
    // The miss is in a number the tile does not show: name it in words, no third number.
    const miss = all.find((n) => n.state === 'needs_you')
    if (miss) reason = `${miss.label}: ${miss.reason ?? `misses its target (${miss.target ?? 'none set'})`}`
  } else if (state === 'needs_you') {
    reason = numbers.find((n) => n.state === 'needs_you' && n.reason)?.reason ?? null
  }
  return { promise: row.promise, name: PROMISE_NAME[row.promise], state, reason, numbers, predicted: predictedNumbers(row.promise, predicted) }
}

/** The seven tiles, N1 to N7, in the answer's order. */
export function promiseTiles(rows: readonly PromiseHealthRow[], now: number, predicted?: readonly PredictedMetric[] | null): PromiseTile[] {
  return rows.map((r) => promiseTile(r, now, predicted))
}

/** "your users · 36 · 30 days · newest data 7 Dec" (G3: who, n, window, when). */
export function numberScopeWords(n: Pick<TileNumber, 'population' | 'n' | 'windowDays' | 'newestAt'>): string {
  const parts = [n.population]
  if (n.n != null) parts.push(`n ${n.n.toLocaleString('en-US')}`)
  parts.push(n.windowDays ? `${n.windowDays} days` : 'nightly')
  parts.push(n.newestAt ? `newest data ${consoleDate(n.newestAt)}` : 'no data yet')
  return parts.join(' · ')
}

/**
 * The Promise health read, as the Judge page's section asks for it (components/judge/
 * PromiseHealthSection.tsx): on the Mushi Mushi app itself N4 also counts its own screens.
 */
export function promiseHealthPath(projectId: string | null): string | null {
  return projectId ? `/v1/admin/projects/${projectId}/promise-health${isMushiSelfProject(projectId) ? '?own_displays=1' : ''}` : null
}
