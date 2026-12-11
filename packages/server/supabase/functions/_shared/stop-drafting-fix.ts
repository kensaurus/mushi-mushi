/**
 * FILE: packages/server/supabase/functions/_shared/stop-drafting-fix.ts
 * PURPOSE: Stop a fix that is still drafting, from the bug page. Ends a live
 *          attempt as failed (so the page leaves Drafting), stops a local
 *          claim, and cancels a queued or running dispatch.
 */

import type { getServiceClient } from './db.ts'

type Db = ReturnType<typeof getServiceClient>

/** Stored on the attempt. humanizeFixError turns it into "This fix was stopped." */
export const STOPPED_FROM_BUG_PAGE = 'Stopped from the bug page.'

const LIVE = ['queued', 'running', 'pending', 'dispatched'] as const

export type CancelCloud = (
  db: Db,
  input: { attemptId: string; projectId: string; kind: string; externalAgentId?: string | null; externalRunId?: string | null },
) => Promise<{ vendorCancelled: boolean }>

type Err = { code?: string; message?: string } | null

function gone(e: Err): boolean {
  return !!e && (e.code === '42P01' || e.code === 'PGRST205')
}

/**
 * Stop the live fix on one report. `missing` when the report is not there.
 * `stopped` is false when nothing was drafting.
 */
export async function stopDraftingFix(
  db: Db,
  reportId: string,
  opts: { now?: Date; cancelCloud?: CancelCloud } = {},
): Promise<{ missing: boolean; stopped: boolean }> {
  const nowIso = (opts.now ?? new Date()).toISOString()
  const { data: report, error: reportErr } = await db.from('reports').select('id, project_id, status').eq('id', reportId).maybeSingle()
  if (reportErr) throw new Error(reportErr.message)
  if (!report) return { missing: true, stopped: false }
  const projectId = (report as { project_id: string }).project_id

  const [attemptsRes, jobsRes, claimsRes] = await Promise.all([
    db.from('fix_attempts').select('id, status').eq('report_id', reportId).in('status', [...LIVE]),
    db.from('fix_dispatch_jobs').select('id, status, fix_attempt_id, dispatch_metadata').eq('report_id', reportId).in('status', ['queued', 'running']),
    db.from('work_claims').select('id').eq('report_id', reportId).eq('status', 'active').gt('lease_until', nowIso),
  ])
  if (attemptsRes.error) throw new Error(attemptsRes.error.message)
  if (jobsRes.error) throw new Error(jobsRes.error.message)
  const claims = claimsRes.error && !gone(claimsRes.error) ? null : ((claimsRes.data ?? []) as Array<{ id: string }>)
  if (claims === null) throw new Error(claimsRes.error?.message ?? 'claims')

  const attempts = (attemptsRes.data ?? []) as Array<{ id: string }>
  const jobs = (jobsRes.data ?? []) as Array<{ id: string; fix_attempt_id: string | null; dispatch_metadata: Record<string, unknown> | null }>
  const fixing = (report as { status?: string }).status === 'fixing'
  if (!attempts.length && !jobs.length && !claims.length && !fixing) return { missing: false, stopped: false }

  if (claims.length) {
    const { error } = await db
      .from('work_claims')
      .update({ status: 'done', outcome: 'stopped', failure_kind: null, detail: STOPPED_FROM_BUG_PAGE, finished_at: nowIso, updated_at: nowIso })
      .in('id', claims.map((c) => c.id))
      .eq('status', 'active')
    if (error && !gone(error)) throw new Error(error.message)
  }
  const queue = await db.from('work_queue').delete().eq('report_id', reportId)
  if (queue.error && !gone(queue.error)) throw new Error(queue.error.message)

  if (jobs.length) {
    const { error } = await db
      .from('fix_dispatch_jobs')
      .update({ status: 'cancelled', finished_at: nowIso, error: STOPPED_FROM_BUG_PAGE })
      .in('id', jobs.map((j) => j.id))
      .in('status', ['queued', 'running'])
    if (error) throw new Error(error.message)
    for (const j of jobs) {
      const agent = (j.dispatch_metadata?.cloud_agent ?? null) as { kind?: string; externalAgentId?: string; externalRunId?: string | null } | null
      if (!agent?.kind || !j.fix_attempt_id || !opts.cancelCloud) continue
      await opts.cancelCloud(db, {
        attemptId: j.fix_attempt_id,
        projectId,
        kind: agent.kind,
        externalAgentId: agent.externalAgentId ?? null,
        externalRunId: agent.externalRunId ?? null,
      })
    }
  }

  const attemptIds = [...new Set([...attempts.map((a) => a.id), ...jobs.map((j) => j.fix_attempt_id).filter((id): id is string => !!id)])]
  if (attemptIds.length) {
    const { error } = await db
      .from('fix_attempts')
      .update({ status: 'failed', error: STOPPED_FROM_BUG_PAGE, failure_category: 'stopped', completed_at: nowIso })
      .in('id', attemptIds)
      .in('status', [...LIVE, 'cancelled'])
    if (error) throw new Error(error.message)
  }

  if (fixing) {
    const { error } = await db.from('reports').update({ status: 'classified' }).eq('id', reportId).eq('status', 'fixing')
    if (error) throw new Error(error.message)
  }
  return { missing: false, stopped: true }
}
