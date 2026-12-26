/**
 * FILE: apps/admin/src/lib/fileReport.ts
 * PURPOSE: Files one report for an app from the console (POST /v1/admin/projects/:id/reports): at once
 *          from "Report an issue", or later for one that waited on the phone (waitingReports.ts).
 *
 *          `key` names this one report. Sent again with the same key and words, because nobody heard
 *          the first answer, the server answers with the report it already has.
 */
import { apiFetch } from './supabase'

export interface ReportToFile {
  projectId: string
  body: { title: string; screenshotDataUrl?: string } & Record<string, unknown>
  /** A fix lane on somebody else's machine: the report joins its queue after it is filed. */
  lane?: { id: string; name: string } | null
}

export type Filed = { ok: true; reportId: string; note: string | null } | { ok: false; code: string; message: string }

export async function fileReport(report: ReportToFile, key: string): Promise<Filed> {
  const res = await apiFetch<{ reportId: string }>(`/v1/admin/projects/${encodeURIComponent(report.projectId)}/reports`, {
    method: 'POST',
    body: JSON.stringify(report.body),
    idempotencyKey: key,
  })
  if (!res.ok || !res.data) {
    const message = res.error?.message ?? ''
    // A server from before 2026-12-25 refuses the field by its name.
    const old = report.body.screenshotDataUrl !== undefined && /unrecognized key/i.test(message)
    return {
      ok: false,
      code: res.error?.code ?? 'ERROR',
      message: old ? 'This server does not take pictures yet. Update it, or remove the picture and describe what you saw.' : message || 'The report was not filed. Try again in a moment.',
    }
  }
  const reportId = res.data.reportId
  if (!report.lane) return { ok: true, reportId, note: null }
  const queued = await apiFetch(`/v1/admin/work/lanes/${encodeURIComponent(report.lane.id)}/queue`, {
    method: 'PUT',
    body: JSON.stringify({ reportIds: [reportId], append: true }),
  })
  return {
    ok: true,
    reportId,
    note: queued.ok ? null : `Filed, but not queued on ${report.lane.name}: ${queued.error?.message ?? 'try again from Workers.'} Any free lane can still take it.`,
  }
}
