// mcp-admin.ts — MCP setup stats and MCP-scoped API routes
//
// Admin (JWT, project-scoped via X-Mushi-Project-Id):
//   GET /v1/admin/mcp/stats — key counts, scope coverage, SDK heartbeat
//
// Admin (JWT, the signed-in user's own account keys):
//   GET    /v1/admin/mcp/account-keys        — account keys (all / selected projects)
//   DELETE /v1/admin/mcp/account-keys/:keyId — revoke one
//
// API-key callers (adminOrApiKey mcp:read):
//   GET /v1/admin/mcp/projects — list projects accessible to this key
//   GET /v1/admin/mcp/logs/:projectId — recent pipeline events for a project

import { Hono } from 'npm:hono@4'
import { adminOrApiKey, jwtAuth } from '../../_shared/auth.ts'
import { getServiceClient } from '../../_shared/db.ts'
import {
  accessibleProjectIds,
  dbError,
  ownedProjectIds,
  callerReachableProjectIds,
  enumerateAccessibleProjectIds,
  resolveOwnedProject,
} from '../shared.ts'
import type { Variables } from '../types.ts'
import { requireAudit } from '../../_shared/audit-required.ts'
import { asRead } from '../../_shared/request-write-scope.ts'
import { denyViewerWrite, viewerOnly } from '../viewer-gate.ts'
import { recentReportCounts } from '../../_shared/sample-report.ts'
import { MCP_TOOL_COUNTS } from '../../_shared/mcp-tool-counts.ts'
import { withDispatchScope } from '../../_shared/key-action-scopes.ts'
import { editorAgentsConnection, editorLastCallIsConnected, summarizeEditorKeys } from '../../_shared/editor-connection.ts'
import { readRows } from '../../_shared/paged-read.ts'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// From _shared/mcp-tool-counts.ts, which a packages/mcp test checks against
// the real catalog. TOOL_COUNT is every tool; CORE_TOOL_COUNT is what an
// editor gets by default (the `core` preset), the rest load on request.
const TOOL_COUNT = MCP_TOOL_COUNTS.total
const CORE_TOOL_COUNT = MCP_TOOL_COUNTS.onByDefault
const RESOURCE_COUNT = MCP_TOOL_COUNTS.resources
const PROMPT_COUNT = MCP_TOOL_COUNTS.prompts

function hasMcpRead(scopes: string[]): boolean {
  return scopes.includes('mcp:write') || scopes.includes('mcp:read')
}

function hasMcpWrite(scopes: string[]): boolean {
  return scopes.includes('mcp:write')
}

/**
 * The repos each project is connected to (settings and project_repos): the
 * stdio MCP server matches the editor folder's git remote against them, so
 * an app with one needs no MUSHI_PROJECT_ID in its snippet. Best-effort: a
 * failed read leaves a project with no repos.
 */
async function connectedRepoUrls(db: ReturnType<typeof getServiceClient>, projectIds: string[]): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {}
  if (projectIds.length === 0) return out
  const add = (pid: string, url: unknown) => {
    if (typeof url !== 'string' || !url.trim()) return
    const list = (out[pid] ??= [])
    if (!list.includes(url)) list.push(url)
  }
  const [{ data: settingsRows }, { data: repoRows }] = await Promise.all([
    db.from('project_settings').select('project_id, github_repo_url, codebase_repo_url').in('project_id', projectIds),
    db.from('project_repos').select('project_id, repo_url').in('project_id', projectIds),
  ])
  for (const r of settingsRows ?? []) {
    add(r.project_id as string, r.github_repo_url)
    add(r.project_id as string, r.codebase_repo_url)
  }
  for (const r of repoRows ?? []) add(r.project_id as string, r.repo_url)
  return out
}

