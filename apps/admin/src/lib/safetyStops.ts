/**
 * FILE: apps/admin/src/lib/safetyStops.ts
 * PURPOSE: Plain words for Health > Safety stops (ADR 0092): the one status
 *          line, what each stop pauses, the switch labels, and the behaviour
 *          trend as sentences. Pure, so the page stays thin and this is tested.
 */

import { consoleDate } from './format'

export interface SafetyStop {
  id: string
  scope: string
  cause: string
  message: string
  tripped_at: string
  reset_at: string | null
  reset_reason: string | null
}

export interface SwitchState {
  fix: boolean
  dispatch: boolean
  merge: boolean
  llm: boolean
  reason: string | null
  updatedAt: string | null
}

/** The widget switch (ADR 0122): off on the app's sites, for every SDK version or the listed ones. */
export interface WidgetSwitchState {
  paused: boolean
  versions: string[] | null
  reason: string | null
  updatedAt: string | null
}

export type ReleaseStage = 'off' | 'ring0' | 'everyone'

/** A Mushi behaviour change in flight behind a release flag (ADR 0122). */
export interface ReleaseFlagView {
  name: string
  description: string
  stage: ReleaseStage
  codeStage: ReleaseStage
  /** The date it is gone by; null for a feature that stays with the operators. */
  removeBy: string | null
  /** It stays with Mushi Mushi's operators: on for their apps or off, never for everyone. */
  operatorsOnly?: boolean
  why?: string | null
  opensWhen?: string | null
  override: { reason: string; updatedAt: string } | null
}

/** The app's release ring: 0 = gets Mushi changes first, 1 = everyone. */
export interface ReleaseRingView {
  value: 0 | 1
  flags: ReleaseFlagView[]
}

/** Why a feature stays with the operators and what would open it; empty for a dated flag. */
export function operatorsOnlyNote(f: Pick<ReleaseFlagView, 'operatorsOnly' | 'why' | 'opensWhen'>): string {
  if (!f.operatorsOnly) return ''
  return ` Only on operators' apps${f.why ? `: ${f.why}` : '.'}${f.opensWhen ? ` It opens to everyone when: ${f.opensWhen}` : ''}`
}

/** The changes this app gets early (ring 0 only), or would get by joining. */
export function earlyChanges(ring: ReleaseRingView | null | undefined): ReleaseFlagView[] {
  return (ring?.flags ?? []).filter((f) => f.stage === 'ring0')
}

/** The ring in one line. */
export function ringStatusLine(ring: ReleaseRingView | null | undefined): string | null {
  if (!ring) return null
  const n = earlyChanges(ring).length
  const what = n === 0 ? 'No Mushi Mushi change is in early access right now.' : `${n} Mushi Mushi change${n === 1 ? ' is' : 's are'} in early access.`
  return ring.value === 0 ? `This app gets Mushi Mushi changes first. ${what}` : `This app gets Mushi Mushi changes with everyone else. ${what}`
}

interface DriftWindow {
  reviews: number
  acceptance: number | null
  hold: number | null
  merged: number
  reverted: number
  revert_rate: number | null
  cost_usd: number
  cost_per_fix: number | null
  runs: number
  failed: number
  longest_streak: number
}

export interface SafetyView {
  projectId: string
  stops: SafetyStop[]
  switches: { platform: SwitchState; project: SwitchState }
  /** Null when the widget switch could not be read (or the server predates it). */
  widget?: { platform: WidgetSwitchState; project: WidgetSwitchState } | null
  /**
   * The platform load freeze: true = no test suites or bulk runs against production.
   * Null when it could not be read (or the server predates it).
   */
  loadFreeze?: boolean | null
  /** Null when the ring could not be read (or the server predates it). */
  ring?: ReleaseRingView | null
  thresholds: Record<string, number | null>
  bounds: Record<string, { min: number; max: number; integer: boolean; nullable?: boolean }>
  events: Array<{ kind: string; reason: string | null; created_at: string }>
  daily: unknown[]
  drift: { day: string; recent: DriftWindow; baseline: DriftWindow; signals: Array<{ id: string }> } | null
  /** Change failure rate per model and report source (ADR 0122); null when it could not be read. */
  changeFailure?: ChangeFailureView | null
  canManage: boolean
  canManagePlatform: boolean
}

