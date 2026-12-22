/**
 * FILE: packages/server/supabase/functions/_shared/report-expiry.ts
 * PURPOSE: Set stale waiting reports aside, and put them back (Undo). One
 *          code path for the console's "Expire them" (api/routes/pipeline.ts)
 *          and the automatic expiry on the merge-queue tick (runAutoExpire).
 *
 *          An expiry is a status change, never a delete: status `dismissed`,
 *          closed_reason `expired_no_progress`, the old status in
 *          custom_metadata.expired. An end user's reporter is told one line
 *          ("We couldn't get to it for now and closed it. Reply if it still
 *          happens."), recorded as custom_metadata.close_notice (close-notice.ts;
 *          until 2026-12-09 an expiry told nobody: 17 of 20 silent closes). Undo restores it with a
 *          compare-and-set, only on a row still set aside. What may expire is
 *          decided in stuck-causes.ts (planExpiry); this file reads and writes.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import {
  EXPIRABLE_STATUSES,
  EXPIRED_CLOSED_REASON,
  planExpiry,
  STALE_EXPIRE_DAYS,
  unexpireTarget,
  type ExpiryReportRow,
  type ReportHistory,
} from './stuck-causes.ts'
import { mapWithConcurrency } from './concurrency.ts'
import { REAL_REPORT_OR_FILTER } from './open-bugs.ts'
import { withCloseNotice, type CloseNoticeRecord } from './close-notice.ts'
import { closeNoticeFor, readReporterUpdateSettings, type CloseNoticeRow, type ReporterUpdateSettings } from './close-notice-db.ts'

const CHUNK = 50
/** Reports per attempt read: ~20 attempts each at most stays under the 1000-row limit. */
const HISTORY_CHUNK = 40
const DAY = 86_400_000
/**
 * Reports the automatic expiry sets aside per run, so one run never moves a whole backlog at once.
 * @internal Exported for unit tests only.
 */
export const AUTO_EXPIRE_PER_RUN = 50

export interface ExpiryResult {
  id: string
  ok: boolean
  message: string
}

/** Each report's newest fix attempt (any age) and its PR count. Throws on a failed read. */
export async function readReportHistory(db: SupabaseClient, reportIds: readonly string[]): Promise<Map<string, ReportHistory>> {
  const out = new Map<string, ReportHistory>()
  const ids = [...new Set(reportIds)]
  const chunks: string[][] = []
  for (let i = 0; i < ids.length; i += HISTORY_CHUNK) chunks.push(ids.slice(i, i + HISTORY_CHUNK))
  // A few chunks at once: the pipeline read waits on this for up to 2000 reports.
  const parts = await mapWithConcurrency(chunks, 4, async (chunk) => {
    const { data, error } = await db
      .from('fix_attempts')
      .select('id, report_id, status, pr_url, pr_state, merged_at, failure_category, error, created_at, completed_at')
      .in('report_id', chunk)
      .order('created_at', { ascending: false })
      .limit(1000)
    if (error) throw new Error(error.message)
    return (data ?? []) as Array<ReportHistory['newest'] & { report_id: string }>
  })
  for (const rows of parts) {
    for (const a of rows) {
      const cur = out.get(a.report_id)
      const prs = (cur?.prs ?? 0) + (a.pr_url ? 1 : 0)
      const newest = !cur || a.created_at > cur.newest.created_at ? { ...a, error: a.error ? a.error.slice(0, 600) : null } : cur.newest
      out.set(a.report_id, { prs, newest })
    }
  }
  return out
}

async function queuedReportIds(db: SupabaseClient, reportIds: readonly string[]): Promise<Set<string>> {
  const out = new Set<string>()
  for (let i = 0; i < reportIds.length; i += CHUNK) {
    const { data, error } = await db.from('work_queue').select('report_id').in('report_id', reportIds.slice(i, i + CHUNK))
    if (error) throw new Error(error.message)
    for (const r of (data ?? []) as Array<{ report_id: string }>) out.add(r.report_id)
  }
  return out
}

