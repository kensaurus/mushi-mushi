/**
 * FILE: packages/server/supabase/functions/api/routes/audit-trail.ts
 * PURPOSE: Read side of the tamper-evident audit trail (ADR 0090).
 *
 * - GET /v1/admin/audit/integrity     chain check for the active project
 * - GET /v1/admin/audit/export        NDJSON export, chain fields + head line
 * - GET /v1/admin/audit/mcp-calls     MCP tool call log (project, or "mine")
 * - GET/PUT /v1/admin/org/:id/mcp-log-retention   days the MCP log is kept
 *
 * Only owners and admins read a project's audit log and MCP log. Anyone may
 * read the MCP calls made with their own keys (`scope=mine`).
 */
import type { Context, Hono } from 'npm:hono@4';
import type { Variables } from '../types.ts';
import { getServiceClient } from '../../_shared/db.ts';
import { jwtAuth } from '../../_shared/auth.ts';
import { requireAudit } from '../../_shared/audit-required.ts';
import { plaintextHolder } from '../../_shared/key-holder.ts';
import type { AuditReader } from '../../_shared/merge-override.ts';
import { isMissingFunction } from '../../_shared/sentry-tenant.ts';
import { callerProjectIds, dbError, isProjectAdmin, resolveOwnedProject, userCanAccessProject } from '../shared.ts';

type Db = ReturnType<typeof getServiceClient>;

const AUDIT_ADMIN_ONLY_MESSAGE = 'Only owners and admins can see the audit log.';
export const MCP_LOG_DEFAULT_RETENTION_DAYS = 400;

const EXPORT_COLUMNS =
  'id, chain_seq, prev_hash, row_hash, hash_version, project_id, organization_id, project_name, actor_id, actor_email, actor_type, action, resource_type, resource_id, metadata, ip_address, user_agent, created_at';
const MCP_COLUMNS =
  'id, project_id, project_name, organization_id, api_key_id, key_owner_user_id, tool_name, scope, transport, status, duration_ms, request_id, error_code, created_at';
const EXPORT_PAGE = 1000;

function adminOnly(c: Context): Response {
  return c.json({ ok: false, error: { code: 'AUDIT_ADMIN_ONLY', message: AUDIT_ADMIN_ONLY_MESSAGE } }, 403);
}

/**
 * The caller's projects where they are an owner or admin: the only projects
 * whose audit log they may read. `readable` is every project they can open,
 * so a route can tell "not an admin anywhere" from "no projects".
 */
export async function auditAdminProjectIds(
  c: Context,
  db: Db,
  userId: string,
): Promise<{ readable: string[]; admin: string[] }> {
  const readable = await callerProjectIds(c, db, userId);
  if (!userId) return { readable, admin: [] };
  const access = await Promise.all(readable.map((id) => userCanAccessProject(db, userId, id)));
  return {
    readable,
    admin: readable.filter((_, i) => access[i]!.allowed && (access[i]!.role === 'owner' || access[i]!.role === 'admin')),
  };
}

/**
 * Whose audit rows of one app the caller may read, by the rule of GET /v1/admin/audit. A key reads what the
 * person who made it may read: its user id can be the app's owner. A key whose maker is not known reads none.
 */
export async function auditReaderOf(c: Context, db: Db, userId: string, projectId: string): Promise<AuditReader> {
  const person = await plaintextHolder(c, db, userId);
  if (!person) return { rows: 'none' };
  const { allowed, role } = await userCanAccessProject(db, person, projectId);
  if (!allowed) return { rows: 'none' };
  return role === 'owner' || role === 'admin' ? { rows: 'all' } : { rows: 'own', actorId: person };
}

/** Organizations where the caller is an owner or admin. */
export async function auditAdminOrgIds(db: Db, userId: string): Promise<string[]> {
  if (!userId) return [];
  const { data, error } = await db
    .from('organization_members')
    .select('organization_id, role')
    .eq('user_id', userId)
    .in('role', ['owner', 'admin']);
  if (error) throw error;
  return (data ?? []).map((r) => r.organization_id as string);
}

/** Projects of these organizations that still exist. */
export async function liveProjectIds(db: Db, orgIds: string[]): Promise<string[]> {
  if (orgIds.length === 0) return [];
  const { data, error } = await db.from('projects').select('id').in('organization_id', orgIds);
  if (error) throw error;
  return (data ?? []).map((r) => r.id as string);
}

