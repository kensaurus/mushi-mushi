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
 * - 200 { stopped, attempts, message } when it stopped something; 409
 *   NOTHING_RUNNING when no fix was running (it may have just finished); 503
 *   STOP_FAILED when the work could not be read or ended.
 * - Audits each ended worker claim and the stop itself as `fix_dispatch.cancelled`
 *   (`source: 'bug_page_stop'`), the action the close path and Cancel write.
 *
 * USAGE: served by api-repo; api forwards the path (api upload budget).
 */

import type { Context, Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { jwtAuth } from '../../_shared/auth.ts'
import { logAudit } from '../../_shared/audit.ts'
import { cancelCloudAgentAttempt } from '../../_shared/agent-adapters.ts'
import { stopFixOnReport } from '../../_shared/report-stop-fix.ts'
import { canAccessReportProject, dbError, parseUuidParam, userCanAccessProject } from '../shared.ts'
import { denyViewerWrite } from '../viewer-gate.ts'

type Ctx = Context<{ Variables: Variables }>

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

    const res = await stopFixOnReport(db, { reportId, projectId, now: new Date(), cancelCloud: cancelCloudAgentAttempt })
    for (const s of res.stopped) {
      await logAudit(db, s.projectId, userId, 'fix_dispatch.cancelled', 'work_claim', s.id, {
        source: 'bug_page_stop', lane: s.lane, report_id: s.reportId, kind: s.kind,
      }).catch(() => {})
    }
    if (res.stop.failed) {
      return c.json({ ok: false, error: { code: 'STOP_FAILED', message: res.message ?? 'Could not stop the fix. Try again, or stop it on Fixes.' } }, 503)
    }
    if (res.nothing) {
      return c.json({ ok: false, error: { code: 'NOTHING_RUNNING', message: 'No fix is running on this bug now. It may have just finished.' } }, 409)
    }
    await logAudit(db, projectId, userId, 'fix_dispatch.cancelled', 'report', reportId, { source: 'bug_page_stop', stopped: res.stop, attempts: res.attempts }).catch(() => {})
    return c.json({ ok: true, data: { stopped: res.stop, attempts: res.attempts, message: res.message } })
  })
}
