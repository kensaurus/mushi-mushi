/**
 * FILE: packages/server/supabase/functions/_shared/judge-review.ts
 * PURPOSE: The review step on /judge (2026-11-19, console UX overhaul): a disagreement row offers
 *          "Accept grader's view" and "Keep diagnosis", and both are plain PATCHes of the report
 *          (PATCH /v1/admin/reports/:id). This file turns the grader's free-text
 *          `suggested_correction` into a body that PATCH accepts, and says whether a person has
 *          already reviewed the disagreement.
 *
 *          - Only values PATCH would accept survive: a classifier category, one of the four
 *            severities, a non-empty component that names an area (not "unknown" or a hedge). A suggestion equal to the current value is
 *            dropped (nothing to change). No valid change left → null, and the console hides
 *            "Accept".
 *          - Reviewed = a person set the report's category (reports.category_confirmed_at) at or
 *            after the grade. Both buttons send `category`, so both clear the row without a new
 *            column. Since R4-2 (2026-12-10) only with the console's fresh passkey or authenticator
 *            proof (reports.category_confirmed_evidence 'person_verified'): an agent driving the
 *            owner's browser could otherwise mark disagreements reviewed.
 *
 * Pure: no Deno or database imports, so the vitest suite can exercise it.
 */

import { CLASSIFIER_REPORT_CATEGORIES } from './report-category.ts'
import { REPORT_SEVERITIES } from './report-list-filters.ts'
import { latestGradePerReport } from './judge-agreement.ts'
import { readRows } from './paged-read.ts'

export interface GraderPatch {
  category?: string
  severity?: string
  component?: string
}

interface ReportNow {
  category: string | null
  severity: string | null
  component: string | null
}

function clean(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null
}

/**
 * A suggested component that only doubts ("Unknown pending Sentry investigation", "Embedding
 * storage; exact file and function unconfirmed"): the grader's doubt, not an area to write onto the
 * report. On 2026-12-08, 4 of 15 grades offered "Accept" with text like this.
 */
const HEDGE_RE = /\b(?:unknown|unconfirmed|unverified|undetermined|unclear|pending|unspecified|not (?:known|confirmed|verified))\b/i

function isHedge(component: string): boolean {
  return HEDGE_RE.test(component)
}

/** The grader's correction as a PATCH body, or null when it changes nothing PATCH would accept. */
export function graderPatch(suggested: unknown, report: ReportNow): GraderPatch | null {
  if (!suggested || typeof suggested !== 'object') return null
  const s = suggested as Record<string, unknown>
  const out: GraderPatch = {}
  const category = clean(s.category)?.toLowerCase() ?? null
  if (category && (CLASSIFIER_REPORT_CATEGORIES as readonly string[]).includes(category) && category !== report.category) {
    out.category = category
  }
  const severity = clean(s.severity)?.toLowerCase() ?? null
  if (severity && (REPORT_SEVERITIES as readonly string[]).includes(severity) && severity !== report.severity) {
    out.severity = severity
  }
  const component = clean(s.component)
  if (component && component.length <= 200 && component !== report.component && !isHedge(component)) out.component = component
  return Object.keys(out).length > 0 ? out : null
}

/** A verified person set the category at or after this grade: the disagreement has been reviewed. */
export function reviewedAfterGrade(categoryConfirmedAt: string | null | undefined, gradedAt: string, evidence: string | null | undefined): boolean {
  if (!categoryConfirmedAt || evidence !== 'person_verified') return false
  const c = Date.parse(categoryConfirmedAt)
  const g = Date.parse(gradedAt)
  return Number.isFinite(c) && Number.isFinite(g) && c >= g
}

/**
 * Disagreements that ask a person (r7.2 signal audit): the diagnosis is overconfident, or the
 * report is noise. Every other reason (vague repro, a wrong or missing component, small severity
 * moves) is a nit: it stays in the weekly grade, not the badge. A wrong category no longer asks a
 * person (review r3 P1-4, 2026-12-10): the category does not decide agreement, the breakdown code
 * has its own grade, so an older grade that disagreed on the category alone stops counting here.
 */
export const SUBSTANTIVE_DISAGREEMENT_REASONS = ['overconfident', 'noise'] as const
/** Days the badge and the Checks count look back. */
export const SUBSTANTIVE_DISAGREEMENT_DAYS = 14

/** Severity rank, low 1 to critical 4 (REPORT_SEVERITIES reversed). */
function severityRank(v: unknown): number | null {
  if (typeof v !== 'string') return null
  const i = (REPORT_SEVERITIES as readonly string[]).indexOf(v.trim().toLowerCase())
  return i < 0 ? null : REPORT_SEVERITIES.length - i
}

export interface GradedDisagreement {
  classification_agreed: boolean | null
  disagreement_reason: string | null
  suggested_correction: unknown
}

/**
 * Does this grade count on the badge and in Checks? A wrong_severity counts only when the grader's
 * suggested severity is 2 or more ranks from the report's (low → high, medium → critical).
 */
export function isSubstantiveDisagreement(row: GradedDisagreement, reportSeverity: string | null | undefined): boolean {
  if (row.classification_agreed !== false) return false
  const reason = row.disagreement_reason
  if (reason && (SUBSTANTIVE_DISAGREEMENT_REASONS as readonly string[]).includes(reason)) return true
  if (reason !== 'wrong_severity') return false
  const to = severityRank((row.suggested_correction as { severity?: unknown } | null)?.severity)
  const from = severityRank(reportSeverity)
  return to !== null && from !== null && Math.abs(to - from) >= 2
}

