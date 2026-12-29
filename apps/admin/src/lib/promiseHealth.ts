/**
 * FILE: apps/admin/src/lib/promiseHealth.ts
 * PURPOSE: Words for the Judge page's Promise health (owner's review 2026-12-09, P1-8; ADR 0131).
 *          The server (GET /v1/admin/projects/:id/promise-health, `_shared/promise-health.ts`)
 *          sends metric ids and numbers; this file turns them into plain words. Breakdown codes
 *          never show: a code's count is named by its plain label (experienceBreakdown.ts).
 *
 *          Review r7 S2: numbers counted from reports say whose reports (Home's "Your users /
 *          Everyone", experienceView.ts HEAT_SCOPES) and how many; Your users with no reports in
 *          the window says "Not measured", never 0%. S1: on the Mushi Mushi app itself, N4 also
 *          counts Mushi Mushi's own displays from a signed-in Screens check.
 *
 *          Review 2026-12-14 M1, M2, M5 (North Star G3; T2, T3, T6): every number says whose rows it
 *          counts ("Your users" or "Everyone", whatever the switch shows), and the grader's and the
 *          nightly numbers say when they were last worked out, never the page load. A stale one reads
 *          Needs you with "last graded <date>". A number that is not checked always says why.
 */

import { EB_FAMILY, EB_FAMILY_LABEL, ebLabel, type EbCode } from './experienceBreakdown'
import type { HeatScope } from './experienceView'
import { populationWords, windowWords, type Population, type WindowFrom } from './population'
import { FIRST_READ_SPECIES_SHOWN } from './firstReadAgreement'
import { consoleDate } from './format'
import { vitalBarWords } from './vitalTargets'
import type { AttentionSummary } from './attention'
import type { BaselineAnswer } from './northStar'
import { CAME_BACK, STATE_WORDS, stateWord, factWords, heldShippedUnsigned, METRIC_FACT, FACTS, type FactId, type FactValue } from './facts'

/** The registered fact a promise metric is (lib/facts.ts), with its value; null for any other metric or no value. */
export function metricFact(m: Pick<PromiseHealthMetric, 'id' | 'value' | 'of'>): { id: FactId; value: FactValue } | null {
  const id = METRIC_FACT[m.id]
  const value = id ? heldShippedUnsigned(m) : null
  return id && value ? { id, value } : null
}

/** One metric's state. */
type PromiseHealthState = 'ok' | 'needs_you' | 'not_checked'
/**
 * One promise's state as the server sends it. The console never shows it: Home, Promises and Judge
 * all show the state lib/promiseTiles.ts works out from the numbers (review r4 P0-2, T13).
 */
type PromiseRowState = PromiseHealthState | 'partly_checked'

export interface PromiseHealthMetric {
  id: string
  computed: boolean
  /** Nothing computes it yet: listed, never counted. Older servers omit it (then `!computed`). */
  planned?: boolean
  unit: 'share' | 'count' | 'rate' | 'kinds' | 'ms' | 'score'
  value: number | null
  of: number | null
  windowDays: number | null
  lastAt: string | null
  producedLately: boolean
  allApps?: boolean
  detail?: Record<string, number | null>
  /** A number counted from reports: whose reports it counts. Older servers omit it. */
  audience?: HeatScope
  /** With `audience`: how many of those reports the window had (0: not measured). */
  reports?: number
  /** Whose rows it counts (T1, r4 P0-3); older servers omit it (then `audience`, else all activity). */
  population?: Population
  /** What its window counts back from (r4 P0-3); older servers omit it. */
  windowFrom?: WindowFrom
  /** The owner's own target as a share (r4 P1-6); null: not set yet; absent: a target fixed in code. */
  ownerTarget?: number | null
  /** How many rows the value rests on. Older servers omit it. */
  n?: number
  /** When the number was worked out: this request, the newest grade, the nightly fit (T1, M2). */
  lastComputedAt?: string | null
  computedBy?: 'request' | 'grader' | 'nightly'
  /** A job's number last produced over half its window ago: Needs you (T3). */
  stale?: boolean
  /** Why it is not checked (T6); set with state not_checked. */
  notMeasuredReason?: NotMeasuredReason
  state: PromiseHealthState
}

/** Why a number is not checked (server promise-health.ts NotMeasuredReason). */
type NotMeasuredReason =
  | 'planned'
  | 'read_failed'
  | 'empty_window'
  | 'no_user_reports'
  | 'no_signed_in_check'
  | 'too_few'
  | 'first_reads_only'
  | 'risk_unknown'
  | 'not_lately'
  | 'visits_off'
  | 'no_owner_target'

