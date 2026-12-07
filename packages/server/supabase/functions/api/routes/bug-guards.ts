/**
 * FILE: packages/server/supabase/functions/api/routes/bug-guards.ts
 * PURPOSE: Bug guards (ADR 0129), served by api-more (api forwards these paths; api's upload budget).
 *
 *   GET  /v1/admin/projects/:id/guards                    "X of Y fixed bugs guarded by a test" (90 days), the
 *                                                         guards removed with their reasons, the lax ones, and the
 *                                                         app's guard policy
 *   GET  /v1/admin/projects/:id/reports/:reportId/guards  one report's guards (the report page line)
 *   POST /v1/admin/projects/:id/guards/:guardId/retire    owner/admin, with a reason: "Feature removed" or any other
 *                                                         reason; the guard stops being protected, audited
 *   PUT  /v1/admin/projects/:id/guards/policy             owner/admin, with a reason: off | warn | require (the
 *                                                         quality gate's guard check), audited
 *
 * Reads are console sessions of a member; writes are an owner's or admin's console session (jwtAuth), never an
 * API key, and each is in the audit log before it happens (ADR 0090).
 */

import type { Context, Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { jwtAuth } from '../../_shared/auth.ts'
import { requireAudit } from '../../_shared/audit-required.ts'
import { dbError, jsonError, userCanAccessProject } from '../shared.ts'
import { GUARD_POLICIES, type GuardPolicy } from '../../_shared/bug-guards.ts'
import { guardSummary, reportGuards, retireGuard } from '../../_shared/bug-guards-db.ts'

type Ctx = Context<{ Variables: Variables }>

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** The window of the coverage tile. */
const SUMMARY_DAYS = 90

function ownerOrAdmin(c: Ctx, role: string | null, action: string): Response | null {
  if (role === 'owner' || role === 'admin') return null
  return jsonError(c, 'FORBIDDEN', `Only an owner or admin can ${action}.`, 403)
}

/** A person's reason: 3 to 300 characters. */
function reasonOf(body: unknown): string | null {
  const raw = (body as { reason?: unknown } | null)?.reason
  const reason = typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ') : ''
  return reason.length >= 3 && reason.length <= 300 ? reason : null
}

export function registerBugGuardRoutes(app: Hono<{ Variables: Variables }>): void {
  app.get('/v1/admin/projects/:id/guards', jwtAuth, async (c: Ctx) => {
    const projectId = c.req.param('id') ?? ''
    if (!UUID_RE.test(projectId)) return jsonError(c, 'VALIDATION_ERROR', 'Not a project id.', 400)
    const db = getServiceClient()
    const access = await userCanAccessProject(db, c.get('userId') as string, projectId)
    if (!access.allowed) return jsonError(c, 'NOT_FOUND', 'Project not found', 404)
    const [summary, settings] = await Promise.all([
      guardSummary(db, projectId, SUMMARY_DAYS),
      db.from('project_settings').select('guard_policy').eq('project_id', projectId).maybeSingle(),
    ])
    const raw = (settings.data as { guard_policy?: unknown } | null)?.guard_policy
    return c.json({
      ok: true,
      data: {
        projectId,
        ...summary,
        // A row read before the column exists, or a value it does not know, reads as the default.
        policy: GUARD_POLICIES.includes(raw as GuardPolicy) ? raw : 'warn',
      },
    })
  })

  app.get('/v1/admin/projects/:id/reports/:reportId/guards', jwtAuth, async (c: Ctx) => {
    const projectId = c.req.param('id') ?? ''
    const reportId = c.req.param('reportId') ?? ''
    if (!UUID_RE.test(projectId) || !UUID_RE.test(reportId)) return jsonError(c, 'VALIDATION_ERROR', 'Not a project or report id.', 400)
    const db = getServiceClient()
    const access = await userCanAccessProject(db, c.get('userId') as string, projectId)
    if (!access.allowed) return jsonError(c, 'NOT_FOUND', 'Project not found', 404)
    return c.json({ ok: true, data: { projectId, reportId, guards: await reportGuards(db, projectId, reportId) } })
  })

  app.post('/v1/admin/projects/:id/guards/:guardId/retire', jwtAuth, async (c: Ctx) => {
    const projectId = c.req.param('id') ?? ''
    const guardId = c.req.param('guardId') ?? ''
    if (!UUID_RE.test(projectId) || !UUID_RE.test(guardId)) return jsonError(c, 'VALIDATION_ERROR', 'Not a project or guard id.', 400)
    const db = getServiceClient()
    const userId = c.get('userId') as string
    const access = await userCanAccessProject(db, userId, projectId)
    if (!access.allowed) return jsonError(c, 'NOT_FOUND', 'Project not found', 404)
    const forbidden = ownerOrAdmin(c, access.role ?? null, 'retire a bug guard')
    if (forbidden) return forbidden
    const body = await c.req.json().catch(() => null)
    const reason = reasonOf(body)
    if (!reason) return jsonError(c, 'VALIDATION_ERROR', 'Say why this test no longer guards the bug (3 to 300 characters).', 400)
    const featureRemoved = (body as { featureRemoved?: unknown } | null)?.featureRemoved === true
    const stored = featureRemoved ? `Feature removed: ${reason}` : reason
    const refused = await requireAudit(c, db, [
      { projectId, actorId: userId, action: 'guard.retired', resourceType: 'bug_guard', resourceId: guardId, metadata: { reason: stored, featureRemoved } },
    ])
    if (refused) return refused
    const changed = await retireGuard(db, { projectId, guardId, reason: stored })
    if (changed === 0) return jsonError(c, 'NOT_FOUND', 'No live guard with that id on this project.', 404)
    return c.json({ ok: true, data: { guardId, retired: true, reason: stored } })
  })

  app.put('/v1/admin/projects/:id/guards/policy', jwtAuth, async (c: Ctx) => {
    const projectId = c.req.param('id') ?? ''
    if (!UUID_RE.test(projectId)) return jsonError(c, 'VALIDATION_ERROR', 'Not a project id.', 400)
    const db = getServiceClient()
    const userId = c.get('userId') as string
    const access = await userCanAccessProject(db, userId, projectId)
    if (!access.allowed) return jsonError(c, 'NOT_FOUND', 'Project not found', 404)
    const forbidden = ownerOrAdmin(c, access.role ?? null, 'change the guard policy')
    if (forbidden) return forbidden
    const body = await c.req.json().catch(() => null)
    const policy = (body as { policy?: unknown } | null)?.policy
    if (!GUARD_POLICIES.includes(policy as GuardPolicy)) return jsonError(c, 'VALIDATION_ERROR', 'policy is off, warn or require.', 400)
    const reason = reasonOf(body)
    if (!reason) return jsonError(c, 'VALIDATION_ERROR', 'Say why you change it (3 to 300 characters).', 400)
    const { data: before } = await db.from('project_settings').select('guard_policy').eq('project_id', projectId).maybeSingle()
    const refused = await requireAudit(c, db, [
      { projectId, actorId: userId, action: 'guard.policy_changed', resourceType: 'quality_policy', metadata: { from: (before as { guard_policy?: string } | null)?.guard_policy ?? null, to: policy, reason } },
    ])
    if (refused) return refused
    const { error } = await db.from('project_settings').update({ guard_policy: policy }).eq('project_id', projectId)
    if (error) return dbError(c, error)
    return c.json({ ok: true, data: { projectId, policy } })
  })
}
