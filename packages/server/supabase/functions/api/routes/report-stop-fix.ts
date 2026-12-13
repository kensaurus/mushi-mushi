/**
 * FILE: packages/server/supabase/functions/api/routes/report-stop-fix.ts
 * PURPOSE: POST /v1/admin/reports/:id/stop-fix, the bug page's "Stop this fix"
 *          (report c87a84a3). Before it, a drafting fix could only be stopped
 *          from Fixes or Pipeline.
 *
 * OVERVIEW:
 * - Console session only (jwtAuth); viewers are refused, as for any change.
 * - Stops the local worker run, worker queue rows, cloud job and open attempts
 *   on the report (_shared/report-stop-fix.ts); the report stays open.
 * - 200 { stopped, attempts, message } when it stopped something. `stopped.runningCloud`
 *   is a vendor run that kept going (GitHub's agent): the attempt stays live.
 * - 409 NOTHING_RUNNING when no fix was running. 409 STILL_RUNNING when a job
 *   became running during the stop and is still running. 503 STOP_FAILED when
 *   the work could not be read or its attempt could not be updated; `data`
 *   says what already stopped (`partial`) so the page can reload.
 * - A local worker claim is stopped only by the app's owner or an admin, or
 *   the machine's owner, the same gate as "Stop this run" (work-status.ts).
 * - Audits each ended worker claim and the stop itself as `fix_dispatch.cancelled`
 *   (`source: 'bug_page_stop'`). A failed audit write is logged with the report
 *   or claim id; the response stays the stop's outcome.
 *
 * USAGE: served by api-repo; api forwards the path (api upload budget).
 */

