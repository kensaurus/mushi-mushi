/**
 * FILE: packages/server/supabase/functions/api/routes/connections.ts
 * PURPOSE: Connections for every app (owner, 2026-12-01: "stop making it a
 *          hassle"): each app's GitHub, Sentry, fix agent and Screens
 *          captures, one line each, with the button that fixes a problem.
 *          Served by `api-loop` (`api` forwards the path).
 *
 *   GET /v1/admin/connections
 *       { apps: AppConnections[] (worst first), needsAttention (apps with a
 *         problem), truncated }. Rules in _shared/connections-health.ts.
 *
 * Database reads only, never GitHub: Home reads `needsAttention` from here
 * on every visit, and it is the same number the list counts (the header
 * pill). The GitHub and Sentry lines come from the probes' last answers
 * (integration_health_history, the last 7 days). The fix-agent line also
 * reads who writes the fixes and, per app, whether an active Cursor key
 * serves it. A failed key read leaves the other rows and marks only that
 * fix-agent line unknown.
 */

import type { Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { jwtAuth } from '../../_shared/auth.ts'
import { loadIntegrationHealth } from '../../_shared/integration-health-rollup.ts'
import { hostOnline } from '../../_shared/work-lanes.ts'
import { SCREENS_KEY_LABEL, SCREENS_LANDED_STATUSES, SCREENS_WORKFLOW_SOURCES } from '../../_shared/screens-setup.ts'
import { buildConnections } from '../../_shared/connections-health.ts'
import { readEligibleCursorKeys } from '../../_shared/fix-availability.ts'
import { callerCanAccessProjects, enumerateAccessibleProjectIds, jsonError } from '../shared.ts'

const MAX_APPS = 50
const HEALTH_WINDOW_MS = 7 * 24 * 3600_000

export function registerConnectionsRoutes(app: Hono<{ Variables: Variables }>): void {
  app.get('/v1/admin/connections', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const db = getServiceClient()
    const now = new Date()
    const all = await enumerateAccessibleProjectIds(c, db, userId)
    const ids = all.slice(0, MAX_APPS)
    if (ids.length === 0) return c.json({ ok: true, data: { apps: [], needsAttention: 0, truncated: false } })

    const roles = await callerCanAccessProjects(c, db, userId, ids)
    const [projectsRes, settingsRes, reposRes, lanesRes, keysRes, prsRes, capturesRes] = await Promise.all([
      db.from('projects').select('id, name, organization_id, owner_id').in('id', ids),
      db.from('project_settings').select('project_id, github_repo_url, github_installation_token_ref, sentry_org_slug, sentry_auth_token_ref, autofix_enabled, autofix_agent').in('project_id', ids),
      db.from('project_repos').select('project_id, repo_url, is_primary, github_app_installation_id').in('project_id', ids),
      db.from('work_lanes').select('project_id, host_id').in('project_id', ids),
      db.from('project_api_keys').select('project_id, is_active').in('project_id', ids).eq('label', SCREENS_KEY_LABEL),
      db.from('audit_logs').select('project_id').in('project_id', ids).eq('resource_type', 'project_repo').not('metadata->>screensCapturePr', 'is', null).limit(500),
      db.from('ux_runs').select('project_id, started_at').in('project_id', ids).in('capture_source', [...SCREENS_WORKFLOW_SOURCES]).in('status', [...SCREENS_LANDED_STATUSES]).order('started_at', { ascending: false }).limit(500),
    ])
    for (const r of [projectsRes, settingsRes, reposRes]) {
      if (r.error) return jsonError(c, 'DB_ERROR', 'Mushi could not read your apps. Try again.', 500)
    }
    const projectRows = (projectsRes.data ?? []) as Array<{ id: string; name: string | null; organization_id: string | null; owner_id: string | null }>
    // One eligible-key read per app (active only). A failure marks that app's fix agent unknown.
    const keyReads = await Promise.all(projectRows.map(async (p) => ({
      id: p.id,
      rows: await readEligibleCursorKeys(db, { id: p.id, organization_id: p.organization_id, owner_id: p.owner_id }),
    })))
    const cursorKeysUnknown = new Set(keyReads.filter((r) => r.rows === undefined).map((r) => r.id))
    const cursorKeys = keyReads.flatMap((r) => r.rows ?? [])
    let health
    try {
      health = (await loadIntegrationHealth(db as never, ids, new Date(now.getTime() - HEALTH_WINDOW_MS).toISOString())).rows
    } catch {
      return jsonError(c, 'DB_ERROR', 'Mushi could not read the connection checks. Try again.', 500)
    }

    // A lane counts when its computer sent a heartbeat in the last few minutes.
    const lanes = (lanesRes.data ?? []) as Array<{ project_id: string; host_id: string }>
    const hostIds = [...new Set(lanes.map((l) => l.host_id))]
    const { data: hosts } = hostIds.length
      ? await db.from('work_hosts').select('id, last_heartbeat_at, revoked_at').in('id', hostIds)
      : { data: [] }
    const online = new Set(((hosts ?? []) as Array<{ id: string; last_heartbeat_at: string | null; revoked_at: string | null }>).filter((h) => !h.revoked_at && hostOnline(h.last_heartbeat_at, now)).map((h) => h.id))
    const workersOnline = new Set(lanes.filter((l) => online.has(l.host_id)).map((l) => l.project_id))

    const lastCaptures = new Map<string, string>()
    for (const r of (capturesRes.data ?? []) as Array<{ project_id: string; started_at: string }>) if (!lastCaptures.has(r.project_id)) lastCaptures.set(r.project_id, r.started_at)

    const result = buildConnections({
      now,
      projects: projectRows.map((p) => {
        const role = roles.get(p.id)?.role ?? null
        return { id: p.id, name: p.name, canManage: role === 'owner' || role === 'admin', organizationId: p.organization_id, ownerId: p.owner_id }
      }),
      settings: (settingsRes.data ?? []) as never,
      repos: (reposRes.data ?? []) as never,
      health,
      workersOnline,
      screensKeys: (keysRes.data ?? []) as Array<{ project_id: string; is_active: boolean }>,
      screensPrs: new Set(((prsRes.data ?? []) as Array<{ project_id: string }>).map((r) => r.project_id)),
      lastCaptures,
      cursorKeys,
      cursorKeysUnknown,
    })
    return c.json({ ok: true, data: { ...result, truncated: all.length > ids.length } })
  })
}
