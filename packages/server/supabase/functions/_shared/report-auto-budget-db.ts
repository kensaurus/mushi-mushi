/**
 * FILE: packages/server/supabase/functions/_shared/report-auto-budget-db.ts
 * PURPOSE: The reads and the one write behind report-auto-budget.ts (review r3 P1-2): how many
 *          fix attempts and AI review runs a report has had, and the stored stop
 *          (`reports.custom_metadata.auto_paused`) an automatic path writes when it refuses.
 *
 * Reviews are counted from `llm_invocations` (function `agent-pr-review`, success): one row per
 * model call, whoever asked for it, and indexed on report_id. `fix_reviews` keeps one row per PR
 * whose round count began only with migration 20261215171500, so it undercounts older reports.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { activeAutoPause, autoPauseFor, countFixAttempts, type AutoPauseWhy, type ReportAutoUsage } from './report-auto-budget.ts'

type Db = SupabaseClient

const REVIEW_FUNCTION = 'agent-pr-review'

/**
 * Fix attempts and AI review runs on one report since it was last reopened (`since`, normally
 * reports.reopened_at; all time when null). Null when a read failed or came back in a shape it
 * cannot count. Never throws: each caller says what an unreadable budget means for it.
 */
export async function readReportAutoUsage(db: Db, reportId: string, since?: string | null): Promise<ReportAutoUsage | null> {
  try {
    let reviews = db.from('llm_invocations').select('id', { count: 'exact', head: true }).eq('report_id', reportId).eq('function_name', REVIEW_FUNCTION).eq('status', 'success')
    if (since) reviews = reviews.gt('created_at', since)
    const [att, rev] = await Promise.all([db.from('fix_attempts').select('status, created_at').eq('report_id', reportId).limit(200), reviews])
    if (att.error || rev.error || !Array.isArray(att.data)) return null
    return { fixes: countFixAttempts(att.data as Array<{ status: string | null; created_at: string | null }>, since), reviews: rev.count ?? 0 }
  } catch {
    return null
  }
}

/** The report's last reopen (reports.reopened_at): the start of its budget window. Null when never, or unreadable. */
export async function readReopenedAt(db: Db, reportId: string): Promise<string | null> {
  try {
    const { data, error } = await db.from('reports').select('reopened_at').eq('id', reportId).maybeSingle()
    const at = (data as { reopened_at?: unknown } | null)?.reopened_at
    return !error && typeof at === 'string' ? at : null
  } catch {
    return null
  }
}

/**
 * Store the stop on the report once: a stop already stored is kept as it is (its counts say when
 * it stopped). The one exception: "may already be fixed" replaces a budget stop, because it tells
 * the person what to check; nothing replaces it. Never throws; returns whether it wrote.
 * Only `custom_metadata` changes: the status is the caller's (Decide for me parks it as triaged).
 */
export async function storeAutoPause(
  db: Db,
  input: { reportId: string; projectId: string; why: AutoPauseWhy; now?: Date; note?: string | null; checkQueued?: boolean; usage?: ReportAutoUsage | null },
): Promise<boolean> {
  try {
    const { data: row, error } = await db.from('reports').select('custom_metadata, reopened_at').eq('id', input.reportId).eq('project_id', input.projectId).maybeSingle()
    if (error || !row) return false
    const meta = ((row as { custom_metadata?: unknown }).custom_metadata ?? {}) as Record<string, unknown>
    const reopenedAt = (row as { reopened_at?: string | null }).reopened_at ?? null
    // A stop from before the last reopen no longer applies: it is replaced.
    const existing = activeAutoPause(meta, reopenedAt)
    if (existing && !(input.why === 'maybe_fixed' && existing.why !== 'maybe_fixed')) return false
    const usage = input.usage ?? (await readReportAutoUsage(db, input.reportId, reopenedAt)) ?? { fixes: 0, reviews: 0 }
    const auto_paused = autoPauseFor(input.why, usage, input.now ?? new Date(), { note: input.note ?? null, checkQueued: input.checkQueued })
    const { error: upErr } = await db
      .from('reports')
      .update({ custom_metadata: { ...meta, auto_paused } })
      .eq('id', input.reportId)
      .eq('project_id', input.projectId)
    return !upErr
  } catch {
    return false
  }
}