/**
 * True when a job last produced a number more than half its window ago (North Star §3.1, T3); the
 * server's promise-health.ts isStale, for the Judge header's own number. No time or no window:
 * never stale.
 */
export function isStale(lastComputedAt: string | null | undefined, windowDays: number | null | undefined, now: number = Date.now()): boolean {
  if (!lastComputedAt || !windowDays || windowDays <= 0) return false
  const t = Date.parse(lastComputedAt)
  return Number.isFinite(t) && now - t > (windowDays / 2) * 86_400_000
}

/**
 * A metric's population; an older server said it only through `audience`, and for a number not
 * counted from reports it said nothing, which is all activity.
 */
export function metricPopulation(m: Pick<PromiseHealthMetric, 'population' | 'audience'>): Population {
  return m.population ?? (m.audience === 'users' ? 'your_users' : m.audience === 'everyone' ? 'everyone' : 'all_activity')
}

export interface PromiseHealthRow {
  promise: 'N1' | 'N2' | 'N3' | 'N4' | 'N5' | 'N6' | 'N7'
  state: PromiseRowState
  /** Metrics with a value they are held to, of `total - planned`. */
  measured: number
  /** Every metric listed, planned ones included. */
  total: number
  /** Metrics nothing computes yet. Older servers omit it (then counted from the metrics). */
  planned?: number
  metrics: PromiseHealthMetric[]
}

export interface PromiseHealthData {
  projectId: string
  generatedAt: string
  freshDays: number
  /** Whose reports `promises` counts (Your users). Older servers omit it and count everyone. */
  audience?: HeatScope
  promises: PromiseHealthRow[]
  /** The same promises counted over every report. Older servers omit it (no switch then). */
  everyone?: PromiseHealthRow[]
  /** r4 P1-6: the caller is the app's owner and may set N6's targets. Older servers omit it. */
  canSetTargets?: boolean
  /**
   * Numbers estimated from code (North Star spec 2026-12-14, §1.5): beside the promises, never in
   * their metrics, so never in a state. Empty when CI never counted the app; null when the read
   * failed; older servers omit it.
   */
  predicted?: PredictedMetric[] | null
  /**
   * The app owner's supervision debt and weekly reading time (owner's console audit, 2026-12-16;
   * lib/attention.ts). Null when it could not be read; older servers omit it.
   */
  attention?: AttentionSummary | null
  /**
   * Whose voice the north-star numbers test (owner's console audit, 2026-12-16; lib/northStar.ts): the
   * baseline app and why. Null when it could not be read; older servers omit it.
   */
  baseline?: BaselineAnswer | null
  /** The relabelling of an agent's filings on this app (r5-core, _shared/relabel-note.ts); null: none, or not read. */
  relabel?: RelabelNote | null
  /**
   * Each metric's kept days, oldest first, "your users" only (console review 2026-12-18 G1; the daily
   * promise-snapshot). Null when it could not be read; older servers omit it.
   */
  trends?: Record<string, Array<{ day: string; value: number }>> | null
}

/** A number estimated from code, as the server sends it (_shared/promise-predicted.ts). */
export interface PredictedMetric {
  promise: PromiseHealthRow['promise']
  /** The kind as Code size's count names it (emptyCatch, skippedTests, …). */
  key: string
  value: number
  /** When CI counted it. */
  lastComputedAt: string
  state: 'predicted'
  source: 'predicted'
}

/** The seven promises (docs/experience/README.md) as the question each one answers about your app (ADR 0166). "Yes" is always the good answer. */
export const PROMISE_NAME: Record<PromiseHealthRow['promise'], string> = {
  N1: 'Do we know what people were trying to do?',
  N2: 'Is the app quick, and is nothing typed lost?',
  N3: 'Does everyone who reports a bug get an answer?',
  N4: 'Do we say “fixed” only when it is live?',
  N5: 'Is the app easy to use?',
  N6: 'Does a person read what AI changed?',
  N7: 'Does Mushi Mushi find the right cause?',
}

/** What each promise means, in the homepage's own words (apps/docs/lib/landing-copy.ts; promiseLines.test.ts keeps them the same). */
export const PROMISE_LINE: Record<PromiseHealthRow['promise'], string> = {
  N1: 'Start from what the person was trying to do.',
  N2: 'A sign at once, progress when it’s slow, nothing typed is lost.',
  N3: 'Every error says what happened and the next step.',
  N4: '“Fixed” only once it’s live for them.',
  N5: 'Easy to reach and read. Learned spots don’t move.',
  N6: 'Every AI change can be seen, explained and undone.',
  N7: 'Their words next to the logs and the code.',
}

const codeReports = (code: string) => `Reports of "${ebLabel(code) ?? code}"`

