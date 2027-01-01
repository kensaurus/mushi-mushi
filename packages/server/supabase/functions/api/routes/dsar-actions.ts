/**
 * FILE: packages/server/supabase/functions/api/routes/dsar-actions.ts
 * PURPOSE: Console buttons that fulfil a data-subject request (DPA review G-14).
 *
 *   POST /v1/admin/compliance/dsars/:id/export  → everything the project holds
 *        about the request's subject (export_subject), screenshot links included.
 *   POST /v1/admin/compliance/dsars/:id/erase   → the same erasure the host
 *        backend can run with an erase token (runSubjectErasure).
 *
 * Only a project owner or admin (canManageProjectSdkConfig: project owner, org
 * owner/admin, project owner/admin). The audit row is written FIRST and the
 * action does not run without it (requireAudit, ADR 0090). The subject is the
 * request's `subject_id`: the user's id in the customer's app, the same id the
 * SDK sends. A request with only an email cannot be matched to report rows,
 * so it is refused with a plain message instead of guessing.
 */

import type { Context, Hono } from 'npm:hono@4';
import type { Variables } from '../types.ts';
import { jwtAuth } from '../../_shared/auth.ts';
import { getServiceClient } from '../../_shared/db.ts';
import { logAudit } from '../../_shared/audit.ts';
import { requireAudit } from '../../_shared/audit-required.ts';
import { deleteStoredObject, exportSubjectData } from '../../_shared/report-objects.ts';
import { canManageProjectSdkConfig } from '../helpers.ts';
import { IDENTITY_KEPT } from '../../_shared/legal-hold.ts';
import { log } from '../../_shared/logger.ts';
import { errorForLog } from '../../_shared/log-error.ts';
import { runSubjectErasure } from '../../_shared/run-subject-erasure.ts';

type Db = ReturnType<typeof getServiceClient>;

interface DsarRow {
  id: string;
  project_id: string;
  request_type: string;
  subject_id: string | null;
  status: string | null;
  /** Set on a request that waited for a legal hold: the organization-wide identity goes too. */
  erase_identity?: boolean | null;
  source?: string | null;
}

export interface DsarActionDeps {
  db: Db;
  canManage: (db: Db, projectId: string, userId: string) => Promise<boolean>;
  exportSubject: (db: Db, projectId: string, subject: string) => Promise<Record<string, unknown>>;
  erase: typeof runSubjectErasure;
}

function err(c: Context, status: 400 | 403 | 404 | 422 | 500, code: string, message: string) {
  return c.json({ ok: false, error: { code, message } }, status);
}

async function loadRequest(
  c: Context,
  deps: DsarActionDeps,
): Promise<{ row: DsarRow; subject: string; userId: string } | Response> {
  const userId = c.get('userId') as string;
  const id = c.req.param('id') ?? '';
  const { data, error } = await deps.db
    .from('data_subject_requests')
    .select('*')
    .eq('id', id)
    .maybeSingle();
  if (error) return err(c, 500, 'DB_ERROR', 'Could not read the request. Try again.');
  const row = data as DsarRow | null;
  if (!row) return err(c, 404, 'NOT_FOUND', 'No such request.');
  // Owner or admin of the request's own project; a member, or an admin of another project, is refused.
  if (!(await deps.canManage(deps.db, row.project_id, userId))) {
    return err(c, 403, 'FORBIDDEN', 'Only an owner or admin of this project can export or erase its data.');
  }
  const subject = (row.subject_id ?? '').trim();
  if (!subject) {
    return err(
      c,
      422,
      'SUBJECT_ID_REQUIRED',
      "Add the user's ID from your app to this request first. Mushi Mushi files reports under that ID, not under an email address.",
    );
  }
  return { row, subject, userId };
}

/** @internal Exported for tests (src/__tests__/dsar-actions.test.ts). */
export async function handleDsarExport(c: Context, deps: DsarActionDeps): Promise<Response> {
  const loaded = await loadRequest(c, deps);
  if (loaded instanceof Response) return loaded;
  const { row, subject, userId } = loaded;
  const refused = await requireAudit(c, deps.db, {
    projectId: row.project_id,
    actorId: userId,
    action: 'compliance.dsar.exported',
    resourceType: 'data_subject_requests',
    resourceId: row.id,
  });
  if (refused) return refused;
  try {
    const data = await deps.exportSubject(deps.db, row.project_id, subject);
    return c.json({ ok: true, data });
  } catch {
    await logAudit(deps.db, row.project_id, userId, 'compliance.dsar.exported', 'data_subject_requests', row.id, {
      outcome: 'failed',
    }).catch(() => {});
    return err(c, 500, 'EXPORT_FAILED', 'The export failed. Try again in a minute.');
  }
}

