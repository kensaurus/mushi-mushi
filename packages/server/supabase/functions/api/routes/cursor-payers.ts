// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * FILE: packages/server/supabase/functions/api/routes/cursor-payers.ts
 * PURPOSE: The Cursor accounts a fix dialog may offer for one app. A console
 *          session only: the dialog lists them and the person picks. The list
 *          uses the same eligibility as a dispatch: in scope, not in error,
 *          not at its cap, and not recorded as unable to reach the repo.
 */

import type { Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { jwtAuth } from '../../_shared/auth.ts'
import { eligibleCursorPayers } from '../../_shared/cursor-payer-db.ts'
import { callerCanAccessProject } from '../shared.ts'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function registerCursorPayerRoutes(app: Hono<{ Variables: Variables }>): void {
  app.get('/v1/admin/projects/:id/cursor-payers', jwtAuth, async (c) => {
    const projectId = c.req.param('id') ?? ''
    if (!UUID_RE.test(projectId)) return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'project id is not valid' } }, 400)
    const db = getServiceClient()
    const access = await callerCanAccessProject(c, db, c.get('userId') as string, projectId)
    if (!access.allowed) return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Not a member of this project' } }, 403)
    const repo = c.req.query('repo') ?? null
    const accounts = await eligibleCursorPayers(db, projectId, repo)
    return c.json({
      ok: true,
      data: {
        accounts: accounts.map((a) => ({ id: a.id, label: a.label, remaining: a.remaining })),
        defaultId: accounts[0]?.id ?? null,
      },
    })
  })
}
