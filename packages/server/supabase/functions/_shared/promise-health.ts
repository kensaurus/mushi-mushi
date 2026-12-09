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
 *          State per metric, in the console's four status words (apps/admin/src/lib/statusWords.ts):
 *            not_checked  nothing computes it yet, its read failed, or it produced no value in
 *                         the last 7 days (a zero with nothing measured is not a zero);
 *            needs_you    it has a bar and missed it (below);
 *            ok           it produced a value lately and met its bar, or it has no bar.
 *          A promise takes the worst state of its metrics that produced a value: Needs you
 *          before OK, and Not checked when none did.
 *
 *          Bars, each from a rule already written down:
 *            - breakdown coverage and intent share: at least 80% of the last 7 days' reports
 *              (the owner's review P0-1 "done" bar);
 *            - a reporter told "fixed" before the fix was live: none (N4, notifications.ts);
 *            - a high-risk fix merged with nobody reading its diff: none (ADR 0132);
 *            - AI fixes regress no more often than fixes people made by hand, once each side has
 *              MIN_WATCHED fixes the regression watch followed; Not checked before that;
 *            - Stage 2's ambiguous veto: Needs you when the nightly fit says its evidence no
 *              longer holds (ADR 0134, "Evidence for the ambiguous refusal").
 *
 * Pure: no Deno, database or zod imports. The reads are in promise-health-db.ts.
 */

import type { AmbiguousRefusalEvidence } from './fix-outcome-strata.ts'
import { aggregateBreakdownCoverage } from './experience-read.ts'

export const PROMISE_IDS = ['N1', 'N2', 'N3', 'N4', 'N5', 'N6', 'N7'] as const
export type PromiseId = (typeof PROMISE_IDS)[number]
export type HealthState = 'ok' | 'needs_you' | 'not_checked'

const DAY_MS = 86_400_000
/** "Produced a value lately" means within this many days. */
export const FRESH_DAYS = 7
/** Coverage bars (breakdowns, intents). */
export const COVERAGE_BAR = 0.8
/** Each side needs this many watched fixes before AI and hand regression rates are compared. */
export const MIN_WATCHED = 10

/** One metric of a promise. `value` is a share (0..1), a count or a rate, as `unit` says. */
export interface PromiseMetric {
  id: string
  /** False: nothing computes this metric yet (the promise map says "not computed yet"). */
  computed: boolean
  unit: 'share' | 'count' | 'rate' | 'kinds'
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
  state: HealthState
}

export interface PromiseHealthRow {
  promise: PromiseId
  state: HealthState
  /** Metrics that produced a value lately, of `total`. */
  measured: number
  total: number
  metrics: PromiseMetric[]
}

export interface PromiseHealth {
  generatedAt: string
  freshDays: number
  promises: PromiseHealthRow[]
}

/** A report from the last 7 days, as promise-health-db.ts reads it. */
export interface HealthReportRow {
  eb_primary: string | null
  /** `experience->>source`: who gave the breakdown (stage2, stage1, a rule, a person). */
  eb_source?: string | null
  intent: string | null
  created_at: string
}

/** A report_repair row (the view) whose repair or "fixed" notice falls in the window. */
export interface HealthRepairRow {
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
  supervision: HealthSupervision | null
  /** High-risk fixes shipped in the supervision window, and how many nobody read first. */
  highRisk: { shipped: number; unread: number | null } | null
  /** The newest fix decision in the supervision window. */
  decisionsLastAt: string | null
  /** The judge's breakdown grades from the last 7 days. */
  breakdownGrades: Array<{ created_at: string; agreed: boolean }> | null
  /** The nightly fit's table: how many kinds, and when it last ran. */
  strata: { kinds: number; fittedAt: string | null } | null
  /** The nightly fit's stored evidence for Stage 2's ambiguous veto (its cron run). */
  ambiguousRefusal: { evidence: AmbiguousRefusalEvidence | null; at: string | null } | null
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

function notComputed(id: string, unit: PromiseMetric['unit'] = 'count'): PromiseMetric {
  return { id, computed: false, unit, value: null, of: null, windowDays: null, lastAt: null, producedLately: false, state: 'not_checked' }
}

/** A computed metric's state from its freshness and bar. */
function stateOf(producedLately: boolean, value: number | null, passes: ((v: number) => boolean) | null): HealthState {
  if (!producedLately || value == null) return 'not_checked'
  if (passes && !passes(value)) return 'needs_you'
  return 'ok'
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
): PromiseMetric {
  const producedLately = lately(lastAt, now)
  return { id, computed: true, unit, value, of, windowDays, lastAt, producedLately, state: stateOf(producedLately, value, passes), ...extra }
}

/** A computed metric whose read failed: computed, but nothing to show. */
function unreadable(id: string, unit: PromiseMetric['unit'], windowDays: number | null): PromiseMetric {
  return { id, computed: true, unit, value: null, of: null, windowDays, lastAt: null, producedLately: false, state: 'not_checked' }
}

const share = (k: number, n: number) => (n > 0 ? Math.round((k / n) * 1000) / 1000 : null)

/** Reports with this breakdown code, out of those diagnosed (eb_primary set). */
function codeCount(id: string, code: string, reports: HealthReportRow[] | null, days: number, now: number): PromiseMetric {
  if (!reports) return unreadable(id, 'count', days)
  const diagnosed = reports.filter((r) => r.eb_primary)
  const hits = diagnosed.filter((r) => r.eb_primary === code)
  // Fresh when any report was diagnosed lately: a 0 then is a measured zero.
  return metric(id, 'count', diagnosed.length > 0 ? hits.length : null, diagnosed.length, days, maxIso(diagnosed.map((r) => r.created_at)), now)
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

/** Every promise's metrics, in promise-map.md's order. */
export function buildPromiseHealth(input: PromiseHealthInputs, nowDate = new Date()): PromiseHealth {
  const now = nowDate.getTime()
  const rd = input.reportsWindowDays
  const reports = input.reports
  const reportsLast = reports ? maxIso(reports.map((r) => r.created_at)) : null

  // N1: share of the window's reports with an intent (stage 1's action and expectation).
  const intentShare = reports
    ? metric('intent_share', 'share', share(reports.filter((r) => r.intent && r.intent.trim()).length, reports.length), reports.length, rd,
      maxIso(reports.filter((r) => r.intent && r.intent.trim()).map((r) => r.created_at)), now, (v) => v >= COVERAGE_BAR)
    : unreadable('intent_share', 'share', rd)

  // N7: share of the window's reports with a breakdown, counted by the same function as Home's
  // "Where flow breaks" line (experience-read.ts aggregateBreakdownCoverage), on the same rows.
  const coverage = reports
    ? aggregateBreakdownCoverage(reports.map((r) => ({ eb_primary: r.eb_primary, experience: { source: r.eb_source ?? null } })))
    : null
  const breakdownCoverage = reports && coverage
    ? metric('breakdown_coverage', 'share', share(coverage.total - coverage.missing, coverage.total), reports.length, rd,
      reports.length > 0 ? reportsLast : null, now, (v) => v >= COVERAGE_BAR)
    : unreadable('breakdown_coverage', 'share', rd)

  // N3 / N4: repairs and notices (report_repair).
  const pd = input.repairWindowDays
  const repair = input.repair
  let repairPaths: PromiseMetric
  let reporterTold: PromiseMetric
  let toldEarly: PromiseMetric
  if (!repair) {
    repairPaths = unreadable('repair_paths', 'count', pd)
    reporterTold = unreadable('reporter_told', 'share', pd)
    toldEarly = unreadable('told_fixed_before_live', 'count', pd)
  } else {
    const repaired = repair.filter((r) => r.path && inWindow(r.repaired_at, pd, now))
    const by = (p: string) => repaired.filter((r) => r.path === p).length
    repairPaths = metric('repair_paths', 'count', repaired.length, null, pd, maxIso(repaired.map((r) => r.repaired_at)), now, null, {
      detail: { agent_fix: by('agent_fix'), owner_fix: by('owner_fix'), none: by('none') },
    })
    const userFixes = repaired.filter((r) => r.initiator === 'user' && (r.path === 'agent_fix' || r.path === 'owner_fix') && r.visibility)
    const told = userFixes.filter((r) => r.visibility !== 'silent')
    reporterTold = metric('reporter_told', 'share', share(told.length, userFixes.length), userFixes.length, pd,
      maxIso(userFixes.map((r) => r.repaired_at)), now)
    const notices = repair.filter((r) => r.told_fixed_at && inWindow(r.told_fixed_at, pd, now))
    toldEarly = metric('told_fixed_before_live', 'count', notices.length > 0 ? notices.filter(toldFixedBeforeLive).length : null,
      notices.length, pd, maxIso(notices.map((r) => r.told_fixed_at)), now, (v) => v === 0)
  }

  // N6: fix supervision (fix-supervision.ts) and the nightly fit.
  const sup = input.supervision
  const sd = sup?.days ?? 30
  const decisionsLast = input.decisionsLastAt
  const highRisk = input.highRisk && input.highRisk.unread != null
    ? metric('high_risk_unread', 'count', input.highRisk.shipped > 0 ? input.highRisk.unread : 0, input.highRisk.shipped, sd, decisionsLast, now, (v) => v === 0)
    : unreadable('high_risk_unread', 'count', sd)
  const totalDecisions = sup ? Object.values(sup.byKind).reduce((a, b) => a + b, 0) : 0
  const byPerson = sup
    ? metric('decisions_by_person', 'share', share(sup.byKind.person ?? 0, totalDecisions), totalDecisions, sd, decisionsLast, now, null, {
      detail: { person: sup.byKind.person ?? 0, fold_agent: sup.byKind.fold_agent ?? 0, mushi_policy: sup.byKind.mushi_policy ?? 0, external: sup.byKind.external ?? 0 },
    })
    : unreadable('decisions_by_person', 'share', sd)
  let regression: PromiseMetric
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
    if (!enough) regression = { ...regression, state: 'not_checked' }
  }
  const strata = input.strata
    ? metric('shipped_clean_by_kind', 'kinds', input.strata.kinds, null, null, input.strata.fittedAt, now, null, { allApps: true })
    : unreadable('shipped_clean_by_kind', 'kinds', null)
  const amb = input.ambiguousRefusal
  const ambiguous = amb?.evidence
    ? metric('ambiguous_veto', 'rate', amb.evidence.ambiguous.upper95, amb.evidence.ambiguous.n, amb.evidence.windowDays, amb.at, now,
      () => amb.evidence!.holds !== false, {
        allApps: true,
        detail: {
          confident_tried: amb.evidence.confident.n,
          confident_rate: amb.evidence.confident.rate,
          ambiguous_tried: amb.evidence.ambiguous.n,
          ambiguous_rate: amb.evidence.ambiguous.rate,
        },
      })
    : unreadable('ambiguous_veto', 'rate', 60)

  // N7: the judge's breakdown agreement.
  const grades = input.breakdownGrades
  const agreement = grades
    ? metric('breakdown_agreement', 'share', share(grades.filter((g) => g.agreed).length, grades.length), grades.length, rd,
      maxIso(grades.map((g) => g.created_at)), now)
    : unreadable('breakdown_agreement', 'share', rd)

  const byPromise: Record<PromiseId, PromiseMetric[]> = {
    N1: [intentShare, notComputed('journey_completion', 'share')],
    N2: [notComputed('rage_clicks_per_1000_sessions', 'rate'), notComputed('inp_p95', 'rate'), codeCount('lost_input_reports', 'con', reports, rd, now)],
    N3: [repairPaths, reporterTold, codeCount('dead_control_reports', 'dead', reports, rd, now), notComputed('recovery_after_error', 'share'), notComputed('self_repair_rate', 'share')],
    N4: [toldEarly, codeCount('mismatch_reports', 'mis', reports, rd, now), notComputed('not_fixed_replies'), notComputed('comprehension_pages')],
    N5: [codeCount('body_reports', 'body', reports, rd, now), codeCount('habit_reports', 'hab', reports, rd, now), notComputed('task_time', 'rate')],
    N6: [highRisk, byPerson, regression, strata, ambiguous],
    N7: [breakdownCoverage, agreement, notComputed('both_sides_evidence', 'share'), notComputed('layer_trace_agreement', 'share')],
  }

  const promises = PROMISE_IDS.map((promise): PromiseHealthRow => {
    const metrics = byPromise[promise]
    const live = metrics.filter((m) => m.producedLately && m.value != null)
    const state: HealthState = metrics.some((m) => m.state === 'needs_you') ? 'needs_you' : live.length > 0 ? 'ok' : 'not_checked'
    return { promise, state, measured: live.length, total: metrics.length, metrics }
  })
  return { generatedAt: nowDate.toISOString(), freshDays: FRESH_DAYS, promises }
}
