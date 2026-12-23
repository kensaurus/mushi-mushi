/**
 * FILE: packages/server/supabase/functions/api/routes/count-visits.ts
 * PURPOSE: GET|PUT /v1/admin/projects/:id/count-visits, the console's "Count
 *          visits" switch (_shared/count-visits.ts says what it stops).
 *
 * Any member reads it: User activity, Users & funnels and Journeys say when it
 * is off. Owners and admins change it. It is not part of …/sdk-config: the
 * widget form saves every field it holds, so an old tab's Save would turn
 * counting back on.
 */

import type { Hono } from 'npm:hono@4';
import type { Variables } from '../types.ts';
import { jwtAuth } from '../../_shared/auth.ts';
import { logAudit } from '../../_shared/audit.ts';
import { getServiceClient } from '../../_shared/db.ts';
import { forgetCounting, isMissingVisitsColumn } from '../../_shared/count-visits.ts';
import { canManageProjectSdkConfig, projectConfigDenied } from '../helpers.ts';
import { dbError, userCanAccessProject } from '../shared.ts';

const readSwitch = async (db: ReturnType<typeof getServiceClient>, projectId: string) => {
  const read = (columns: string) => db.from('project_settings').select(columns).eq('project_id', projectId).maybeSingle();
  const first = await read('visits_enabled, product_events_enabled');
  return isMissingVisitsColumn(first.error) ? read('product_events_enabled') : first;
};
const switchView = (data: unknown, canEdit: boolean) => {
  const row = data as { visits_enabled?: boolean | null; product_events_enabled?: boolean | null } | null;
  const visits = row?.visits_enabled !== false;
  return { visits, productEvents: visits && row?.product_events_enabled !== false, canEdit };
};

export function registerCountVisitsRoutes(app: Hono<{ Variables: Variables }>): void {
  app.get('/v1/admin/projects/:id/count-visits', jwtAuth, async (c) => {
    const projectId = c.req.param('id')!;
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const access = await userCanAccessProject(db, userId, projectId);
    if (!access.allowed) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found' } }, 404);
    const [{ data, error }, canEdit] = await Promise.all([readSwitch(db, projectId), canManageProjectSdkConfig(db, projectId, userId)]);
    if (error) return dbError(c, error);
    return c.json({ ok: true, data: switchView(data, canEdit) });
  });

  app.put('/v1/admin/projects/:id/count-visits', jwtAuth, async (c) => {
    const projectId = c.req.param('id')!;
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const denied = await projectConfigDenied(c, db, projectId, userId, 'change whether visits are counted');
    if (denied) return denied;
    const body = (await c.req.json().catch(() => null)) as { visits?: unknown } | null;
    if (typeof body?.visits !== 'boolean') {
      return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'visits must be true or false.' } }, 400);
    }
    const { error } = await db
      .from('project_settings')
      .upsert({ project_id: projectId, visits_enabled: body.visits }, { onConflict: 'project_id' });
    if (isMissingVisitsColumn(error)) {
      return c.json(
        { ok: false, error: { code: 'MIGRATION_PENDING', message: 'This switch needs a database update that is not applied yet (migration 20261223110000_count_visits_switch).' } },
        503,
      );
    }
    if (error) return dbError(c, error);
    forgetCounting(projectId);
    await logAudit(db, projectId, userId, 'settings.updated', 'count_visits', projectId, { visits: body.visits }).catch(() => {});
    const saved = await readSwitch(db, projectId);
    if (saved.error) return dbError(c, saved.error);
    return c.json({ ok: true, data: switchView(saved.data, true) });
  });
}
