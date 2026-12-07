/**
 * FILE: packages/server/supabase/functions/api/routes/report-delete.ts
 * PURPOSE: DELETE /v1/admin/reports/:id { confirm: true }. An owner or admin deletes one report for
 *          good. A signed-in person only, never an API key. Order, as in runSubjectErasure: what is
 *          outside Postgres first (screenshot, replay, voice audio, Langfuse traces), because the
 *          rows are the only record of it; any failure stops before a row is touched. Then the voice
 *          note (its link would only be nulled), then the report; comments, fixes and history cascade.
 *          Pull requests and issues in other services stay. An app on legal hold keeps every report
 *          (409 LEGAL_HOLD); a hold that cannot be read counts as held. Swap the read for sec-fix's
 *          legalHoldFor (_shared/legal-hold.ts) once both are on master.
 */
import type { Context, Hono } from 'npm:hono@4';
import type { Variables } from '../types.ts';
import { requireAudit } from '../../_shared/audit-required.ts';
import { jwtAuth } from '../../_shared/auth.ts';
import { getServiceClient } from '../../_shared/db.ts';
import { reportsBeingFixed } from '../../_shared/fix-in-flight.ts';
import { deleteLangfuseTraces } from '../../_shared/langfuse-delete.ts';
import { log } from '../../_shared/logger.ts';
import { deleteStoredObject, REPORT_OBJECT_COLUMNS, reportObjectPaths } from '../../_shared/report-objects.ts';
import { VOICE_INTAKE_BUCKET } from '../../_shared/voice-intake.ts';
import { callerCanAccessProject, dbError, parseUuidParam } from '../shared.ts';
import { removeStoredFiles } from '../../_shared/storage-remove.ts';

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
  const { data: hold, error: holdErr } = await db.from('project_retention_policies').select('legal_hold').eq('project_id', report.project_id).maybeSingle();
  if (holdErr || (hold as { legal_hold?: boolean } | null)?.legal_hold === true) {
    return fail(409, 'LEGAL_HOLD', 'This app is on legal hold, so its reports must be kept. Lift the hold in Compliance › Retention first. Nothing was deleted.');
  }
  if ((await reportsBeingFixed(db, report.project_id, [reportId])).has(reportId)) {
    return fail(409, 'FIX_IN_PROGRESS', 'An agent is fixing this report. Stop the fix or wait for it, then delete the report.');
  }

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

  const [voice, calls] = await Promise.all([
    db.from('voice_intake_sessions').select('audio_path').eq('project_id', report.project_id).eq('report_id', reportId),
    db.from('llm_invocations').select('langfuse_trace_id').eq('project_id', report.project_id).eq('report_id', reportId),
  ]);
  if (voice.error || calls.error) return dbError(c as never, (voice.error ?? calls.error)!);
  const present = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
  const audio = [...new Set([report.voice_audio_path, ...((voice.data ?? []) as Array<{ audio_path: string | null }>).map((v) => v.audio_path)].filter(present))];
  try {
    for (const path of reportObjectPaths(report)) await deleteStoredObject(db, report.project_id, path);
    if (audio.length > 0) {
      const { error: audioErr } = await removeStoredFiles(db, VOICE_INTAKE_BUCKET, audio);
      if (audioErr) throw new Error(`voice audio: ${audioErr.message}`);
    }
    await deleteLangfuseTraces(((calls.data ?? []) as Array<{ langfuse_trace_id: string | null }>).map((l) => l.langfuse_trace_id).filter(present));
  } catch (err) {
    log.error('report delete: files not all deleted', { project_id: report.project_id, report_id: reportId, error: String(err).slice(0, 200) });
    return fail(503, 'FILE_REMOVAL_FAILED', "Could not delete all of this report's files. The report is still here. Try again in a minute.");
  }

  const { error: voiceErr } = await db.from('voice_intake_sessions').delete().eq('project_id', report.project_id).eq('report_id', reportId);
  if (voiceErr) return dbError(c as never, voiceErr);
  const { error: delErr } = await db.from('reports').delete().eq('id', reportId).eq('project_id', report.project_id);
  if (delErr) return dbError(c as never, delErr);
  return c.json({ ok: true, data: { id: reportId } });
}

export function registerReportDeleteRoute(app: Hono<{ Variables: Variables }>): void {
  app.delete('/v1/admin/reports/:id', jwtAuth, (c) => deleteReport(c));
}
