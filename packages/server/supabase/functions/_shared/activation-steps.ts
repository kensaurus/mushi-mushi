/**
 * FILE: packages/server/supabase/functions/_shared/activation-steps.ts
 * PURPOSE: The three activation steps of ADR 0075 §10, per account
 *          (organization), computed at read time from existing rows:
 *            A1  a diagnosis of your own app (amended 2026-12-08);
 *            A2  the first report from someone else;
 *            A3  the first merged fix.
 *          Home shows them as a checklist while one is open; the operator
 *          Growth page shows the median minutes from sign-up to A1.
 *
 * Own report: one about the account's own app, sent by its people.
 *   - custom_metadata.source names a person filing by hand (`admin_file`);
 *   - or reporter_user_id is one of the account's members;
 *   - or it came through the widget/SDK from a local dev URL (the developer
 *     testing their own app, report-origin.ts).
 * A1 is also reached when the account opened the findings of the free check
 * of its own site it signed up from (`own_check_viewed`, claimedCheck.ts).
 * Canned reports are NOT A1 (ADR 0075 §10 as amended 2026-12-08): the
 * console's pre-written test report and the `mushi init` test carry the same
 * content for everyone, so they show what a diagnosis looks like but say
 * nothing about the person's app.
 * Someone else's report: a real end-user report from a deployed app
 *   (isActivationCandidate, activation.ts) whose reporter is not a member.
 * The sample bug every new project starts with (sample-report.ts) and the
 * marketing seed are neither.
 *
 * Times: A1 and A2 use the report's created_at (there is no classified_at
 * column; a diagnosis lands seconds after); A3 uses fix_attempts.merged_at.
 *
 * Pure: no Deno globals, so vitest imports it.
 */

import { END_USER_REPORT_SOURCES, isActivationCandidate } from './activation.ts'
import { isNonRealReport } from './first-report.ts'
import { isLocalDevUrl } from './report-origin.ts'
import { GOAL_IDS, type GoalId } from './goal-steps.ts'

/** custom_metadata.source values a person produces about their own app. */
export const OWN_REPORT_SOURCES: ReadonlySet<string> = new Set(['admin_file'])

/** Canned test reports: the same pre-written content for every account, never A1. */
const CANNED_REPORT_SOURCES: ReadonlySet<string> = new Set(['admin_test_report', 'cli_wizard'])

export const ACTIVATION_STEP_IDS = ['a1', 'a2', 'a3'] as const
export type ActivationStepId = (typeof ACTIVATION_STEP_IDS)[number]

export interface StepReportRow {
  id: string
  created_at: string
  source: string | null
  custom_metadata: Record<string, unknown> | null
  /** environment->>url */
  url: string | null
  reporter_user_id: string | null
  /** stage2_analysis is not null */
  has_diagnosis: boolean
}

export interface ActivationStep {
  done: boolean
  /** When the step was reached (ISO), or null while open. */
  at: string | null
}

export interface ActivationSteps {
  a1: ActivationStep
  a2: ActivationStep
  a3: ActivationStep
  /** All three reached. */
  complete: boolean
  /** The first open step, in order, or null when complete. */
  next: ActivationStepId | null
  /**
   * While A2 is open: how many bug-button reports the account has, all of them its own (local
   * dev, a member, the sample), so the step can say why they do not count (J6). Absent when 0.
   */
  a2OwnReports?: number
}

function metaSource(row: Pick<StepReportRow, 'custom_metadata'>): string | null {
  const s = row.custom_metadata?.source
  return typeof s === 'string' ? s : null
}

/** A report the account's own people sent (see the file header). */
export function isOwnReport(row: StepReportRow, memberIds: ReadonlySet<string>): boolean {
  const meta = metaSource(row)
  if (meta && CANNED_REPORT_SOURCES.has(meta)) return false
  if (meta && OWN_REPORT_SOURCES.has(meta)) return true
  // The sample and the marketing seed are nobody's report.
  if (isNonRealReport(row.custom_metadata)) return false
  if (row.reporter_user_id && memberIds.has(row.reporter_user_id)) return true
  return END_USER_REPORT_SOURCES.has(row.source ?? 'widget') && isLocalDevUrl(row.url)
}

/** A real end-user report from a deployed app, sent by someone outside the account. */
export function isOutsideReport(row: StepReportRow, memberIds: ReadonlySet<string>): boolean {
  if (!isActivationCandidate(row)) return false
  return !(row.reporter_user_id && memberIds.has(row.reporter_user_id))
}