export const SWITCH_LABELS: Record<'fix' | 'dispatch' | 'merge' | 'llm', { label: string; hint: string }> = {
  dispatch: { label: 'New fixes', hint: 'Mushi Mushi, people and keys cannot queue a fix.' },
  fix: { label: 'Coding agents', hint: 'Cloud agents and local lanes do not start work.' },
  merge: { label: 'Merges', hint: 'Mushi Mushi does not merge any pull request, not even one you ask it to.' },
  llm: { label: 'AI calls', hint: 'No triage, fix or chat calls to an AI model. Triage falls back to simple rules.' },
}

/** What a stop pauses, in a few words. */
export function scopeLabel(scope: string): string {
  if (scope === 'project') return 'Fixes, merges and local lanes'
  if (scope === 'cloud') return 'Cloud fixes'
  if (scope.startsWith('lane:')) return 'One local lane'
  return 'Automatic work'
}

export function openStops(view: Pick<SafetyView, 'stops'>): SafetyStop[] {
  return view.stops.filter((s) => !s.reset_at)
}

/**
 * What the open stops really pause, as a heading. One stopped local lane read "Automatic fixes are
 * paused" while every other worker went on (console walk, 2027-01-01). Null when none is open.
 */
export function pausedByStops(stops: readonly Pick<SafetyStop, 'scope' | 'reset_at' | 'message'>[]): string | null {
  const open = stops.filter((s) => !s.reset_at)
  if (open.length === 0) return null
  const laneStops = open.filter((s) => s.scope.startsWith('lane:'))
  const lanes = new Set(laneStops.map((s) => s.scope)).size
  // The stop names its worker in its message only: `Local lane "my-app" failed 8 times in a row, …`.
  const name = laneStops[0]?.message.match(/^Local lane "(.+)" failed /)?.[1]
  const cloud = open.some((s) => s.scope === 'cloud')
  if (open.some((s) => s.scope !== 'cloud' && !s.scope.startsWith('lane:'))) return 'Automatic fixes are paused'
  const lane = lanes === 1 ? (name ? `your worker ${name}` : 'one worker on your computer') : `${lanes} workers on your computer`
  if (cloud) return lanes > 0 ? `Cloud fixes and ${lane} are paused` : 'Cloud fixes are paused'
  return lanes === 1 ? `${name ? `Your worker ${name}` : 'One worker on your computer'} is paused` : `${lanes} workers on your computer are paused`
}

/** "AI calls" stays "AI calls" mid-sentence; only the first letter drops. */
function midSentence(label: string): string {
  return /^[A-Z]{2}/.test(label) ? label : label.charAt(0).toLowerCase() + label.slice(1)
}

function pausedNames(s: SwitchState): string[] {
  return (['dispatch', 'fix', 'merge', 'llm'] as const).filter((k) => s[k]).map((k) => midSentence(SWITCH_LABELS[k].label))
}

/** One SDK version as the server accepts it (sdk-config.ts SDK_VERSION_RE). */
const SDK_VERSION = /^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$/

/** The versions typed in the widget switch, or the first bad one. Empty = every version. */
export function parseWidgetVersions(text: string): { ok: true; versions: string[] | null } | { ok: false; message: string } {
  const list = [...new Set(text.split(/[\s,]+/).map((v) => v.trim()).filter(Boolean))]
  if (list.length > 20) return { ok: false, message: 'At most 20 versions. Leave it empty to turn off every version.' }
  const bad = list.find((v) => !SDK_VERSION.test(v))
  if (bad) return { ok: false, message: `"${bad}" is not a version like 1.42.0.` }
  return { ok: true, versions: list.length ? list : null }
}