/**
 * The verdict judge-batch stores, with the category taken out of it (review r3 P1-4, 2026-12-10,
 * lead, on the owner's delegation): the prompt says the category never decides agreement, and
 * this holds a grader that still disagrees "wrong_category" to it. Such a disagreement stays one
 * only when its correction also names another area, or a severity 2 or more ranks away (then it
 * is filed under that reason); otherwise it is an agreement. The suggested correction is stored as
 * it came either way, and the category itself is never changed here.
 */
export function categoryFreeVerdict(
  grade: { classification_agreed: boolean | null; disagreement_reason?: string | null; suggested_correction?: unknown },
  report: ReportNow,
): { classification_agreed: boolean | null; disagreement_reason: string | null } {
  if (grade.classification_agreed !== false) return { classification_agreed: grade.classification_agreed, disagreement_reason: null }
  const reason = grade.disagreement_reason ?? null
  if (reason !== 'wrong_category') return { classification_agreed: false, disagreement_reason: reason }
  const patch = graderPatch(grade.suggested_correction, report)
  if (patch?.component) return { classification_agreed: false, disagreement_reason: 'wrong_component' }
  const to = severityRank(patch?.severity)
  const from = severityRank(report.severity)
  if (to !== null && from !== null && Math.abs(to - from) >= 2) return { classification_agreed: false, disagreement_reason: 'wrong_severity' }
  return { classification_agreed: true, disagreement_reason: null }
}

type Read<T> = PromiseLike<{ data: T[] | null; error: { message: string } | null }>
/**
 * The database client, loosely typed so this file keeps no database import. A structural query
 * type here made Deno's check of the api function instantiate the client type too deeply (TS2589).
 */
interface DisagreementDb {
  // deno-lint-ignore no-explicit-any
  from(table: string): any
}

/** Report ids per read when looking for a later grade. */
const LATER_GRADE_CHUNK = 100

/**
 * The substantive disagreements of these apps since `sinceIso`, newest first (at most 1,000
 * disagreeing grades read), with each one's report and grade time. Null when a read fails.
 *
 * Each report counts by its latest grade in the window (judge-agreement.ts, 2026-12-09): a
 * re-grade adds a row, so a report graded wrong and then right no longer counts, and a report
 * graded wrong twice counts once. The disagreeing grades are read first; any later grade of the
 * same report in the window (an agreement, or a disagreement read above) replaces them.
 */
export async function readSubstantiveDisagreements(
  db: DisagreementDb,
  projectIds: readonly string[],
  sinceIso: string,
): Promise<Array<{ reportId: string | null; gradedAt: string }> | null> {
  if (projectIds.length === 0) return []
  const graded = await (db
    .from('classification_evaluations')
    .select('report_id, created_at, classification_agreed, disagreement_reason, suggested_correction')
    .in('project_id', projectIds)
    .gte('created_at', sinceIso)
    .eq('classification_agreed', false)
    .order('created_at', { ascending: false })
    .limit(1000) as Read<GradedDisagreement & { report_id: string | null; created_at: string }>)
  if (graded.error) return null
  // One disagreement per report: its latest.
  const latest = latestGradePerReport(graded.data ?? [])
  // A later grade of the same report that agreed (or gave no verdict) replaces the disagreement.
  const reportIds = [...new Set(latest.map((r) => r.report_id).filter((id): id is string => !!id))]
  const newest = new Map<string, number>()
  for (let i = 0; i < reportIds.length; i += LATER_GRADE_CHUNK) {
    const res = await (readRows('classification_evaluations', (count) => db
      .from('classification_evaluations')
      .select('report_id, created_at', { count })
      .in('project_id', projectIds)
      .in('report_id', reportIds.slice(i, i + LATER_GRADE_CHUNK))
      .gte('created_at', sinceIso)
      .order('created_at', { ascending: false })) as Read<{ report_id: string | null; created_at: string }>)
    if (res.error) return null
    for (const r of res.data ?? []) {
      const t = Date.parse(r.created_at)
      if (r.report_id && Number.isFinite(t) && t > (newest.get(r.report_id) ?? -Infinity)) newest.set(r.report_id, t)
    }
  }
  const rows = latest.filter((r) => {
    if (!r.report_id) return true
    const t = Date.parse(r.created_at)
    return !(Number.isFinite(t) && (newest.get(r.report_id) ?? -Infinity) > t)
  })
  const ids = [...new Set(rows.filter((r) => r.disagreement_reason === 'wrong_severity' && r.report_id).map((r) => r.report_id!))]
  const severity = new Map<string, string | null>()
  for (let i = 0; i < ids.length; i += 100) {
    const res = await (db.from('reports').select('id, severity').in('id', ids.slice(i, i + 100)) as Read<{ id: string; severity: string | null }>)
    if (res.error) return null
    for (const r of res.data ?? []) severity.set(r.id, r.severity)
  }
  return rows
    .filter((r) => isSubstantiveDisagreement(r, r.report_id ? severity.get(r.report_id) : null))
    .map((r) => ({ reportId: r.report_id, gradedAt: r.created_at }))
}
