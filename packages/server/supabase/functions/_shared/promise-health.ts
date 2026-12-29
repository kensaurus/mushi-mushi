/**
 * FILE: packages/server/supabase/functions/_shared/promise-health.ts
 * PURPOSE: Promise health (owner's review 2026-12-09, P1-8; ADR 0131): for each of the seven
 *          promises N1–N7, each metric in docs/experience/promise-map.md with its current value
 *          and whether it produced a value in the last 7 days. A metric nothing computes yet is
 *          listed as such, never shown as checked.
 *
 *          This is the "did it produce a value lately" check the promise map asks for. CI has no
 *          database, so `pnpm check:promise-map` checks only that each metric names where it is
 *          computed; GET /v1/admin/projects/:id/promise-health (api/routes/promise-health.ts) runs
 *          the rest against live data.
 *
 *          State per metric:
 *            not_checked  nothing computes it yet (then it is also `planned`), its read failed, or its window had nothing
 *                         to measure (no reports, no grades…), or it has a value it cannot yet be
 *                         held to (too few watched fixes);
 *            needs_you    it has a bar and its value over its own window missed it (below),
 *                         however old the newest row: a miss in 30 days is a miss;
 *            ok           it has a value, met its bar (or has none), and produced it lately.
 *          A measured zero is a value: 0 of 40 reports with an intent is 0%, Needs you, not
 *          Not checked (docs/experience/confidence.md: a zero says whether it was measured).
 *          "Produced lately" means the window had something to measure (the denominator's
 *          newest row), never that the numerator was non-zero.
 *
 *          State per promise (D15 rev 2, lead on the owner's delegation, 2026-12-10), from its
 *          computed metrics' states. A planned metric (nothing computes it yet) stays listed and
 *          says "Planned", but is left out of the count: under rev 1 no promise could ever read OK.
 *            needs_you       any computed metric misses its bar (wins over everything);
 *            ok              every computed metric is ok (the row also says how many are planned);
 *            partly_checked  some computed metrics are ok and none needs you;
 *            not_checked     no computed metric has a value it is held to, or none is computed.
 *
 *          Breakdown counts (review r3 P0-1.3): most breakdowns are Stage 1's first reads (an
 *          unchecked quick sort, κ 0.52 against people). Each count of a breakdown code, the
 *          breakdown coverage and the grader's breakdown agreement carry their split
 *          (`detail.first_read`, `detail.checked`); a count is held only to its checked rows, so a
 *          count made of first reads alone reads Not checked, with its numbers still shown.
 *
 *          Bars, each from a rule already written down:
 *            - breakdown coverage and intent share: at least 80% of the last 7 days' reports
 *              (the owner's review P0-1 "done" bar);
 *            - the grader agreeing with the diagnosis: at least 80% of the last 14 days' grades,
 *              the Judge page's own target (judge-agreement.ts);
 *            - a reporter told "fixed" before the fix was live: none (N4, notifications.ts);
 *            - an end user's report closed without a fix and without a word to the reporter: none
 *              (owner's review 2026-12-09);
 *            - a high-risk fix merged with nobody reading its diff: none (ADR 0132);
 *            - a fix the AI review held (hold or "fix first") shipped inside a batch with no
 *              person's hold decision from a console session on that head before it shipped,
 *              30 days: none (review r3, D22; fold-holds.ts heldShipsWithoutPerson);
 *            - AI fixes regress no more often than fixes people made by hand, once each side has
 *              MIN_WATCHED fixes the regression watch followed; Not checked before that;
 *            - Stage 2's ambiguous veto: Needs you when the nightly fit says its evidence no
 *              longer holds (ADR 0134, "Evidence for the ambiguous refusal");
 *            - Mushi Mushi's own displays (N4, review r7 S1): open findings of "numbers don't
 *              agree" from the newest signed-in Screens check of the Mushi Mushi app itself: none.
 *
 *          Whose reports (review r7 S2): every number counted from reports (intent share, the
 *          slowest tap, each breakdown count, breakdown coverage, the grader's breakdown
 *          agreement) is counted over one audience, Home's "Your users / Everyone": Your users is
 *          the stored `reporter_kind` end_user only, the Bugs list's `reporter_kind=end_user`
 *          (apps/admin experienceView.ts inHeatScope); Everyone is every report. Your users is the
 *          default. Such a metric says which audience it counts and how many of that audience's
 *          reports the window had (`audience`, `reports`), so an audience with no reports reads
 *          "not measured", never 0%. The diagnosis agreement stays the Judge page's header number
 *          (every grade), and the other numbers are about fixes, repairs or sessions, not reports.
 *
 *          Who, when and why (review 2026-12-14 M1, M2, M5; North Star G3, T1, T3, T6): every metric
 *          says whose rows it counts (`population`: your_users or everyone, never left to the
 *          screen around it), how many it rests on (`n`), and when it was worked out
 *          (`lastComputedAt`: this request for a number counted now, the newest grade for the
 *          grader's numbers, the fit for the nightly ones; never the page load). A number a job
 *          works out is stale when its job last produced it more than half its window ago
 *          (`isStale`; the grader's 14 days: 7, a nightly fit: NIGHTLY_STALE_DAYS), and a stale
 *          number is never OK. A nightly job that stopped is Needs you. The grader only grades new
 *          reports, so its old number is Not checked unless it misses its bar (2026-12-30). Every metric that is not checked says why
 *          (`notMeasuredReason`).
 *
 * Pure: no Deno, database or zod imports. The reads are in promise-health-db.ts.
 */

import { isInferred } from './report-provenance.ts'
import type { AmbiguousRefusalEvidence } from './fix-outcome-strata.ts'
import { aggregateBreakdownCoverage } from './experience-read.ts'
import { heldShipsWithoutPerson, type HeldShipRow } from './fold-holds.ts'
import { diagnosisAgreement, JUDGE_AGREEMENT_BAR, type JudgeGradeRow } from './judge-agreement.ts'
import { withFixInWindow } from './report-repair.ts'
import type { LookedAgain } from './looked-again.ts'

export const PROMISE_IDS = ['N1', 'N2', 'N3', 'N4', 'N5', 'N6', 'N7'] as const
export type PromiseId = (typeof PROMISE_IDS)[number]
/** One metric's state. */
export type HealthState = 'ok' | 'needs_you' | 'not_checked'
/** One promise's state: a metric's, or partly checked (some metrics OK, the rest without a value). */
export type PromiseState = HealthState | 'partly_checked'

const DAY_MS = 86_400_000
/** "Produced a value lately" means within this many days. */
export const FRESH_DAYS = 7
/** Coverage bars (breakdowns, intents). */
export const COVERAGE_BAR = 0.8
/** Each side needs this many watched fixes before AI and hand regression rates are compared. */
export const MIN_WATCHED = 10

/**
 * Whose reports a report-based number counts: `users` (the stored reporter_kind end_user, Home's
 * "Your users") or `everyone`.
 */
export type ReportAudience = 'users' | 'everyone'

/**
 * Home's audience rule, server side (apps/admin experienceView.ts inHeatScope is the console's
 * copy): Everyone keeps every report; Your users keeps the stored reporter_kind end_user only,
 * never a kind derived again here, so a number matches the Bugs list's `reporter_kind=end_user`.
 * Neither counts a finding worked out from code or settings (known_by inferred, ADR 0143): nobody ran
 * into it, so it says nothing about a promise. It has its own count, `readInCode`.
 */