// Whether a first read may be named by its full breakdown words (review r7 S4, lead, on the owner's
// delegation): the committed agreement record's gate. Below it a first read names only its family;
// checked breakdowns always use the full words.

/** The breakdown count metrics and the code each counts (promise-health.ts codeCount). */
const CODE_OF_METRIC: Readonly<Record<string, EbCode>> = {
  lost_input_reports: 'con',
  dead_control_reports: 'dead',
  mismatch_reports: 'mis',
  body_reports: 'body',
  habit_reports: 'hab',
}

/**
 * A breakdown count whose first reads may not be named by the code (below the gate): the code's
 * name then covers only the checked ones, and the first reads are named by their family.
 */
function familyOnlySplit(m: PromiseHealthMetric, speciesShown: boolean): { checked: number; firstRead: number; family: string } | null {
  const code = CODE_OF_METRIC[m.id]
  const firstRead = m.detail?.first_read
  const checked = m.detail?.checked
  if (speciesShown || !code || !m.computed || m.value == null || typeof firstRead !== 'number' || typeof checked !== 'number') return null
  return { checked, firstRead, family: EB_FAMILY_LABEL[EB_FAMILY[code]] }
}

/** Each metric's name. An unknown id (a newer server) shows a neutral name, never the id. */
const METRIC_LABEL: Record<string, string> = {
  intent_share: 'Reports that say what the person was trying to do',
  journey_completion: 'Journeys finished',
  rage_clicks_per_1000_sessions: 'Rage taps per 1,000 visits',
  // Owner's recheck, 2026-12-16: ordinary visits are N2's numbers; a report only samples people already in trouble.
  visit_lcp_p75: `Time until the page showed its main content, in every visit that measured it (3 of 4 visits were at least this fast). Good is ${vitalBarWords('visit_lcp_p75')} or less`,
  visit_inp_p75: `Slowest answer to a tap in a visit, in every visit that measured it (3 of 4 visits were at least this fast). Good is ${vitalBarWords('visit_inp_p75')} or less`,
  visit_cls_p75: `How much the page jumped in a visit, in every visit that measured it (3 of 4 visits jumped this much or less). Good is ${vitalBarWords('visit_cls_p75')} or less`,
  inp_p95: 'Slowest answer to a tap, only for people who sent a report (95th percentile)',
  lcp_p75: 'Time until the page showed its main content, only for people who sent a report (75th percentile)',
  cls_p75: 'How much the page jumped, only for people who sent a report (75th percentile)',
  lost_input_reports: codeReports('con'),
  // r8 #1: it counted closes without a fix too ("Bugs repaired 149" beside Timeline's 139).
  repair_paths: 'Bugs closed: with a fix, and without one',
  reporter_told: 'Reporters told how their bug was fixed',
  closed_untold: 'User reports closed without a fix and without telling the reporter',
  dead_control_reports: codeReports('dead'),
  recovery_after_error: 'People who recovered after an error',
  self_repair_rate: 'Problems people got past on their own',
  told_fixed_before_live: 'Reporters told "fixed" before the fix was live',
  // ADR 0139: Confirmed ÷ shipped (owner's console audit, 2026-12-16).
  confirmed_after_ship: `Shipped fixes a person or a re-check confirmed since (a lower bound: acceptance checks and quiet errors count on each bug page). "Came back": the same problem was seen again after the fix went live. "${STATE_WORDS.not_seen}": something looked again and did not see it, which is not proof. "${STATE_WORDS.no_chance}": nothing has looked at all of it since`,
  mismatch_reports: codeReports('mis'),
  not_fixed_replies: 'Reporters who said "not fixed" after a fixed notice',
  comprehension_pages: 'Pages the reading check covers',
  body_reports: codeReports('body'),
  habit_reports: codeReports('hab'),
  task_time: 'Task time before and after a release',
  high_risk_unread: 'High-risk fixes merged with nobody reading the diff',
  // One fact, one place (lib/facts.ts, review 2026-12-16): not Fixes' "Shipped with no decision (all fixes)".
  held_shipped_without_person: FACTS['held.shipped_unsigned_30d'].name,
  // R4-2: a person's decision counts only when a fresh check proved it (person_verified).
  decisions_by_person: 'Fix decisions made by a verified person',
  // r4 P0-1: a "fine" on a high-risk fix is a read only after its diff was opened.
  high_risk_fine_read: 'High-risk fixes said fine after opening the diff',
  ai_vs_hand_regression: 'AI fixes that broke something after merging, against hand fixes',
  shipped_clean_by_kind: 'Kinds of report with a shipped-clean rate',
  ambiguous_veto: 'Fixes for unclear diagnoses that shipped (upper bound)',
  breakdown_coverage: 'Reports with a breakdown',
  diagnosis_agreement: 'Diagnoses the grader agreed with',
  breakdown_agreement: 'Breakdowns the grader agreed with',
  both_sides_evidence: 'Diagnoses with evidence from both sides',
  layer_trace_agreement: "Traces that agree with the reporter's cause",
  mushi_own_displays: "Mushi Mushi's own screens: open findings where numbers don't agree",
}

