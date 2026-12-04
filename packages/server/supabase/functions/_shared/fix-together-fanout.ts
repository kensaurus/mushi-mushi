/**
 * FILE: packages/server/supabase/functions/_shared/fix-together-fanout.ts
 * PURPOSE: A combined fix (ADR 0111) moves each of its reports. The database
 *          copies the lead attempt's state onto its children
 *          (trg_fix_attempts_combined_push); what belongs to a report (its
 *          status, its reporter's notice, plugin events) runs here, once per
 *          child, from the same choke points a single fix uses.
 *
 * Partial failure: each child runs on its own; one that throws is logged and
 * returned in `failed`, the others still run. A child left behind is healed
 * by the fixing sweep (reconcileStuckFixingReports), which reads its mirrored
 * attempt like any other.
 */

import type { getServiceClient } from './db.ts'
import { log as rootLog } from './logger.ts'

const log = rootLog.child('fix-together')

/** The columns finalizeFixMerge and finalizeFixClosedUnmerged read, for a child. */
export const CHILD_COLUMNS = 'id, project_id, report_id, agent, branch, commit_sha, pr_url, pr_number, merged_at, status'

export interface CombinedChild {
  id: string
  project_id: string
  report_id: string
  agent: string | null
  branch: string | null
  commit_sha: string | null
  pr_url: string | null
  pr_number: number | null
  merged_at: string | null
  status: string | null
}

type Db = ReturnType<typeof getServiceClient>

/** Live children of a lead attempt (not cancelled). A missing column (before the migration) or a read error is no children. */
export async function combinedChildren(db: Db, leadAttemptId: string): Promise<CombinedChild[]> {
  try {
    const { data, error } = await db
      .from('fix_attempts')
      .select(CHILD_COLUMNS)
      .eq('combined_into', leadAttemptId)
      .neq('status', 'cancelled')
    if (error) {
      if (error.code !== '42703' && error.code !== 'PGRST204') log.warn('children of a combined fix unreadable', { leadAttemptId, err: error.message })
      return []
    }
    return Array.isArray(data) ? (data as CombinedChild[]) : []
  } catch (err) {
    log.warn('children of a combined fix unreadable', { leadAttemptId, err: err instanceof Error ? err.message : String(err) })
    return []
  }
}

export interface FanOutResult {
  done: string[]
  failed: Array<{ reportId: string; error: string }>
}

/** Run `fn` for each child of a lead attempt, each on its own; failures are logged and returned. */
export async function forEachCombinedChild(
  db: Db,
  leadAttemptId: string,
  what: string,
  fn: (child: CombinedChild) => Promise<unknown>,
): Promise<FanOutResult> {
  const out: FanOutResult = { done: [], failed: [] }
  for (const child of await combinedChildren(db, leadAttemptId)) {
    try {
      await fn(child)
      out.done.push(child.report_id)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      out.failed.push({ reportId: child.report_id, error: message })
      log.error(`combined fix: ${what} failed for one report`, { leadAttemptId, childAttemptId: child.id, reportId: child.report_id, err: message })
    }
  }
  return out
}

/** The attempt that owns the pull request: the lead of a child, else the attempt itself. */
export async function leadAttemptId(db: Db, attemptId: string): Promise<string> {
  const { data, error } = await db.from('fix_attempts').select('combined_into').eq('id', attemptId).maybeSingle()
  if (error) return attemptId
  return ((data as { combined_into?: string | null } | null)?.combined_into) || attemptId
}