export function inAudience(kind: string | null | undefined, audience: ReportAudience): boolean {
  return audience === 'everyone' || kind === 'end_user'
}

/**
 * Whose rows a number counts (North Star §4, corrected in review r4 P0-3, 2026-12-15):
 *   your_users    reports your app's users sent, or the repairs of them
 *   everyone      every report: your users', your team's, agents' and Mushi Mushi's checks
 *   all_activity  not counted from reports at all (fixes, decisions, visits, checks): all of it
 */
export type Population = 'your_users' | 'everyone' | 'all_activity'
/**
 * What the window counts back from (review r4 P0-3: "closed in 30 days" and "reported in 30 days" are
 * different windows over the same reports, and said apart).
 */
export type WindowFrom = 'reported' | 'visited' | 'repaired' | 'told' | 'closed' | 'shipped' | 'decided' | 'graded' | 'checked' | 'fitted'
/** What worked a number out: this request, the grader (judge-batch), or the nightly fit. */
export type ComputedBy = 'request' | 'grader' | 'nightly'
/**
 * Why a metric is not checked (T6: never a bare "Not measured"):
 *   planned             nothing computes it yet;
 *   read_failed         its read failed;
 *   empty_window        its window had nothing to count;
 *   no_user_reports     counted over Your users, who sent no reports in the window;
 *   no_signed_in_check  N4's own displays: no signed-in Screens check of the Mushi Mushi app;
 *   too_few             it has a value it cannot be held to yet (too few watched fixes, or fewer
 *                       than VISIT_MIN_MEASURED measured visits);
 *   first_reads_only    a breakdown count with no checked breakdown behind it lately;
 *   risk_unknown        unread shipped fixes whose risk nobody knows;
 *   not_lately          its newest row is older than FRESH_DAYS;
 *   visits_off          "Count visits" is off for the app, so no visit is stored to count from;
 *   no_owner_target     its target is the owner's to set, and the owner has not (r4 P1-6). Its state
 *                       is needs_you: an owner's number with no target is not "fine".
 */
export type NotMeasuredReason =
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

/** A nightly number is stale after this many days: two nightly runs missed. */
export const NIGHTLY_STALE_DAYS = 2

/**
 * True when a number's job last produced it more than half its window ago (North Star §3.1:
 * `now - last_computed_at > window / 2`). No time, or no window: never stale (nothing to say).
 */
export function isStale(lastComputedAt: string | null, windowDays: number | null, now: number): boolean {
  if (!lastComputedAt || !windowDays || windowDays <= 0) return false
  const t = Date.parse(lastComputedAt)
  return Number.isFinite(t) && now - t > (windowDays / 2) * DAY_MS
}

/** One metric of a promise. `value` is a share (0..1), a count or a rate, as `unit` says. */
export interface PromiseMetric {
  id: string
  /** False: nothing computes this metric yet (the promise map says "not computed yet"). */
  computed: boolean
  /**
   * True exactly when `computed` is false: the metric is planned. It stays on the list but never
   * counts for or against its promise (D15 rev 2).
   */
  planned: boolean
  /** `score`: a unitless measure such as layout shift (owner's console audit, 2026-12-16). */
  unit: 'share' | 'count' | 'rate' | 'kinds' | 'ms' | 'score'
  value: number | null
  /** What a share or count is out of (reports diagnosed, fixes shipped…); null when not one. */
  of: number | null
  /** The window the value covers, in days; null for a nightly table. */
  windowDays: number | null
  /** The newest row behind the value; null when there was none. */
  lastAt: string | null
  /** True when `lastAt` is within the last FRESH_DAYS days. */
  producedLately: boolean
  /** Read across every app, not only this one (the nightly fit is global). */
  allApps?: boolean
  /** Extra numbers the row shows (by path, by side…). */
  detail?: Record<string, number | null>
  /** A number counted from reports: whose reports it counts (review r7 S2). */
  audience?: ReportAudience
  /** With `audience`: how many of that audience's reports the window had (0: not measured). */
  reports?: number
  /** Whose rows it counts, always set (T1). Report numbers follow `audience`. */
  population: Population
  /** What the window counts back from (r4 P0-3). */
  windowFrom: WindowFrom
  /**
   * The owner's own target for this number (r4 P1-6), as a share; null when the owner set none yet.
   * Absent for numbers whose bar is fixed in this file.
   */
  ownerTarget?: number | null
  /** How many rows the value rests on (`of`, else the count itself); 0 with no value. */
  n: number
  /** When the number was worked out (T1): this request, the newest grade, or the nightly fit. */
  lastComputedAt: string | null
  computedBy: ComputedBy
  /** A job's number last produced over half its window ago (T3): it is Needs you. */
  stale: boolean
  /** Set exactly when the state is not_checked: why (T6). */
  notMeasuredReason?: NotMeasuredReason
  state: HealthState
}

/** A metric as the builders below make it, before who, when and why are said (`finish`). */
type DraftMetric = Omit<PromiseMetric, 'population' | 'windowFrom' | 'n' | 'lastComputedAt' | 'computedBy' | 'stale' | 'notMeasuredReason'> & { notMeasuredReason?: NotMeasuredReason }

export interface PromiseHealthRow {
  promise: PromiseId
  state: PromiseState
  /** Metrics with a value they are held to (state ok or needs_you), of `total - planned`. */
  measured: number
  /** Every metric listed, planned ones included. */
  total: number
  /** Metrics nothing computes yet: listed, not counted (D15 rev 2). */
  planned: number
  metrics: PromiseMetric[]
}

export interface PromiseHealth {
  generatedAt: string
  freshDays: number
  /** Whose reports the report-based numbers count. */
  audience: ReportAudience
  promises: PromiseHealthRow[]
}

/** A report from the last 7 days, as promise-health-db.ts reads it. */
export interface HealthReportRow {
  eb_primary: string | null
  /** `experience->>source`: who gave the breakdown (stage2, stage1, a rule, a person). */
  eb_source?: string | null
  intent: string | null
  /**
   * `performance_metrics->>inp`: the slowest response to a tap on the page when the report was
   * sent, in ms (the SDK's web-vitals snapshot). Only reports carry it; no session does.
   */
  inp?: number | string | null
  /** The SDK's snapshot of the page's load (`performance_metrics->>lcp`, ms) and layout shift (`->>cls`). */
  lcp?: number | string | null
  cls?: number | string | null
  /** reports.reporter_kind as stored (reporter-kind.ts); the audience filter reads it. */
  reporter_kind?: string | null
  /** reports.known_by as stored. */
  known_by?: string | null
  created_at: string
}

/**
 * An end user's report closed without a fix (status `dismissed`) in the window, as
 * promise-health-db.ts reads it. `closed_at` is when it closed: the stamped column, or for a close
 * from before the stamp existed (2026-12-02), the expiry's own time or the row's last update.
 */
export interface HealthCloseRow {
  closed_reason: string | null
  closed_at: string | null
  /** A sent reporter message about the close (dismissed / closed, or duplicate_linked for a duplicate). */
  told: boolean
}