export function metricLabel(id: string): string {
  return METRIC_LABEL[id] ?? 'Another check'
}

/**
 * The name a row shows on the Judge page, at most five words (text walls round 3, owner
 * 2026-12-15): 7–11-word names made Promise health a wall. The full name (metricLabel) stays in the
 * tooltip and for screen readers, so the meaning is unchanged. Unlisted ids show the full name.
 */
const METRIC_SHORT: Record<string, string> = {
  intent_share: 'Reports with an intent',
  rage_clicks_per_1000_sessions: 'Rage taps / 1,000 visits',
  visit_lcp_p75: 'Page load',
  visit_inp_p75: 'Answer to a tap',
  visit_cls_p75: 'Page jumps',
  inp_p95: 'Answer to a tap, reporters only',
  lcp_p75: 'Page load, reporters only',
  cls_p75: 'Page jumps, reporters only',
  repair_paths: 'Bugs closed, fix or not',
  reporter_told: 'Reporters told the fix',
  // Review 2026-12-16: "Closed, no fix, untold" was telegraphic.
  closed_untold: 'Closed without a fix or a word',
  recovery_after_error: 'Recovered after an error',
  self_repair_rate: 'Got past it alone',
  told_fixed_before_live: 'Told "fixed" before live',
  confirmed_after_ship: 'Confirmed after shipping',
  not_fixed_replies: '"Not fixed" replies',
  comprehension_pages: 'Pages reading-checked',
  task_time: 'Task time, before / after',
  high_risk_unread: 'High-risk merged unread',
  held_shipped_without_person: FACTS['held.shipped_unsigned_30d'].name,
  decisions_by_person: 'Decisions by a verified person',
  high_risk_fine_read: 'High-risk "fine" after reading',
  ai_vs_hand_regression: 'AI vs hand: broke something',
  shipped_clean_by_kind: 'Clean-ship rate by kind',
  ambiguous_veto: 'Unclear diagnoses shipped',
  diagnosis_agreement: 'Grader agreed: diagnoses',
  breakdown_agreement: 'Grader agreed: breakdowns',
  both_sides_evidence: 'Evidence from both sides',
  layer_trace_agreement: 'Traces match the reporter',
  mushi_own_displays: 'Own screens: mismatches',
}

export function metricShortLabel(id: string): string {
  return METRIC_SHORT[id] ?? metricLabel(id)
}

/**
 * A state-and-reason line ("Not measured: nothing to count in the last 7 days") as a compact chip:
 * the state word and a short reason ("none in 7 d"). The full words stay in the chip's tooltip and
 * for screen readers (#1495 T6: the reason never leaves the screen). Null when the text is not a
 * state line; an unknown reason keeps its own words.
 */
const REASON_SHORT: ReadonlyArray<readonly [RegExp, string]> = [
  // Review 2026-12-16: short, in words: "7 days", never "7 d".
  [/^nothing to count in the last (\d+) days$/, 'none in $1 days'],
  [/^no reports from your users in (\d+) days$/, 'no user reports in $1 days'],
  [/^no graded reports from your users in (\d+) days$/, 'no graded user reports in $1 days'],
  [/^no value in the last (\d+) days$/, 'no value in $1 days'],
  [/^no value from the nightly run lately$/, 'no nightly value lately'],
  [/^the nightly run has nothing stored yet$/, 'nightly run empty'],
  [/^it could not be read just now$/, 'read failed'],
  [/^too few fixes watched on each side to compare$/, 'too few to compare'],
  [/^only first reads, which nobody has checked yet$/, 'first reads only'],
  [/^the newest row is over (.+) old$/, 'newest row over $1 old'],
  [/^no target set by the owner$/, 'no target set'],
]

export function compactReason(text: string): { state: string; reason: string } | null {
  const m = /^(Not measured|Not checked|Needs you|Stale|Planned): (.+)$/.exec(text)
  if (!m) return null
  const [, state, rest] = m
  for (const [re, short] of REASON_SHORT) if (re.test(rest!)) return { state: state!, reason: rest!.replace(re, short) }
  return { state: state!, reason: rest! }
}

const pct = (v: number) => `${Math.round(v * 100)}%`

export function isPlanned(m: PromiseHealthMetric): boolean {
  return m.planned ?? !m.computed
}

/**
 * Numbers that only mean something against their total: when the server sent no total (its read
 * failed or an older server), they say so instead of "of 0".
 */
