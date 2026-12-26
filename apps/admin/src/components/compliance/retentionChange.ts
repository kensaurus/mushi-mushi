/**
 * FILE: apps/admin/src/components/compliance/retentionChange.ts
 * PURPOSE: Plain-English consequence of shortening a retention window, shown
 *          in the confirm dialog before the change is saved.
 */

import { consoleDate } from '../../lib/format'

export type RetentionField =
  | 'reports_retention_days'
  | 'audit_retention_days'
  | 'llm_traces_retention_days'
  | 'byok_audit_retention_days'

export const RETENTION_FIELD_LABELS: Record<RetentionField, string> = {
  reports_retention_days: 'Reports',
  audit_retention_days: 'Audit log',
  llm_traces_retention_days: 'AI call logs',
  byok_audit_retention_days: 'AI key changes',
}

/** retention-sweep never deletes a younger AI call log: billing and the budgets read them (MIN_TRACE_RETENTION_DAYS). */
const AI_CALL_LOG_FLOOR_DAYS = 35

export function describeRetentionChange(
  field: RetentionField,
  from: number,
  to: number,
  projectName: string,
  legalHold: boolean,
): string {
  // Mid-sentence, so lower case, but "AI" stays "AI".
  const what = RETENTION_FIELD_LABELS[field].replace(/^(?!AI\b)./, (c) => c.toLowerCase())
  const head = `${projectName} will keep ${what} for ${to} days instead of ${from}.`
  if (legalHold) {
    return `${head} The project is on legal hold, so nothing is deleted until the hold is lifted.`
  }
  if (field === 'llm_traces_retention_days' && to < AI_CALL_LOG_FLOOR_DAYS) {
    return `${head} The newest ${AI_CALL_LOG_FLOOR_DAYS} days always stay, because billing reads them. Older ones can be permanently deleted at the next nightly sweep. This cannot be undone.`
  }
  return `${head} At the next nightly sweep, ${what} older than ${to} days can be permanently deleted. This cannot be undone.`
}

/** Column defaults of project_retention_policies (migration 20260418001300). */
const NEW_POLICY_DEFAULTS = {
  audit_retention_days: 730,
  llm_traces_retention_days: 90,
  byok_audit_retention_days: 365,
} as const

/**
 * A project with no policy row keeps its audit log and its record of AI key changes forever
 * (mushi_apply_retention only walks existing rows). Creating a row starts
 * those sweeps, so the confirm has to say so.
 */
export function describeNewPolicy(projectName: string, reportsDays: number): string {
  return (
    `${projectName} keeps reports for ${reportsDays} days, the same as today. ` +
    `A policy also starts deleting audit log entries older than ${NEW_POLICY_DEFAULTS.audit_retention_days} days ` +
    `and records of AI key changes older than ${NEW_POLICY_DEFAULTS.byok_audit_retention_days} days at the nightly sweep; ` +
    'today those are kept indefinitely. The reports window then stays fixed at this value (a later plan change no longer moves it) ' +
    'until you edit it, and you can change every window after the policy is created.'
  )
}

/** The day a legal hold is due for review: still to come, or missed. The same words for everybody who sees it. */
export function holdReviewWords(reviewAt: string, today = new Date().toISOString().slice(0, 10)): string {
  return reviewAt < today ? `Review overdue since ${consoleDate(reviewAt)}` : `Review on ${consoleDate(reviewAt)}`
}
