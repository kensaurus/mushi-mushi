/**
 * fix-agent.ts — which coding agent writes an app's fixes (project_settings.autofix_agent).
 *
 *   GET /v1/admin/projects/:id/fix-agent   adminOrApiKey(mcp:read)
 *   PUT /v1/admin/projects/:id/fix-agent   adminOrApiKey(mcp:write), owner or admin, audited
 *
 * user-walk 2026-12-06: the console had no control for this; an app stayed on Mushi Mushi's fixer
 * even with a working Cursor key. Every dispatch reads it (fix-agent-choice.ts
 * resolveRequestedAgent), unless the dispatch names its own agent (a Retry's picker). GET also says
 * whether an active Cursor key is saved for the app. The latest check is a separate
 * question: Connections and Home use it, and an untested key is still a saved key.
 * Served by api-loop since release 16 (api-more's upload budget); api forwards the path.
 */

import type { Hono, MiddlewareHandler } from 'npm:hono@4'
import { adminOrApiKey } from '../../_shared/auth.ts'
import { logAudit } from '../../_shared/audit.ts'
import { canToggleAutofix } from '../../_shared/autofix-toggle.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { FIX_AGENT_CHOICES, isFixAgentChoice, resolveRequestedAgent } from '../../_shared/fix-agent-choice.ts'
import { readCursorKeyFacts } from '../../_shared/fix-availability.ts'
import { log } from '../../_shared/logger.ts'
import { callerCanAccessProject, dbError } from '../shared.ts'
import type { Variables } from '../types.ts'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface FixAgentRouteDeps {
  getServiceClient: typeof getServiceClient
  adminOrApiKeyRead: MiddlewareHandler
  adminOrApiKeyWrite: MiddlewareHandler
  logAudit: typeof logAudit
}

const defaultDeps: FixAgentRouteDeps = {
  getServiceClient,
  adminOrApiKeyRead: adminOrApiKey({ scope: 'mcp:read' }) as MiddlewareHandler,
  adminOrApiKeyWrite: adminOrApiKey({ scope: 'mcp:write' }) as MiddlewareHandler,
  logAudit,
}

export function registerFixAgentRoutes(app: Hono<{ Variables: Variables }>, deps: FixAgentRouteDeps = defaultDeps): void {
  app.get('/v1/admin/projects/:id/fix-agent', deps.adminOrApiKeyRead, async (c) => {
    const projectId = c.req.param('id') ?? ''
    const userId = c.get('userId') as string
    const db = deps.getServiceClient()
    if (!UUID_RE.test(projectId)) return c.json({ ok: false, error: { code: 'INVALID_PROJECT_ID', message: 'Project id must be a UUID' } }, 400)
    const access = await callerCanAccessProject(c, db, userId, projectId)
    if (!access.allowed) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found' } }, 404)
    const { data, error } = await db.from('project_settings').select('autofix_agent').eq('project_id', projectId).maybeSingle()
    if (error) return dbError(c, error)
    const agent = resolveRequestedAgent(null, (data as { autofix_agent?: unknown } | null)?.autofix_agent)
    return c.json({
      ok: true,
      data: { agent, choices: FIX_AGENT_CHOICES, can_change: canToggleAutofix(access.role), cursor_key: (await readCursorKeyFacts(db, projectId))?.configured === true },
    })
  })

  app.put('/v1/admin/projects/:id/fix-agent', deps.adminOrApiKeyWrite, async (c) => {
    const projectId = c.req.param('id') ?? ''
    const userId = c.get('userId') as string
    const db = deps.getServiceClient()
    if (!UUID_RE.test(projectId)) return c.json({ ok: false, error: { code: 'INVALID_PROJECT_ID', message: 'Project id must be a UUID' } }, 400)
    const access = await callerCanAccessProject(c, db, userId, projectId)
    if (!access.allowed) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found' } }, 404)
    if (!canToggleAutofix(access.role)) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: "Only the app's owners and admins can choose who writes its fixes." } }, 403)
    }
    const body = (await c.req.json().catch(() => null)) as { agent?: unknown } | null
    if (!isFixAgentChoice(body?.agent)) {
      return c.json({ ok: false, error: { code: 'INVALID_AGENT', message: `agent must be one of ${FIX_AGENT_CHOICES.join(', ')}.` } }, 400)
    }
    const agent = body.agent
    const { data: before } = await db.from('project_settings').select('autofix_agent').eq('project_id', projectId).maybeSingle()
    // Read the old value before writing: a client may hand back the row it then updates.
    const from = (before as { autofix_agent?: string | null } | null)?.autofix_agent ?? null
    const { error } = await db.from('project_settings').upsert({ project_id: projectId, autofix_agent: agent }, { onConflict: 'project_id' })
    if (error) return dbError(c, error)
    const via = c.get('authMethod') === 'apiKey' ? 'api_key' : 'console'
    await deps
      .logAudit(db, projectId, userId, 'settings.updated', 'fix_agent', projectId, {
        action: 'fix_agent.set',
        from,
        to: agent,
        via,
      })
      .catch((err: unknown) => log.warn('fix agent audit write failed', { projectId, userId, err: err instanceof Error ? err.message : String(err) }))
    return c.json({ ok: true, data: { agent } })
  })
}
