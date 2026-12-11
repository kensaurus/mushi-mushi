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
 */

import { EB_FAMILY, EB_FAMILY_LABEL, ebLabel, type EbCode } from './experienceBreakdown'
import type { HeatScope } from './experienceView'
import type { StatusWordState } from './statusWords'
import { FIRST_READ_SPECIES_SHOWN } from './firstReadAgreement'

/** One metric's state. */
type PromiseHealthState = 'ok' | 'needs_you' | 'not_checked'
/**
 * One promise's state (D15 rev 2, lead on the owner's delegation, 2026-12-10), from its computed
 * metrics only: a planned metric is listed but never counted. Needs you when any computed metric
 * misses its bar; OK when every computed one is OK; Partly checked when some are OK and the rest
 * have no value yet; Not checked when none has one.
 */
export type PromiseRowState = PromiseHealthState | 'partly_checked'

export interface PromiseHealthMetric {
  id: string
  computed: boolean
  /** Nothing computes it yet: listed, never counted. Older servers omit it (then `!computed`). */
  planned?: boolean
  unit: 'share' | 'count' | 'rate' | 'kinds' | 'ms'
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
  state: PromiseHealthState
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
}

/** The seven promises in plain words (docs/experience/README.md). */
export const PROMISE_NAME: Record<PromiseHealthRow['promise'], string> = {
  N1: 'Intent first',
  N2: 'Keep the time span',
  N3: 'Seams show, breakage hands control back',
  N4: 'Displays agree with reality',
  N5: 'Respect body and habit',
  N6: 'People keep their judgement',
  N7: 'Join what was felt with what was seen',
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
  inp_p95: 'Slowest response to a tap, in reports (95th percentile)',
  lost_input_reports: codeReports('con'),
  // r8 #1: it counted closes without a fix too ("Bugs repaired 149" beside Timeline's 139).
  repair_paths: 'Bugs closed: with a fix, and without one',
  reporter_told: 'Reporters told how their bug was fixed',
  closed_untold: 'User reports closed without a fix and without telling the reporter',
  dead_control_reports: codeReports('dead'),
  recovery_after_error: 'People who recovered after an error',
  self_repair_rate: 'Problems people got past on their own',
  told_fixed_before_live: 'Reporters told "fixed" before the fix was live',
  mismatch_reports: codeReports('mis'),
  not_fixed_replies: 'Reporters who said "not fixed" after a fixed notice',
  comprehension_pages: 'Pages the reading check covers',
  body_reports: codeReports('body'),
  habit_reports: codeReports('hab'),
  task_time: 'Task time before and after a release',
  high_risk_unread: 'High-risk fixes merged with nobody reading the diff',
  held_shipped_without_person: "Held fixes shipped without a person's decision",
  // R4-2: a person's decision counts only when a fresh check proved it (person_verified).
  decisions_by_person: 'Fix decisions made by a verified person',
  ai_vs_hand_regression: 'AI fixes that came back, against hand fixes',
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
  if (m.value == null) return m.of === 0 ? 'Nothing measured yet' : 'No value lately'
  // A number whose total was not read is not shown against a made-up 0 (review r7, r7-gates' guard).
  if (m.of == null && TOTAL_REQUIRED.has(m.id)) return NO_TOTAL
  if (m.id === 'mushi_own_displays') return `${m.value} open, from ${m.of} ${m.of === 1 ? 'finding' : 'findings'} in the newest signed-in check`
  if (m.id === 'held_shipped_without_person') return `${m.value} of ${m.of} fixes shipped`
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
      return m.of != null ? `${Math.round(m.value)} ms, from ${m.of} ${m.of === 1 ? 'report' : 'reports'}` : `${Math.round(m.value)} ms`
    default:
      return m.of != null ? `${m.value} of ${m.of}` : `${m.value}`
  }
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
 * What a promise's row says beside its status word (D15 rev 2): how many of its computed numbers
 * were checked, and how many are planned. An OK row says only how many are planned.
 */
export function promiseCount(p: PromiseHealthRow): string {
  const planned = p.planned ?? p.metrics.filter(isPlanned).length
  const computed = p.total - planned
  const plannedWords = planned > 0 ? `${planned} planned` : ''
  if (computed === 0 || p.state === 'ok') return plannedWords
  return [`${p.measured} of ${computed} checked`, plannedWords].filter(Boolean).join(' · ')
}

/**
 * What the window and scope are, said once per row; a number counted from reports also says how
 * many it rests on and whose they are ("12 reports from your users").
 */
export function metricScope(m: PromiseHealthMetric): string {
  if (!m.computed) return ''
  const parts: string[] = []
  if (m.windowDays) parts.push(`last ${m.windowDays} days`)
  else parts.push('nightly')
  if (m.allApps) parts.push('all apps')
  if (m.audience && typeof m.reports === 'number' && m.reports > 0) {
    const what = m.id === 'breakdown_agreement' ? (m.reports === 1 ? 'graded report' : 'graded reports') : m.reports === 1 ? 'report' : 'reports'
    parts.push(`${m.reports.toLocaleString('en-US')} ${what}${m.audience === 'users' ? ' from your users' : ''}`)
  }
  return parts.join(', ')
}

/**
 * The console's status word for a state. Partly checked says "Not checked" (the shared words,
 * statusWords.ts, retire "Partly checked"; "ran only in part" is Not checked there), and the row's
 * "N of M checked" (promiseCount) says how much was.
 */
export function statusFor(state: PromiseRowState, blocking = false): StatusWordState {
  if (state === 'needs_you') return blocking ? 'blocks' : 'needs_you'
  if (state === 'partly_checked') return 'not_checked'
  return state
}