async function readRows(db: SupabaseClient, ids: readonly string[]): Promise<ExpiryReportRow[]> {
  const rows: ExpiryReportRow[] = []
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { data, error } = await db
      .from('reports')
      .select('id, project_id, status, created_at, reopened_at, closed_reason, user_category, user_intent, reporter_token_hash, reporter_kind, source, custom_metadata')
      .in('id', ids.slice(i, i + CHUNK))
    if (error) throw new Error(error.message)
    rows.push(...((data ?? []) as ExpiryReportRow[]))
  }
  return rows
}

/** Write a plan: each row moves only if it still has the status the plan read. */
async function applyExpiry(db: SupabaseClient, rows: readonly ExpiryReportRow[], opts: { now: Date; by: string; auto: boolean; max?: number }): Promise<ExpiryResult[]> {
  const ids = rows.map((r) => r.id)
  const [history, queued] = await Promise.all([readReportHistory(db, ids), queuedReportIds(db, ids)])
  const plan = planExpiry(rows, history, { now: opts.now, by: opts.by, auto: opts.auto, queued })
  const results: ExpiryResult[] = plan.refused.map((r) => ({ id: r.id, ok: false, message: r.message }))
  const byId = new Map(rows.map((r) => [r.id, r as ExpiryReportRow & CloseNoticeRow]))
  const settings = new Map<string, ReporterUpdateSettings>()
  for (const e of plan.expire.slice(0, opts.max ?? plan.expire.length)) {
    const row = byId.get(e.id)
    let notice: CloseNoticeRecord | null = null
    if (row) {
      if (!settings.has(e.projectId)) settings.set(e.projectId, await readReporterUpdateSettings(db, e.projectId))
      notice = closeNoticeFor({ row, closedReason: EXPIRED_CLOSED_REASON, settings: settings.get(e.projectId)!, by: opts.auto ? 'automatic' : 'person', now: opts.now })
    }
    const { data, error } = await db
      .from('reports')
      .update({ status: 'dismissed', closed_reason: EXPIRED_CLOSED_REASON, custom_metadata: withCloseNotice(e.meta, notice) ?? e.meta, updated_at: opts.now.toISOString() })
      .eq('id', e.id)
      .eq('status', e.fromStatus)
      .select('id')
    if (error) results.push({ id: e.id, ok: false, message: 'It was not set aside; try again.' })
    else if (!data || (data as unknown[]).length === 0) results.push({ id: e.id, ok: false, message: 'It changed while you looked; nothing was done.' })
    else {
      const told = Boolean(notice?.sent && row?.reporter_token_hash)
      if (told) await tellReporter(db, e, row!.reporter_token_hash as string, notice!)
      results.push({ id: e.id, ok: true, message: told ? 'Set aside; its reporter is told. Undo puts it back.' : 'Set aside. Undo puts it back.' })
    }
  }
  return results
}

/** The reporter's one line for an expiry (report-status-notify.ts). A failed notice never undoes the expiry. */
async function tellReporter(db: SupabaseClient, e: { id: string; projectId: string; fromStatus: string }, token: string, notice: CloseNoticeRecord): Promise<void> {
  try {
    const { notifyReportStatusTransition } = await import('./report-status-notify.ts')
    await notifyReportStatusTransition(db, {
      projectId: e.projectId,
      reportId: e.id,
      reporterTokenHash: token,
      previousStatus: e.fromStatus,
      newStatus: 'dismissed',
      closedReason: EXPIRED_CLOSED_REASON,
      closeNotice: notice,
      // The stall was Mushi Mushi's, not the reporter's: no points lost.
      awardDismissPoints: false,
    })
  } catch {
    // notifyReportStatusTransition logs its own failures; the expiry stands.
  }
}

