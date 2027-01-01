/**
 * FILE: packages/server/supabase/functions/api/routes/report-delete.ts
 * PURPOSE: DELETE /v1/admin/reports/:id { confirm: true }. An owner or admin deletes one report for
 *          good. A signed-in person only, never an API key. Order, as in runSubjectErasure: the files
 *          first (screenshot, replay, voice audio), because the rows are the only record of them; a
 *          failure there keeps the report, and a retry finishes. Then one transaction queues the
 *          Langfuse trace ids and deletes the voice note and the report (delete_report_queue_traces;
 *          comments, fixes and history cascade). Langfuse last: what it refuses waits in the list,
 *          is retried daily, and the answer says how many wait.
 *          Pull requests and issues in other services stay. An app on legal hold keeps every report
 *          (409 LEGAL_HOLD); a hold that cannot be read also keeps them (503 LEGAL_HOLD_UNREADABLE).
 */
import type { Context, Hono } from 'npm:hono@4';
import type { Variables } from '../types.ts';
import { requireAudit } from '../../_shared/audit-required.ts';
import { jwtAuth } from '../../_shared/auth.ts';
import { HOLD_UNREADABLE, isLegalHoldError, legalHoldFor } from '../../_shared/legal-hold.ts';
import { getServiceClient } from '../../_shared/db.ts';
import { reportsBeingFixed } from '../../_shared/fix-in-flight.ts';
import { log } from '../../_shared/logger.ts';
import { errorForLog } from '../../_shared/log-error.ts';
import { deleteStoredObject, REPORT_OBJECT_COLUMNS, reportObjectPaths } from '../../_shared/report-objects.ts';
import { VOICE_INTAKE_BUCKET } from '../../_shared/voice-intake.ts';
import { callerCanAccessProject, dbError, parseUuidParam } from '../shared.ts';
import { removeStoredFiles } from '../../_shared/storage-remove.ts';
import { deleteQueuedTraces, tracesWaitingText, traceQueueReady } from '../../_shared/trace-deletions.ts';

async function deleteReport(c: Context): Promise<Response> {
  const parsed = parseUuidParam(c as never);
  if (!parsed.ok) return parsed.error;
  const reportId = parsed.value;
  const userId = c.get('userId') as string;
  const db = getServiceClient();
  const fail = (status: 400 | 403 | 404 | 409 | 503, code: string, message: string) => c.json({ ok: false, error: { code, message } }, status);

  const { data, error } = await db.from('reports').select(`id, project_id, voice_audio_path, ${REPORT_OBJECT_COLUMNS}`).eq('id', reportId).maybeSingle();
  if (error) return dbError(c as never, error);
  const report = data as { id: string; project_id: string; voice_audio_path: string | null; screenshot_path: string | null; replay_path?: string | null } | null;
  const access = report ? await callerCanAccessProject(c as never, db, userId, report.project_id) : null;
  if (!report || !access?.allowed) return fail(404, 'NOT_FOUND', 'Report not found');
  if (access.role !== 'owner' && access.role !== 'admin') return fail(403, 'FORBIDDEN', 'Only an owner or admin can delete a report.');

  const body = (await c.req.json().catch(() => ({}))) as { confirm?: unknown };
  if (body.confirm !== true) return fail(400, 'CONFIRM_REQUIRED', 'Send confirm: true. Deleting a report cannot be undone.');
  const hold = await legalHoldFor(db, report.project_id);
  if (hold.held && hold.unreadable) return fail(503, HOLD_UNREADABLE.code, HOLD_UNREADABLE.message);
  if (hold.held) {
    return fail(409, 'LEGAL_HOLD', 'This app is on legal hold, so its reports must be kept. Lift the hold in Compliance › Retention first. Nothing was deleted.');
  }
  if ((await reportsBeingFixed(db, report.project_id, [reportId])).has(reportId)) {
    return fail(409, 'FIX_IN_PROGRESS', 'An agent is fixing this report. Stop the fix or wait for it, then delete the report.');
  }

  if (!(await traceQueueReady(db))) return fail(503, 'DELETE_UNAVAILABLE', 'The report cannot be deleted right now. Nothing was deleted. Try again in a minute.');

  // Audit first (ADR 0090): nothing is removed without its record.
  const refused = await requireAudit(c, db, {
    projectId: report.project_id,
    actorId: userId,
    action: 'report.deleted',
    resourceType: 'report',
    resourceId: reportId,
    email: (c.get('userEmail') as string | undefined) ?? null,
  });
  if (refused) return refused;

  const voice = await db.from('voice_intake_sessions').select('audio_path').eq('project_id', report.project_id).eq('report_id', reportId);
  if (voice.error) return dbError(c as never, voice.error);
  const present = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
  const audio = [...new Set([report.voice_audio_path, ...((voice.data ?? []) as Array<{ audio_path: string | null }>).map((v) => v.audio_path)].filter(present))];
  try {
    for (const path of reportObjectPaths(report)) await deleteStoredObject(db, report.project_id, path);
    if (audio.length > 0) {
      const { error: audioErr } = await removeStoredFiles(db, VOICE_INTAKE_BUCKET, audio);
      if (audioErr) throw new Error(`voice audio: ${audioErr.message}`);
    }
  } catch (err) {
    log.error('report delete: files not all deleted', { project_id: report.project_id, report_id: reportId, error: errorForLog(err) });
    return fail(503, 'FILE_REMOVAL_FAILED', "Could not delete all of this report's files. The report is still here. Try again in a minute.");
  }

  const { data: queued, error: delErr } = await db.rpc('delete_report_queue_traces', { p_project_id: report.project_id, p_report_id: reportId });
  if (isLegalHoldError(delErr)) return fail(409, 'LEGAL_HOLD', 'This app was just put on legal hold, so the report was kept. Its files were already deleted.');
  if (delErr) return dbError(c as never, delErr);
  const traces = await deleteQueuedTraces(db, (queued ?? []) as string[]);
  return c.json({
    ok: true,
    data: { id: reportId, traces, ...(traces.pending > 0 ? { message: `Deleted; ${tracesWaitingText(traces.pending)}` } : {}) },
  });
}

export function registerReportDeleteRoute(app: Hono<{ Variables: Variables }>): void {
  app.delete('/v1/admin/reports/:id', jwtAuth, (c) => deleteReport(c));
}