function earliest(rows: readonly StepReportRow[], keep: (r: StepReportRow) => boolean): string | null {
  let best: string | null = null
  for (const r of rows) {
    if (!keep(r)) continue
    if (best === null || Date.parse(r.created_at) < Date.parse(best)) best = r.created_at
  }
  return best
}

const step = (at: string | null): ActivationStep => ({ done: at !== null, at })

function earlierOf(a: string | null, b: string | null): string | null {
  if (a === null || !Number.isFinite(Date.parse(a))) return b !== null && Number.isFinite(Date.parse(b)) ? b : null
  if (b === null || !Number.isFinite(Date.parse(b))) return a
  return Date.parse(a) <= Date.parse(b) ? a : b
}

/**
 * The three steps from candidate rows. The caller may pass a superset (each
 * row is checked again here), so its queries can filter loosely.
 */
export function computeActivationSteps(input: {
  /** Candidate own reports; only diagnosed own ones count. */
  ownReports: readonly StepReportRow[]
  /** Candidate reports from outside the account. */
  outsideReports: readonly StepReportRow[]
  /** The account's earliest fix_attempts.merged_at, or null. */
  firstMergedAt: string | null
  memberIds: ReadonlySet<string>
  /** When the account first opened its own site's free-check findings, or null. */
  ownCheckViewedAt?: string | null
}): ActivationSteps {
  const ownReportAt = earliest(input.ownReports, (r) => r.has_diagnosis && isOwnReport(r, input.memberIds))
  const a1 = step(earlierOf(ownReportAt, input.ownCheckViewedAt ?? null))
  const a2 = step(earliest(input.outsideReports, (r) => isOutsideReport(r, input.memberIds)))
  const a3 = step(input.firstMergedAt)
  const steps = { a1, a2, a3 }
  const next = ACTIVATION_STEP_IDS.find((id) => !steps[id].done) ?? null
  return { ...steps, complete: next === null, next }
}

export interface SignupToA1 {
  /** The account owner's sign-up time (ISO). */
  signedUpAt: string
  /** When A1 was reached (ISO), or null. */
  a1At: string | null
  /** The owner's starting point (ADR 0128), validated; 'none' when unset or unknown. */
  goal?: GoalId | 'none'
}

export interface A1MedianSummary {
  /** Accounts in the window. */
  accounts: number
  /** Of those, how many reached A1. */
  reachedA1: number
  /** Median minutes from sign-up to A1 over the accounts that reached it (1 decimal), or null. */
  medianMinutes: number | null
}

/** Median minutes sign-up -> A1 (ADR 0075 §10 headline measure; target under 10). */
export function summarizeSignupToA1(rows: readonly SignupToA1[]): A1MedianSummary {
  const minutes = rows
    .filter((r) => r.a1At !== null)
    .map((r) => Math.max(0, (Date.parse(r.a1At as string) - Date.parse(r.signedUpAt)) / 60_000))
    .filter((m) => Number.isFinite(m))
    .sort((a, b) => a - b)
  let median: number | null = null
  if (minutes.length > 0) {
    const mid = Math.floor(minutes.length / 2)
    median = minutes.length % 2 === 1 ? minutes[mid] : (minutes[mid - 1] + minutes[mid]) / 2
    median = Math.round(median * 10) / 10
  }
  return { accounts: rows.length, reachedA1: minutes.length, medianMinutes: median }
}

/** One starting point's share of the sign-up -> A1 measure (ADR 0128 decision 8). */
export interface A1GoalSummary extends A1MedianSummary {
  goal: GoalId | 'none'
}

/**
 * The same median per starting point, for the goals that have accounts, in GOAL_IDS order and
 * 'none' last. A row without a goal counts as 'none'. The headline summary is unchanged.
 */
export function summarizeSignupToA1ByGoal(rows: readonly SignupToA1[]): A1GoalSummary[] {
  const order: ReadonlyArray<GoalId | 'none'> = [...GOAL_IDS, 'none']
  return order
    .map((goal) => ({ goal, rows: rows.filter((r) => (r.goal ?? 'none') === goal) }))
    .filter((g) => g.rows.length > 0)
    .map((g) => ({ goal: g.goal, ...summarizeSignupToA1(g.rows) }))
}