/**
 * A fix shipped in the window, as N6 reads it: fold-holds.ts HeldShipRow (its own PR, the batch it
 * shipped in, the latest finished AI review, its head and a person's hold decision). One rule for
 * the Mushi check, the timeline, the console list and this number (lead, 2026-12-10).
 */
export type HealthShipRow = HeldShipRow

/** A report_repair row (the view) whose repair or "fixed" notice falls in the window. */
export interface HealthRepairRow {
  /** Absent from an older read. */
  report_id?: string | null
  initiator: string | null
  path: string | null
  visibility: string | null
  repaired_at: string | null
  shipped_at: string | null
  live_at: string | null
  told_fixed_at: string | null
}

/** fix-supervision.ts's numbers, the subset read here. */
export interface HealthSupervision {
  days: number
  shipped: number
  byKind: Record<string, number>
  /** Console decisions nobody proved (R4-2), inside byKind.external; absent from older readers. */
  consoleUnverified?: number
  byAuthor: {
    hand: { shipped: number; watched: number | null; regressed: number | null }
    ai: { shipped: number; watched: number | null; regressed: number | null }
  } | null
}

/** Everything the reads produced. Each part is null when its read failed. */
export interface PromiseHealthInputs {
  reports: HealthReportRow[] | null
  reportsWindowDays: number
  repair: HealthRepairRow[] | null
  repairWindowDays: number
  /**
   * ADR 0139: the reports a person or a re-check confirmed (status `verified` now), by id, with
   * verified_at when written ('' otherwise). Null when it could not be read; absent from an older caller.
   */
  verifiedAt?: Map<string, string> | null
  /**
   * Of the shipped reports nobody confirmed, those something looked at again after the fix went live
   * (looked-again.ts), and what it saw. Null when unread; absent from an older caller.
   */
  lookedAgain?: Map<string, LookedAgain> | null
  /**
   * Shipped fixes of findings worked out from code. No goal counts them (ADR 0143), but Home's Live and Confirmed
   * open lists that hold them (ADR 0168). Absent from an older caller.
   */
  shippedFromCode?: { live: number; confirmed: number } | null
  supervision: HealthSupervision | null
  /**
   * High-risk fixes shipped in the supervision window, and how many nobody read first; and how
   * many shipped fixes nobody read have no known risk (no contract and no file list).
   */
  highRisk: { shipped: number; unread: number | null; unclassified?: number | null } | null
  /** The newest fix decision in the supervision window. */
  decisionsLastAt: string | null
  /**
   * The judge's breakdown grades from the last 7 days, each with the graded report's breakdown
   * source as it is now (the grade stores the code, not who gave it).
   */
  breakdownGrades: Array<{ created_at: string; agreed: boolean; source?: string | null; reporter_kind?: string | null; known_by?: string | null }> | null
  /** Every grade of the last `judgeWindowDays` days, as the Judge page's header counts them. */
  judgeGrades: JudgeGradeRow[] | null
  judgeWindowDays: number
  /** End users' reports closed without a fix in the last `closeWindowDays` days. */
  userCloses: HealthCloseRow[] | null
  closeWindowDays: number
  /**
   * Fixes shipped in the supervision window (30 days), each with
   * whether it shipped inside a batch PR, its latest finished AI review verdict and whether a
   * person's decision is on record (N6, review r3).
   */
  heldShips: HealthShipRow[] | null
  /**
   * Fixes that shipped past a hold before the window and that nobody read, accepted or reverted since
   * (ADR 0142). They keep counting: a fix never leaves N6 by getting old. Null: not read; absent: none asked.
   */
  heldAgedOut?: number | null
  /** The nightly fit's table: how many kinds, and when it last ran. */
  strata: { kinds: number; fittedAt: string | null } | null
  /** The nightly fit's stored evidence for Stage 2's ambiguous veto (its cron run). */
  ambiguousRefusal: { evidence: AmbiguousRefusalEvidence | null; at: string | null } | null
  /**
   * r4 P0-1: verified "fine" decisions on high-risk held fixes in the supervision window, and whether
   * each was a read (the diff opened first). Absent or null when unread.
   */
  highRiskFines?: Array<{ decided_at: string; read: boolean }> | null
  /** r4 P1-6: the owner's targets (project_settings), shares; null each when unset, the whole when unread. */
  ownerTargets?: { high: number | null; other: number | null } | null
  /** N2's rage-click input (promise-health-db.ts readRageSessions); absent or null when unread. */
  rageSessions?: HealthRageSessions | null
  /** N2's page vitals of ordinary visits (promise-health-db.ts readVisitVitals); absent or null when unread. */
  visitVitals?: HealthVisitVitals | null
  /** "Count visits" is off (count-visits.ts): the numbers counted from visits are not measured, older visits or not. */
  visitsOff?: boolean
  /**
   * N4 "Mushi Mushi's own displays" (review r7 S1), read only for the Mushi Mushi app itself:
   * absent (undefined) for every other app, null when the read failed.
   */
  ownDisplays?: OwnDisplaysInput | null
}

/** How many days back a signed-in Screens check still counts for N4's own displays. */
export const OWN_DISPLAYS_DAYS = 14

/**
 * The newest signed-in Screens check of the Mushi Mushi app in the last OWN_DISPLAYS_DAYS days
 * whose causes were grouped (ux_runs: kind scorecard, done, has_account true, counts.causes_found
 * set), and how many of its findings are open reports whose breakdown is "numbers don't agree"
 * (eb_primary 'mis'). `run` null: no such check, so nothing was measured.
 */
export interface OwnDisplaysInput {
  run: { localRunId: string; at: string; findings: number } | null
  openMismatch: number
  /** Of openMismatch: Stage 1's first reads and checked breakdowns (review r3 P0-1.3). Older readers omit it. */
  split?: { first_read: number; checked: number }
}

/**
 * Human sessions (not is_bot) started in the last `windowDays` days whose SDK counted rage clicks
 * (end_user_sessions.rage_clicks not null: an SDK from before the count, or a host that turned it
 * off, is left out), their rage clicks summed, and the newest one's start.
 */
export interface HealthRageSessions {
  windowDays: number
  /** Visits whose SDK counted rage taps: the rate's denominator. */
  sessions: number
  /** Every app session in the window (Signals' "of N sessions"); absent from an older reader. */
  allSessions?: number
  rageClicks: number
  lastAt: string | null
}

/**
 * Page load (LCP, ms), layout shift (CLS) and slowest answer to a tap (INP, ms) of the human
 * sessions of the last `windowDays` days whose SDK measured them (end_user_sessions), one value per
 * session. `sessions` is every app session in the window.
 */
export interface HealthVisitVitals {
  windowDays: number
  sessions: number
  /** Sessions that carried any of the three: their SDK measures, so a missing one is not an old SDK. */
  measured?: number
  lcp: readonly number[]
  cls: readonly number[]
  inp: readonly number[]
  lastAt: string | null
}

function maxIso(values: ReadonlyArray<string | null | undefined>): string | null {
  let best: number | null = null
  for (const v of values) {
    const t = v ? Date.parse(v) : NaN
    if (Number.isFinite(t) && (best === null || t > best)) best = t
  }
  return best === null ? null : new Date(best).toISOString()
}