/** "Expire them" from the console: the given reports, any waiting cause but a verdict. */
export async function expireReports(db: SupabaseClient, reportIds: readonly string[], opts: { now: Date; by: string }): Promise<ExpiryResult[]> {
  const rows = await readRows(db, reportIds)
  const found = new Set(rows.map((r) => r.id))
  const missing: ExpiryResult[] = reportIds.filter((id) => !found.has(id)).map((id) => ({ id, ok: false, message: 'Report not found.' }))
  return [...missing, ...(await applyExpiry(db, rows, { ...opts, auto: false }))]
}

/** Undo: each report an expiry set aside gets its old status back. */
export async function unexpireReports(db: SupabaseClient, reportIds: readonly string[], opts: { now: Date }): Promise<ExpiryResult[]> {
  const rows = await readRows(db, reportIds)
  const results: ExpiryResult[] = []
  for (const id of reportIds) {
    const r = rows.find((x) => x.id === id)
    if (!r) {
      results.push({ id, ok: false, message: 'Report not found.' })
      continue
    }
    const t = unexpireTarget(r)
    if (!t.ok) {
      results.push({ id, ok: false, message: t.message })
      continue
    }
    const { data, error } = await db
      .from('reports')
      .update({ status: t.status, closed_reason: null, custom_metadata: t.meta, updated_at: opts.now.toISOString() })
      .eq('id', id)
      .eq('status', 'dismissed')
      .eq('closed_reason', EXPIRED_CLOSED_REASON)
      .select('id')
    if (error || !data || (data as unknown[]).length === 0) results.push({ id, ok: false, message: 'It was not put back; try again.' })
    else results.push({ id, ok: true, message: 'Back in the list, waiting for a fix.' })
  }
  return results
}

/**
 * The automatic expiry (merge-queue tick): in apps with "Decide for me" on,
 * waiting bug reports that Mushi itself gave up on (3 closed PRs, or a closed
 * PR and no new fix) and that saw no fix run for STALE_EXPIRE_DAYS. Oldest
 * first, AUTO_EXPIRE_PER_RUN at most.
 */
export async function runAutoExpire(db: SupabaseClient, opts: { now: Date; projectId?: string }): Promise<{ expired: number; looked: number }> {
  let sq = db.from('project_settings').select('project_id').eq('auto_decide_enabled', true)
  if (opts.projectId) sq = sq.eq('project_id', opts.projectId)
  const { data: on, error: onErr } = await sq
  if (onErr) throw new Error(onErr.message)
  const projectIds = ((on ?? []) as Array<{ project_id: string }>).map((r) => r.project_id)
  if (projectIds.length === 0) return { expired: 0, looked: 0 }
  const cutoff = new Date(opts.now.getTime() - STALE_EXPIRE_DAYS * DAY).toISOString()
  const { data, error } = await db
    .from('reports')
    // The reporter columns decide who is told (close-notice.ts): without them an end user's report
    // read as a machine's and the automatic expiry stayed silent.
    .select('id, project_id, status, created_at, reopened_at, closed_reason, user_category, user_intent, reporter_token_hash, reporter_kind, source, custom_metadata')
    .in('project_id', projectIds)
    .eq('lane', 'bug')
    .in('status', [...EXPIRABLE_STATUSES])
    .lt('created_at', cutoff)
    // THE open bugs (open-bugs.ts): never the sample bug, a test report or a seed.
    .or(REAL_REPORT_OR_FILTER)
    .order('created_at', { ascending: true })
    // Wide enough that agent answers (never expired) cannot fill the window and hide candidates.
    .limit(1000)
  if (error) throw new Error(error.message)
  const rows = (data ?? []) as ExpiryReportRow[]
  if (rows.length === 0) return { expired: 0, looked: 0 }
  const results = await applyExpiry(db, rows, { now: opts.now, by: 'auto', auto: true, max: AUTO_EXPIRE_PER_RUN })
  return { expired: results.filter((r) => r.ok).length, looked: rows.length }
}
