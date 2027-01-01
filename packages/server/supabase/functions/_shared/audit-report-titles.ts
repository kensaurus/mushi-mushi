/**
 * FILE: packages/server/supabase/functions/_shared/audit-report-titles.ts
 * PURPOSE: The report each activity-log row is about, with its title, so the
 *          log can name it instead of printing an id (report 0dd17364).
 *
 * OVERVIEW:
 * - A row names its report in `metadata.report_id`, or is about the report
 *   itself. A fix row that names none is traced through its fix attempt.
 * - One read of the fix attempts (only when a row needs it) and one read of the
 *   reports cover the whole page, however many rows it has.
 *
 * NOTES:
 * - Both reads are limited to `projectIds`: the projects whose reports the
 *   caller may open. A restricted report (restricted-reports.ts) gets no title.
 * - A failed read gives no titles. The log still loads, with ids.
 */
import type { getServiceClient } from './db.ts'
import { log } from './logger.ts'
import { errorForLog } from './log-error.ts'
import { reportDisplayTitle } from './report-display-title.ts'

type Db = ReturnType<typeof getServiceClient>

export interface AuditSubjectRow {
  resource_type: string | null
  resource_id: string | null
  metadata?: unknown
}

export interface AuditReportName {
  /** The report the row is about, or null when it names none. */
  report_id: string | null
  /** Its title, only when the caller may read it. */
  report_title: string | null
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function uuidOrNull(value: unknown): string | null {
  const id = typeof value === 'string' ? value.trim().toLowerCase() : ''
  return UUID_RE.test(id) ? id : null
}

/** The report the row itself names. */
function namedReportId(row: AuditSubjectRow): string | null {
  const metadata = row.metadata && typeof row.metadata === 'object' ? (row.metadata as Record<string, unknown>) : null
  return uuidOrNull(metadata?.report_id) ?? (row.resource_type === 'report' ? uuidOrNull(row.resource_id) : null)
}

/** The fix attempt to ask for a report, when the row names no report. */
function attemptIdOf(row: AuditSubjectRow): string | null {
  return row.resource_type === 'fix_attempt' && !namedReportId(row) ? uuidOrNull(row.resource_id) : null
}

const distinct = (ids: Array<string | null>) => [...new Set(ids.filter((id): id is string => id !== null))]

/** One answer per row, in the order given. */
export async function auditReportNames(
  db: Db,
  rows: readonly AuditSubjectRow[],
  projectIds: readonly string[],
): Promise<AuditReportName[]> {
  const reportOfAttempt = new Map<string, string>()
  const attemptIds = projectIds.length > 0 ? distinct(rows.map(attemptIdOf)) : []
  if (attemptIds.length > 0) {
    const { data, error } = await db.from('fix_attempts').select('id, report_id').in('id', attemptIds).in('project_id', [...projectIds])
    if (error) log.warn('audit log: fix attempts not read, rows keep their ids', { err: errorForLog(error) })
    for (const attempt of (data ?? []) as Array<{ id: string; report_id: string | null }>) {
      if (attempt.report_id) reportOfAttempt.set(attempt.id, attempt.report_id)
    }
  }

  const ids = rows.map((row) => namedReportId(row) ?? reportOfAttempt.get(attemptIdOf(row) ?? '') ?? null)
  const titles = new Map<string, string>()
  const reportIds = projectIds.length > 0 ? distinct(ids) : []
  if (reportIds.length > 0) {
    const { data, error } = await db
      .from('reports')
      .select('id, title, summary, description')
      .in('id', reportIds)
      .in('project_id', [...projectIds])
      .is('restricted_at', null)
    if (error) log.warn('audit log: report titles not read, rows keep their ids', { err: errorForLog(error) })
    for (const report of (data ?? []) as Array<{ id: string; title: string | null; summary: string | null; description: string | null }>) {
      const title = reportDisplayTitle(report)
      if (title) titles.set(report.id, title)
    }
  }
  return ids.map((id) => ({ report_id: id, report_title: id ? (titles.get(id) ?? null) : null }))
}