const TOTAL_REQUIRED: ReadonlySet<string> = new Set(['mushi_own_displays', 'held_shipped_without_person', 'ai_vs_hand_regression', 'rage_clicks_per_1000_sessions', 'ambiguous_veto'])
const NO_TOTAL = 'Not checked: the total was not read'
/** A row under the section's one sentence on why (noUserReportsLine): short, and still says why. */
const NOT_MEASURED_NO_USER_REPORTS = 'Not measured: no user reports'

/** "180 ms", "2.4 s": a wait as people say it. */
export function msWords(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`
}

/** The page vitals of ordinary visits (end_user_sessions), not of reports. */
export function isVisitVital(id: string): boolean {
  return id === 'visit_lcp_p75' || id === 'visit_inp_p75' || id === 'visit_cls_p75'
}

/** ", from 151 of 206 visits" or ", from 8 reports": what a wait or a jump was measured on. */
function fromWords(m: PromiseHealthMetric): string {
  if (m.of == null) return ''
  if (!isVisitVital(m.id)) return `, from ${m.of} ${m.of === 1 ? 'report' : 'reports'}`
  const all = m.detail?.all_sessions
  const of = typeof all === 'number' ? ` of ${all.toLocaleString('en-US')}` : ''
  return `, from ${m.of.toLocaleString('en-US')}${of} ${m.of === 1 && !of ? 'visit' : 'visits'}`
}

/**
 * The fixes nobody confirmed, in words (owner's recheck, 2026-12-16: "5 of 74" read as 69 failures):
 * "6 came back · 43 checked, not seen again · 20 too new to check" (lib/facts.ts STATE_WORDS). Null for any other number and from an
 * older server.
 */
export function unconfirmedWords(m: Pick<PromiseHealthMetric, 'id' | 'detail'>): string | null {
  if (m.id !== 'confirmed_after_ship') return null
  const words = ([['came_back', CAME_BACK.words], ['not_seen', stateWord('not_seen')], ['no_chance', stateWord('no_chance')]] as const)
    .flatMap(([key, label]) => (m.detail?.[key] ? [`${m.detail[key]} ${label}`] : []))
  return words.join(' · ') || null
}

/**
 * The value in words: "3 of 56 (5%)", "0 of 3 diagnosed", "9", or "No value in 7 days". Below the
 * first-read gate a breakdown count's number is its checked reports only (review r7 S4).
 */
export function metricValue(m: PromiseHealthMetric, speciesShown: boolean = FIRST_READ_SPECIES_SHOWN, opts: { noUserReportsSaid?: boolean } = {}): string {
  if (!m.computed) return ''
  const familyOnly = familyOnlySplit(m, speciesShown)
  if (familyOnly) return m.of != null ? `${familyOnly.checked} checked, out of ${m.of} with a breakdown` : `${familyOnly.checked} checked`
  // Review r7: an audience with no reports, and N4's own displays without a signed-in check, are not measured.
  // Review r8 #28: when the section already said why (noUserReportsLine), the row says it short.
  // Review r9 #28: a bare "Not measured" ×9 did not say why where it stood; the short reason does.
  if (noUserReports(m)) return opts.noUserReportsSaid ? NOT_MEASURED_NO_USER_REPORTS : `Not measured: no reports from your users in ${m.windowDays ?? 7} days`
  if (m.value == null && m.id === 'mushi_own_displays' && m.detail?.signed_in_checks === 0) return 'Not measured: needs a signed-in Screens check'
  // M5 (T6): never a bare "Not measured"; the server says why, and an older server's answer is read for it.
  if (m.value == null) return notMeasuredWords(m)
  // A number whose total was not read is not shown against a made-up 0 (review r7, r7-gates' guard).
  if (m.of == null && TOTAL_REQUIRED.has(m.id)) return NO_TOTAL
  if (m.id === 'mushi_own_displays') return `${m.value} open, from ${m.of} ${m.of === 1 ? 'finding' : 'findings'} in the newest signed-in check`
  const fact = metricFact(m)
  if (fact) return factWords(fact.id, fact.value)
  if (m.id === 'repair_paths') {
    // The bugs with a fix lead: the Timeline's "Bugs with a fix, last 30 days", by one server rule
    // (report-repair.ts withFixInWindow, r8 #1). A dismissal is repair path "none" (docs/experience/repair.md).
    const withFix = m.detail?.with_fix ?? (m.detail?.agent_fix ?? 0) + (m.detail?.owner_fix ?? 0)
    const without = m.detail?.none ?? Math.max(0, m.value - withFix)
    return `${withFix} with a fix · ${without} closed without one`
  }
  if (m.id === 'high_risk_unread') {
    // Unread shipped fixes with no review contract and no file list: their risk is unknown (review r3).
    const base = m.of != null ? `${m.value} of ${m.of}` : `${m.value}`
    const unknown = m.detail?.unclassified ?? 0
    return unknown > 0 ? `${base} · risk unknown for ${unknown} unread ${unknown === 1 ? 'fix' : 'fixes'}` : base
  }
  // ADR 0139: a lower bound (the acceptance-check and quiet-signal routes are counted on the bug page only).
  if (m.id === 'confirmed_after_ship' && m.unit === 'share') {
    // A count, never "at least 0%" (live walk 2026-12-16): the lower bound is in the name's tooltip.
    const confirmed = m.detail?.confirmed ?? 0
    const split = unconfirmedWords(m)
    return m.of != null ? `${confirmed} of ${m.of} shipped fixes confirmed so far${split ? ` · ${split}` : ''}` : `${confirmed} confirmed so far`
  }
  if (m.id === 'high_risk_fine_read' && m.unit === 'share') {
    const ack = m.detail?.acknowledged ?? 0
    const base = m.of != null ? `${pct(m.value)} of ${m.of}` : pct(m.value)
    return ack > 0 ? `${base} · ${ack} said fine without opening the diff` : base
  }
  if (m.id === 'decisions_by_person' && m.unit === 'share') {
    // R4-2: console decisions nobody proved, and an AI agent's own account, are not a person's; say how many.
    const unverified = m.detail?.console_unverified ?? 0
    const agent = m.detail?.agent ?? 0
    const base = m.of != null ? `${pct(m.value)} of ${m.of}` : pct(m.value)
    const parts = [base]
    if (unverified > 0) parts.push(`${unverified} from the console, not verified`)
    if (agent > 0) parts.push(`${agent} by an agent account (Claude)`)
    return parts.join(' · ')
  }
  switch (m.unit) {
    case 'share':
      return m.of != null ? `${pct(m.value)} of ${m.of}` : pct(m.value)
    case 'rate':
      if (m.id === 'ai_vs_hand_regression') {
        const hand = m.detail?.hand_rate
        return `AI ${pct(m.value)} of ${m.of} · hand ${hand == null ? 'no fixes watched' : pct(hand)}`
      }
      if (m.id === 'rage_clicks_per_1000_sessions') {
        // A count per 1,000 visits, not a share; no target yet (decision D26). `of` is the visits whose
        // SDK counted rage taps, said against every visit this week as Signals says it (review r8 #13).
        if (m.of == null) return NO_TOTAL
        const visits = m.of
        const all = m.detail?.all_sessions
        const of = typeof all === 'number' ? ` of ${all.toLocaleString('en-US')}` : ''
        return `${m.value}, from ${visits.toLocaleString('en-US')}${of} ${visits === 1 && !of ? 'visit' : 'visits'} that count rage taps (no target yet)`
      }
      if (m.id === 'ambiguous_veto') {
        const confident = m.detail?.confident_rate
        return `at most ${pct(m.value)} of ${m.of}, against ${confident == null ? 'no' : pct(confident)} when clear`
      }
      return pct(m.value)
    case 'kinds':
      return `${m.value}`
    case 'ms':
      return `${msWords(m.value)}${fromWords(m)}`
    case 'score':
      return `${m.value.toFixed(2)}${fromWords(m)}`
    default:
      return m.of != null ? `${m.value} of ${m.of}` : `${m.value}`
  }
}

/**
 * Why no visit carries this page vital. Live walk 2026-12-17: "Answer to a tap" told an app on the
 * newest SDK to update it, when its visits were measured and nobody had tapped.
 */
export function visitVitalMissing(m: Pick<PromiseHealthMetric, 'id' | 'detail' | 'windowDays'>): string {
  if (m.detail?.all_sessions === 0) return `no visits in ${m.windowDays ?? 7} days`
  if ((m.detail?.measured ?? 0) === 0) return 'only websites on @mushi-mushi/web 1.48 or later send it'
  return m.id === 'visit_inp_p75' ? 'nobody tapped in the visits measured' : 'the browsers of these visits do not measure it'
}

/** The reason a number counted from visits has no value while the app's switch is off (CountVisitsOffNotice). */
export const VISITS_OFF = 'Count visits is switched off'

/** "Produced lately" (server FRESH_DAYS), in words. */
const FRESH_WORDS = '7 days'

/**
 * Why a computed number has no value, in words (T6). An older server sends no reason: an empty
 * total then reads as nothing to count, anything else as a read with no value lately.
 */
function notMeasuredWords(m: PromiseHealthMetric): string {
  const days = m.windowDays ?? 7
  if (isVisitVital(m.id) && m.of === 0) return `Not measured: ${visitVitalMissing(m)}`
  const reason = m.notMeasuredReason ?? (m.audience === 'users' && m.reports === 0 ? 'no_user_reports' : m.of === 0 ? 'empty_window' : 'not_lately')
  switch (reason) {
    case 'visits_off':
      return `Not measured: ${VISITS_OFF}`
    case 'read_failed':
      return 'Not checked: it could not be read just now'
    case 'no_user_reports':
      return m.id === 'breakdown_agreement'
        ? `Not measured: no graded reports from your users in ${days} days`
        : `Not measured: no reports from your users in ${days} days`
    case 'no_signed_in_check':
      return 'Not measured: needs a signed-in Screens check'
    case 'empty_window':
      return m.windowDays ? `Not measured: nothing to count in the last ${days} days` : 'Not measured: the nightly run has nothing stored yet'
    case 'planned':
      return 'Planned: nothing computes it yet'
    default:
      return m.windowDays ? `Not checked: no value in the last ${days} days` : 'Not checked: no value from the nightly run lately'
  }
}

/**
 * When a job last worked the number out, for the grader's and the nightly numbers (M2): "last
 * graded 10 Dec", "last run 14 Dec". Null for a number counted when the page asked (the section
 * says that once) and for an older server.
 */
function metricComputed(m: PromiseHealthMetric): string | null {
  if (!m.computed || !m.lastComputedAt || !m.computedBy || m.computedBy === 'request') return null
  return `${m.computedBy === 'grader' ? 'last graded' : 'last run'} ${consoleDate(m.lastComputedAt) || m.lastComputedAt}`
}

/**
 * Why a number that has a value is still not checked, or why it needs you though it meets its bar
 * (stale, T3). Null when the value says it already (risk unknown) or there is nothing to add.
 */
export function metricNote(m: PromiseHealthMetric): string | null {
  if (!m.computed) return null
  // r4 P1-6: the owner's number with no target is never a quiet "measured, no target".
  if (m.notMeasuredReason === 'no_owner_target') return 'Needs you: no target set by the owner'
  if (m.stale && m.state === 'needs_you') {
    const when = metricComputed(m) ?? 'not worked out lately'
    return m.computedBy === 'grader' && m.windowDays
      ? `Stale: ${when}, more than half its ${m.windowDays} days ago`
      : `Stale: ${when}, and it should run every night`
  }
  if (m.state !== 'not_checked' || m.value == null) return null
  switch (m.notMeasuredReason) {
    case 'too_few':
      return isVisitVital(m.id) ? 'Not checked: too few visits measured yet' : 'Not checked: too few fixes watched on each side to compare'
    case 'first_reads_only':
      return 'Not checked: only first reads, which nobody has checked yet'
    case 'not_lately':
      return `Not checked: the newest row is over ${FRESH_WORDS} old`
    default:
      return null
  }
}

/**
 * What a number found, said as a finding rather than a target (review r4 P1-9): the shipped rate of
 * fixes for unclear diagnoses beside the clear one. Within 5 points means Stage 2's "unclear" holds
 * nothing back. Null when there is nothing to say.
 */
export function metricFinding(m: PromiseHealthMetric): string | null {
  if (m.id !== 'ambiguous_veto' || m.value == null) return null
  const clear = m.detail?.confident_rate
  if (clear == null) return null
  const gap = Math.abs(m.value - clear)
  return gap <= 0.05
    ? `Finding: fixes for unclear diagnoses ship about as often as for clear ones (${pct(m.value)} against ${pct(clear)}), so "unclear" holds nothing back`
    : `Finding: fixes for unclear diagnoses ship ${m.value < clear ? 'less' : 'more'} often than for clear ones (${pct(m.value)} against ${pct(clear)})`
}

/** A report number over "Your users" with no user reports in its window (not the grader's agreement). */
function noUserReports(m: PromiseHealthMetric): boolean {
  return m.computed && m.value == null && m.audience === 'users' && m.reports === 0 && m.id !== 'breakdown_agreement'
}

/**
 * Review r8 #28: "Not measured: no reports from your users in 7 days" stood under 8 numbers. The
 * section says it once, with the next step; each of those rows then reads "Not measured". Null when
 * no number is in that state. Reports your team, agents and Mushi Mushi's checks filed are left out
 * of Your users on purpose (Home's switch): the sentence says where they are counted.
 */
export function noUserReportsLine(promises: readonly PromiseHealthRow[], opts: { canSwitch?: boolean } = {}): string | null {
  const rows = promises.flatMap((p) => p.metrics).filter((m) => !isPlanned(m) && noUserReports(m))
  if (rows.length === 0) return null
  const days = [...new Set(rows.map((m) => m.windowDays ?? 7))]
  const window = days.length === 1 ? `in the last ${days[0]} days` : 'in their windows'
  const n = rows.length
  const next = opts.canSwitch === false ? '' : ' Choose Everyone to count reports from your team, agents and checks too.'
  return `No reports from your users ${window}, so ${n === 1 ? '1 number that counts reports is' : `${n} numbers that count reports are`} not measured.${next}`
}

/**
 * How a breakdown number splits into first reads (Stage 1's quick sort, nobody checked it) and
 * checked breakdowns (review r3 P0-1.3): "first read 5 · checked 1". Empty when the metric has no
 * split or nothing to split. The grader's breakdown agreement also says when most of what it
 * graded were first reads.
 */
export function metricSplit(m: PromiseHealthMetric, speciesShown: boolean = FIRST_READ_SPECIES_SHOWN): string {
  // Below the first-read gate a first read names only its family (review r7 S4).
  const familyOnly = familyOnlySplit(m, speciesShown)
  if (familyOnly) return familyOnly.firstRead > 0 ? `+ ${familyOnly.firstRead} first ${familyOnly.firstRead === 1 ? 'read' : 'reads'} sorted only as ${familyOnly.family}` : ''
  const firstRead = m.detail?.first_read
  const checked = m.detail?.checked
  if (!m.computed || m.value == null || typeof firstRead !== 'number' || typeof checked !== 'number') return ''
  if (firstRead + checked === 0) return ''
  const split = `first read ${firstRead} · checked ${checked}`
  return m.id === 'breakdown_agreement' && firstRead > checked ? `${split} · most are first reads` : split
}

/**
 * What the window and scope are, said once per row; a number counted from reports also says how
 * many it rests on and whose they are ("12 reports from your users").
 */
export function metricScope(m: PromiseHealthMetric): string {
  if (!m.computed) return ''
  // M1 (T2): whose rows, always first; the same number over two populations never shows unlabelled.
  // r4 P0-3: one function says it (population.ts), with what the window counts back from.
  const parts: string[] = [populationWords(metricPopulation(m), { allApps: m.allApps })]
  parts.push(windowWords(m.windowDays, m.windowFrom))
  if (m.audience && typeof m.reports === 'number' && m.reports > 0) {
    const what = m.id === 'breakdown_agreement' ? (m.reports === 1 ? 'graded report' : 'graded reports') : m.reports === 1 ? 'report' : 'reports'
    // Whose reports is said first (the population), so the count does not say it again.
    parts.push(`${m.reports.toLocaleString('en-US')} ${what}`)
  }
  const computed = metricComputed(m)
  if (computed) parts.push(computed)
  return parts.join(', ')
}

/** GET …/promise-owner: the owner's side of the promise numbers, read apart from promise-health (PR 5). */
export interface PromiseOwnerData {
  attention: AttentionSummary | null
  baseline: BaselineAnswer | null
  /** Absent from an older server. */
  relabel?: RelabelNote | null
}

/** When the relabelling ran on this app, and how many of its reports moved from your team to agents. */
export interface RelabelNote {
  at: string
  moved: number
}

/** How long after the relabelling the pages say why their counts fell. */
const RELABEL_NOTE_DAYS = 30

/**
 * "On 18 Dec, 58 reports an agent filed moved from Your team to Agents. Counts fell because of that
 * correction." (r5-core and the lead, 2026-12-17: a drop must never read as an improvement.) Null outside
 * the 30 days, or with nothing moved.
 */
export function relabelWords(note: RelabelNote | null | undefined, now: number): string | null {
  if (!note || note.moved <= 0) return null
  const at = Date.parse(note.at)
  if (!Number.isFinite(at) || now - at > RELABEL_NOTE_DAYS * 86_400_000 || at > now) return null
  const day = consoleDate(at, { now: new Date(now) })
  const n = note.moved === 1 ? '1 report an agent filed' : `${note.moved.toLocaleString('en-US')} reports an agent filed`
  return `On ${day}, ${n} moved from Your team to Agents. Counts fell because of that correction.`
}

/** The promise-owner path for an app, or null with no app. */
export function promiseOwnerPath(projectId: string | null): string | null {
  return projectId ? `/v1/admin/projects/${projectId}/promise-owner` : null
}

/**
 * The promise numbers with the owner's side joined in once it arrives (PR 5: the tiles draw from
 * promise-health alone and never wait on the debt). Null while promise-health has not answered.
 */
export function withOwner(data: PromiseHealthData | null | undefined, owner: PromiseOwnerData | null | undefined): PromiseHealthData | null {
  if (!data) return null
  return owner ? { ...data, attention: owner.attention, baseline: owner.baseline, relabel: owner.relabel ?? null } : data
}
