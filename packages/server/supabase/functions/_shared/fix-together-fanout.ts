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

/** Report statuses a pull request may move to Fixing (PATCH /v1/admin/fixes keeps the same list). */
export const OPEN_FOR_FIXING = ['new', 'pending', 'submitted', 'queued', 'classified', 'grouped', 'triaged', 'in_progress', 'reopened']

/**
 * The combined pull request opened: every other report it fixes goes to
 * Fixing with the PR's link, and its reporter hears it, as the lead report
 * does on the same path. Only from an open status: a report someone closed
 * meanwhile stays closed.
 */
export async function moveCombinedReportsToFixing(
  db: Db,
  leadId: string,
  pr: { url: string; branch?: string | null },
  notify: (input: { projectId: string; reportId: string; reporterTokenHash: string; previousStatus: string | null; newStatus: string }) => Promise<unknown>,
): Promise<FanOutResult> {
  return await forEachCombinedChild(db, leadId, 'pull request opened', async (child) => {
    const { data: before, error: readErr } = await db
      .from('reports')
      .select('status, reporter_token_hash')
      .eq('id', child.report_id)
      .eq('project_id', child.project_id)
      .maybeSingle()
    if (readErr) throw new Error(readErr.message)
    const row = before as { status?: string | null; reporter_token_hash?: string | null } | null
    const prior = row ? { status: row.status ?? null, reporter_token_hash: row.reporter_token_hash ?? null } : null
    const { data: moved, error } = await db
      .from('reports')
      .update({ fix_pr_url: pr.url, ...(pr.branch ? { fix_branch: pr.branch } : {}), status: 'fixing', processing_error: null })
      .eq('id', child.report_id)
      .eq('project_id', child.project_id)
      .in('status', OPEN_FOR_FIXING)
      .select('id')
    if (error) throw new Error(error.message)
    if (Array.isArray(moved) && moved.length > 0 && prior?.reporter_token_hash) {
      await notify({ projectId: child.project_id, reportId: child.report_id, reporterTokenHash: prior.reporter_token_hash, previousStatus: prior.status ?? null, newStatus: 'fixing' })
    }
  })
}

/**
 * A local worker registered the fix of a combined claim (POST /v1/admin/fixes,
 * ADR 0111): each other report its claim holds gets its own attempt under this
 * one, so every report shows the run and, later, the pull request. Returns
 * those reports; none when the claim is a single report's.
 */
export async function attachCombinedAttempts(
  db: Db,
  lead: { attemptId: string; reportId: string; projectId: string; agent: string },
): Promise<string[]> {
  try {
    const { data: claim, error } = await db
      .from('work_claims')
      .select('id')
      .eq('report_id', lead.reportId)
      .eq('status', 'active')
      .is('combined_into', null)
      .maybeSingle()
    if (error || !claim) return []
    const { data: kids, error: kidsErr } = await db
      .from('work_claims')
      .select('report_id')
      .eq('combined_into', (claim as { id: string }).id)
      .eq('status', 'active')
    if (kidsErr) return []
    const ids = [...new Set(((kids ?? []) as Array<{ report_id: string | null }>).map((k) => k.report_id).filter((r): r is string => !!r && r !== lead.reportId))]
    if (ids.length === 0) return []
    const { error: insErr } = await db
      .from('fix_attempts')
      .insert(ids.map((reportId) => ({ report_id: reportId, project_id: lead.projectId, agent: lead.agent, status: 'pending', combined_into: lead.attemptId })))
    if (insErr) {
      log.error('combined fix: the other reports\' attempts were not stored', { leadAttemptId: lead.attemptId, err: insErr.message })
      return []
    }
    return ids
  } catch (err) {
    log.error('combined fix: attaching the other reports failed', { leadAttemptId: lead.attemptId, err: err instanceof Error ? err.message : String(err) })
    return []
  }
}