/** The widget switch in one line: who turned it off, and for which versions. */
export function widgetStatusLine(widget: SafetyView['widget']): { tone: 'ok' | 'warn' | 'danger'; text: string } | null {
  if (!widget) return null
  const which = (w: WidgetSwitchState) => (w.versions?.length ? `SDK ${w.versions.join(', ')}` : 'every SDK version')
  if (widget.platform.paused) return { tone: 'danger', text: `The Mushi Mushi operator turned the widget off on every app's sites (${which(widget.platform)}).` }
  if (widget.project.paused) return { tone: 'warn', text: `The widget is off on this app's sites (${which(widget.project)}).` }
  return { tone: 'ok', text: 'The widget is on.' }
}

/** The one status line at the top of the page, and its tone. */
export function safetyStatusLine(view: Pick<SafetyView, 'stops' | 'switches'>): { tone: 'ok' | 'warn' | 'danger'; text: string } {
  const platform = pausedNames(view.switches.platform)
  if (platform.length) return { tone: 'danger', text: `The Mushi Mushi operator paused ${platform.join(', ')} for every app.` }
  const open = openStops(view)
  if (open.length) {
    return { tone: 'danger', text: open.length === 1 ? 'Mushi Mushi stopped automatic work. Check why, then reset it.' : `${open.length} safety stops are on. Check why, then reset them.` }
  }
  const own = pausedNames(view.switches.project)
  if (own.length) return { tone: 'warn', text: `You paused ${own.join(', ')} for this app.` }
  return { tone: 'ok', text: 'Automatic work is running. Mushi Mushi stops it on its own if something goes wrong.' }
}

function pct(n: number | null): string {
  return n == null ? 'no data' : `${Math.round(n * 100)}%`
}

function usd(n: number | null): string {
  return n == null ? 'no data' : `$${n.toFixed(2)}`
}

export interface DriftRow {
  id: string
  label: string
  now: string
  before: string
  worse: boolean
}

/** Last 7 days against the 28 before them, one row per measure. */
export function driftRows(drift: SafetyView['drift']): DriftRow[] {
  if (!drift) return []
  const r = drift.recent
  const b = drift.baseline
  const flagged = new Set(drift.signals.map((s) => s.id))
  return [
    { id: 'acceptance_drop', label: 'Fixes the AI reviewer approved', now: pct(r.acceptance), before: pct(b.acceptance), worse: flagged.has('acceptance_drop') },
    { id: 'hold_rise', label: 'Fixes the AI reviewer held', now: pct(r.hold), before: pct(b.hold), worse: flagged.has('hold_rise') },
    { id: 'revert_rise', label: 'Merged fixes that broke something', now: pct(r.revert_rate), before: pct(b.revert_rate), worse: flagged.has('revert_rise') },
    { id: 'cost_per_fix_rise', label: 'AI cost per merged fix', now: usd(r.cost_per_fix), before: usd(b.cost_per_fix), worse: flagged.has('cost_per_fix_rise') },
    { id: 'failure_streak', label: 'Longest run of failures', now: String(r.longest_streak), before: String(b.longest_streak), worse: flagged.has('failure_streak') },
  ]
}

interface ChangeFailureRow {
  model: string
  source: string
  shipped: number
  failed: number
  watching: number
  rate: number | null
}

interface ChangeFailureView {
  windowDays: number
  watchDays: number
  rows: ChangeFailureRow[]
}

const SOURCE_WORDS: Record<string, string> = { widget: 'Widget', sdk: 'SDK', sentry: 'Sentry', api: 'API', cli: 'CLI', security_check: 'Security check' }

/** Where the fixed reports came from, in the console's words. */
export function cfrSourceWord(source: string): string {
  return SOURCE_WORDS[source] ?? source.replace(/[_-]+/g, ' ')
}

