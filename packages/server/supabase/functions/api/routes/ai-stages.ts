/**
 * FILE: api/routes/ai-stages.ts
 * PURPOSE: The Costs page's AI stage table (local models P0, release 9): per
 *          AI task, the model that ran it, where, its 30-day calls, cost and
 *          speed, and how often the app's local model agreed in shadow runs.
 *          Also the app's shadow policy (project_settings.ai_task_policies).
 *
 *   GET /v1/admin/costs/stages?project_id=…        any member
 *   PUT /v1/admin/costs/ai-task-policies?project_id=…  owners and admins, audited first (ADR 0090)
 *
 *          Both name the app in the `project_id` query string, like every
 *          /v1/admin/costs route, so costs.ts's project middleware (mounted on
 *          that prefix) sees the same app this handler checks.
 *
 *          Served by api-more: `api` forwards /v1/admin/costs/* already
 *          (api/index.ts), so `api` grows by nothing. The read is one RPC
 *          (ai_stage_summary) aggregated in the database.
 */

import type { Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { jwtAuth } from '../../_shared/auth.ts'
import { requireAudit } from '../../_shared/audit-required.ts'
import { releaseFlagOn } from '../../_shared/rollout.ts'
import { betaLowerBound, LOCAL_FLOORS, LOCAL_TASKS, MIN_EVIDENCE_N, NEVER_LOCAL_TASKS, parseAiTaskPolicies } from '../../_shared/ai-task-policy.ts'
import { LOCAL_INFER_FLAG } from '../../_shared/local-infer.ts'
import { callerCanAccessProject, dbError, jsonError } from '../shared.ts'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

interface ShadowRow { task: string; model: string; runs: number; valid_runs: number; compared: number; agreed: number; p50_ms: number | null; p95_ms: number | null; last_at: string | null }

/** Agreement evidence as the console shows it: k of n, the p10 lower bound, and whether n is enough yet. Pure. */
export function shadowEvidence(row: ShadowRow): ShadowRow & { lowerBound: number | null; enough: boolean; floor: number | null } {
  const floors = LOCAL_FLOORS[row.task as keyof typeof LOCAL_FLOORS] ?? null
  return {
    ...row,
    lowerBound: row.compared > 0 ? Math.round(betaLowerBound(row.agreed, row.compared) * 1000) / 1000 : null,
    enough: row.compared >= MIN_EVIDENCE_N,
    floor: floors?.agreement ?? null,
  }
}

export function registerAiStageRoutes(app: Hono<{ Variables: Variables }>): void {
  app.get('/v1/admin/costs/stages', jwtAuth, async (c) => {
    const db = getServiceClient()
    const projectId = c.req.query('project_id') ?? ''
    if (!UUID_RE.test(projectId)) return jsonError(c, 'VALIDATION_ERROR', 'project_id must be a project id.')
    const access = await callerCanAccessProject(c, db, c.get('userId') as string, projectId)
    if (!access.allowed) return jsonError(c, 'FORBIDDEN', 'Not a member of this project', 403)
    const [{ data, error }, { data: settings, error: setErr }, flag] = await Promise.all([
      db.rpc('ai_stage_summary', { p_project_id: projectId }),
      db.from('project_settings').select('ai_task_policies').eq('project_id', projectId).maybeSingle(),
      releaseFlagOn(db, projectId, LOCAL_INFER_FLAG).catch(() => false),
    ])
    if (error) return dbError(c, error)
    if (setErr) return dbError(c, setErr)
    const summary = (data ?? {}) as { stages?: unknown[]; shadow?: ShadowRow[]; queued?: number }
    const parsed = parseAiTaskPolicies((settings as { ai_task_policies?: unknown } | null)?.ai_task_policies)
    return c.json({
      ok: true,
      data: {
        stages: summary.stages ?? [],
        shadow: (summary.shadow ?? []).map(shadowEvidence),
        queued: Number(summary.queued ?? 0),
        policies: parsed.ok ? parsed.value : {},
        localTasks: LOCAL_TASKS,
        neverLocal: NEVER_LOCAL_TASKS,
        minEvidence: MIN_EVIDENCE_N,
        flagOn: flag,
        canEdit: access.role === 'owner' || access.role === 'admin',
      },
    })
  })

  app.put('/v1/admin/costs/ai-task-policies', jwtAuth, async (c) => {
    const db = getServiceClient()
    const userId = c.get('userId') as string
    const body = (await c.req.json().catch(() => null)) as { policies?: unknown } | null
    const projectId = c.req.query('project_id') ?? ''
    if (!UUID_RE.test(projectId)) return jsonError(c, 'VALIDATION_ERROR', 'project_id must be a project id.')
    const access = await callerCanAccessProject(c, db, userId, projectId)
    if (!access.allowed) return jsonError(c, 'FORBIDDEN', 'Not a member of this project', 403)
    if (access.role !== 'owner' && access.role !== 'admin') {
      return jsonError(c, 'FORBIDDEN', 'Only organization owners and admins can choose which tasks a local model tries.', 403)
    }
    const parsed = parseAiTaskPolicies(body?.policies)
    if (!parsed.ok) return jsonError(c, 'VALIDATION_ERROR', parsed.message)
    const refused = await requireAudit(c, db, {
      projectId,
      actorId: userId,
      action: 'settings.updated',
      resourceType: 'project_settings',
      resourceId: projectId,
      metadata: { key: 'ai_task_policies', policies: parsed.value },
    })
    if (refused) return refused
    const { error } = await db.from('project_settings').update({ ai_task_policies: parsed.value }).eq('project_id', projectId)
    if (error) return dbError(c, error)
    return c.json({ ok: true, data: { policies: parsed.value } })
  })
}