export function registerMcpAdminRoutes(parent: Hono<{ Variables: Variables }>) {
  parent.get('/v1/admin/mcp/stats', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const db = getServiceClient()

    const empty = {
      hasAnyProject: false,
      projectId: null as string | null,
      projectName: null as string | null,
      activeKeyCount: 0,
      mcpReadKeyCount: 0,
      mcpWriteKeyCount: 0,
      connectedKeyCount: 0,
      neverConnectedCount: 0,
      reportOnlyKeyCount: 0,
      lastSeenAt: null as string | null,
      daysSinceLastSeen: null as number | null,
      lastSeenEndpointHost: null as string | null,
      expectedEndpointHost: null as string | null,
      endpointMismatch: false,
      toolCount: TOOL_COUNT,
      coreToolCount: CORE_TOOL_COUNT,
      resourceCount: RESOURCE_COUNT,
      promptCount: PROMPT_COUNT,
      /** A repo is connected, so the editor's MCP server finds the app from the folder's git remote. */
      repoConnected: false,
      topPriority: 'no_project' as
        | 'no_project'
        | 'endpoint_mismatch'
        | 'report_only_keys'
        | 'no_mcp_key'
        | 'never_connected'
        | 'quiet'
        | 'healthy',
      topPriorityLabel: null as string | null,
      topPriorityTo: null as string | null,
    }

    const resolvedProject = await resolveOwnedProject(c, db, userId, {
      noProjectResponse: () => c.json({ ok: true, data: empty }),
    })
    if ('response' in resolvedProject) return resolvedProject.response
    const project = resolvedProject.project

    const [{ data: keys, error }, repoUrls] = await Promise.all([
      db
        .from('project_api_keys')
        .select(
          'id, is_active, scopes, last_seen_at, last_seen_endpoint_host, created_at',
        )
        .eq('project_id', project.id)
        .eq('is_active', true)
        .order('created_at', { ascending: false }),
      connectedRepoUrls(db, [project.id as string]),
    ])

    if (error) {
      return dbError(c, error)
    }

    const liveKeys = keys ?? []
    let mcpReadKeyCount = 0
    let mcpWriteKeyCount = 0
    let connectedKeyCount = 0
    let neverConnectedCount = 0
    let reportOnlyKeyCount = 0
    let lastSeenAt: string | null = null
    let lastSeenEndpointHost: string | null = null

    for (const k of liveKeys) {
      const scopes = (k.scopes as string[] | null) ?? []
      const mcpRead = hasMcpRead(scopes)
      const mcpWrite = hasMcpWrite(scopes)
      if (mcpRead) mcpReadKeyCount++
      if (mcpWrite) mcpWriteKeyCount++
      if (!mcpRead && !mcpWrite) reportOnlyKeyCount++
    }

    const summary = summarizeEditorKeys(liveKeys)
    connectedKeyCount = summary.connectedKeyCount
    neverConnectedCount = summary.neverConnectedCount
    lastSeenAt = summary.lastSeenAt
    lastSeenEndpointHost = summary.lastSeenEndpointHost

    const expectedEndpointHost = (() => {
      try {
        return new URL(c.req.url).host || null
      } catch {
        return null
      }
    })()
    const endpointMismatch =
      !!lastSeenEndpointHost &&
      !!expectedEndpointHost &&
      lastSeenEndpointHost !== expectedEndpointHost

    const daysSinceLastSeen = lastSeenAt
      ? Math.floor((Date.now() - new Date(lastSeenAt).getTime()) / (24 * 60 * 60 * 1000))
      : null

    let topPriority = empty.topPriority
    let topPriorityLabel: string | null = null
    let topPriorityTo: string | null = null
    const pid = project.id as string
    const scoped = (path: string) =>
      `${path}${path.includes('?') ? '&' : '?'}project=${encodeURIComponent(pid)}`

    if (endpointMismatch) {
      topPriority = 'endpoint_mismatch'
      topPriorityLabel = `Your editor talks to ${lastSeenEndpointHost}, but this console is ${expectedEndpointHost}. Copy the snippet again.`
      topPriorityTo = scoped('/mcp?tab=setup')
    } else if (mcpReadKeyCount === 0 && reportOnlyKeyCount > 0) {
      topPriority = 'report_only_keys'
      topPriorityLabel = `${reportOnlyKeyCount} key${reportOnlyKeyCount === 1 ? '' : 's'} can send bug reports but cannot talk to your editor. Make an editor key on Manage apps.`
      topPriorityTo = scoped('/projects')
    } else if (mcpReadKeyCount === 0) {
      topPriority = 'no_mcp_key'
      topPriorityLabel = 'No editor key yet. Make one, paste the snippet into your editor, then restart it.'
      topPriorityTo = scoped('/projects')
    } else {
      const connection = editorAgentsConnection(summary, { core: CORE_TOOL_COUNT, total: TOOL_COUNT })
      topPriority = connection.topPriority
      topPriorityLabel = connection.topPriorityLabel
      topPriorityTo = connection.topPriority === 'healthy' ? scoped('/mcp?tab=catalog') : scoped('/mcp?tab=setup')
    }
    const repoConnected = (repoUrls[pid] ?? []).length > 0

    return c.json({
      ok: true,
      data: {
        hasAnyProject: true,
        projectId: project.id as string,
        projectName: (project.name as string | null) ?? null,
        activeKeyCount: liveKeys.length,
        mcpReadKeyCount,
        mcpWriteKeyCount,
        connectedKeyCount,
        neverConnectedCount,
        reportOnlyKeyCount,
        lastSeenAt,
        daysSinceLastSeen,
        lastSeenEndpointHost,
        expectedEndpointHost,
        endpointMismatch,
        toolCount: TOOL_COUNT,
        coreToolCount: CORE_TOOL_COUNT,
        resourceCount: RESOURCE_COUNT,
        promptCount: PROMPT_COUNT,
        repoConnected,
        topPriority,
        topPriorityLabel,
        topPriorityTo,
      },
    })
  })

  // ── MCP-scoped project list (API key + JWT) ────────────────────────────────
  // Returns only the project(s) accessible to the caller's credentials.
  // API-key callers see exactly their bound project; JWT admins see all their
  // projects. This lets `list_projects` tool work for both auth methods.
  parent.get('/v1/admin/mcp/projects', adminOrApiKey({ scope: 'mcp:read' }), async (c) => {
    const db = getServiceClient()
    const authMethod = c.get('authMethod') as string | undefined
    const projectId = c.get('projectId') as string | undefined

    if (authMethod === 'apiKey' && projectId) {
      // API-key caller: return just their bound project
      const { data: project, error } = await db
        .from('projects')
        .select('id, name, created_at, updated_at')
        .eq('id', projectId)
        .maybeSingle()

      if (error) {
        return dbError(c, error)
      }
      return c.json({
        ok: true,
        data: { projects: project ? [project] : [], total: project ? 1 : 0 },
      })
    }

    // JWT caller: return every accessible project (ignore pinned header).
    const userId = c.get('userId') as string
    const projectIds = await enumerateAccessibleProjectIds(c, db, userId)

    if (projectIds.length === 0) {
      return c.json({ ok: true, data: { projects: [], total: 0 } })
    }

    const { data: projects, error } = await db
      .from('projects')
      .select('id, name, created_at, updated_at')
      .in('id', projectIds)
      .order('name', { ascending: true })

    if (error) {
      return dbError(c, error)
    }

    return c.json({
      ok: true,
      data: { projects: projects ?? [], total: (projects ?? []).length },
    })
  })

  // ── MCP account overview (API key + JWT) ─────────────────────────────────────
  // Returns all projects accessible to the caller with enriched MCP stats.
  // API-key callers see exactly their bound project; JWT admins see all.
  // Used by the `get_account_overview` MCP tool.
  parent.get('/v1/admin/mcp/account-overview', adminOrApiKey({ scope: 'mcp:read' }), async (c) => {
    const db = getServiceClient()
    const authMethod = c.get('authMethod') as string | undefined
    const apiKeyProjectId = c.get('projectId') as string | undefined
    const userId = c.get('userId') as string | undefined

    // Resolve the set of project IDs in scope for this caller.
    let accessibleIds: string[]
    if (authMethod === 'apiKey') {
      if (apiKeyProjectId) {
        accessibleIds = [apiKeyProjectId]
      } else if (c.get('isOrgScopedKey')) {
        accessibleIds = userId ? await ownedProjectIds(db, userId) : []
      } else {
        accessibleIds = []
      }
    } else if (userId) {
      accessibleIds = await enumerateAccessibleProjectIds(c, db, userId)
    } else {
      return c.json({
        ok: true,
        data: { projects: [], total: 0, toolCount: TOOL_COUNT, resourceCount: RESOURCE_COUNT, promptCount: PROMPT_COUNT },
      })
    }

    if (accessibleIds.length === 0) {
      return c.json({
        ok: true,
        data: { projects: [], total: 0, toolCount: TOOL_COUNT, resourceCount: RESOURCE_COUNT, promptCount: PROMPT_COUNT },
      })
    }

    // Fetch project metadata.
    const { data: projectRows, error: projectsErr } = await db
      .from('projects')
      .select('id, name, created_at')
      .in('id', accessibleIds)
      .order('name', { ascending: true })
    if (projectsErr) return dbError(c, projectsErr)

    // Fetch recent report counts (last 30 days) — when they cannot be read, the count is null, not 0.
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()
    const { data: reportRows, error: reportErr } = await readRows('reports', (count) => db
      .from('reports')
      .select('project_id, metadata_source:custom_metadata->>source', { count })
      .in('project_id', accessibleIds)
      .gte('created_at', thirtyDaysAgo))
    // The labelled sample bug a new project starts with is not a report: it is
    // counted apart and named as hidden.
    const { recent: recentCountByProject, sample: sampleCountByProject } = recentReportCounts(reportRows ?? [])

    // Fetch MCP key stats per project.
    const { data: keyRows } = await db
      .from('project_api_keys')
      .select('project_id, scopes, last_seen_at')
      .in('project_id', accessibleIds)
      .eq('is_active', true)
    const mcpStatsByProject: Record<string, { connectedKeyCount: number; lastSeenAt: string | null }> = {}
    const seenNow = Date.now()
    for (const k of keyRows ?? []) {
      const pid = k.project_id as string
      const scopes = (k.scopes as string[] | null) ?? []
      if (!hasMcpRead(scopes)) continue
      if (!mcpStatsByProject[pid]) mcpStatsByProject[pid] = { connectedKeyCount: 0, lastSeenAt: null }
      const seenAt = (k as { last_seen_at?: string | null }).last_seen_at ?? null
      if (seenAt && editorLastCallIsConnected(seenAt, seenNow)) {
        mcpStatsByProject[pid].connectedKeyCount++
      }
      if (seenAt) {
        const cur = mcpStatsByProject[pid].lastSeenAt
        if (!cur || seenAt > cur) mcpStatsByProject[pid].lastSeenAt = seenAt
      }
    }

    // Connected repos per project, so the stdio MCP can pick the project for
    // the folder it runs in (ADR 0075 §8: one server for all projects).
    const repoUrlsByProject = await connectedRepoUrls(db, accessibleIds)

    const projects = (projectRows ?? []).map((p) => {
      const pid = p.id as string
      const stats = mcpStatsByProject[pid] ?? { connectedKeyCount: 0, lastSeenAt: null }
      return {
        id: pid,
        name: (p.name as string | null) ?? null,
        created_at: p.created_at as string,
        recentReportCount: reportErr ? null : recentCountByProject[pid] ?? 0,
        hidden: { sample: reportErr ? null : sampleCountByProject[pid] ?? 0 },
        mcpConnectedKeyCount: stats.connectedKeyCount,
        lastSeenAt: stats.lastSeenAt,
        repoUrls: repoUrlsByProject[pid] ?? [],
      }
    })

    return c.json({
      ok: true,
      data: {
        projects,
        total: projects.length,
        // The key's own project; null for an account key or a console session.
        defaultProjectId: authMethod === 'apiKey' ? apiKeyProjectId ?? null : null,
        toolCount: TOOL_COUNT,
        resourceCount: RESOURCE_COUNT,
        promptCount: PROMPT_COUNT,
      },
    })
  })

  // ── MCP pipeline logs (API key + JWT) ─────────────────────────────────────
  // Returns recent pipeline events for a project, aggregated from fix_events,
  // processing_queue, and qa_story_runs. Read-only; project-scoped; scrubbed.
  //
  // Query params: service, since, limit (max 200), level
  parent.get(
    '/v1/admin/mcp/logs/:projectId',
    adminOrApiKey({ scope: 'mcp:read' }),
    async (c) => {
      const db = getServiceClient()
      const authMethod = c.get('authMethod') as string | undefined
      const callerProjectId = c.get('projectId') as string | undefined
      const targetProjectId = c.req.param('projectId')
      if (!targetProjectId) {
        return c.json(
          { ok: false, error: { code: 'PROJECT_ID_REQUIRED', message: 'Project ID is required.' } },
          400,
        )
      }

      // Scope guard: API-key callers may only query their own bound project.
      if (authMethod === 'apiKey' && callerProjectId && callerProjectId !== targetProjectId) {
        return c.json(
          {
            ok: false,
            error: {
              code: 'INSUFFICIENT_SCOPE',
              message: 'API key is not bound to the requested project.',
            },
          },
          403,
        )
      }

      // Every caller — JWT and org-scoped keys (no bound project) alike —
      // must be able to reach the project. Org-scoped keys previously skipped
      // both checks and could read any project's logs by id.
      const userId = c.get('userId') as string
      const reachable = await callerReachableProjectIds(c, db, userId)
      if (!reachable.includes(targetProjectId)) {
        return c.json(
          { ok: false, error: { code: 'NOT_FOUND', message: 'Project not found.' } },
          404,
        )
      }

      const rawLimit = parseInt(c.req.query('limit') ?? '50', 10)
      const limit = Math.min(isNaN(rawLimit) ? 50 : rawLimit, 200)
      const since = c.req.query('since') // ISO timestamp
      const service = c.req.query('service') ?? 'all'
      const level = c.req.query('level') ?? 'all'

      const entries: Array<{
        id: string
        service: string
        level: string
        message: string
        ts: string
        detail?: Record<string, unknown> | null
      }> = []

      // ── fix_events (service=fix-worker) ───────────────────────────────────
      if (service === 'all' || service === 'fix-worker') {
        let q = db
          .from('fix_events')
          // fix_events carries its own NOT NULL, indexed project_id: filter on
          // it directly instead of joining fix_attempts for the scope.
          .select('id, kind, status, label, detail, at, fix_attempt_id')
          .eq('project_id', targetProjectId)
          .order('at', { ascending: false })
          .limit(Math.min(limit, 50))

        if (since) q = q.gt('at', since)

        const { data: scopedFixEvts, error: fixEventsErr } = await q
        if (fixEventsErr) return dbError(c, fixEventsErr)
        const fixEvts = (scopedFixEvts ?? []) as Array<{
          id: string
          kind: string | null
          status: string | null
          label: string | null
          detail: Record<string, unknown> | null
          at: string | null
          fix_attempt_id: string | null
        }>
        for (const ev of fixEvts ?? []) {
          const isError = (ev.status ?? '') === 'error' || (ev.kind ?? '').includes('error')
          const entryLevel = isError ? 'error' : 'info'
          if (level === 'all' || level === entryLevel || (level === 'warn' && isError)) {
            entries.push({
              id: `fix:${ev.id}`,
              service: 'fix-worker',
              level: entryLevel,
              message: [ev.kind, ev.label].filter(Boolean).join(' — '),
              ts: ev.at as string,
              detail: (ev.detail as Record<string, unknown> | null) ?? null,
            })
          }
        }
      }

      // ── processing_queue (service=pipeline) ───────────────────────────────
      if (service === 'all' || service === 'pipeline') {
        let pq = db
          .from('processing_queue')
          .select('id, status, error_message:last_error, updated_at, created_at')
          .eq('project_id', targetProjectId)
          .order('updated_at', { ascending: false })
          .limit(Math.min(limit, 50))

        if (since) pq = pq.gt('updated_at', since)

        const wantErrors = level === 'error' || level === 'warn' || level === 'all'
        if (level === 'error' || level === 'warn') {
          pq = pq.eq('status', 'failed')
        }

        const { data: queueRows } = await pq
        for (const row of queueRows ?? []) {
          const entryLevel =
            (row.status as string) === 'failed'
              ? 'error'
              : (row.status as string) === 'processing'
                ? 'info'
                : 'info'
          if (!wantErrors && entryLevel !== 'info') continue
          entries.push({
            id: `queue:${row.id}`,
            service: 'pipeline',
            level: entryLevel,
            message:
              (row.error_message as string | null) ??
              `Queue item status: ${row.status as string}`,
            ts: (row.updated_at ?? row.created_at) as string,
          })
        }
      }

      // ── qa_story_runs (service=qa-story-runner) ────────────────────────────
      if (service === 'all' || service === 'qa-story-runner') {
        let qsr = db
          .from('qa_story_runs')
          .select('id, status, error_message, latency_ms, started_at, finished_at, story_id')
          .eq('project_id', targetProjectId)
          .order('started_at', { ascending: false })
          .limit(Math.min(limit, 50))

        if (since) qsr = qsr.gt('started_at', since)
        if (level === 'error' || level === 'warn') {
          qsr = qsr.eq('status', 'failed')
        }

        const { data: scopedStoryRuns, error: storyRunsErr } = await qsr
        if (storyRunsErr) return dbError(c, storyRunsErr)
        const storyRuns = (scopedStoryRuns ?? []) as Array<{
          id: string
          status: string | null
          error_message: string | null
          latency_ms: number | null
          started_at: string | null
          finished_at: string | null
          story_id: string | null
        }>
        for (const run of storyRuns ?? []) {
          const isFailed = (run.status as string) === 'failed'
          const entryLevel = isFailed ? 'error' : 'info'
          if ((level === 'error' || level === 'warn') && !isFailed) continue
          entries.push({
            id: `qa:${run.id}`,
            service: 'qa-story-runner',
            level: entryLevel,
            message: isFailed
              ? `QA run failed: ${(run.error_message as string | null) ?? 'unknown error'}`
              : `QA run ${run.status as string} (${run.latency_ms as number | null}ms)`,
            ts: (run.started_at ?? run.finished_at) as string,
          })
        }
      }

      // ── mcp_tool_invocations (service=mcp) ─────────────────────────────────
      if (service === 'all' || service === 'mcp') {
        let mcpQ = db
          .from('mcp_tool_invocations')
          .select('id, tool_name, scope, transport, status, duration_ms, request_id, error_code, created_at')
          .eq('project_id', targetProjectId)
          .order('created_at', { ascending: false })
          .limit(Math.min(limit, 100))

        if (since) mcpQ = mcpQ.gt('created_at', since)
        if (level === 'error' || level === 'warn') {
          mcpQ = mcpQ.eq('status', 'error')
        }

        const { data: mcpRows, error: mcpErr } = await mcpQ
        if (mcpErr) return dbError(c, mcpErr)
        for (const row of mcpRows ?? []) {
          const isError = (row.status as string) === 'error'
          const entryLevel = isError ? 'error' : 'info'
          if ((level === 'error' || level === 'warn') && !isError) continue
          entries.push({
            id: `mcp:${row.id}`,
            service: 'mcp',
            level: entryLevel,
            message: isError
              ? `MCP tool ${row.tool_name as string} failed (${row.error_code as string | null ?? 'error'})`
              : `MCP tool ${row.tool_name as string} (${row.duration_ms as number}ms)`,
            ts: row.created_at as string,
            detail: {
              tool_name: row.tool_name,
              scope: row.scope,
              transport: row.transport,
              request_id: row.request_id,
            },
          })
        }
      }

      // Sort merged entries by ts descending and cap at limit
      entries.sort((a, b) => (b.ts > a.ts ? 1 : b.ts < a.ts ? -1 : 0))
      const paged = entries.slice(0, limit)

      return c.json({
        ok: true,
        data: {
          project_id: targetProjectId,
          service,
          level,
          since: since ?? null,
          entries: paged,
          count: paged.length,
        },
      })
    },
  )

  // ── Mint org-scoped (account-level) MCP key (JWT only) ───────────────────────
  // Creates an is_org_scoped=true key with no bound project — the key resolves
  // all projects owned by the authenticated user. Equivalent to a Supabase PAT.
  // Returns the raw key for one-time display (not stored; lost if user navigates away).
  parent.post('/v1/admin/mcp/mint-org-key', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const db = getServiceClient()

    const body = await c.req.json().catch(() => ({})) as { scopes?: string[]; label?: string }
    const allowedScopes = ['mcp:read', 'mcp:write'] as const
    const rawScopes: string[] = body.scopes ?? ['mcp:read']
    const invalidScopes = rawScopes.filter((s) => !(allowedScopes as readonly string[]).includes(s))
    if (invalidScopes.length > 0) {
      return c.json(
        { ok: false, error: { code: 'INVALID_SCOPES', message: `Invalid scope(s): ${invalidScopes.join(', ')}. Allowed: ${allowedScopes.join(', ')}` } },
        400,
      )
    }
    // mcp:write keys also carry fixes:dispatch, spelled out (ADR 0088).
    const scopes = withDispatchScope(rawScopes as typeof allowedScopes[number][])

    // Sanity guard: no orphan account keys. "Has a project" means any project
    // the user can reach (direct owner, org member, project member) — the
    // same set an account key resolves at call time. It used to check only
    // `projects.owner_id`, so an org owner or admin who never created a
    // project themselves was told to "create a project" (QA #126).
    // Every app the key will read, viewer apps included (asRead: this POST must not drop them).
    const reachable = await asRead(() => ownedProjectIds(db, userId))
    if (reachable.length === 0) {
      return c.json(
        { ok: false, error: { code: 'NO_PROJECTS', message: 'Create a project before minting an account key.' } },
        400,
      )
    }
    // Review r5: a viewer on every app gets a read key only.
    if (scopes.some((s) => s !== 'mcp:read') && (await viewerOnly(db, userId, reachable))) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'You can only view your apps, so your account key can read but not change them. Mint it with mcp:read.' } }, 403)
    }

    const rawKey = `mushi_${crypto.randomUUID().replace(/-/g, '')}`
    const prefix = rawKey.slice(0, 12)
    const keyHash = Array.from(
      new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(rawKey))),
    )
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')

    const label = (body.label ?? 'account-mcp-key').slice(0, 64)

    const { error: insertErr } = await db.from('project_api_keys').insert({
      key_hash: keyHash,
      key_prefix: prefix,
      label,
      scopes,
      is_active: true,
      is_org_scoped: true,
      owner_user_id: userId,
      // project_id intentionally omitted (NULL) for org-scoped keys
    })

    if (insertErr) return dbError(c, insertErr)

    return c.json({ ok: true, data: { key: rawKey, prefix, scopes, label, is_org_scoped: true } }, 201)
  })

  // ── Account keys: list + revoke (JWT only) ───────────────────────────────────
  // Account keys have no project, so no project's Keys page lists them. These
  // routes show the signed-in user their own account keys — the ones minted
  // above and by MCP OAuth ("All my projects" / "Selected projects") — and
  // revoke one. Only the key's owner sees or revokes it (ADR 0026).
  parent.get('/v1/admin/mcp/account-keys', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const db = getServiceClient()
    const { data: keys, error } = await db
      .from('project_api_keys')
      .select('id, key_prefix, label, scopes, allowed_project_ids, created_at, last_seen_at, expires_at')
      .eq('owner_user_id', userId)
      .eq('is_org_scoped', true)
      .eq('is_active', true)
      .order('created_at', { ascending: false })
    if (error) return dbError(c, error)

    const rows = (keys ?? []) as Array<{
      id: string
      key_prefix: string | null
      label: string | null
      scopes: string[] | null
      allowed_project_ids: string[] | null
      created_at: string
      last_seen_at: string | null
      expires_at?: string | null
    }>
    // Names for limited keys, only for projects the user can still reach — in
    // every team, not just the one the console has selected.
    const reachable = new Set(await accessibleProjectIds(db, userId))
    const named = [...new Set(rows.flatMap((k) => k.allowed_project_ids ?? []))].filter((id) => reachable.has(id))
    const names = new Map<string, string>()
    if (named.length > 0) {
      const { data: projects, error: projectsErr } = await db.from('projects').select('id, name').in('id', named)
      if (projectsErr) return dbError(c, projectsErr)
      for (const p of (projects ?? []) as Array<{ id: string; name: string }>) names.set(p.id, p.name)
    }

    // Editor connections made before refresh tokens (ADR 0097) carry a
    // one-time expiry about 30 days out; current ones expire hourly and renew
    // themselves. The earliest one-time expiry is the date to sign in again
    // by, for one-project and account connections alike.
    const soonIso = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString()
    let reauthBy: string | null = null
    const { data: grants } = await db
      .from('mcp_oauth_requests')
      .select('api_key_id')
      .eq('user_id', userId)
      .eq('status', 'approved')
      .order('created_at', { ascending: false })
      .limit(200)
    const grantKeyIds = [...new Set(((grants ?? []) as Array<{ api_key_id: string | null }>).map((g) => g.api_key_id).filter((id): id is string => Boolean(id)))]
    if (grantKeyIds.length > 0) {
      const { data: legacy } = await db
        .from('project_api_keys')
        .select('expires_at')
        .in('id', grantKeyIds)
        .eq('is_active', true)
        .gt('expires_at', soonIso)
        .order('expires_at', { ascending: true })
        .limit(1)
      reauthBy = ((legacy ?? []) as Array<{ expires_at: string | null }>)[0]?.expires_at ?? null
    }

    // Which of these connections can still renew: an unused refresh token that has not run out. The
    // key's own date cannot say it, since an idle connection's hour is long over and it still renews.
    const renewable = new Set<string>()
    let renewsKnown = true
    const dated = rows.filter((k) => k.expires_at).map((k) => k.id)
    if (dated.length > 0) {
      const { data: tokens, error: tokensErr } = await db
        .from('mcp_oauth_refresh_tokens')
        .select('api_key_id')
        .in('api_key_id', dated)
        .is('used_at', null)
        .gt('expires_at', new Date().toISOString())
      renewsKnown = !tokensErr
      for (const t of (tokens ?? []) as Array<{ api_key_id: string }>) renewable.add(t.api_key_id)
    }

    return c.json({
      ok: true,
      data: {
        reauth_by: reauthBy,
        keys: rows.map((k) => ({
          id: k.id,
          prefix: k.key_prefix,
          label: k.label,
          scopes: k.scopes ?? [],
          created_at: k.created_at,
          last_seen_at: k.last_seen_at,
          expires_at: k.expires_at ?? null,
          // Null = could not be read; a key without an end date has nothing to renew.
          renews: k.expires_at ? (renewsKnown ? renewable.has(k.id) : null) : false,
          all_projects: k.allowed_project_ids === null,
          projects: (k.allowed_project_ids ?? [])
            .filter((id) => names.has(id))
            .map((id) => ({ id, name: names.get(id)! })),
        })),
      },
    })
  })

  parent.delete('/v1/admin/mcp/account-keys/:keyId', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const keyId = c.req.param('keyId') ?? ''
    if (!UUID_RE.test(keyId)) {
      return c.json({ ok: false, error: { code: 'KEY_NOT_FOUND', message: 'That key does not exist.' } }, 404)
    }
    const db = getServiceClient()
    // Audit first (ADR 0090): one row per project the key could reach (its
    // limit, or every project its owner can reach), before it is revoked.
    const { data: keyRow, error: keyErr } = await db
      .from('project_api_keys')
      .select('id, key_prefix, label, allowed_project_ids')
      .eq('id', keyId)
      .eq('owner_user_id', userId)
      .eq('is_org_scoped', true)
      .eq('is_active', true)
      .maybeSingle()
    if (keyErr) return dbError(c, keyErr)
    if (keyRow) {
      const limit = (keyRow.allowed_project_ids as string[] | null) ?? null
      const reach = limit && limit.length > 0 ? limit : await accessibleProjectIds(db, userId, { strict: true })
      const refused = await requireAudit(c, db, reach.map((projectId) => ({
        projectId,
        actorId: userId,
        action: 'api_key.revoked' as const,
        resourceType: 'project_api_key',
        resourceId: keyId,
        metadata: { source: 'account_key', key_prefix: keyRow.key_prefix ?? null, label: keyRow.label ?? null },
      })))
      if (refused) return refused
    }
    const { data: revoked, error } = await db
      .from('project_api_keys')
      .update({ is_active: false, revoked_at: new Date().toISOString() })
      .eq('id', keyId)
      .eq('owner_user_id', userId)
      .eq('is_org_scoped', true)
      .eq('is_active', true)
      .select('id')
    if (error) return dbError(c, error)
    if (!revoked || revoked.length === 0) {
      return c.json(
        { ok: false, error: { code: 'KEY_NOT_FOUND', message: 'That key is already revoked or is not yours. Refresh the list.' } },
        404,
      )
    }
    return c.json({ ok: true, data: { revoked: 1 } })
  })

  /** Live probe of hosted MCP — mints a short-lived read key server-side (no browser secret handling). */
  parent.get('/v1/admin/mcp/test-connection', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const db = getServiceClient()

    const resolved = await resolveOwnedProject(c, db, userId, {
      noProjectResponse: () =>
        c.json({ ok: false, error: { code: 'NO_PROJECT', message: 'Select a project first.' } }, 400),
    })
    if ('response' in resolved) return resolved.response
    const projectId = resolved.project.id as string
    // It writes (a probe key, then its removal): only for who may change the app (review r5).
    const reads = denyViewerWrite(c, (await viewerOnly(db, userId, [projectId])) ? 'viewer' : null, 'test the MCP connection')
    if (reads) return reads

    const rawKey = `mushi_${crypto.randomUUID().replace(/-/g, '')}`
    const prefix = rawKey.slice(0, 12)
    const keyHash = Array.from(
      new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(rawKey))),
    )
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')

    const { error: insertErr } = await db.from('project_api_keys').insert({
      project_id: projectId,
      key_hash: keyHash,
      key_prefix: prefix,
      label: 'mcp-test-probe',
      scopes: ['mcp:read'],
      is_active: true,
      created_by: userId,
    })
    if (insertErr) return dbError(c, insertErr)

    const supabaseUrl = Deno.env.get('SUPABASE_URL')
    if (!supabaseUrl) {
      return c.json({ ok: false, error: { code: 'MISCONFIGURED', message: 'SUPABASE_URL not set' } }, 500)
    }

    try {
      const res = await fetch(`${supabaseUrl}/functions/v1/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${rawKey}`,
          'X-Mushi-Api-Key': rawKey,
          'X-Mushi-Project-Id': projectId,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/list',
          params: {},
        }),
      })
      const body = (await res.json()) as {
        result?: { tools?: unknown[] }
        error?: { message?: string }
      }
      const count = body.result?.tools?.length ?? 0
      if (!res.ok || body.error) {
        return c.json({
          ok: false,
          error: {
            code: 'MCP_PROBE_FAILED',
            message: body.error?.message ?? `HTTP ${res.status} from hosted MCP`,
          },
        }, 502)
      }
      return c.json({
        ok: true,
        data: {
          tool_count: count,
          // The probe names no tool set and holds a read-only key, so the
          // server lists the core tools a read key may call, not all of them.
          expected: MCP_TOOL_COUNTS.onByDefaultReadOnly,
          healthy: count >= MCP_TOOL_COUNTS.onByDefaultReadOnly,
        },
      })
    } finally {
      // Delete, not deactivate: each test used to leave a revoked
      // "mcp-test-probe" row in the project's key list (QA #266). Every FK
      // to project_api_keys is ON DELETE SET NULL, so tool-invocation rows
      // the probe wrote keep their history.
      await db
        .from('project_api_keys')
        .delete()
        .eq('key_hash', keyHash)
        .eq('label', 'mcp-test-probe')
    }
  })
}
