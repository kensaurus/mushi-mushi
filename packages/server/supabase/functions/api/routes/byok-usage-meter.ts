// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * FILE: packages/server/supabase/functions/api/routes/byok-usage-meter.ts
 * PURPOSE: PUT /v1/admin/byok/keys/:keyId/usage-meter (ADR 0109): whether
 *          Mushi reads a Cursor key's usage meter (Cursor's own, undocumented
 *          dashboard call). Off: its usage counts as unknown, so keys with a
 *          reading go first. Same guards as the key's other settings
 *          (settings-research.ts). Runs in api-more (upload budgets).
 */

import type { Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { adminOrApiKey } from '../../_shared/auth.ts'
import { requireFeature } from '../../_shared/entitlements.ts'
import { byokKeyIdSchema } from '../../_shared/byok-validation.ts'
import { keyOwnerFilter } from '../../_shared/byok-scope.ts'
import { dbError, resolveOwnedProject } from '../shared.ts'
import { manageKeyOwner, sharedKeyWriteGuard } from './settings-research.ts'
import { requireAudit } from '../../_shared/audit-required.ts'

export function registerByokUsageMeterRoutes(app: Hono<{ Variables: Variables }>): void {
  /**
   * PUT /v1/admin/byok/keys/:keyId/usage-meter
   * ADR 0109: whether Mushi reads this Cursor key's usage meter (Cursor's own,
   * undocumented dashboard call). Off: its usage counts as unknown, so a key
   * with a reading goes first. Body: { on: boolean }.
   */
  app.put(
    '/v1/admin/byok/keys/:keyId/usage-meter',
    adminOrApiKey({ scope: 'mcp:write' }),
    requireFeature('byok'),
    async (c) => {
      const userId = c.get('userId') as string;
      const keyId = c.req.param('keyId')!;
      if (!byokKeyIdSchema.safeParse(keyId).success) {
        return c.json({ ok: false, error: { code: 'INVALID_KEY_ID', message: 'keyId must be a UUID.' } }, 400);
      }
      const db = getServiceClient();
      const apiKeyProjectId = c.get('authMethod') === 'apiKey' ? (c.get('projectId') as string | undefined) : undefined;
      const resolvedProject = await resolveOwnedProject(c, db, userId, apiKeyProjectId ? { overrideProjectId: apiKeyProjectId } : {});
      if ('response' in resolvedProject) return resolvedProject.response;
      const project = resolvedProject.project;
      const owner = await manageKeyOwner(c, db, project);
      const sharedDenied = await sharedKeyWriteGuard(c, db, project, keyId, owner);
      if (sharedDenied) return sharedDenied;
      const raw = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      if (typeof raw.on !== 'boolean') {
        return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'on must be true or false.' } }, 400);
      }
      // An opt-out of a safety reading: its audit row first (ADR 0090), or no change.
      const refused = await requireAudit(c as never, db as never, {
        projectId: project.id,
        actorId: userId,
        action: 'byok.usage_meter_changed',
        resourceType: 'byok_key',
        resourceId: keyId,
        metadata: { on: raw.on },
      });
      if (refused) return refused;
      const { data, error } = await db
        .from('byok_keys')
        .update(raw.on ? { usage_meter: true, usage_read_at: null } : { usage_meter: false, usage_reading: null, usage_read_at: null, usage_read_error: null })
        .eq('id', keyId)
        .eq('provider_slug', 'cursor')
        .or(keyOwnerFilter(owner))
        .select('id, usage_meter')
        .maybeSingle();
      if (error) {
        if (error.code === '42703' || error.code === 'PGRST204') {
          return c.json({ ok: false, error: { code: 'MIGRATION_PENDING', message: 'This server cannot store this yet (migration 20261204620000_worker_account_routing is not applied).' } }, 409);
        }
        return dbError(c, error);
      }
      if (!data) return c.json({ ok: false, error: { code: 'NOT_FOUND' } }, 404);
      return c.json({ ok: true, data });
    },
  );
}
