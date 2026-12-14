// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * FILE: packages/server/supabase/functions/api/routes/cursor-turns.ts
 * PURPOSE: "Take turns between these accounts" (ADR 0109, amendment
 *          2026-12-07): the Cursor accounts that share one app's fixes. A
 *          console session only. Served by api-more.
 *
 *   GET /v1/admin/projects/:id/cursor-turns   accounts (id, label, on, can_tick), can_change
 *   PUT /v1/admin/projects/:id/cursor-turns   { keyIds }: none (off) or two or more
 *
 * Ticking an account spends its owner's credit, so it needs someone who may
 * manage that key (sharedKeyWriteGuard), on top of an owner or admin of the
 * app. Taking one out needs only the app's owner or admin. Audited first.
 */

import type { Context, Hono } from 'npm:hono@4'
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { jwtAuth } from '../../_shared/auth.ts'
import { requireAudit } from '../../_shared/audit-required.ts'
import { canToggleAutofix } from '../../_shared/autofix-toggle.ts'
import { cursorTurnKeyIds } from '../../_shared/cursor-keys.ts'
import { listCursorPayers } from '../../_shared/cursor-payer-db.ts'
import { callerCanAccessProject, dbError, resolveOwnedProject } from '../shared.ts'
import { manageKeyOwner, sharedKeyWriteGuard } from './byok-key-guards.ts'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface CursorTurnsDeps {
  getServiceClient: typeof getServiceClient
  /** Why this person may not manage this key from this app; null when they may. */
  keyDenied: (c: Context, db: SupabaseClient, projectId: string, keyId: string) => Promise<Response | null>
  requireAudit: typeof requireAudit
}

async function keyDenied(c: Context, db: SupabaseClient, projectId: string, keyId: string): Promise<Response | null> {
  const resolved = await resolveOwnedProject(c, db as never, c.get('userId') as string, { overrideProjectId: projectId })
  if ('response' in resolved) return resolved.response
  return sharedKeyWriteGuard(c, db as never, resolved.project, keyId, await manageKeyOwner(c, db as never, resolved.project))
}

export function registerCursorTurnsRoutes(app: Hono<{ Variables: Variables }>, deps: CursorTurnsDeps = { getServiceClient, keyDenied, requireAudit }): void {
  app.get('/v1/admin/projects/:id/cursor-turns', jwtAuth, async (c) => {
    const projectId = c.req.param('id') ?? ''
    if (!UUID_RE.test(projectId)) return c.json({ ok: false, error: { code: 'INVALID_PROJECT_ID', message: 'Project id must be a UUID' } }, 400)
    const db = deps.getServiceClient()
    const viewerId = c.get('userId') as string
    const access = await callerCanAccessProject(c, db, viewerId, projectId)
    if (!access.allowed) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found' } }, 404)
    try {
      const [on, payers] = await Promise.all([cursorTurnKeyIds(db, projectId), listCursorPayers(db, projectId, { repoUrl: null, model: null, viewerId })])
      const canChange = canToggleAutofix(access.role)
      const accounts = await Promise.all(
        payers.map(async (p) => ({ id: p.id, label: p.label, on: on.includes(p.id), can_tick: canChange && !(await deps.keyDenied(c as never, db, projectId, p.id)) })),
      )
      return c.json({ ok: true, data: { accounts, can_change: canChange } })
    } catch {
      return c.json({ ok: false, error: { code: 'DB_ERROR', message: 'Mushi Mushi could not read the Cursor accounts. Try again.' } }, 503)
    }
  })

  app.put('/v1/admin/projects/:id/cursor-turns', jwtAuth, async (c) => {
    const projectId = c.req.param('id') ?? ''
    if (!UUID_RE.test(projectId)) return c.json({ ok: false, error: { code: 'INVALID_PROJECT_ID', message: 'Project id must be a UUID' } }, 400)
    const db = deps.getServiceClient()
    const userId = c.get('userId') as string
    const access = await callerCanAccessProject(c, db, userId, projectId)
    if (!access.allowed) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found' } }, 404)
    if (!canToggleAutofix(access.role)) return c.json({ ok: false, error: { code: 'FORBIDDEN', message: "Only the app's owners and admins can change this." } }, 403)
    const body = (await c.req.json().catch(() => null)) as { keyIds?: unknown } | null
    const raw = Array.isArray(body?.keyIds) ? body.keyIds : null
    const keyIds = [...new Set(raw ?? [])] as string[]
    if (!raw || keyIds.length === 1 || keyIds.length > 20 || keyIds.some((id) => typeof id !== 'string' || !UUID_RE.test(id))) {
      return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'Tick two or more accounts, or none to turn this off.' } }, 400)
    }
    let before: string[]
    let serving: Set<string>
    try {
      before = await cursorTurnKeyIds(db, projectId)
      serving = new Set((await listCursorPayers(db, projectId, { repoUrl: null, model: null })).map((p) => p.id))
    } catch {
      return c.json({ ok: false, error: { code: 'DB_ERROR', message: 'Mushi Mushi could not read the Cursor accounts. Nothing was saved. Try again.' } }, 503)
    }
    for (const id of keyIds) {
      if (!serving.has(id)) return c.json({ ok: false, error: { code: 'KEY_NOT_IN_PROJECT', message: 'One of these accounts does not serve this app.' } }, 400)
      if (before.includes(id)) continue
      const denied = await deps.keyDenied(c as never, db, projectId, id)
      if (denied) return denied
    }
    // Who pays for an app's fixes: its audit row first (ADR 0090), or no change.
    const refused = await deps.requireAudit(c as never, db as never, {
      projectId, actorId: userId, action: 'byok.turns_changed', resourceType: 'project', resourceId: projectId, metadata: { from: before, to: keyIds },
    })
    if (refused) return refused
    const { error } = await db.from('project_settings').upsert({ project_id: projectId, cursor_turn_key_ids: keyIds.length ? keyIds : null }, { onConflict: 'project_id' })
    if (error) {
      if (error.code === '42703' || error.code === 'PGRST204') {
        return c.json({ ok: false, error: { code: 'MIGRATION_PENDING', message: 'This server cannot store this yet (migration 20261212400000_cursor_accounts_take_turns is not applied).' } }, 409)
      }
      return dbError(c, error)
    }
    return c.json({ ok: true, data: { keyIds } })
  })
}