import type { Context, Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { jwtAuth } from '../../_shared/auth.ts'
import { logAudit } from '../../_shared/audit.ts'
import { log } from '../../_shared/logger.ts'
import { cancelCloudAgentAttempt } from '../../_shared/agent-adapters.ts'
import { VENDOR_STILL_RUNNING_ERROR, type CancelCloud } from '../../_shared/report-close-runs.ts'
import { stopFixFailure, stopFixOnReport, type StopFixResult } from '../../_shared/report-stop-fix.ts'
import { canAccessReportProject, dbError, parseUuidParam, userCanAccessProject } from '../shared.ts'
import { denyViewerWrite } from '../viewer-gate.ts'

type Ctx = Context<{ Variables: Variables }>
type Db = ReturnType<typeof getServiceClient>

const CLAIM_FORBIDDEN = "Only the app's owner or an admin, or the machine's owner, stops a run."
const OPEN_OR_CANCELLED = ['cancelled', 'running', 'queued', 'pending', 'dispatched']

/** The stop already happened. An audit write that throws must not change that answer. */
async function writeStopAudit(
  db: Db,
  projectId: string,
  userId: string,
  resourceType: string,
  resourceId: string,
  metadata: Record<string, unknown>,
  ids: { reportId: string; claimId?: string },
): Promise<void> {
  try {
    await logAudit(db, projectId, userId, 'fix_dispatch.cancelled', resourceType, resourceId, metadata)
  } catch (err) {
    try {
      log.error('bug page stop: audit row was not written', {
        reportId: ids.reportId,
        claimId: ids.claimId ?? null,
        err: String(err instanceof Error ? err.message : err).slice(0, 200),
      })
    } catch {
      // The response stays the stop's outcome.
    }
  }
}

/**
 * "Stop this run" (work-status.ts stopRun) allows the app's owner or an admin,
 * or the machine's owner. This route uses the service client, so it applies
 * that gate itself before any claim is ended. No active claim: a member may
 * still stop a cloud fix, as Cancel on Fixes does.
 */
async function denyLocalClaimStop(c: Ctx, db: Db, userId: string, reportId: string, role: string | null): Promise<Response | null> {
  if (role === 'owner' || role === 'admin') return null
  const nowIso = new Date().toISOString()
  const { data, error } = await db.from('work_claims').select('id, host_id').eq('report_id', reportId).eq('status', 'active').gt('lease_until', nowIso)
  if (error) {
    if (error.code === '42P01' || error.code === 'PGRST205') return null
    return dbError(c, error)
  }
  const claims = (data ?? []) as Array<{ id: string; host_id: string }>
  if (!claims.length) return null
  const { data: hosts, error: hostErr } = await db.from('work_hosts').select('id, owner_user_id').in('id', [...new Set(claims.map((claim) => claim.host_id))])
  if (hostErr) return dbError(c, hostErr)
  const ownerOf = new Map(((hosts ?? []) as Array<{ id: string; owner_user_id: string }>).map((host) => [host.id, host.owner_user_id]))
  if (claims.every((claim) => ownerOf.get(claim.host_id) === userId)) return null
  return c.json({ ok: false, error: { code: 'FORBIDDEN', message: CLAIM_FORBIDDEN } }, 403)
}

/** Leave the attempt live when the vendor could not stop the run, and tell the bug page why. */
function cancelCloudKeepingVendorRun(protectAttemptIds: Set<string>): CancelCloud {
  return async (db, input) => {
    const result = await cancelCloudAgentAttempt(db, input)
    if (!result.vendorCancelled) {
      protectAttemptIds.add(input.attemptId)
      await db
        .from('fix_attempts')
        .update({ status: 'running', error: VENDOR_STILL_RUNNING_ERROR, completed_at: null })
        .eq('id', input.attemptId)
        .in('status', OPEN_OR_CANCELLED)
    }
    return result
  }
}

function changed(res: StopFixResult): boolean {
  const s = res.stop
  return res.attempts + s.stoppedRuns + s.unqueued + s.cancelledDispatches + s.stoppedCloud + s.runningCloud > 0
}

export function registerReportStopFixRoutes(app: Hono<{ Variables: Variables }>): void {
  app.post('/v1/admin/reports/:id/stop-fix', jwtAuth, async (c: Ctx) => {
    const idParsed = parseUuidParam(c)
    if (!idParsed.ok) return idParsed.error
    const reportId = idParsed.value
    const userId = c.get('userId') as string
    const db = getServiceClient()
    const notFound = () => c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Report not found' } }, 404)

    const { data, error } = await db.from('reports').select('id, project_id').eq('id', reportId).maybeSingle()
    if (error) return dbError(c, error)
    if (!data) return notFound()
    const projectId = (data as { project_id: string }).project_id
    if (!(await canAccessReportProject(c, db, userId, projectId))) return notFound()
    const access = await userCanAccessProject(db, userId, projectId)
    if (!access.allowed) return notFound()
    const viewerDenied = denyViewerWrite(c, access.role, 'stop a fix')
    if (viewerDenied) return viewerDenied
    const claimDenied = await denyLocalClaimStop(c, db, userId, reportId, access.role)
    if (claimDenied) return claimDenied

    const protectAttemptIds = new Set<string>()
    const res = await stopFixOnReport(db, {
      reportId,
      projectId,
      now: new Date(),
      protectAttemptIds,
      cancelCloud: cancelCloudKeepingVendorRun(protectAttemptIds),
    })
    for (const s of res.stopped) {
      await writeStopAudit(db, s.projectId, userId, 'work_claim', s.id, {
        source: 'bug_page_stop', lane: s.lane, report_id: s.reportId, kind: s.kind,
      }, { reportId, claimId: s.id })
    }
    const partial = changed(res)
    if (partial) {
      await writeStopAudit(db, projectId, userId, 'report', reportId, {
        source: 'bug_page_stop', stopped: res.stop, attempts: res.attempts,
      }, { reportId })
    }
    const payload = { stopped: res.stop, attempts: res.attempts, message: res.message, partial: true as const }
    if (res.stillRunning > 0) {
      return c.json({
        ok: false,
        error: { code: 'STILL_RUNNING', message: 'The fix is still running. It kept going while it was being stopped.' },
        ...(partial ? { data: payload } : {}),
      }, 409)
    }
    const failure = stopFixFailure(res.stop, res.attemptError)
    if (failure) {
      return c.json({
        ok: false,
        error: { code: 'STOP_FAILED', message: failure },
        ...(partial ? { data: payload } : {}),
      }, 503)
    }
    if (res.nothing) {
      return c.json({ ok: false, error: { code: 'NOTHING_RUNNING', message: 'No fix is running on this bug now. It may have just finished.' } }, 409)
    }
    return c.json({ ok: true, data: { stopped: res.stop, attempts: res.attempts, message: res.message } })
  })
}
