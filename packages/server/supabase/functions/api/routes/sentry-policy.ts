/**
 * FILE: sentry-policy.ts
 * PURPOSE: GET/PUT /v1/admin/projects/:id/sentry/policy — what Mushi does
 *          with this project's Sentry issues (ADR 0076): which ones file as
 *          signals or not at all (noise policy), and what a fix agent's
 *          no-PR verdict does to the Sentry issue. GET also says what intake
 *          left out in the last 30 days (`sentry_intake_counts`), so nothing
 *          is filtered silently.
 *
 * POST /v1/admin/sentry/verdict-backfill (operators only, ADR 0076): apply the
 *          verdict handling to no-PR verdicts recorded before it shipped, for
 *          reports still open (sentry-verdict-backfill.ts). Dry run by default.
 *
 * Served by api-loop (api upload budget); `api` forwards it.
 */

import type { Hono } from 'npm:hono@4';
import type { Variables } from '../types.ts';
import { getServiceClient } from '../../_shared/db.ts';
import { adminOrApiKey, jwtAuth } from '../../_shared/auth.ts';
import { requireSuperAdmin } from '../../_shared/super-admin.ts';
import { logAudit } from '../../_shared/audit.ts';
import { log as rootLog } from '../../_shared/logger.ts';
import { errorForLog } from '../../_shared/log-error.ts';
import { callerCanAccessProject, dbError } from '../shared.ts';
import { parseSentryPolicyPatch, SENTRY_POLICY_COLUMNS, sentryPolicyFromRow, summarizeIntakeCounts } from '../../_shared/sentry-noise.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Days of intake counts the card shows. */
export const SENTRY_FILTERED_DAYS = 30;

const log = rootLog.child('sentry-policy');

export function registerSentryPolicyRoutes(app: Hono<{ Variables: Variables }>): void {
  app.get('/v1/admin/projects/:id/sentry/policy', adminOrApiKey({ scope: 'mcp:read' }), async (c) => {
    const userId = c.get('userId') as string;
    const projectId = c.req.param('id')!;
    if (!UUID_RE.test(projectId)) return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'project id must be a UUID' } }, 400);
    const db = getServiceClient();
    const access = await callerCanAccessProject(c, db, userId, projectId);
    if (!access.allowed) return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Not a member of this project' } }, 403);

    const since = new Date(Date.now() - SENTRY_FILTERED_DAYS * 86_400_000).toISOString().slice(0, 10);
    const [settings, counts] = await Promise.all([
      db.from('project_settings').select(SENTRY_POLICY_COLUMNS).eq('project_id', projectId).maybeSingle(),
      db.from('sentry_intake_counts').select('reason, n').eq('project_id', projectId).gte('day', since).limit(1000),
    ]);
    if (settings.error) return dbError(c, settings.error);
    if (counts.error) return dbError(c, counts.error);
    const filtered = summarizeIntakeCounts((counts.data ?? []) as Array<{ reason?: unknown; n?: unknown }>);
    return c.json({
      ok: true,
      data: {
        policy: sentryPolicyFromRow((settings.data ?? null) as Record<string, unknown> | null),
        filtered,
        filteredTotal: filtered.reduce((sum, r) => sum + r.count, 0),
        since,
        days: SENTRY_FILTERED_DAYS,
      },
    });
  });

  app.put('/v1/admin/projects/:id/sentry/policy', adminOrApiKey({ scope: 'mcp:write' }), async (c) => {
    const userId = c.get('userId') as string;
    const projectId = c.req.param('id')!;
    if (!UUID_RE.test(projectId)) return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'project id must be a UUID' } }, 400);
    const db = getServiceClient();
    const access = await callerCanAccessProject(c, db, userId, projectId);
    if (!access.allowed) return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Not a member of this project' } }, 403);
    if (access.role === 'viewer') {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Viewers cannot change Sentry settings' } }, 403);
    }
    const parsed = parseSentryPolicyPatch(await c.req.json().catch(() => null));
    if (!parsed.ok) return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: parsed.message } }, 400);

    const { data, error } = await db
      .from('project_settings')
      .update(parsed.patch)
      .eq('project_id', projectId)
      .select(SENTRY_POLICY_COLUMNS)
      .maybeSingle();
    if (error) return dbError(c, error);
    if (!data) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'This project has no settings row yet. Save Sentry once in Integrations first.' } }, 404);
    await logAudit(db, projectId, userId, 'settings.updated', 'sentry_policy', projectId, { fields: Object.keys(parsed.patch) }).catch(() => {});
    return c.json({ ok: true, data: { policy: sentryPolicyFromRow(data as Record<string, unknown>) } });
  });
  app.post('/v1/admin/sentry/verdict-backfill', jwtAuth, requireSuperAdmin, async (c) => {
    const userId = c.get('userId') as string;
    const body = ((await c.req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
    if (body.projectId !== undefined && (typeof body.projectId !== 'string' || !UUID_RE.test(body.projectId))) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'projectId must be a UUID' } }, 400);
    }
    if (body.after !== undefined && (typeof body.after !== 'string' || !UUID_RE.test(body.after))) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'after must be the `next` report id of a previous run' } }, 400);
    }
    const dryRun = body.dryRun !== false;
    // A run that writes to Sentry is scoped to one project, so it has a project to audit under.
    if (!dryRun && typeof body.projectId !== 'string') {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: 'A run with dryRun: false needs projectId. Look at a dry run first, then run one project at a time.' } },
        400,
      );
    }
    const db = getServiceClient();
    const { backfillSentryVerdicts } = await import('../../_shared/sentry-verdict-backfill.ts');
    const result = await backfillSentryVerdicts(db, {
      dryRun,
      projectId: body.projectId as string | undefined,
      after: body.after as string | undefined,
      limit: typeof body.limit === 'number' ? body.limit : undefined,
      unlinkForeign: body.unlinkForeign === true,
    });
    if (!dryRun) {
      const counts = {
        applied: result.items.filter((i) => i.outcome === 'applied').length,
        unlinked: result.foreign.filter((f) => f.outcome === 'unlinked').length,
      };
      const projectId = body.projectId as string;
      log.info('Sentry verdict backfill ran', { userId, projectId, ...counts });
      // The project's audit trail records the operator run, as other settings changes are.
      await logAudit(db, projectId, userId, 'settings.updated', 'sentry_verdict_backfill', projectId, {
        ...counts,
        super_admin: true,
        unlink_foreign: body.unlinkForeign === true,
        next: result.next ?? null,
      }).catch((err) => log.warn('Sentry verdict backfill audit row failed', { projectId, err: errorForLog(err) }));
    }
    return c.json({ ok: true, data: result });
  });
}