interface VerifyRow {
  intact: boolean;
  rows_checked: number;
  first_seq: number | null;
  last_seq: number | null;
  first_at: string | null;
  last_at: string | null;
  head_hash: string | null;
  backfilled_through_seq: number | null;
  backfilled_at: string | null;
  pruned_through_seq: number | null;
  problem: string | null;
  problem_seq: number | null;
}

async function verifyChain(db: Db, projectId: string): Promise<{ row: VerifyRow | null; pending: boolean; error: unknown }> {
  const { data, error } = await db.rpc('audit_log_verify', { p_project_id: projectId });
  if (error) return { row: null, pending: isMissingFunction(error), error };
  const row = (Array.isArray(data) ? data[0] : data) as VerifyRow | undefined;
  return { row: row ?? null, pending: false, error: null };
}

function integrityView(row: VerifyRow) {
  return {
    intact: row.intact,
    rowsChecked: Number(row.rows_checked ?? 0),
    // Rows before the migration were sealed when it ran, not when written.
    since: row.backfilled_at && Number(row.backfilled_through_seq ?? 0) > 0 ? row.backfilled_at : row.first_at,
    firstAt: row.first_at,
    lastAt: row.last_at,
    lastSeq: row.last_seq,
    headHash: row.head_hash,
    backfilledThroughSeq: row.backfilled_through_seq,
    backfilledAt: row.backfilled_at,
    prunedThroughSeq: row.pruned_through_seq,
    problem: row.problem,
    problemSeq: row.problem_seq,
  };
}

function parseRetentionDays(value: unknown): number | null {
  const days = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof days === 'number' && Number.isInteger(days) && days >= 30 && days <= 3650 ? days : null;
}