/** "2 of 9 (22%)", or "Too early to say". */
export function cfrRateWords(row: ChangeFailureRow): string {
  const settled = row.shipped - row.watching
  if (settled <= 0 || row.rate == null) return 'Too early to say'
  return `${row.failed} of ${settled} (${Math.round(row.rate * 100)}%)`
}

/** One sentence above the table. */
export function changeFailureSummary(cf: SafetyView['changeFailure']): string {
  if (cf === undefined) return ''
  if (cf === null) return 'Mushi Mushi could not read the shipped fixes just now, so no rate is shown.'
  if (!cf.rows.length) return `No fix shipped in the last ${cf.windowDays} days.`
  const failed = cf.rows.reduce((n, r) => n + r.failed, 0)
  const shipped = cf.rows.reduce((n, r) => n + r.shipped, 0)
  return `${failed} of ${shipped} fixes shipped in the last ${cf.windowDays} days broke something within ${cf.watchDays} days: CI failed on the merge, the report came back, or a new report named a file the fix changed.`
}

/** One sentence under the trend table. */
export function driftSummary(drift: SafetyView['drift']): string {
  if (!drift) return 'No trend yet. It fills in after a day of fixes.'
  const worse = driftRows(drift).filter((r) => r.worse)
  if (!worse.length) return 'No sustained change in the last 7 days.'
  return `Worse than usual: ${worse.map((r) => midSentence(r.label)).join(', ')}.`
}

export const THRESHOLD_LABELS: Record<string, string> = {
  regressionsMax: 'Merged fixes that break something',
  windowHours: 'Within (hours)',
  spendMultiplier: 'AI spend above this many times the usual',
  spendFloorUsd: 'But only past ($)',
  spendCeilingUsd: 'AI spend ceiling ($ in the window)',
  failureStreak: 'Failed runs in a row (one lane, or cloud fixes)',
  monthlyAlertUsd: 'Monthly AI spend alert ($, alert only)',
}

/** A threshold input value, or the reason it is refused (same bounds as the server). */
export function checkThreshold(key: string, raw: string, bounds: SafetyView['bounds']): { ok: true; value: number | null } | { ok: false; message: string } {
  const b = bounds[key]
  if (!b) return { ok: false, message: 'Unknown setting.' }
  if (raw.trim() === '' && b.nullable) return { ok: true, value: null }
  const n = Number(raw)
  if (!Number.isFinite(n) || n < b.min || n > b.max || (b.integer && !Number.isInteger(n))) {
    return { ok: false, message: `Use ${b.integer ? 'a whole number' : 'a number'} from ${b.min} to ${b.max}.` }
  }
  return { ok: true, value: n }
}

/** What a switch is set to now, in plain words: the first line under its last change. */
function switchNowWords(state: SwitchState | WidgetSwitchState): string {
  if ('paused' in state) {
    if (!state.paused) return 'The widget is on.'
    return `The widget is off${state.versions?.length ? ` for SDK ${state.versions.join(', ')}` : ''}.`
  }
  const paused = pausedNames(state)
  return paused.length ? `Paused now: ${paused.join(', ')}.` : 'None of these is paused now.'
}

/**
 * A switch's last change as the page shows it: a plain first line ("Last changed 8 Dec 12:53.
 * None of these is paused now.") from the switch's own state, then the note left with the change, kept
 * as written behind a disclosure labelled raw. The note is free text, often an operator's
 * ("MB-050 lift: 24 h since 12-07 03:36Z restart … r19 f3af0bb27 live", walk r8/r9 #35), so it
 * is never the first thing read, short or long.
 */
export function lastChangeLine(
  state: (SwitchState | WidgetSwitchState) & { reason: string | null; updatedAt: string | null },
  now?: Date,
): { head: string; note: string | null } | null {
  const note = state.reason?.trim() || null
  if (!note && !state.updatedAt) return null
  const at = consoleDate(state.updatedAt, { time: true, now })
  return { head: `${at ? `Last changed ${at}` : 'Last change'}. ${switchNowWords(state)}`, note }
}