function lately(at: string | null, now: number): boolean {
  if (!at) return false
  const t = Date.parse(at)
  return Number.isFinite(t) && t <= now + 60_000 && now - t <= FRESH_DAYS * DAY_MS
}

function notComputed(id: string, unit: PromiseMetric['unit'] = 'count'): DraftMetric {
  return { id, computed: false, planned: true, unit, value: null, of: null, windowDays: null, lastAt: null, producedLately: false, state: 'not_checked', notMeasuredReason: 'planned' }
}

/**
 * A computed metric's state from its value, bar and freshness. A value that misses its bar is
 * Needs you however old its newest row is: the value is counted over the metric's own window
 * (30 days for closes and repairs, 14 for grades), so three untold closes whose newest is 12 days
 * old are still three misses. Freshness only decides whether a pass counts as OK.
 */
function stateOf(producedLately: boolean, value: number | null, passes: ((v: number) => boolean) | null): HealthState {
  if (value == null) return 'not_checked'
  if (passes && !passes(value)) return 'needs_you'
  return producedLately ? 'ok' : 'not_checked'
}

function metric(
  id: string,
  unit: PromiseMetric['unit'],
  value: number | null,
  of: number | null,
  windowDays: number | null,
  lastAt: string | null,
  now: number,
  passes: ((v: number) => boolean) | null = null,
  extra: Partial<Pick<PromiseMetric, 'detail' | 'allApps'>> = {},
): DraftMetric {
  const producedLately = lately(lastAt, now)
  return { id, computed: true, planned: false, unit, value, of, windowDays, lastAt, producedLately, state: stateOf(producedLately, value, passes), ...extra }
}

/** A computed metric whose read failed: computed, but nothing to show. */
function unreadable(id: string, unit: PromiseMetric['unit'], windowDays: number | null): DraftMetric {
  return { id, computed: true, planned: false, unit, value: null, of: null, windowDays, lastAt: null, producedLately: false, state: 'not_checked', notMeasuredReason: 'read_failed' }
}

/** A number counted from visits while "Count visits" is off: no value, and never a pass or a miss. */
function switchedOff(id: string, unit: PromiseMetric['unit']): DraftMetric {
  return { ...unreadable(id, unit, 7), notMeasuredReason: 'visits_off' }
}

const share = (k: number, n: number) => (n > 0 ? Math.round((k / n) * 1000) / 1000 : null)

/**
 * N2's "good" line for ordinary visits at the 75th percentile (web.dev, "How the Core Web Vitals metrics
 * thresholds were defined", updated 2025-05-07). The console's words read the same numbers
 * (apps/admin/src/lib/vitalTargets.ts; promise-health-vitals.test.ts keeps them equal).
 */
export const VISIT_VITAL_GOOD = { visit_lcp_p75: 2500, visit_inp_p75: 200, visit_cls_p75: 0.1 } as const
/** Fewer measured visits than this: the value is shown, never judged. */
export const VISIT_MIN_MEASURED = 20

/** The p-th percentile by linear interpolation (Postgres' percentile_cont), rounded to 1 ms. */
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null
  const s = [...values].sort((a, b) => a - b)
  const pos = (s.length - 1) * p
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  return Math.round(s[lo]! + (s[hi]! - s[lo]!) * (pos - lo))
}

/** Close reasons never counted as "closed without telling": spam has no one to tell, sample data no reporter. */
const CLOSES_NOT_COUNTED: ReadonlySet<string> = new Set(['spam', 'sample_data'])

/**
 * Breakdown sources that are more than Stage 1's first read: stage 2's diagnosis, a person's, the
 * reporter's own choice, and the fixed rules for check findings and Signals (EB_SOURCES). A
 * breakdown with any other source, or none, counts as a first read: never as checked.
 */
export const CHECKED_SOURCES: ReadonlySet<string> = new Set(['stage2', 'person', 'reporter', 'check_rule', 'signal_rule'])

export function isCheckedSource(source: string | null | undefined): boolean {
  return !!source && CHECKED_SOURCES.has(source)
}

/** How many of these rows are first reads and how many were checked. */
export function sourceSplit(rows: ReadonlyArray<{ source?: string | null }>): { first_read: number; checked: number } {
  const checked = rows.filter((r) => isCheckedSource(r.source)).length
  return { first_read: rows.length - checked, checked }
}

/**
 * Reports with this breakdown code, out of those diagnosed (eb_primary set), with the split of the
 * hits into first reads and checked breakdowns. The count has no bar; it is held only to checked
 * rows (review r3 P0-1.3): it reads OK when a checked breakdown other than `none` was measured
 * lately, and Not checked when every such breakdown is a first read, with its numbers still shown.
 */
function codeCount(id: string, code: string, reports: HealthReportRow[] | null, days: number, now: number): DraftMetric {
  if (!reports) return unreadable(id, 'count', days)
  const diagnosed = reports.filter((r) => r.eb_primary)
  const hits = diagnosed.filter((r) => r.eb_primary === code)
  // Fresh when any report was diagnosed lately: a 0 then is a measured zero.
  const m = metric(id, 'count', diagnosed.length > 0 ? hits.length : null, diagnosed.length, days, maxIso(diagnosed.map((r) => r.created_at)), now, null, {
    detail: sourceSplit(hits.map((r) => ({ source: r.eb_source }))),
  })
  // Evidence that the codes were checked: a checked breakdown other than `none`. A check finding is
  // always `none` by fixed rule (check_rule), so it never shows that a `mis` or `body` count was checked.
  const checkedLately = lately(maxIso(diagnosed.filter((r) => isCheckedSource(r.eb_source) && r.eb_primary !== 'none').map((r) => r.created_at)), now)
  return m.state === 'ok' && !checkedLately ? { ...m, state: 'not_checked', notMeasuredReason: 'first_reads_only' } : m
}

/**
 * A fix that shipped inside a batch PR past an AI review's hold or "fix first" with no person's hold
 * decision from a console session on that head before it shipped (N6; D22: fold-holds.ts
 * heldShipsWithoutPerson, the rule the Mushi check and the timeline use).
 */
export function shippedPastHoldUnseen(r: HealthShipRow): boolean {
  return heldShipsWithoutPerson([r]).length === 1
}

/**
 * True when the reporter heard "fixed" before the fix was live: before `live_at`, and before the
 * 7-day fallback for an app with no deploy signal (reporter-fix-notice.ts). Only an AI fix (path
 * agent_fix) of an end user's report counts; a person marking it fixed by hand sends at once.
 */
export function toldFixedBeforeLive(r: HealthRepairRow): boolean {
  if (r.path !== 'agent_fix' || r.initiator !== 'user' || !r.told_fixed_at) return false
  const told = Date.parse(r.told_fixed_at)
  if (!Number.isFinite(told)) return false
  const live = r.live_at ? Date.parse(r.live_at) : NaN
  if (Number.isFinite(live) && told >= live) return false
  const shipped = r.shipped_at ? Date.parse(r.shipped_at) : NaN
  if (Number.isFinite(shipped) && told >= shipped + 7 * DAY_MS) return false
  return true
}

function inWindow(at: string | null, days: number, now: number): boolean {
  if (!at) return false
  const t = Date.parse(at)
  return Number.isFinite(t) && now - t <= days * DAY_MS
}