export function registerAuditTrailRoutes(app: Hono<{ Variables: Variables }>): void {
  app.get('/v1/admin/audit/integrity', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const resolved = await resolveOwnedProject(c, db, userId);
    if ('response' in resolved) return resolved.response;
    if (!isProjectAdmin(resolved.project)) return adminOnly(c);

    const { row, pending, error } = await verifyChain(db, resolved.project.id);
    if (pending) return c.json({ ok: true, data: { projectId: resolved.project.id, status: 'pending' } });
    if (error) return dbError(c, error as never);
    if (!row) return c.json({ ok: true, data: { projectId: resolved.project.id, status: 'empty' } });
    return c.json({
      ok: true,
      data: { projectId: resolved.project.id, status: row.intact ? 'intact' : 'broken', ...integrityView(row) },
    });
  });

  app.get('/v1/admin/audit/export', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const resolved = await resolveOwnedProject(c, db, userId);
    if ('response' in resolved) return resolved.response;
    const project = resolved.project;
    if (!isProjectAdmin(project)) return adminOnly(c);

    // The export is itself recorded, and refused if it cannot be.
    const refused = await requireAudit(c, db, {
      projectId: project.id,
      actorId: userId,
      action: 'audit.exported',
      resourceType: 'audit_log',
      resourceId: project.id,
      metadata: { format: 'ndjson' },
    });
    if (refused) return refused;

    const encoder = new TextEncoder();
    const line = (value: unknown) => encoder.encode(`${JSON.stringify(value)}\n`);
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let cursor = 0;
        let rows = 0;
        try {
          for (;;) {
            const { data, error } = await db
              .from('audit_logs')
              .select(EXPORT_COLUMNS)
              .eq('project_id', project.id)
              .gt('chain_seq', cursor)
              .order('chain_seq', { ascending: true })
              .limit(EXPORT_PAGE);
            if (error) throw new Error(error.message);
            const page = (data ?? []) as Array<{ chain_seq: number }>;
            for (const row of page) controller.enqueue(line({ type: 'audit_row', ...row }));
            rows += page.length;
            if (page.length < EXPORT_PAGE) break;
            cursor = page[page.length - 1]!.chain_seq;
          }
          // Last line: the chain head as the database sees it now. Compare it
          // with an earlier export's head to show nothing before it changed.
          const { row } = await verifyChain(db, project.id);
          controller.enqueue(
            line({ type: 'chain_head', projectId: project.id, rowsExported: rows, ...(row ? integrityView(row) : { intact: null }) }),
          );
        } catch (err) {
          controller.enqueue(line({ type: 'error', message: 'The export stopped before the end. Download it again.', detail: String(err) }));
        }
        controller.close();
      },
    });
    const day = new Date().toISOString().slice(0, 10);
    return new Response(stream, {
      headers: {
        'content-type': 'application/x-ndjson; charset=utf-8',
        'content-disposition': `attachment; filename="mushi-audit-${project.id}-${day}.ndjson"`,
        'cache-control': 'no-store',
      },
    });
  });

  app.get('/v1/admin/audit/mcp-calls', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const mine = c.req.query('scope') === 'mine';
    const limit = Math.min(Math.max(Number(c.req.query('limit') ?? 50) || 50, 1), 200);
    const offset = Math.max(Number(c.req.query('offset') ?? 0) || 0, 0);

    let query = db
      .from('mcp_tool_invocations')
      .select(MCP_COLUMNS, { count: 'exact' })
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1);

    let retentionDays = MCP_LOG_DEFAULT_RETENTION_DAYS;
    if (mine) {
      query = query.eq('key_owner_user_id', userId);
    } else {
      const resolved = await resolveOwnedProject(c, db, userId);
      if ('response' in resolved) return resolved.response;
      if (!isProjectAdmin(resolved.project)) return adminOnly(c);
      query = query.eq('project_id', resolved.project.id);
      if (resolved.project.organization_id) {
        const { data: org } = await db
          .from('organizations')
          .select('mcp_log_retention_days')
          .eq('id', resolved.project.organization_id)
          .maybeSingle();
        retentionDays = (org?.mcp_log_retention_days as number | undefined) ?? MCP_LOG_DEFAULT_RETENTION_DAYS;
      }
    }

    const tool = c.req.query('tool');
    const status = c.req.query('status');
    const since = c.req.query('since');
    if (tool) query = query.eq('tool_name', tool);
    if (status === 'ok' || status === 'error') query = query.eq('status', status);
    if (since) query = query.gte('created_at', since);

    const { data, count, error } = await query;
    if (error) return dbError(c, error);
    return c.json({ ok: true, data: { calls: data ?? [], count: count ?? 0, retentionDays, scope: mine ? 'mine' : 'project' } });
  });

  app.get('/v1/admin/org/:id/mcp-log-retention', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const orgId = c.req.param('id')!;
    const db = getServiceClient();
    const { data: member } = await db
      .from('organization_members')
      .select('role')
      .eq('organization_id', orgId)
      .eq('user_id', userId)
      .maybeSingle();
    if (!member) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Organization not found.' } }, 404);
    const { data: org, error } = await db.from('organizations').select('mcp_log_retention_days').eq('id', orgId).maybeSingle();
    if (error) return dbError(c, error);
    return c.json({
      ok: true,
      data: {
        days: (org?.mcp_log_retention_days as number | undefined) ?? MCP_LOG_DEFAULT_RETENTION_DAYS,
        canEdit: member.role === 'owner' || member.role === 'admin',
      },
    });
  });

  app.put('/v1/admin/org/:id/mcp-log-retention', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const orgId = c.req.param('id')!;
    const db = getServiceClient();
    const { data: member } = await db
      .from('organization_members')
      .select('role')
      .eq('organization_id', orgId)
      .eq('user_id', userId)
      .maybeSingle();
    if (!member) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Organization not found.' } }, 404);
    if (member.role !== 'owner' && member.role !== 'admin') {
      return c.json(
        { ok: false, error: { code: 'FORBIDDEN', message: 'Only owners and admins can change how long the MCP log is kept.' } },
        403,
      );
    }
    const body = (await c.req.json().catch(() => ({}))) as { days?: unknown };
    const days = parseRetentionDays(body.days);
    if (days === null) {
      return c.json(
        { ok: false, error: { code: 'VALIDATION_ERROR', message: 'Choose a whole number of days from 30 to 3650.' } },
        400,
      );
    }
    const { data: org, error: readErr } = await db
      .from('organizations')
      .select('mcp_log_retention_days')
      .eq('id', orgId)
      .maybeSingle();
    if (readErr) return dbError(c, readErr);
    const { data: anchor } = await db
      .from('projects')
      .select('id')
      .eq('organization_id', orgId)
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle();
    if (!anchor) {
      return c.json(
        { ok: false, error: { code: 'NO_PROJECT', message: 'Create a project first. This change is recorded in a project audit log.' } },
        409,
      );
    }
    const refused = await requireAudit(c, db, {
      projectId: anchor.id as string,
      actorId: userId,
      action: 'settings.updated',
      resourceType: 'organization',
      resourceId: orgId,
      metadata: {
        action: 'mcp_log_retention_changed',
        days,
        previousDays: (org?.mcp_log_retention_days as number | undefined) ?? MCP_LOG_DEFAULT_RETENTION_DAYS,
      },
    });
    if (refused) return refused;
    const { error } = await db.from('organizations').update({ mcp_log_retention_days: days }).eq('id', orgId);
    if (error) return dbError(c, error);
    return c.json({ ok: true, data: { days } });
  });
}
