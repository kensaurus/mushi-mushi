/**
 * FILE: api/routes/ai-stages.ts
 * PURPOSE: The Costs page's AI stage table: per AI task, the model that ran it, where, and its
 *          30-day calls, cost and speed.
 *
 *   GET /v1/admin/costs/stages?project_id=…        any member
 *
 *          Served by api-more: `api` forwards /v1/admin/costs/* already
 *          (api/index.ts), so `api` grows by nothing. The read is one RPC
 *          (ai_stage_summary) aggregated in the database.
 */

import type { Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { jwtAuth } from '../../_shared/auth.ts'
import { callerCanAccessProject, dbError, jsonError } from '../shared.ts'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function registerAiStageRoutes(app: Hono<{ Variables: Variables }>): void {
  app.get('/v1/admin/costs/stages', jwtAuth, async (c) => {
    const db = getServiceClient()
    const projectId = c.req.query('project_id') ?? ''
    if (!UUID_RE.test(projectId)) return jsonError(c, 'VALIDATION_ERROR', 'project_id must be a project id.')
    const access = await callerCanAccessProject(c, db, c.get('userId') as string, projectId)
    if (!access.allowed) return jsonError(c, 'FORBIDDEN', 'Not a member of this project', 403)
    const { data, error } = await db.rpc('ai_stage_summary', { p_project_id: projectId })
    if (error) return dbError(c, error)
    return c.json({
      ok: true,
      data: {
        stages: (data as { stages?: unknown[] } | null)?.stages ?? [],
        // A console from before 2026-12-24 also reads these: local models are no longer tried in shadow.
        shadow: [], queued: 0, policies: {}, localTasks: [], neverLocal: [], minEvidence: 0, flagOn: false, canEdit: false,
      },
    })
  })
}