/** A report-based metric, said with whose reports it counts and how many there were. */
function forAudience(m: DraftMetric, audience: ReportAudience, reports: readonly unknown[] | null): DraftMetric {
  return reports ? { ...m, audience, reports: reports.length } : { ...m, audience }
}

/**
 * N4: open "numbers don't agree" findings on the Mushi Mushi app's own screens (review r7 S1). Bar:
 * none (r7-who's choice for the lead to confirm), held to checked breakdowns only, like every other
 * breakdown count (review r3 P0-1.3): open findings that are all Stage 1 first reads read Not
 * checked, numbers still shown. No signed-in check with grouped causes in OWN_DISPLAYS_DAYS days:
 * not measured.
 */
function ownDisplaysMetric(input: OwnDisplaysInput | null, now: number): DraftMetric {
  if (!input) return unreadable('mushi_own_displays', 'count', OWN_DISPLAYS_DAYS)
  if (!input.run) return { ...unreadable('mushi_own_displays', 'count', OWN_DISPLAYS_DAYS), detail: { signed_in_checks: 0 }, notMeasuredReason: 'no_signed_in_check' }
  const split = input.split ?? { first_read: 0, checked: input.openMismatch }
  const m = metric('mushi_own_displays', 'count', input.openMismatch, input.run.findings, OWN_DISPLAYS_DAYS, input.run.at, now, (v) => v === 0, { detail: split })
  return m.state === 'needs_you' && split.checked === 0 ? { ...m, state: 'not_checked', notMeasuredReason: 'first_reads_only' } : m
}

/** Metrics a job works out, not this request: the grader (judge-batch) and the nightly fit. */
const COMPUTED_BY: Readonly<Record<string, ComputedBy>> = {
  diagnosis_agreement: 'grader',
  breakdown_agreement: 'grader',
  shipped_clean_by_kind: 'nightly',
  ambiguous_veto: 'nightly',
}

/**
 * Numbers without an audience that still count only your app's users: each counts end users'
 * reports or the repairs of them (report_repair initiator user). Every other number without an
 * audience counts everyone (fixes, sessions, every grade).
 */
const USERS_ONLY: ReadonlySet<string> = new Set(['reporter_told', 'closed_untold', 'told_fixed_before_live'])

/** Report numbers that count everyone's reports though they carry no audience (every grade). */
const REPORTS_OF_EVERYONE: ReadonlySet<string> = new Set(['diagnosis_agreement', 'both_sides_evidence', 'layer_trace_agreement'])

/** What each number's window counts back from (r4 P0-3); a number not listed counts from its reports. */
const WINDOW_FROM: Readonly<Record<string, WindowFrom>> = {
  rage_clicks_per_1000_sessions: 'visited',
  visit_lcp_p75: 'visited',
  visit_inp_p75: 'visited',
  visit_cls_p75: 'visited',
  journey_completion: 'visited',
  repair_paths: 'repaired',
  reporter_told: 'repaired',
  told_fixed_before_live: 'told',
  confirmed_after_ship: 'shipped',
  closed_untold: 'closed',
  high_risk_unread: 'shipped',
  held_shipped_without_person: 'shipped',
  decisions_by_person: 'decided',
  high_risk_fine_read: 'decided',
  ai_vs_hand_regression: 'decided',
  diagnosis_agreement: 'graded',
  breakdown_agreement: 'graded',
  mushi_own_displays: 'checked',
  shipped_clean_by_kind: 'fitted',
  ambiguous_veto: 'fitted',
}

/**
 * r4 P1-6: a number held to the owner's own target. With no target set, a value is Needs you ("no
 * target set by the owner"), never a quiet "measured, no target"; with no value it stays not measured.
 */
function withOwnerTarget(m: DraftMetric, targets: { high: number | null; other: number | null } | null, bar: number | null): DraftMetric & { ownerTarget?: number | null } {
  // Targets not read: nothing is said about them, and the number keeps its own state.
  if (!targets) return m
  if (bar != null || m.value == null) return { ...m, ownerTarget: bar }
  return { ...m, ownerTarget: null, state: 'needs_you', notMeasuredReason: 'no_owner_target' }
}

/**
 * Says who, when and why for one metric (T1, T3, T6): its population, n, when it was worked out,
 * whether that is stale (never OK), and why it is not checked.
 */
function finish(m: DraftMetric, ctx: { now: number; generatedAt: string; gradedAt: string | null }): PromiseMetric {
  const population: Population = m.audience
    ? (m.audience === 'users' ? 'your_users' : 'everyone')
    : USERS_ONLY.has(m.id) ? 'your_users' : REPORTS_OF_EVERYONE.has(m.id) ? 'everyone' : 'all_activity'
  const windowFrom: WindowFrom = WINDOW_FROM[m.id] ?? 'reported'
  const n = m.value == null ? (m.of ?? 0) : (m.of ?? m.value)
  const computedBy: ComputedBy = m.computed ? (COMPUTED_BY[m.id] ?? 'request') : 'request'
  const lastComputedAt = !m.computed ? null : computedBy === 'request' ? ctx.generatedAt : computedBy === 'grader' ? (ctx.gradedAt ?? m.lastAt) : m.lastAt
  // The grader's window is its own (14 days: stale after 7). A nightly number's window is its cadence,
  // so it is stale once NIGHTLY_STALE_DAYS pass (the half of twice that).
  const staleWindow = computedBy === 'grader' ? m.windowDays : computedBy === 'nightly' ? NIGHTLY_STALE_DAYS * 2 : null
  const stale = m.computed && isStale(lastComputedAt, staleWindow, ctx.now)
  // A nightly job that stopped is Needs you. An app that sends no reports has nothing to grade, so an
  // old grade is neither good nor bad: a miss stays a miss, and the rest is Not checked, never OK.
  const state: HealthState = !stale || m.value == null ? m.state : computedBy === 'nightly' ? 'needs_you' : m.state === 'ok' ? 'not_checked' : m.state
  const out: PromiseMetric = { ...m, population, windowFrom, n, lastComputedAt, computedBy, stale, state }
  // A missing owner target is said even though the state is needs_you (r4 P1-6).
  if (state !== 'not_checked' && out.notMeasuredReason !== 'no_owner_target') {
    delete out.notMeasuredReason
    return out
  }
  if (state !== 'not_checked') return out
  out.notMeasuredReason = m.notMeasuredReason ?? (m.value == null
    ? (m.audience === 'users' && m.reports === 0 ? 'no_user_reports' : 'empty_window')
    : 'not_lately')
  return out
}

/**
 * The shipped fixes nobody confirmed (looked-again.ts): the problem `came_back`, something looked and
 * did `not_seen` it, or it had `no_chance` yet (`asked` of those wait for the reporter's answer).
 * Empty when the second look was not read: never a guess at which is which.
 */
function unconfirmedSplit(rows: readonly HealthRepairRow[], again: ReadonlyMap<string, LookedAgain> | null | undefined): Record<string, number> {
  if (!again) return {}
  const count = (seen: LookedAgain | undefined) => rows.filter((r) => again.get(r.report_id!) === seen).length
  return { came_back: count('came_back'), not_seen: count('not_seen'), no_chance: count(undefined), asked: rows.filter((r) => !again.has(r.report_id!) && r.told_fixed_at).length }
}