/** @internal Exported for tests (src/__tests__/dsar-actions.test.ts). */
export async function handleDsarErase(c: Context, deps: DsarActionDeps): Promise<Response> {
  const body = (await c.req.json().catch(() => ({}))) as { confirm?: unknown; erase_despite_hold_reason?: unknown };
  const loaded = await loadRequest(c, deps);
  if (loaded instanceof Response) return loaded;
  const { row, subject, userId } = loaded;
  if (body.confirm !== subject) {
    return err(c, 400, 'CONFIRM_REQUIRED', "Type the user's ID to confirm. Erasure cannot be undone.");
  }
  // "Erase anyway" under a legal hold (legal review L1, rule 3): a person in a
  // console session (this route takes no API key), with a typed reason, audited
  // before anything is deleted.
  const reasonRaw = body.erase_despite_hold_reason;
  const despiteHold =
    typeof reasonRaw === 'string' && reasonRaw.trim().length > 0 ? { reason: reasonRaw.trim().slice(0, 500) } : undefined;
  if (despiteHold && despiteHold.reason.length < 10) {
    return err(c, 400, 'REASON_TOO_SHORT', 'Say in at least 10 characters why this person is erased despite the hold.');
  }
  const refused = await requireAudit(c, deps.db, {
    projectId: row.project_id,
    actorId: userId,
    action: despiteHold ? 'compliance.dsar.erased_despite_hold' : 'compliance.dsar.erased',
    resourceType: 'data_subject_requests',
    resourceId: row.id,
    ...(despiteHold ? { metadata: { reason: despiteHold.reason } } : {}),
  });
  if (refused) return refused;

  // What was asked for: the person's own delete, and some app requests, include the identity.
  const eraseIdentity = row.erase_identity === true || row.source === 'person';
  const result = await deps.erase(deps.db, row.project_id, subject, eraseIdentity, { deleteObject: deleteStoredObject }, {
    source: 'console',
    requestId: row.id,
    ...(despiteHold ? { despiteHold } : {}),
  });
  if (result.status !== 200) {
    await logAudit(deps.db, row.project_id, userId, 'compliance.dsar.erased', 'data_subject_requests', row.id, {
      outcome: 'failed',
      code: result.body.ok ? null : result.body.error.code,
    }).catch(() => {});
    return c.json(result.body, result.status);
  }
  // Another app's hold kept the identity: this same request goes on waiting for it.
  if (result.body.ok && result.body.data.erased.identity === IDENTITY_KEPT && row.status === 'waiting_legal_hold') {
    return c.json(result.body, 200);
  }
  // Traces still waiting: the request stays open and completes by itself when they are gone.
  const now = new Date().toISOString();
  const waiting = result.body.ok && result.body.data.traces.pending > 0;
  const { error: statusErr } = await deps.db
    .from('data_subject_requests')
    .update(waiting ? { status: 'in_progress', erased_at: now, fulfilled_by: userId } : { status: 'completed', fulfilled_at: now, fulfilled_by: userId })
    .eq('id', row.id);
  if (statusErr) log.error('dsar_status_not_saved', { requestId: row.id, err: errorForLog(statusErr) });
  return c.json(result.body, 200);
}

export function registerDsarActionRoutes(app: Hono<{ Variables: Variables }>): void {
  const deps = (): DsarActionDeps => ({
    db: getServiceClient(),
    canManage: canManageProjectSdkConfig,
    exportSubject: exportSubjectData,
    erase: runSubjectErasure,
  });
  app.post('/v1/admin/compliance/dsars/:id/export', jwtAuth, (c) => handleDsarExport(c, deps()));
  app.post('/v1/admin/compliance/dsars/:id/erase', jwtAuth, (c) => handleDsarErase(c, deps()));
}