/**
 * Every promise's metrics, in promise-map.md's order. Report-based numbers count `audience`'s
 * reports only (review r7 S2; Your users by default).
 */
export function buildPromiseHealth(input: PromiseHealthInputs, nowDate = new Date(), audience: ReportAudience = 'users'): PromiseHealth {
  const now = nowDate.getTime()
  const rd = input.reportsWindowDays
  const reports = input.reports ? input.reports.filter((r) => !isInferred(r) && inAudience(r.reporter_kind, audience)) : null
  const tag = (m: DraftMetric) => forAudience(m, audience, reports)
  const reportsLast = reports ? maxIso(reports.map((r) => r.created_at)) : null

  // N1: share of the window's reports with an intent (stage 1's action and expectation). Fresh when
  // the window had reports: 0 of 40 is a measured 0%, never "not checked".
  const intentShare = tag(reports
    ? metric('intent_share', 'share', share(reports.filter((r) => r.intent && r.intent.trim()).length, reports.length), reports.length, rd,
      reports.length > 0 ? reportsLast : null, now, (v) => v >= COVERAGE_BAR)
    : unreadable('intent_share', 'share', rd))

  // N2 (owner's recheck, 2026-12-16): ordinary visits, whether or not anyone reported. The report
  // numbers below only sample people already in trouble, so they stay, named for that.
  const vv = input.visitVitals
  const visit = (id: keyof typeof VISIT_VITAL_GOOD, unit: 'ms' | 'score', values: readonly number[] | undefined): DraftMetric => {
    if (input.visitsOff) return switchedOff(id, unit)
    if (!vv || !values) return unreadable(id, unit, 7)
    // percentile() rounds to whole numbers: a layout shift is taken in thousandths.
    const k = unit === 'score' ? 1000 : 1
    const p = percentile(values.map((v) => v * k), 0.75)
    // Held to web.dev's "good" line (console review 2026-12-18: 4.0 s read as "Measured, no target").
    // Under VISIT_MIN_MEASURED visits a p75 moves with one visit: a count, not a verdict (ADR 0147 §4).
    const enough = values.length >= VISIT_MIN_MEASURED
    const bar = VISIT_VITAL_GOOD[id]
    const m = metric(id, unit, p == null ? null : p / k, values.length, vv.windowDays, values.length > 0 ? vv.lastAt : null, now, enough ? (v) => v <= bar : null, { detail: { all_sessions: vv.sessions, ...(vv.measured != null ? { measured: vv.measured } : {}) } })
    return enough || m.value == null ? m : { ...m, state: 'not_checked', notMeasuredReason: 'too_few' }
  }
  const visits = [visit('visit_lcp_p75', 'ms', vv?.lcp), visit('visit_inp_p75', 'ms', vv?.inp), visit('visit_cls_p75', 'score', vv?.cls)]

  // N2: the slowest response to a tap, 95th percentile, over the window's reports that carried
  // one. Only a report carries it (the SDK's snapshot when it was sent), so it is named "in
  // reports" and has no bar: a sample of moments someone reported, not of every visit.
  const inpRows = reports
    ? reports.map((r) => ({ v: typeof r.inp === 'string' ? Number(r.inp) : r.inp, at: r.created_at })).filter((r): r is { v: number; at: string } => typeof r.v === 'number' && Number.isFinite(r.v) && r.v >= 0)
    : null
  const inp = tag(inpRows
    ? metric('inp_p95', 'ms', inpRows.length > 0 ? percentile(inpRows.map((r) => r.v), 0.95) : null, inpRows.length, rd, maxIso(inpRows.map((r) => r.at)), now)
    : unreadable('inp_p95', 'ms', rd))
  // N2 (owner's console audit, 2026-12-16): the page's load (LCP) and its layout shift (CLS) the SDK
  // already sends with each report, at the 75th percentile (the Web Vitals convention). Like INP, a
  // sample of moments someone reported, so no bar.
  const vital = (key: 'lcp' | 'cls') => reports
    ? reports.map((r) => ({ v: typeof r[key] === 'string' ? Number(r[key]) : r[key], at: r.created_at })).filter((r): r is { v: number; at: string } => typeof r.v === 'number' && Number.isFinite(r.v) && r.v >= 0)
    : null
  const lcpRows = vital('lcp')
  const clsRows = vital('cls')
  const lcp = tag(lcpRows
    ? metric('lcp_p75', 'ms', lcpRows.length > 0 ? percentile(lcpRows.map((r) => r.v), 0.75) : null, lcpRows.length, rd, maxIso(lcpRows.map((r) => r.at)), now)
    : unreadable('lcp_p75', 'ms', rd))
  const cls = tag(clsRows
    // percentile() rounds to whole numbers (ms): a layout shift is a fraction, so it is taken in thousandths.
    ? metric('cls_p75', 'score', clsRows.length > 0 ? (percentile(clsRows.map((r) => r.v * 1000), 0.75) ?? 0) / 1000 : null, clsRows.length, rd, maxIso(clsRows.map((r) => r.at)), now)
    : unreadable('cls_p75', 'score', rd))

  // N2: rage clicks per 1,000 sessions, over only the sessions that counted them (decision D26,
  // lead on the owner's delegation). No bar yet: the row shows how many sessions it rests on.
  const rs = input.rageSessions
  const rage = input.visitsOff ? switchedOff('rage_clicks_per_1000_sessions', 'rate') : rs
    ? metric('rage_clicks_per_1000_sessions', 'rate', rs.sessions > 0 ? Math.round((rs.rageClicks / rs.sessions) * 10_000) / 10 : null,
      rs.sessions, rs.windowDays, rs.sessions > 0 ? rs.lastAt : null, now, null, { detail: { rage_clicks: rs.rageClicks, ...(rs.allSessions != null ? { all_sessions: rs.allSessions } : {}) } })
    : unreadable('rage_clicks_per_1000_sessions', 'rate', 7)

  // N7: share of the window's reports with a breakdown, counted by the same function as Home's
  // "Where flow breaks" line (experience-read.ts aggregateBreakdownCoverage), on the same rows.
  const coverage = reports
    ? aggregateBreakdownCoverage(reports.map((r) => ({ eb_primary: r.eb_primary, experience: { source: r.eb_source ?? null } })))
    : null
  // Its split: of the reports with a breakdown, first reads and checked ones. The bar stays on all.
  const breakdownCoverage = tag(reports && coverage
    ? metric('breakdown_coverage', 'share', share(coverage.total - coverage.missing, coverage.total), reports.length, rd,
      reports.length > 0 ? reportsLast : null, now, (v) => v >= COVERAGE_BAR, {
        detail: sourceSplit(reports.filter((r) => r.eb_primary).map((r) => ({ source: r.eb_source }))),
      })
    : unreadable('breakdown_coverage', 'share', rd))

  // N3 / N4: repairs and notices (report_repair).
  const pd = input.repairWindowDays
  const repair = input.repair
  let repairPaths: DraftMetric
  let reporterTold: DraftMetric
  let toldEarly: DraftMetric
  if (!repair) {
    repairPaths = unreadable('repair_paths', 'count', pd)
    reporterTold = unreadable('reporter_told', 'share', pd)
    toldEarly = unreadable('told_fixed_before_live', 'count', pd)
  } else {
    const repaired = repair.filter((r) => r.path && inWindow(r.repaired_at, pd, now))
    const by = (p: string) => repaired.filter((r) => r.path === p).length
    // `with_fix`: the bugs with a fix in the window, by the Timeline's rule (report-repair.ts withFixInWindow, r8 #1).
    repairPaths = metric('repair_paths', 'count', repaired.length, null, pd, maxIso(repaired.map((r) => r.repaired_at)), now, null, {
      detail: { agent_fix: by('agent_fix'), owner_fix: by('owner_fix'), none: by('none'), with_fix: withFixInWindow(repair, pd, now).length },
    })
    const userFixes = repaired.filter((r) => r.initiator === 'user' && (r.path === 'agent_fix' || r.path === 'owner_fix') && r.visibility)
    const told = userFixes.filter((r) => r.visibility !== 'silent')
    reporterTold = metric('reporter_told', 'share', share(told.length, userFixes.length), userFixes.length, pd,
      maxIso(userFixes.map((r) => r.repaired_at)), now)
    const notices = repair.filter((r) => r.told_fixed_at && inWindow(r.told_fixed_at, pd, now))
    toldEarly = metric('told_fixed_before_live', 'count', notices.length > 0 ? notices.filter(toldFixedBeforeLive).length : null,
      notices.length, pd, maxIso(notices.map((r) => r.told_fixed_at)), now, (v) => v === 0)
  }

  // N4 (ADR 0139, owner's console audit 2026-12-16): of the fixes shipped in the window, how many a
  // person or a re-check confirmed (the report's status is verified now). A lower bound: the
  // acceptance-check and quiet-signal routes are worked out on the bug page's read and are not counted
  // here. No target yet.
  let confirmedAfterShip: DraftMetric
  const verified = input.verifiedAt
  if (!repair || verified === null || verified === undefined) confirmedAfterShip = unreadable('confirmed_after_ship', 'share', pd)
  else {
    const shipped = repair.filter((r) => r.report_id && r.shipped_at && (r.path === 'agent_fix' || r.path === 'owner_fix') && inWindow(r.shipped_at, pd, now))
    // Confirmed now, and not before this fix shipped when the reporter's route wrote the time.
    const confirmed = shipped.filter((r) => {
      const at = verified.get(r.report_id!)
      return at !== undefined && (at === '' || Date.parse(at) >= Date.parse(r.shipped_at!))
    })
    confirmedAfterShip = metric('confirmed_after_ship', 'share', share(confirmed.length, shipped.length), shipped.length, pd,
      maxIso(shipped.map((r) => r.shipped_at)), now, null, { detail: { confirmed: confirmed.length, shipped: shipped.length, ...unconfirmedSplit(shipped.filter((r) => !confirmed.includes(r)), input.lookedAgain),
        ...(input.shippedFromCode && input.shippedFromCode.live + input.shippedFromCode.confirmed > 0
          ? { from_code_live: input.shippedFromCode.live, from_code_confirmed: input.shippedFromCode.confirmed }
          : {}) } })
  }

  // N3: an end user's report closed without a fix, and nobody told the reporter. Bar: none.
  const cd = input.closeWindowDays
  let closedUntold: DraftMetric
  if (!input.userCloses) closedUntold = unreadable('closed_untold', 'count', cd)
  else {
    const closes = input.userCloses.filter((r) => !CLOSES_NOT_COUNTED.has(r.closed_reason ?? '') && inWindow(r.closed_at, cd, now))
    const untold = closes.filter((r) => !r.told)
    const reason = (pred: (why: string | null) => boolean) => untold.filter((r) => pred(r.closed_reason)).length
    closedUntold = metric('closed_untold', 'count', closes.length > 0 ? untold.length : null, closes.length, cd,
      maxIso(closes.map((r) => r.closed_at)), now, (v) => v === 0, {
        detail: {
          expired: reason((w) => w === 'expired_no_progress'),
          false_alarm: reason((w) => w === 'false_alarm'),
          other: reason((w) => w !== 'expired_no_progress' && w !== 'false_alarm'),
        },
      })
  }

  // N6: fix supervision (fix-supervision.ts) and the nightly fit.
  const sup = input.supervision
  const sd = sup?.days ?? 30
  const decisionsLast = input.decisionsLastAt
  // A miss is Needs you. Otherwise an unread shipped fix whose risk is unknown (no contract and no
  // file list) may be high risk, so the zero is not a measurement: Not checked (review r3; before it,
  // no fix carried a contract and this read a measured 0).
  const hr = input.highRisk
  let highRisk: DraftMetric
  if (!hr || hr.unread == null) highRisk = unreadable('high_risk_unread', 'count', sd)
  else {
    const unclassified = hr.unclassified ?? 0
    const m = metric('high_risk_unread', 'count', hr.shipped > 0 ? hr.unread : 0, hr.shipped, sd, decisionsLast, now, (v) => v === 0, { detail: { unclassified } })
    highRisk = m.state === 'ok' && unclassified > 0 ? { ...m, state: 'not_checked', notMeasuredReason: 'risk_unknown' } : m
  }
  // N6: a held fix shipped inside a batch with no person deciding (review r3). Bar: none. Out of
  // every fix shipped in the window, so an app that shipped fixes on their own PRs has a measured 0.
  let heldShipped: DraftMetric
  const agedOut = input.heldAgedOut === undefined ? 0 : input.heldAgedOut
  if (!input.heldShips || agedOut === null) heldShipped = unreadable('held_shipped_without_person', 'count', sd)
  else {
    const ships = input.heldShips.filter((r) => inWindow(r.shippedAt, sd, now))
    const inBatch = ships.filter((r) => r.mergedViaPrNumber != null && r.mergedViaPrNumber !== r.prNumber).length
    heldShipped = metric('held_shipped_without_person', 'count', ships.length + agedOut > 0 ? heldShipsWithoutPerson(ships).length + agedOut : null, ships.length + agedOut, sd,
      maxIso(ships.map((r) => r.shippedAt)), now, (v) => v === 0, { detail: { in_batch: inBatch + agedOut, aged_out_unread: agedOut } })
  }
  const totalDecisions = sup ? Object.values(sup.byKind).reduce((a, b) => a + b, 0) : 0
  const targets = input.ownerTargets ?? null
  const otherBar = targets?.other ?? null
  const byPersonDraft = sup
    ? metric('decisions_by_person', 'share', share(sup.byKind.person ?? 0, totalDecisions), totalDecisions, sd, decisionsLast, now, otherBar == null ? null : (v) => v >= otherBar, {
      // person: verified only (R4-2); console_unverified: console decisions nobody proved, counted in external.
      detail: { person: sup.byKind.person ?? 0, agent: sup.byKind.agent ?? 0, fold_agent: sup.byKind.fold_agent ?? 0, mushi_policy: sup.byKind.mushi_policy ?? 0, external: sup.byKind.external ?? 0, console_unverified: sup.consoleUnverified ?? 0 },
    })
    : unreadable('decisions_by_person', 'share', sd)
  const byPerson = withOwnerTarget(byPersonDraft, targets, otherBar)
  // r4 P0-1: of the high-risk "fine" decisions, how many came after opening the diff.
  const fines = input.highRiskFines
  const highBar = targets?.high ?? null
  const fineRead = withOwnerTarget(
    fines
      ? metric('high_risk_fine_read', 'share', share(fines.filter((f) => f.read).length, fines.length), fines.length, sd,
        maxIso(fines.map((f) => f.decided_at)), now, highBar == null ? null : (v) => v >= highBar, {
          detail: { read: fines.filter((f) => f.read).length, acknowledged: fines.filter((f) => !f.read).length },
        })
      : unreadable('high_risk_fine_read', 'share', sd),
    targets,
    highBar,
  )
  let regression: DraftMetric
  const author = sup?.byAuthor ?? null
  if (!author || author.ai.watched == null || author.hand.watched == null) {
    regression = unreadable('ai_vs_hand_regression', 'rate', sd)
  } else {
    const aiRate = share(author.ai.regressed ?? 0, author.ai.watched)
    const handRate = share(author.hand.regressed ?? 0, author.hand.watched)
    const enough = author.ai.watched >= MIN_WATCHED && author.hand.watched >= MIN_WATCHED
    regression = metric('ai_vs_hand_regression', 'rate', aiRate, author.ai.watched, sd, decisionsLast, now,
      enough && handRate != null ? (v) => v <= handRate : null, {
        detail: { ai_watched: author.ai.watched, ai_regressed: author.ai.regressed, hand_watched: author.hand.watched, hand_regressed: author.hand.regressed, hand_rate: handRate },
      })
    // Too few watched fixes on a side: shown, but not checked against the other side.
    if (!enough) regression = { ...regression, state: 'not_checked', notMeasuredReason: 'too_few' }
  }
  const strata = input.strata
    ? metric('shipped_clean_by_kind', 'kinds', input.strata.kinds, null, null, input.strata.fittedAt, now, null, { allApps: true })
    : unreadable('shipped_clean_by_kind', 'kinds', null)
  const amb = input.ambiguousRefusal
  const ambiguous = amb?.evidence
    // r4 P1-9: "its evidence still holds" could not be checked by anyone, so it is no target: the
    // number is measured with no target, and how close it is to the clear rate is the finding.
    ? metric('ambiguous_veto', 'rate', amb.evidence.ambiguous.upper95, amb.evidence.ambiguous.n, amb.evidence.windowDays, amb.at, now,
      null, {
        allApps: true,
        detail: {
          confident_tried: amb.evidence.confident.n,
          confident_rate: amb.evidence.confident.rate,
          ambiguous_tried: amb.evidence.ambiguous.n,
          ambiguous_rate: amb.evidence.ambiguous.rate,
        },
      })
    : unreadable('ambiguous_veto', 'rate', 60)

  // N7: the grader's agreement with the diagnosis, the Judge page's header number (14 days, 80%).
  const jd = input.judgeWindowDays
  const judged = input.judgeGrades ? diagnosisAgreement(input.judgeGrades) : null
  const diagnosisAgreed = judged
    ? metric('diagnosis_agreement', 'share', share(judged.agreed, judged.graded), judged.graded, jd, judged.lastAt, now, (v) => v >= JUDGE_AGREEMENT_BAR)
    : unreadable('diagnosis_agreement', 'share', jd)
  // N7: the grader's agreement with how the experience broke (ADR 0131), only grades that graded
  // a breakdown. No bar yet: it is its own number, beside the diagnosis agreement.
  // Its split says how many graded breakdowns were first reads (review r3 P0-1.3): by the report's
  // source now, so the first-read count is a floor (a first read checked since counts as checked).
  const grades = input.breakdownGrades ? input.breakdownGrades.filter((g) => !isInferred(g) && inAudience(g.reporter_kind, audience)) : null
  // Its `reports` is the audience's graded reports, not the window's reports. Its window is the
  // grader's (JUDGE_AGREEMENT_DAYS, as the diagnosis agreement beside it and the Judge header's "How
  // the experience broke" line): it read 7 days beside their 14 (review r8 follow-up).
  const agreement = forAudience(grades
    ? metric('breakdown_agreement', 'share', share(grades.filter((g) => g.agreed).length, grades.length), grades.length, jd,
      maxIso(grades.map((g) => g.created_at)), now, null, { detail: sourceSplit(grades) })
    : unreadable('breakdown_agreement', 'share', jd), audience, grades)

  const code = (id: string, c: string) => tag(codeCount(id, c, reports, rd, now))
  // N4's own displays: only when the reads were asked for it (the Mushi Mushi app itself).
  const ownDisplays = input.ownDisplays === undefined ? [] : [ownDisplaysMetric(input.ownDisplays, now)]

  const drafts: Record<PromiseId, DraftMetric[]> = {
    N1: [intentShare, notComputed('journey_completion', 'share')],
    N2: [...visits, rage, lcp, inp, cls, code('lost_input_reports', 'con')],
    N3: [repairPaths, reporterTold, closedUntold, code('dead_control_reports', 'dead'), notComputed('recovery_after_error', 'share'), notComputed('self_repair_rate', 'share')],
    N4: [toldEarly, confirmedAfterShip, code('mismatch_reports', 'mis'), ...ownDisplays, notComputed('not_fixed_replies'), notComputed('comprehension_pages')],
    N5: [code('body_reports', 'body'), code('habit_reports', 'hab'), notComputed('task_time', 'rate')],
    N6: [highRisk, heldShipped, byPerson, fineRead, regression, strata, ambiguous],
    N7: [breakdownCoverage, diagnosisAgreed, agreement, notComputed('both_sides_evidence', 'share'), notComputed('layer_trace_agreement', 'share')],
  }

  // The grader's numbers were worked out when it last graded this app (every grade, whoever's
  // report): the Judge header's "Last graded" (review 2026-12-14 M2).
  const gradedAt = judged?.lastAt ?? null
  const say = (m: DraftMetric) => finish(m, { now, generatedAt: nowDate.toISOString(), gradedAt })
  const promises = PROMISE_IDS.map((promise): PromiseHealthRow => {
    const metrics = drafts[promise].map(say)
    return {
      promise,
      state: promiseState(metrics),
      measured: metrics.filter((m) => m.state !== 'not_checked').length,
      total: metrics.length,
      planned: metrics.filter((m) => m.planned).length,
      metrics,
    }
  })
  return { generatedAt: nowDate.toISOString(), freshDays: FRESH_DAYS, audience, promises }
}

/**
 * A promise's state from its metrics' states (D15 rev 2, lead on the owner's delegation,
 * 2026-12-10). Planned metrics (nothing computes them yet) are left out. Needs you when any
 * computed metric misses its bar; OK when every computed metric is OK (a failed read, an empty
 * window or a value not yet held to its bar still blocks it); Partly checked when some are OK;
 * otherwise Not checked. A promise with no computed metric is Not checked, never OK.
 */
export function promiseState(metrics: ReadonlyArray<Pick<PromiseMetric, 'state'> & { planned?: boolean }>): PromiseState {
  const computed = metrics.filter((m) => !m.planned)
  if (computed.some((m) => m.state === 'needs_you')) return 'needs_you'
  const ok = computed.filter((m) => m.state === 'ok').length
  if (ok > 0 && ok === computed.length) return 'ok'
  return ok > 0 ? 'partly_checked' : 'not_checked'
}
