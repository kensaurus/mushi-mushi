/**
 * FILE: packages/server/supabase/functions/api/routes/inventory.ts
 *
 * Mushi Mushi v2 — Bidirectional Inventory routes (whitepaper §4.1, §6).
 *
 * Routes:
 *   GET    /v1/admin/inventory/stats                        — shell KPIs + posture
 *   POST   /v1/admin/inventory/:projectId                   — ingest yaml
 *   GET    /v1/admin/inventory/:projectId                   — current snapshot
 *   GET    /v1/admin/inventory/:projectId/diff              — between two SHAs
 *   POST   /v1/admin/inventory/:projectId/reconcile         — trigger crawler
 *   GET    /v1/admin/inventory/:projectId/user-stories      — denorm tree
 *   GET    /v1/admin/inventory/:projectId/findings          — gate findings (every plan, ADR 0018)
 *   POST   /v1/admin/inventory/:projectId/gates/run         — run gates
 *   GET    /v1/admin/inventory/:projectId/synthetic/:id     — synth history
 *   POST   /v1/admin/inventory/:projectId/test-gen/...      — test generator
 *
 * All routes are project-scoped via `assertProjectScope` — the helper
 * that consolidates the cross-project-API-key guard introduced in the
 * 2026-05-04 audit. Read endpoints accept `mcp:read`; mutation
 * endpoints (POST / PATCH / DELETE that change state) require
 * `mcp:write`. Expensive endpoints (/propose, /reconcile, /gates/run)
 * additionally carry per-project token-bucket rate limits to bound
 * worst-case spend on Sonnet 4.6 + cron-triggered work.
 */

import type { Hono, Context } from 'npm:hono@4'
import type { Variables } from '../types.ts'

import { adminOrApiKey, jwtAuth } from '../../_shared/auth.ts'
import { requireFeature } from '../../_shared/entitlements.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { log } from '../../_shared/logger.ts'
import { errorForLog } from '../../_shared/log-error.ts'
import { reportError } from '../../_shared/sentry.ts'
import {
  diffInventories,
  ingestInventory,
  MAX_INVENTORY_YAML_CHARS,
  parseInventoryYaml,
  validateInventoryObject,
  type Inventory,
} from '../../_shared/inventory.ts'
import { logAudit } from '../../_shared/audit.ts'
import { dbError } from '../shared.ts'
import { CI_UPKEEP_GATE, GATE_IDS, UPKEEP_GATE } from '../../_shared/gate-ids.ts'
import { cappedSeverity, evidenceTier, storedTier } from '../../_shared/finding-evidence.ts'
import { gateEvidenceFromBody } from '../../_shared/gate-evidence.ts'
import { loadLatestGateRuns } from '../../_shared/latest-gate-runs.ts'
import {
  assertProjectScope,
  assertSafeOutboundUrl,
  proposeRateLimiter,
  reconcileRateLimiter,
  gatesRunRateLimiter,
  type RateLimiter,
  type RateLimitVerdict,
} from '../../_shared/inventory-guards.ts'
import { ownedProjectIds, callerProjectIds, resolveOwnedProject, userCanAccessProject } from '../shared.ts'
import { denyViewerWrite } from '../viewer-gate.ts'
import { limitBody } from '../../_shared/body-limit.ts'
import { acceptanceApprovalGate, stampsAcceptanceApproval, type AcceptanceApprovalRow } from '../../_shared/acceptance-approval.ts'
import { secondsToUtcMidnight } from '../../_shared/retry-after.ts'

interface IngestBody {
  yaml?: string
  inventory?: unknown
  commit_sha?: string
  source?: 'explicit' | 'crawler' | 'hybrid' | 'cli'
}

const inventoryV2 = requireFeature('inventory_v2')

/**
 * Apply a per-project rate limit and shape the standard 429 envelope when
 * the bucket is dry. Centralised so all three rate-limited endpoints emit
 * the same error code + Retry-After semantics.
 */
function applyRateLimit(
  limiter: RateLimiter,
  projectId: string,
  routeKey: string,
): RateLimitVerdict {
  return limiter.consume(`${projectId}:${routeKey}`)
}

function rateLimitResponse(
  c: Context<{ Variables: Variables }>,
  verdict: RateLimitVerdict,
  routeKey: string,
): Response {
  c.header('Retry-After', String(verdict.retryAfterSeconds))
  return c.json(
    {
      ok: false,
      error: {
        code: 'RATE_LIMITED',
        message: `Too many ${routeKey} requests for this project. Try again in ${verdict.retryAfterSeconds}s.`,
        retry_after_seconds: verdict.retryAfterSeconds,
      },
    },
    429,
  )
}

/**
 * `assertProjectScope` for writes: any team role may read inventory, but
 * viewers are read-only. A project-bound API key passed the scope check and
 * acts as its project's owner.
 */
async function assertProjectWriteScope(
  c: Context<{ Variables: Variables }>,
  projectId: string,
  db: ReturnType<typeof getServiceClient>,
  action: string,
): ReturnType<typeof assertProjectScope> {
  const scope = await assertProjectScope(c, projectId, db)
  if (!scope.ok) return scope
  // Every caller, keys included (review r5): a project-bound key's owner who is now a viewer, or
  // an account key, writes nothing as a viewer. In a changing request a viewer role is no access.
  const access = await userCanAccessProject(db, scope.userId, projectId)
  const denied = !access.allowed || access.role === 'viewer' ? denyViewerWrite(c, 'viewer', action) : null
  return denied ? { ok: false, response: denied } : scope
}

/**
 * Open (not allowlisted) findings of the newest finished run of each gate,
 * the same runs the findings route and the Full-stack audit read. Counting
 * every finding ever recorded showed glot.it 747 findings across 18 runs
 * when its latest runs held about 105 (2026-10-07). All severities count, as
 * before. A failed read is an error, never 0.
 */
async function countLatestOpenFindings(
  db: ReturnType<typeof getServiceClient>,
  projectId: string,
): Promise<{ count: number } | { error: string }> {
  let runIds: string[]
  try {
    runIds = (await loadLatestGateRuns(db, projectId, GATE_IDS)).map((r) => r.id)
  } catch (err) {
    return { error: (err as Error).message }
  }
  if (runIds.length === 0) return { count: 0 }
  const { count, error } = await db
    .from('gate_findings')
    .select('id', { count: 'exact', head: true })
    .in('gate_run_id', runIds)
    .eq('allowlisted', false)
  if (error) return { error: `gate_findings: ${error.message}` }
  if (typeof count !== 'number') return { error: 'gate_findings: no count returned' }
  return { count }
}

export function registerInventoryRoutes(app: Hono<{ Variables: Variables }>): void {
  // ============================================================
  // GET /v1/admin/inventory/stats — shell banner + INVENTORY SNAPSHOT
  // Registered before /:projectId so "stats" is never parsed as a UUID.
  // ============================================================
  app.get('/v1/admin/inventory/stats', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const db = getServiceClient()

    const empty = {
      hasAnyProject: false,
      projectId: null as string | null,
      projectName: null as string | null,
      projectCount: 0,
      hasGithub: false,
      hasInventory: false,
      discoveryEvents: 0,
      draftProposals: 0,
      total: 0,
      verified: 0,
      wired: 0,
      mocked: 0,
      stub: 0,
      regressed: 0,
      unknown: 0,
      userStories: 0,
      openFindings: 0,
      lastIngestAt: null as string | null,
      lastGateRunAt: null as string | null,
      commitSha: null as string | null,
      topPriority: 'no_inventory' as
        | 'no_inventory'
        | 'discovery_ready'
        | 'regressed'
        | 'open_findings'
        | 'stub_heavy'
        | 'clear',
      topPriorityLabel: null as string | null,
      topPriorityTo: null as string | null,
    }

    const projectIds = await callerProjectIds(c, db, userId)
    if (projectIds.length === 0) {
      return c.json({ ok: true, data: empty })
    }

    const resolvedProject = await resolveOwnedProject(c, db, userId, {
      noProjectResponse: () =>
        c.json({
          ok: true,
          data: { ...empty, hasAnyProject: true, projectCount: projectIds.length },
        }),
    })
    if ('response' in resolvedProject) return resolvedProject.response
    const activeProject = resolvedProject.project

    const [
      snapshotRes,
      summaryRpc,
      discoveryRes,
      proposalsRes,
      gateRunRes,
      projectRes,
    ] = await Promise.all([
      db
        .from('inventories')
        .select('id, commit_sha, ingested_at')
        .eq('project_id', activeProject.id)
        .eq('is_current', true)
        .maybeSingle(),
      db.rpc('inventory_status_summary', { p_project_id: activeProject.id }),
      db
        .from('discovery_events')
        .select('id', { count: 'exact', head: true })
        .eq('project_id', activeProject.id),
      db
        .from('inventory_proposals')
        .select('id', { count: 'exact', head: true })
        .eq('project_id', activeProject.id)
        .eq('status', 'draft'),
      db
        .from('gate_runs')
        .select('started_at')
        .eq('project_id', activeProject.id)
        .neq('gate', UPKEEP_GATE)
        .neq('gate', CI_UPKEEP_GATE)
        .order('started_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
      db
        .from('projects')
        .select('github_app_installation_id')
        .eq('id', activeProject.id)
        .maybeSingle(),
    ])
    // After the banner reads release their connections. Counting open findings
    // looks up every gate, and holding those lookups together with the queries
    // above exhausted the pool (gate_runs (store_review): timed out acquiring
    // a connection).
    const openFindingsRead = await countLatestOpenFindings(db, activeProject.id)

    const summaryRaw = summaryRpc.data
    const summary =
      summaryRaw && typeof summaryRaw === 'object'
        ? ('inventory_status_summary' in (summaryRaw as object)
            ? (summaryRaw as { inventory_status_summary: Record<string, number> }).inventory_status_summary
            : (summaryRaw as Record<string, number>))
        : {}

    const total = Number(summary.total ?? 0)
    const verified = Number(summary.verified ?? 0)
    const wired = Number(summary.wired ?? 0)
    const mocked = Number(summary.mocked ?? 0)
    const stub = Number(summary.stub ?? 0)
    const regressed = Number(summary.regressed ?? 0)
    const unknown = Number(summary.unknown ?? 0)
    const userStories = Number(summary.user_stories ?? 0)
    const snapshot = snapshotRes.data
    const hasInventory = Boolean(snapshot)
    const discoveryEvents = discoveryRes.count ?? 0
    const draftProposals = proposalsRes.count ?? 0
    // A failed count must not read as "no open findings" (topPriority 'clear').
    if ('error' in openFindingsRead) return dbError(c, { message: openFindingsRead.error })
    const openFindings = openFindingsRead.count
    const hasGithub = Boolean(projectRes.data?.github_app_installation_id)

    let topPriority: typeof empty.topPriority = 'no_inventory'
    let topPriorityLabel: string | null = null
    let topPriorityTo: string | null = null

    if (!hasInventory) {
      if (draftProposals > 0) {
        topPriority = 'discovery_ready'
        topPriorityLabel = `${draftProposals} draft proposal${draftProposals === 1 ? '' : 's'} ready to accept`
        topPriorityTo = '/inventory?tab=discovery'
      } else if (discoveryEvents >= 10) {
        topPriority = 'discovery_ready'
        topPriorityLabel = `${discoveryEvents} discovery events — generate a proposal on Discovery tab`
        topPriorityTo = '/inventory?tab=discovery'
      } else {
        topPriority = 'no_inventory'
        topPriorityLabel = 'No inventory ingested — install SDK with discoverInventory or paste YAML'
        topPriorityTo = '/inventory?tab=discovery'
      }
    } else if (regressed > 0) {
      topPriority = 'regressed'
      topPriorityLabel = `${regressed} regressed action${regressed === 1 ? '' : 's'} — fix or rollback before release`
      topPriorityTo = '/inventory?tab=stories'
    } else if (openFindings > 0) {
      topPriority = 'open_findings'
      topPriorityLabel = `${openFindings} open gate finding${openFindings === 1 ? '' : 's'} from latest runs`
      topPriorityTo = '/inventory?tab=gates'
    } else if (stub > 0 && stub >= total * 0.25) {
      topPriority = 'stub_heavy'
      topPriorityLabel = `${stub} stub actions — wire backend or tests before shipping`
      topPriorityTo = '/inventory?tab=tree'
    } else {
      topPriority = 'clear'
      topPriorityLabel = `${verified}/${total} actions verified — inventory current`
      topPriorityTo = '/inventory?tab=stories'
    }

    return c.json({
      ok: true,
      data: {
        hasAnyProject: true,
        projectId: activeProject.id,
        projectName: activeProject.name,
        projectCount: projectIds.length,
        hasGithub,
        hasInventory,
        discoveryEvents,
        draftProposals,
        total,
        verified,
        wired,
        mocked,
        stub,
        regressed,
        unknown,
        userStories,
        openFindings,
        lastIngestAt: snapshot?.ingested_at ?? null,
        lastGateRunAt: gateRunRes.data?.started_at ?? null,
        commitSha: snapshot?.commit_sha ?? null,
        topPriority,
        topPriorityLabel,
        topPriorityTo,
      },
    })
  })

  // ============================================================
  // POST /v1/admin/inventory/:projectId — ingest yaml (mutation)
  // ============================================================
  app.post(
    '/v1/admin/inventory/:projectId',
    adminOrApiKey({ scope: 'mcp:write' }),
    inventoryV2,
    async (c) => {
      const projectId = c.req.param('projectId')!
      const db = getServiceClient()
      const scope = await assertProjectWriteScope(c, projectId, db, 'upload inventory')
      if (!scope.ok) return scope.response
      const userId = scope.userId

      let body: IngestBody
      try {
        body = (await c.req.json()) as IngestBody
      } catch {
        return c.json(
          { ok: false, error: { code: 'INVALID_JSON', message: 'Body must be JSON' } },
          400,
        )
      }

      let inventory: Inventory
      let rawYaml: string

      if (typeof body.yaml === 'string' && body.yaml.length > 0) {
        if (body.yaml.length > MAX_INVENTORY_YAML_CHARS) {
          return c.json(
            { ok: false, error: { code: 'TOO_LARGE', message: `inventory.yaml is over ${MAX_INVENTORY_YAML_CHARS.toLocaleString('en-US')} characters.` } },
            413,
          )
        }
        const parsed = parseInventoryYaml(body.yaml)
        if (!parsed.ok || !parsed.inventory) {
          return c.json(
            {
              ok: false,
              error: {
                code: 'VALIDATION_FAILED',
                message: 'inventory.yaml failed validation',
                issues: parsed.issues,
              },
            },
            422,
          )
        }
        inventory = parsed.inventory
        rawYaml = body.yaml
      } else if (body.inventory && typeof body.inventory === 'object') {
        const parsed = validateInventoryObject(body.inventory)
        if (!parsed.ok || !parsed.inventory) {
          return c.json(
            {
              ok: false,
              error: {
                code: 'VALIDATION_FAILED',
                message: 'inventory failed validation',
                issues: parsed.issues,
              },
            },
            422,
          )
        }
        inventory = parsed.inventory
        rawYaml = JSON.stringify(body.inventory, null, 2)
      } else {
        return c.json(
          { ok: false, error: { code: 'MISSING_BODY', message: 'Provide `yaml` or `inventory`' } },
          400,
        )
      }

      try {
        const result = await ingestInventory(db, projectId, inventory, rawYaml, {
          commitSha: body.commit_sha,
          source: body.source ?? 'explicit',
          ingestedBy: userId,
        })

        await logAudit(db, projectId, userId, 'inventory.ingest', 'inventory', result.inventoryId, {
          nodeCount: result.nodeCount,
          edgeCount: result.edgeCount,
          commit_sha: body.commit_sha ?? null,
        })

        log.info('inventory.ingested', { projectId, ...result })
        return c.json({ ok: true, data: result })
      } catch (err) {
        reportError(err instanceof Error ? err : new Error(String(err)), {
          tags: { route: 'inventory.ingest', project: projectId },
        })
        return c.json(
          {
            ok: false,
            error: {
              code: 'INGEST_FAILED',
              message: 'The inventory was not saved. Try again in a moment.',
            },
          },
          500,
        )
      }
    },
  )

  // ============================================================
  // GET /v1/admin/inventory/:projectId — current snapshot
  // ============================================================
  app.get('/v1/admin/inventory/:projectId', adminOrApiKey(), inventoryV2, async (c) => {
    const projectId = c.req.param('projectId')!
    const db = getServiceClient()
    const scope = await assertProjectScope(c, projectId, db)
    if (!scope.ok) return scope.response

    const { data: snapshot, error } = await db
      .from('inventories')
      .select(
        'id, project_id, commit_sha, schema_version, parsed, validation_errors, source, ingested_at, stats, raw_yaml',
      )
      .eq('project_id', projectId)
      .eq('is_current', true)
      .maybeSingle()

    if (error) return dbError(c, error)

    const summaryRpc = await db.rpc('inventory_status_summary', { p_project_id: projectId })

    return c.json({
      ok: true,
      data: {
        snapshot: snapshot ?? null,
        summary: summaryRpc.data ?? null,
        updatedAt: snapshot?.ingested_at ?? null,
      },
    })
  })

  // ============================================================
  // GET /v1/admin/inventory/:projectId/agents.md
  //
  // Auto-generates a Markdown document listing all Action nodes in
  // the current inventory with their spec contracts and gate status.
  // Designed for AI agent consumption: orchestrators (LangGraph,
  // Claude, CrewAI) can fetch this and immediately know what work
  // items are available and which have open bugs to fix.
  //
  // Returned as `text/markdown` so Claude and other LLMs render it
  // natively. Add `?format=json` to get the same data as JSON.
  // ============================================================
  app.get('/v1/admin/inventory/:projectId/agents.md', adminOrApiKey(), inventoryV2, async (c) => {
    const projectId = c.req.param('projectId')!
    const db = getServiceClient()
    const scope = await assertProjectScope(c, projectId, db)
    if (!scope.ok) return scope.response

    const format = c.req.query('format') ?? 'markdown'

    // Fetch current inventory snapshot
    const { data: snapshot } = await db
      .from('inventories')
      .select('parsed, commit_sha, ingested_at')
      .eq('project_id', projectId)
      .eq('is_current', true)
      .maybeSingle()

    // Fetch open reports linked to this project
    const { data: openReports } = await db
      .from('reports')
      .select('id, summary, severity, status, component, created_at')
      .eq('project_id', projectId)
      .in('status', ['new', 'classified', 'fix_pending'])
      .order('created_at', { ascending: false })
      .limit(50)

    // Fetch recent fix attempts
    const { data: fixAttempts } = await db
      .from('fix_attempts')
      .select('id, report_id, status, pr_url, created_at')
      .eq('project_id', projectId)
      .order('created_at', { ascending: false })
      .limit(20)

    const parsed = snapshot?.parsed as Record<string, unknown> | null
    const actions = (parsed?.actions as Array<Record<string, unknown>> | null) ?? []
    const userStories = (parsed?.userStories as Array<Record<string, unknown>> | null) ?? []

    if (format === 'json') {
      return c.json({
        ok: true,
        data: {
          actions,
          userStories,
          openReports: openReports ?? [],
          fixAttempts: fixAttempts ?? [],
          commitSha: snapshot?.commit_sha ?? null,
          updatedAt: snapshot?.ingested_at ?? null,
        },
      })
    }

    // Build Markdown document
    const commitSha = snapshot?.commit_sha ?? 'unknown'
    const updatedAt = snapshot?.ingested_at ?? new Date().toISOString()
    const reportMap = new Map<string, typeof openReports>()
    for (const r of openReports ?? []) {
      const comp = r.component ?? 'unknown'
      if (!reportMap.has(comp)) reportMap.set(comp, [])
      reportMap.get(comp)!.push(r)
    }

    const lines: string[] = [
      `# Mushi Mushi Inventory Agent Manifest`,
      ``,
      `**Project**: \`${projectId}\`  `,
      `**Commit**: \`${commitSha.slice(0, 12)}\`  `,
      `**Updated**: ${updatedAt}  `,
      `**Generated by**: \`GET /v1/admin/inventory/${projectId}/agents.md\``,
      ``,
      `---`,
      ``,
      `## How to use this document`,
      ``,
      `1. Read the Action nodes below to understand what work items are tracked.`,
      `2. Check "Open reports" to find bugs that need fixing.`,
      `3. Use \`dispatch_fix\` with the report UUID to trigger an automated fix.`,
      `4. Use \`classify_report\` to re-classify a report if the category is wrong.`,
      `5. Check \`GET /v1/admin/integrations/health\` before dispatching to verify BYOK channels are healthy.`,
      ``,
      `---`,
      ``,
      `## Action Nodes (${actions.length} total)`,
      ``,
    ]

    if (actions.length === 0) {
      lines.push(`_No action nodes in current inventory. Push an \`inventory.yaml\` to the repository to populate this._`)
    } else {
      for (const action of actions.slice(0, 100)) {
        const id = (action.id as string | undefined) ?? '(no id)'
        const name = (action.name as string | undefined) ?? id
        const description = (action.description as string | undefined) ?? ''
        const component = (action.component as string | undefined) ?? ''
        const expectedOutcome = (action.expectedOutcome as string | undefined)
        const status = (action.status as string | undefined) ?? 'unknown'

        lines.push(`### \`${id}\` — ${name}`)
        if (description) lines.push(``, description)
        if (component) lines.push(``, `**Component**: \`${component}\``)
        lines.push(`**Gate status**: \`${status}\``)
        if (expectedOutcome) {
          lines.push(``, `**Expected outcome**:`, `> ${expectedOutcome.replace(/\n/g, '\n> ')}`)
        }

        const relatedReports = reportMap.get(component) ?? []
        if (relatedReports.length > 0) {
          lines.push(``, `**Open reports** (${relatedReports.length}):`)
          for (const r of relatedReports.slice(0, 5)) {
            lines.push(`- \`${r.id}\` ${r.severity ? `[${r.severity}]` : ''} ${r.summary ?? '(no summary)'}`)
          }
        }
        lines.push(``)
      }
    }

    lines.push(`---`, ``, `## Open Reports (${openReports?.length ?? 0})`, ``)
    if ((openReports?.length ?? 0) === 0) {
      lines.push(`_No open reports. All bugs are fixed or dismissed._`)
    } else {
      lines.push(`| ID | Severity | Status | Summary |`, `| -- | -------- | ------ | ------- |`)
      for (const r of (openReports ?? []).slice(0, 50)) {
        // Escape for a Markdown table cell. Backslash must be escaped FIRST
        // (js/incomplete-sanitization: escaping only `|` lets `\|` break out),
        // then pipes; newlines are collapsed since a cell can't span rows.
        const summary = (r.summary ?? '(no summary)')
          .slice(0, 80)
          .replace(/[\r\n]+/g, ' ')
          .replace(/\\/g, '\\\\')
          .replace(/\|/g, '\\|')
        lines.push(`| \`${r.id.slice(0, 8)}\` | ${r.severity ?? '-'} | ${r.status} | ${summary} |`)
      }
    }

    lines.push(``, `---`, ``, `## Recent Fix Attempts (${fixAttempts?.length ?? 0})`, ``)
    if ((fixAttempts?.length ?? 0) === 0) {
      lines.push(`_No fix attempts yet._`)
    } else {
      lines.push(`| Fix ID | Report | Status | PR |`, `| ------ | ------ | ------ | -- |`)
      for (const f of fixAttempts ?? []) {
        const pr = f.pr_url ? `[PR](${f.pr_url})` : '-'
        lines.push(`| \`${f.id.slice(0, 8)}\` | \`${f.report_id.slice(0, 8)}\` | ${f.status} | ${pr} |`)
      }
    }

    const markdown = lines.join('\n')
    return new Response(markdown, {
      status: 200,
      headers: {
        'Content-Type': 'text/markdown; charset=utf-8',
        'Cache-Control': 'private, max-age=60',
      },
    })
  })

  // ============================================================
  // GET /v1/admin/inventory/:projectId/user-stories — tree
  // ============================================================
  app.get(
    '/v1/admin/inventory/:projectId/user-stories',
    adminOrApiKey(),
    inventoryV2,
    async (c) => {
      const projectId = c.req.param('projectId')!
      const db = getServiceClient()
      const scope = await assertProjectScope(c, projectId, db)
      if (!scope.ok) return scope.response

      const { data, error } = await db.rpc('inventory_user_story_tree', {
        p_project_id: projectId,
      })
      if (error) return dbError(c, error)

      return c.json({ ok: true, data: { tree: data ?? [] } })
    },
  )

  // ============================================================
  // GET /v1/admin/inventory/:projectId/diff?from=<sha>&to=<sha>
  // ============================================================
  app.get('/v1/admin/inventory/:projectId/diff', adminOrApiKey(), inventoryV2, async (c) => {
    const projectId = c.req.param('projectId')!
    const fromSha = c.req.query('from') ?? null
    const toSha = c.req.query('to') ?? null
    const db = getServiceClient()
    const scope = await assertProjectScope(c, projectId, db)
    if (!scope.ok) return scope.response

    const fetchByCommit = async (sha: string | null) => {
      let query = db
        .from('inventories')
        .select('parsed, commit_sha, ingested_at')
        .eq('project_id', projectId)
        .order('ingested_at', { ascending: false })
        .limit(1)
      if (sha) query = query.eq('commit_sha', sha)
      else query = query.eq('is_current', true)
      const { data, error } = await query.maybeSingle()
      if (error) throw error
      return data
    }

    try {
      const [before, after] = await Promise.all([fetchByCommit(fromSha), fetchByCommit(toSha)])
      if (!after) {
        return c.json({ ok: true, data: { entries: [], before: null, after: null } })
      }
      const entries = diffInventories(
        (before?.parsed as Inventory | undefined) ?? null,
        after.parsed as Inventory,
      )
      return c.json({
        ok: true,
        data: {
          entries,
          before: before
            ? { commit_sha: before.commit_sha, ingested_at: before.ingested_at }
            : null,
          after: { commit_sha: after.commit_sha, ingested_at: after.ingested_at },
        },
      })
    } catch (err) {
      return dbError(c, err as { message?: string; code?: string })
    }
  })

  // ============================================================
  // GET /v1/admin/inventory/:projectId/findings
  // Read-only, on every plan (ADR 0018): the findings Mushi already wrote —
  // setup checks, drift, hole checks — are never behind inventory_v2. The
  // write and run routes of this prefix keep the gate.
  // ============================================================
  app.get('/v1/admin/inventory/:projectId/findings', adminOrApiKey(), async (c) => {
    const projectId = c.req.param('projectId')!
    const gate = c.req.query('gate')
    const severity = c.req.query('severity')
    const db = getServiceClient()
    const scope = await assertProjectScope(c, projectId, db)
    if (!scope.ok) return scope.response

    let runsQuery = db
      .from('gate_runs')
      .select(
        'id, gate, status, summary, findings_count, started_at, completed_at, commit_sha, pr_number',
      )
      .eq('project_id', projectId)
      .neq('gate', UPKEEP_GATE)
      .neq('gate', CI_UPKEEP_GATE)
      .order('started_at', { ascending: false })
      .limit(50)
    if (gate) runsQuery = runsQuery.eq('gate', gate)
    const { data: recent, error: runsErr } = await runsQuery
    if (runsErr) return dbError(c, runsErr)

    // The newest finished run of EVERY check, read per check: a check that
    // runs often (the schema scanner) filled the newest 50 on its own and hid
    // design drift's 82 findings from the Full-stack audit (glot.it, 2026-10-07).
    let latest: Array<{ id: string }> = []
    if (!gate) {
      try {
        latest = await loadLatestGateRuns(db, projectId, GATE_IDS)
      } catch (err) {
        return dbError(c, { message: (err as Error).message })
      }
    }
    const recentRows = (recent ?? []) as Array<{ id: string; started_at?: string | null }>
    const seen = new Set(recentRows.map((r) => r.id))
    const runs = [...recentRows, ...(latest as typeof recentRows).filter((r) => !seen.has(r.id))]
      .sort((a, b) => (b.started_at ?? '').localeCompare(a.started_at ?? ''))

    // Findings of each check's newest run first, so the 500 cap is never
    // spent on runs a newer one replaced.
    const runIds = gate ? runs.map((r) => r.id) : latest.map((r) => r.id)
    let findings: unknown[] = []
    if (runIds.length > 0) {
      let findingsQuery = db
        .from('gate_findings')
        .select(
          'id, gate_run_id, severity, rule_id, message, file_path, line, col, node_id, suggested_fix, allowlisted, created_at',
        )
        .in('gate_run_id', runIds)
        .order('created_at', { ascending: false })
        .limit(500)
      if (severity) findingsQuery = findingsQuery.eq('severity', severity)
      const { data, error } = await findingsQuery
      if (error) return dbError(c, error)
      const gateOf = new Map((runs as Array<{ id: string; gate?: string }>).map((r) => [r.id, r.gate]))
      findings = ((data ?? []) as Array<{ gate_run_id: string; rule_id: string | null; severity: string; suggested_fix: unknown }>).map((f) => {
        const evidence = evidenceTier(f.rule_id, { gate: gateOf.get(f.gate_run_id), own: storedTier(f.suggested_fix) })
        return { ...f, severity: cappedSeverity(f.severity, evidence), evidence }
      })
    }

    return c.json({ ok: true, data: { runs: runs ?? [], findings } })
  })

  // ============================================================
  // GET /v1/admin/inventory/:projectId/synthetic/:actionNodeId/history
  // ============================================================
  app.get(
    '/v1/admin/inventory/:projectId/synthetic/:actionNodeId/history',
    adminOrApiKey(),
    inventoryV2,
    async (c) => {
      const projectId = c.req.param('projectId')!
      const actionNodeId = c.req.param('actionNodeId')!
      const db = getServiceClient()
      const scope = await assertProjectScope(c, projectId, db)
      if (!scope.ok) return scope.response

      const { data, error } = await db
        .from('synthetic_runs')
        .select('id, status, latency_ms, error_message, db_assertions, ran_at')
        .eq('project_id', projectId)
        .eq('action_node_id', actionNodeId)
        .order('ran_at', { ascending: false })
        .limit(200)
      if (error) return dbError(c, error)
      return c.json({ ok: true, data: { runs: data ?? [] } })
    },
  )

  // ============================================================
  // POST /v1/admin/inventory/:projectId/propose — kick off LLM proposer
  //
  // Mutation + expensive: requires mcp:write AND is rate-limited at
  // 5 calls/minute per project. Each call is up to one Sonnet 4.6 prompt
  // with 8K output tokens × 3 retries (~$0.30 worst case), so the cap
  // bounds a runaway client to ~$1.50/min/project.
  // ============================================================
  app.post(
    '/v1/admin/inventory/:projectId/propose',
    adminOrApiKey({ scope: 'mcp:write' }),
    inventoryV2,
    async (c) => {
      const projectId = c.req.param('projectId')!
      const db = getServiceClient()
      const scope = await assertProjectWriteScope(c, projectId, db, 'propose inventory changes')
      if (!scope.ok) return scope.response

      const verdict = applyRateLimit(proposeRateLimiter, projectId, 'propose')
      if (!verdict.allowed) return rateLimitResponse(c, verdict, 'propose')

      const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? ''
      const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
      if (!supabaseUrl || !serviceKey) {
        return c.json(
          {
            ok: false,
            error: { code: 'CONFIG_MISSING', message: 'SUPABASE_URL / SERVICE_ROLE_KEY not set' },
          },
          500,
        )
      }
      let body: { model?: string }
      try {
        body = await c.req.json()
      } catch {
        body = {}
      }

      // Synchronous response: we await the proposer so the caller can
      // surface failures immediately (e.g. "no observations yet").
      const resp = await fetch(`${supabaseUrl}/functions/v1/inventory-propose`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${serviceKey}` },
        body: JSON.stringify({
          project_id: projectId,
          triggered_by: scope.userId,
          model: body.model,
        }),
      })
      const json = (await resp.json().catch(() => ({}))) as {
        ok?: boolean
        data?: unknown
        error?: unknown
      }
      if (!resp.ok) {
        // 402 = the hosted-LLM wallet refused the call; keep it so the
        // console can prompt a top-up instead of showing a server error.
        return c.json(
          { ok: false, error: json.error ?? { code: 'PROPOSE_FAILED' } },
          resp.status === 402 ? 402 : 500,
        )
      }
      return c.json({ ok: true, data: json.data })
    },
  )

  // ============================================================
  // GET /v1/admin/inventory/:projectId/proposals — list
  // ============================================================
  app.get('/v1/admin/inventory/:projectId/proposals', adminOrApiKey(), inventoryV2, async (c) => {
    const projectId = c.req.param('projectId')!
    const status = c.req.query('status')
    const db = getServiceClient()
    const scope = await assertProjectScope(c, projectId, db)
    if (!scope.ok) return scope.response

    let q = db
      .from('inventory_proposals')
      .select(
        'id, status, llm_model, observation_count, inventory_id, created_at, decided_at, decided_by',
      )
      .eq('project_id', projectId)
      .order('created_at', { ascending: false })
      .limit(50)
    if (status === 'draft' || status === 'accepted' || status === 'discarded') {
      q = q.eq('status', status)
    }
    const { data, error } = await q
    if (error) return dbError(c, error)
    return c.json({ ok: true, data: { proposals: data ?? [] } })
  })

  // ============================================================
  // GET /v1/admin/inventory/:projectId/proposals/:id — full detail
  // ============================================================
  app.get(
    '/v1/admin/inventory/:projectId/proposals/:id',
    adminOrApiKey(),
    inventoryV2,
    async (c) => {
      const projectId = c.req.param('projectId')!
      const proposalId = c.req.param('id')!
      const db = getServiceClient()
      const scope = await assertProjectScope(c, projectId, db)
      if (!scope.ok) return scope.response

      const { data, error } = await db
        .from('inventory_proposals')
        .select('*')
        .eq('project_id', projectId)
        .eq('id', proposalId)
        .maybeSingle()
      if (error) return dbError(c, error)
      if (!data) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Not found, or not yours to see.' } }, 404)
      return c.json({ ok: true, data })
    },
  )

  // ============================================================
  // PATCH /v1/admin/inventory/:projectId/proposals/:id — edit YAML (mutation)
  // ============================================================
  app.patch(
    '/v1/admin/inventory/:projectId/proposals/:id',
    adminOrApiKey({ scope: 'mcp:write' }),
    inventoryV2,
    async (c) => {
      const projectId = c.req.param('projectId')!
      const proposalId = c.req.param('id')!
      const db = getServiceClient()
      const scope = await assertProjectWriteScope(c, projectId, db, 'edit inventory proposals')
      if (!scope.ok) return scope.response

      let body: { yaml?: string }
      try {
        body = await c.req.json()
      } catch {
        return c.json({ ok: false, error: { code: 'INVALID_JSON', message: 'The request body is not valid JSON.' } }, 400)
      }
      if (typeof body.yaml !== 'string' || body.yaml.length === 0) {
        return c.json({ ok: false, error: { code: 'MISSING_YAML', message: 'Send the inventory in the yaml field.' } }, 400)
      }
      const parsed = parseInventoryYaml(body.yaml)
      if (!parsed.ok || !parsed.inventory) {
        return c.json(
          { ok: false, error: { code: 'VALIDATION_FAILED', message: 'The YAML has problems. Fix the listed lines and save again.', issues: parsed.issues } },
          422,
        )
      }
      const { error } = await db
        .from('inventory_proposals')
        .update({
          proposed_yaml: body.yaml,
          proposed_parsed: parsed.inventory as unknown as Record<string, unknown>,
        })
        .eq('project_id', projectId)
        .eq('id', proposalId)
      if (error) return dbError(c, error)
      await logAudit(
        db,
        projectId,
        scope.userId,
        'inventory.proposal.edit',
        'inventory_proposal',
        proposalId,
        {},
      )
      return c.json({ ok: true, data: { id: proposalId } })
    },
  )

  // ============================================================
  // POST /v1/admin/inventory/:projectId/proposals/:id/accept (mutation)
  //
  // Atomic accept: re-validate the proposal, run ingestInventory,
  // mark the proposal accepted with a back-link to the new inventory
  // row. If any step fails the proposal is left as-is.
  // ============================================================
  app.post(
    '/v1/admin/inventory/:projectId/proposals/:id/accept',
    adminOrApiKey({ scope: 'mcp:write' }),
    inventoryV2,
    async (c) => {
      const projectId = c.req.param('projectId')!
      const proposalId = c.req.param('id')!
      const db = getServiceClient()
      const scope = await assertProjectWriteScope(c, projectId, db, 'accept inventory proposals')
      if (!scope.ok) return scope.response

      const { data: prop, error: propErr } = await db
        .from('inventory_proposals')
        .select('proposed_yaml, status')
        .eq('project_id', projectId)
        .eq('id', proposalId)
        .maybeSingle()
      if (propErr) return dbError(c, propErr)
      if (!prop) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Not found, or not yours to see.' } }, 404)
      if (prop.status !== 'draft') {
        return c.json(
          { ok: false, error: { code: 'BAD_STATE', message: `Proposal already ${prop.status}` } },
          409,
        )
      }
      const parsed = parseInventoryYaml(prop.proposed_yaml as string)
      if (!parsed.ok || !parsed.inventory) {
        return c.json(
          { ok: false, error: { code: 'VALIDATION_FAILED', message: 'This draft has problems. Fix the listed lines on the YAML tab, save, then accept.', issues: parsed.issues } },
          422,
        )
      }
      try {
        const result = await ingestInventory(
          db,
          projectId,
          parsed.inventory,
          prop.proposed_yaml as string,
          {
            source: 'hybrid',
            ingestedBy: scope.userId,
          },
        )
        await db
          .from('inventory_proposals')
          .update({
            status: 'accepted',
            inventory_id: result.inventoryId,
            decided_at: new Date().toISOString(),
            decided_by: scope.userId,
          })
          .eq('id', proposalId)
        await logAudit(
          db,
          projectId,
          scope.userId,
          'inventory.proposal.accept',
          'inventory_proposal',
          proposalId,
          { inventory_id: result.inventoryId },
        )
        log.info('inventory.proposal.accepted', { projectId, proposalId, ...result })
        return c.json({ ok: true, data: { ...result } })
      } catch (err) {
        reportError(err instanceof Error ? err : new Error(String(err)), {
          tags: { route: 'inventory.proposal.accept', project: projectId },
        })
        return c.json(
          {
            ok: false,
            error: {
              code: 'INGEST_FAILED',
              message: 'The proposal was not accepted. Try again in a moment.',
            },
          },
          500,
        )
      }
    },
  )

  // ============================================================
  // POST /v1/admin/inventory/:projectId/proposals/:id/discard (mutation)
  // ============================================================
  app.post(
    '/v1/admin/inventory/:projectId/proposals/:id/discard',
    adminOrApiKey({ scope: 'mcp:write' }),
    inventoryV2,
    async (c) => {
      const projectId = c.req.param('projectId')!
      const proposalId = c.req.param('id')!
      const db = getServiceClient()
      const scope = await assertProjectWriteScope(c, projectId, db, 'discard inventory proposals')
      if (!scope.ok) return scope.response

      const { error } = await db
        .from('inventory_proposals')
        .update({
          status: 'discarded',
          decided_at: new Date().toISOString(),
          decided_by: scope.userId,
        })
        .eq('project_id', projectId)
        .eq('id', proposalId)
        .eq('status', 'draft')
      if (error) return dbError(c, error)
      await logAudit(
        db,
        projectId,
        scope.userId,
        'inventory.proposal.discard',
        'inventory_proposal',
        proposalId,
        {},
      )
      return c.json({ ok: true, data: { id: proposalId } })
    },
  )

  // ============================================================
  // GET /v1/admin/inventory/:projectId/discovery — observed inventory
  //
  // Read-out of the `discovery_observed_inventory` view plus the count
  // of total events so the admin UI can show "We've seen 1,247 events
  // across 18 routes from 23 distinct users in the last 30 days. Ready
  // to draft your first inventory.yaml?".
  // ============================================================
  app.get('/v1/admin/inventory/:projectId/discovery', adminOrApiKey(), inventoryV2, async (c) => {
    const projectId = c.req.param('projectId')!
    const db = getServiceClient()
    const scope = await assertProjectScope(c, projectId, db)
    if (!scope.ok) return scope.response

    const [{ data: routes, error: routesErr }, { count: totalCount }] = await Promise.all([
      db
        .from('discovery_observed_inventory')
        .select('*')
        .eq('project_id', projectId)
        .order('observation_count', { ascending: false })
        .limit(200),
      db
        .from('discovery_events')
        .select('id', { count: 'exact', head: true })
        .eq('project_id', projectId)
        .gte('observed_at', new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()),
    ])
    if (routesErr) return dbError(c, routesErr)

    return c.json({
      ok: true,
      data: {
        routes: routes ?? [],
        total_events: totalCount ?? 0,
        // Threshold: ≥3 distinct routes and ≥10 events. Below this the
        // proposer doesn't have enough material to draft a useful inventory.
        ready_to_propose: (routes?.length ?? 0) >= 3 && (totalCount ?? 0) >= 10,
      },
    })
  })

  // ============================================================
  // GET /v1/admin/inventory/:projectId/settings — crawler config view
  //
  // Returns the project_settings row's crawler-related columns. Auth
  // tokens are NEVER returned in cleartext: we only echo back the
  // discriminator (`type`) and any non-sensitive shape (e.g. cookie
  // domain) so the admin UI can advertise what's configured without
  // ever pulling the secret over the wire.
  // ============================================================
  app.get('/v1/admin/inventory/:projectId/settings', adminOrApiKey(), inventoryV2, async (c) => {
    const projectId = c.req.param('projectId')!
    const db = getServiceClient()
    const scope = await assertProjectScope(c, projectId, db)
    if (!scope.ok) return scope.response

    const { data, error } = await db
      .from('project_settings')
      .select(
        'crawler_base_url, crawler_auth_config, synthetic_monitor_enabled, synthetic_monitor_target_url, synthetic_monitor_cadence_minutes, synthetic_monitor_allow_mutations',
      )
      .eq('project_id', projectId)
      .maybeSingle()
    if (error) return dbError(c, error)

    const auth = data?.crawler_auth_config as
      | {
          type?: string
          config?: { name?: string; domain?: string; login_path?: string }
        }
      | null
    const redactedAuth = auth?.type
      ? {
          type: auth.type,
          // Surface only the non-secret shape — name of the cookie, domain,
          // login_path of the scripted-auth handler. Token values stay on
          // the server.
          config:
            auth.type === 'cookie'
              ? {
                  name: auth.config?.name ?? null,
                  domain: auth.config?.domain ?? null,
                  has_value: true,
                }
              : auth.type === 'scripted'
                ? { login_path: auth.config?.login_path ?? null }
                : { has_token: true },
        }
      : null

    return c.json({
      ok: true,
      data: {
        crawler_base_url: data?.crawler_base_url ?? null,
        crawler_auth: redactedAuth,
        synthetic_monitor_enabled: data?.synthetic_monitor_enabled ?? false,
        synthetic_monitor_target_url: data?.synthetic_monitor_target_url ?? null,
        synthetic_monitor_cadence_minutes: data?.synthetic_monitor_cadence_minutes ?? 15,
        synthetic_monitor_allow_mutations: data?.synthetic_monitor_allow_mutations ?? false,
      },
    })
  })

  // ============================================================
  // PATCH /v1/admin/inventory/:projectId/settings (mutation)
  //
  // Accepts the same fields the GET returns. crawler_base_url and
  // synthetic_monitor_target_url are SSRF-validated before persistence
  // — we refuse to store a URL the crawler/synthetic-monitor would later
  // refuse to fetch, so operators see the "this URL is blocked" error
  // at write time instead of a confusing gate-finding hours later.
  // ============================================================
  app.patch(
    '/v1/admin/inventory/:projectId/settings',
    adminOrApiKey({ scope: 'mcp:write' }),
    inventoryV2,
    async (c) => {
      const projectId = c.req.param('projectId')!
      const db = getServiceClient()
      const scope = await assertProjectWriteScope(c, projectId, db, 'change inventory settings')
      if (!scope.ok) return scope.response

      let body: {
        crawler_base_url?: string | null
        crawler_auth_config?: unknown
        synthetic_monitor_enabled?: boolean
        synthetic_monitor_target_url?: string | null
        synthetic_monitor_cadence_minutes?: number
        synthetic_monitor_allow_mutations?: boolean
      }
      try {
        body = await c.req.json()
      } catch {
        return c.json(
          { ok: false, error: { code: 'INVALID_JSON', message: 'Body must be JSON' } },
          400,
        )
      }

      const patch: Record<string, unknown> = {}
      if (Object.prototype.hasOwnProperty.call(body, 'crawler_base_url')) {
        const v = body.crawler_base_url
        if (v !== null && v !== '') {
          if (typeof v !== 'string') {
            return c.json(
              {
                ok: false,
                error: { code: 'INVALID_URL', message: 'crawler_base_url must be a string or null' },
              },
              400,
            )
          }
          const safe = assertSafeOutboundUrl(v, {})
          if (!safe.ok) {
            return c.json(
              {
                ok: false,
                error: {
                  code: 'INVALID_URL',
                  field: 'crawler_base_url',
                  reason: safe.reason,
                  message:
                    'crawler_base_url must be an https URL pointing at a public host (no private/loopback/link-local IPs).',
                },
              },
              400,
            )
          }
        }
        patch.crawler_base_url = v
      }
      if (Object.prototype.hasOwnProperty.call(body, 'crawler_auth_config')) {
        patch.crawler_auth_config = body.crawler_auth_config
      }
      if (Object.prototype.hasOwnProperty.call(body, 'synthetic_monitor_enabled')) {
        patch.synthetic_monitor_enabled = !!body.synthetic_monitor_enabled
      }
      if (Object.prototype.hasOwnProperty.call(body, 'synthetic_monitor_target_url')) {
        const v = body.synthetic_monitor_target_url
        if (v !== null && v !== '') {
          if (typeof v !== 'string') {
            return c.json(
              {
                ok: false,
                error: {
                  code: 'INVALID_URL',
                  message: 'synthetic_monitor_target_url must be a string or null',
                },
              },
              400,
            )
          }
          const safe = assertSafeOutboundUrl(v, {})
          if (!safe.ok) {
            return c.json(
              {
                ok: false,
                error: {
                  code: 'INVALID_URL',
                  field: 'synthetic_monitor_target_url',
                  reason: safe.reason,
                  message:
                    'synthetic_monitor_target_url must be an https URL pointing at a public host.',
                },
              },
              400,
            )
          }
        }
        patch.synthetic_monitor_target_url = v
      }
      if (
        Object.prototype.hasOwnProperty.call(body, 'synthetic_monitor_cadence_minutes') &&
        typeof body.synthetic_monitor_cadence_minutes === 'number' &&
        body.synthetic_monitor_cadence_minutes >= 5
      ) {
        patch.synthetic_monitor_cadence_minutes = body.synthetic_monitor_cadence_minutes
      }
      if (Object.prototype.hasOwnProperty.call(body, 'synthetic_monitor_allow_mutations')) {
        patch.synthetic_monitor_allow_mutations = !!body.synthetic_monitor_allow_mutations
      }
      if (Object.keys(patch).length === 0) {
        return c.json({ ok: false, error: { code: 'NO_FIELDS', message: 'Nothing to update' } }, 400)
      }

      // Upsert so projects with no project_settings row yet still get one.
      const { error } = await db
        .from('project_settings')
        .upsert({ project_id: projectId, ...patch }, { onConflict: 'project_id' })
      if (error) return dbError(c, error)

      await logAudit(
        db,
        projectId,
        scope.userId,
        'inventory.settings.update',
        'project_settings',
        projectId,
        { fields: Object.keys(patch) },
      )

      return c.json({ ok: true, data: { updated: Object.keys(patch) } })
    },
  )

  // ============================================================
  // POST /v1/admin/inventory/:projectId/reconcile — trigger crawler (mutation)
  //
  // Rate-limited at 12/min/project. The crawler itself can take >60s and
  // hits external customer infra, so we cap the trigger frequency to
  // protect both us and the customer.
  // ============================================================
  app.post(
    '/v1/admin/inventory/:projectId/reconcile',
    adminOrApiKey({ scope: 'mcp:write' }),
    inventoryV2,
    async (c) => {
      const projectId = c.req.param('projectId')!
      const db = getServiceClient()
      const scope = await assertProjectWriteScope(c, projectId, db, 'reconcile inventory')
      if (!scope.ok) return scope.response

      let body: { story_node_id?: string | null } = {}
      try {
        body = await c.req.json()
      } catch {
        body = {}
      }

      const verdict = applyRateLimit(reconcileRateLimiter, projectId, 'reconcile')
      if (!verdict.allowed) return rateLimitResponse(c, verdict, 'reconcile')

      // Trigger the inventory-crawler edge function. It will write a
      // gate_runs row (gate='crawl') and gate_findings on completion.
      const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? ''
      const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
      if (!supabaseUrl || !serviceKey) {
        return c.json(
          {
            ok: false,
            error: { code: 'CONFIG_MISSING', message: 'SUPABASE_URL / SERVICE_ROLE_KEY not set' },
          },
          500,
        )
      }
      try {
        // Fire-and-forget — the crawler can take >60s and we don't want
        // to block the admin click. The UI watches gate_runs for the new row.
        void fetch(`${supabaseUrl}/functions/v1/inventory-crawler`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${serviceKey}`,
          },
          body: JSON.stringify({
            project_id: projectId,
            triggered_by: scope.userId,
            ...(body.story_node_id ? { story_node_id: body.story_node_id } : {}),
          }),
        }).catch((e) => log.error('crawler.invoke.error', { error: errorForLog(e) }))
        return c.json({ ok: true, data: { status: 'triggered' } })
      } catch (err) {
        log.error('crawler.trigger.failed', { projectId, error: errorForLog(err) })
        return c.json(
          {
            ok: false,
            error: {
              code: 'TRIGGER_FAILED',
              message: 'The crawl did not start. Try again in a moment.',
            },
          },
          500,
        )
      }
    },
  )

  // ============================================================
  // POST /v1/admin/inventory/:projectId/gates/run (mutation)
  //
  // Rate-limited at 12/min/project. Fans out to inventory-gates which
  // can invoke Sentinel sub-agents (LLM-backed); the cap prevents a
  // tight CI loop from burning a project's LLM budget.
  // ============================================================
  app.post('/v1/admin/inventory/:projectId/gates/run', adminOrApiKey({ scope: 'mcp:write' }), limitBody('ci'), inventoryV2, async (c) => {
    const projectId = c.req.param('projectId')!
    const db = getServiceClient()
    const scope = await assertProjectWriteScope(c, projectId, db, 'run inventory gates')
    if (!scope.ok) return scope.response

    const verdict = applyRateLimit(gatesRunRateLimiter, projectId, 'gates.run')
    if (!verdict.allowed) return rateLimitResponse(c, verdict, 'gates.run')

    let body: {
      commit_sha?: string
      pr_number?: number
      gates?: string[]
      story_node_id?: string | null
      findings?: unknown
      discovered_apis?: unknown
      spec_diff_findings?: unknown
    }
    try {
      body = await c.req.json()
    } catch {
      body = {}
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) body = {}
    // CI-supplied evidence (mcp-ci): lint findings for dead_handler /
    // mock_leak, the discover-api route list, the oasdiff output. These used
    // to be dropped here, so those gates always saw nothing and passed.
    const evidence = gateEvidenceFromBody(body)
    if (!evidence.ok) {
      return c.json({ ok: false, error: { code: 'INVALID_BODY', message: evidence.message } }, 400)
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? ''
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    if (!supabaseUrl || !serviceKey) {
      return c.json(
        {
          ok: false,
          error: { code: 'CONFIG_MISSING', message: 'SUPABASE_URL / SERVICE_ROLE_KEY not set' },
        },
        500,
      )
    }

    // Hand off to the inventory-gates edge function which orchestrates
    // Gate 5 (status-claim) + the Sentinel sub-agent. Gates 1, 2, 4 run
    // in CI via the eslint-plugin + the GitHub Action.
    const resp = await fetch(`${supabaseUrl}/functions/v1/inventory-gates`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${serviceKey}`,
      },
      body: JSON.stringify({
        project_id: projectId,
        commit_sha: body.commit_sha ?? null,
        pr_number: body.pr_number ?? null,
        gates: body.gates ?? ['status_claim', 'api_contract'],
        triggered_by: scope.userId,
        ...(body.story_node_id ? { story_node_id: body.story_node_id } : {}),
        ...evidence.fields,
      }),
    })
    // inventory-gates answers { ok, data: { runs, overall } }; pass its
    // payload through instead of nesting it a second time, which left
    // callers reading `data.runs` with nothing.
    const json = (await resp.json().catch(() => ({}))) as { ok?: boolean; data?: unknown; error?: unknown }
    if (!resp.ok || json.ok === false) {
      return c.json({ ok: false, error: json.error ?? { code: 'GATES_FAILED', message: `inventory-gates answered ${resp.status}` } }, 502)
    }
    return c.json({ ok: true, data: json.data ?? json })
  })

  // ============================================================
  // POST /v1/admin/inventory/:projectId/test-gen/from-report/:reportId (mutation)
  // ============================================================
  app.post(
    '/v1/admin/inventory/:projectId/test-gen/from-report/:reportId',
    adminOrApiKey({ scope: 'mcp:write' }),
    inventoryV2,
    async (c) => {
      const projectId = c.req.param('projectId')!
      const reportId = c.req.param('reportId')!
      const db = getServiceClient()
      const scope = await assertProjectWriteScope(c, projectId, db, 'generate tests')
      if (!scope.ok) return scope.response

      const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? ''
      const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
      if (!supabaseUrl || !serviceKey) {
        return c.json(
          { ok: false, error: { code: 'CONFIG_MISSING', message: 'service config missing' } },
          500,
        )
      }
      const resp = await fetch(`${supabaseUrl}/functions/v1/test-gen-from-report`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${serviceKey}`,
        },
        body: JSON.stringify({
          project_id: projectId,
          report_id: reportId,
          triggered_by: scope.userId,
        }),
      })
      // test-gen-from-report answers with its own { ok, data | error }
      // envelope. Pass it through flat: on success the caller reads
      // { prUrl, prNumber, branch, path } directly, on failure it gets the
      // worker's error and status. Wrapping it (data: { ok, data }) at 200 hid
      // the PR link and turned every failure into "Request failed".
      const json = (await resp.json().catch(() => null)) as
        | { ok?: boolean; data?: unknown; error?: string | { code?: string; message?: string } }
        | null
      if (resp.ok && json?.ok !== false) {
        return c.json({ ok: true, data: json?.data ?? null })
      }
      const workerError = typeof json?.error === 'string' ? { message: json.error } : json?.error
      const status = (resp.status >= 400 && resp.status <= 599 ? resp.status : 502) as 400 | 404 | 422 | 500 | 502
      return c.json(
        {
          ok: false,
          error: {
            code: (workerError as { code?: string } | undefined)?.code ?? 'TEST_GEN_FAILED',
            message: workerError?.message ?? 'Test generation failed. Try again in a moment.',
          },
        },
        status,
      )
    },
  )

  // ============================================================
  // GET /v1/admin/inventory/:projectId/status-history?node_id=...
  // ============================================================
  app.get(
    '/v1/admin/inventory/:projectId/status-history',
    adminOrApiKey(),
    inventoryV2,
    async (c) => {
      const projectId = c.req.param('projectId')!
      const nodeId = c.req.query('node_id')
      const db = getServiceClient()
      const scope = await assertProjectScope(c, projectId, db)
      if (!scope.ok) return scope.response

      let q = db
        .from('status_history')
        .select('id, node_id, from_status, to_status, trigger, evidence, changed_at')
        .eq('project_id', projectId)
        .order('changed_at', { ascending: false })
        .limit(100)
      if (nodeId) q = q.eq('node_id', nodeId)
      const { data, error } = await q
      if (error) return dbError(c, error)
      return c.json({ ok: true, data: { transitions: data ?? [] } })
    },
  )

  // ============================================================
  // Phase 1: Story Mapper — "Map from live app"
  // POST /v1/admin/inventory/:projectId/map-from-live
  // GET  /v1/admin/inventory/:projectId/map-runs
  // ============================================================

  app.post(
    '/v1/admin/inventory/:projectId/map-from-live',
    adminOrApiKey({ scope: 'mcp:write' }),
    inventoryV2,
    async (c) => {
      const projectId = c.req.param('projectId')!
      const userId = c.get('userId') as string | undefined
      const db = getServiceClient()
      const scope = await assertProjectWriteScope(c, projectId, db, 'map stories from the live app')
      if (!scope.ok) return scope.response

      const body = await c.req.json().catch(() => ({})) as {
        base_url?: string
        max_pages?: number
        provider?: 'firecrawl' | 'browserbase'
        cursor_cloud_refine?: boolean
      }

      if (!body.base_url) {
        return c.json({ ok: false, error: { code: 'MISSING_BASE_URL', message: 'base_url is required' } }, 400)
      }

      // Validate URL — must parse AND use an http(s) scheme. Without the
      // protocol check, `ftp://` / `file:` would pass `new URL()` yet the
      // message promises an http(s) URL and the crawler can't use them.
      try {
        const parsed = new URL(body.base_url)
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          return c.json({ ok: false, error: { code: 'INVALID_URL', message: 'base_url must be a valid http(s) URL' } }, 400)
        }
      } catch {
        return c.json({ ok: false, error: { code: 'INVALID_URL', message: 'base_url must be a valid http(s) URL' } }, 400)
      }

      const safeUrl = assertSafeOutboundUrl(body.base_url, {})
      if (!safeUrl.ok) {
        return c.json(
          { ok: false, error: { code: 'UNSAFE_URL', message: safeUrl.reason ?? 'URL is not allowed for crawling' } },
          400,
        )
      }

      // Quota check: count today's usage and compare against project limits
      const todayUtc = new Date().toISOString().slice(0, 10) // "YYYY-MM-DD"
      const [
        { data: quotaSettings },
        { data: todayRuns },
      ] = await Promise.all([
        db
          .from('project_settings')
          .select('crawl_max_pages_per_day, crawl_max_runs_per_day')
          .eq('project_id', projectId)
          .maybeSingle(),
        db
          .from('story_map_runs')
          .select('max_pages')
          .eq('project_id', projectId)
          .gte('started_at', `${todayUtc}T00:00:00Z`)
          .lt('started_at', `${todayUtc}T23:59:59Z`),
      ])

      const maxRuns = quotaSettings?.crawl_max_runs_per_day ?? 8
      const maxPages = quotaSettings?.crawl_max_pages_per_day ?? 150
      const runsToday = (todayRuns ?? []).length
      const pagesToday = (todayRuns ?? []).reduce((s: number, r: { max_pages: number }) => s + (r.max_pages ?? 0), 0)
      // Clamp requested pages to a sane finite range. A NaN / negative / huge
      // body.max_pages must not bypass the quota math (pagesToday + requested)
      // or get persisted / passed to the crawler as-is.
      // The default is clamped too: a project whose daily cap is under 20
      // must not fail QUOTA_EXCEEDED on a request that names no page count
      // (or a non-finite one such as 1e309).
      const defaultPages = Math.min(20, maxPages)
      const rawRequested = typeof body.max_pages === 'number' ? body.max_pages : defaultPages
      const requestedPages = Number.isFinite(rawRequested)
        ? Math.min(Math.max(Math.floor(rawRequested), 1), maxPages)
        : defaultPages

      if (runsToday >= maxRuns) {
        c.header('Retry-After', String(secondsToUtcMidnight()))
        return c.json({
          ok: false,
          error: {
            code: 'QUOTA_EXCEEDED',
            message: `Daily crawl run limit reached (${runsToday}/${maxRuns}). Resets at 00:00 UTC or raise it in Settings.`,
            data: { runsToday, pagesToday, maxRuns, maxPages },
          },
        }, 429)
      }
      if (pagesToday + requestedPages > maxPages) {
        c.header('Retry-After', String(secondsToUtcMidnight()))
        return c.json({
          ok: false,
          error: {
            code: 'QUOTA_EXCEEDED',
            message: `Daily page budget would be exceeded (${pagesToday + requestedPages}/${maxPages}). Reduce max_pages or raise the limit in Settings.`,
            data: { runsToday, pagesToday, maxRuns, maxPages },
          },
        }, 429)
      }

      // Create the run row
      const { data: run, error: runErr } = await db
        .from('story_map_runs')
        .insert({
          project_id: projectId,
          status: 'pending',
          base_url: body.base_url,
          max_pages: requestedPages,
          provider: body.provider ?? 'firecrawl',
          triggered_by: userId ?? null,
        })
        .select('id')
        .single()

      if (runErr || !run) return dbError(c, runErr ?? new Error('Failed to create run'))

      const runId = run.id

      // Invoke story-mapper edge function fire-and-forget
      const supabaseUrl = Deno.env.get('SUPABASE_URL')!
      const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
      fetch(`${supabaseUrl}/functions/v1/story-mapper`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${serviceKey}` },
        body: JSON.stringify({
          run_id: runId,
          project_id: projectId,
          base_url: body.base_url,
          max_pages: requestedPages,
          provider: body.provider ?? 'firecrawl',
          cursor_cloud_refine: body.cursor_cloud_refine ?? false,
          triggered_by: userId,
        }),
      }).catch((err) => {
        log.warn('story-mapper invoke failed (fire-and-forget)', { runId, error: errorForLog(err) })
      })

      return c.json({ ok: true, data: { runId, status: 'pending' } })
    },
  )

  app.get(
    '/v1/admin/inventory/:projectId/map-runs',
    adminOrApiKey(),
    inventoryV2,
    async (c) => {
      const projectId = c.req.param('projectId')!
      const db = getServiceClient()
      const scope = await assertProjectScope(c, projectId, db)
      if (!scope.ok) return scope.response

      const todayUtc = new Date().toISOString().slice(0, 10)
      const [
        { data, error },
        { data: quotaSettings },
        { data: todayRuns },
        { data: todayGens },
      ] = await Promise.all([
        db
          .from('story_map_runs')
          .select('id, status, base_url, provider, pages_crawled, proposal_id, cursor_pr_url, error_message, crawl_summary, started_at, finished_at')
          .eq('project_id', projectId)
          .order('started_at', { ascending: false })
          .limit(20),
        db
          .from('project_settings')
          .select('crawl_max_pages_per_day, crawl_max_runs_per_day, tdd_max_gens_per_day')
          .eq('project_id', projectId)
          .maybeSingle(),
        db
          .from('story_map_runs')
          .select('max_pages')
          .eq('project_id', projectId)
          .gte('started_at', `${todayUtc}T00:00:00Z`)
          .lt('started_at', `${todayUtc}T23:59:59Z`),
        db
          .from('qa_stories')
          .select('id', { count: 'exact', head: true })
          .eq('project_id', projectId)
          // TDD-generated stories use source 'test_gen_from_story' (initial)
          // and 'pdca' (auto-improvements); the migration has no 'tdd' value,
          // so the old filter always counted 0. Count both LLM-spending kinds.
          .in('source', ['test_gen_from_story', 'pdca'])
          .gte('created_at', `${todayUtc}T00:00:00Z`)
          .lt('created_at', `${todayUtc}T23:59:59Z`),
      ])

      if (error) return dbError(c, error)

      const runsToday = (todayRuns ?? []).length
      const pagesToday = (todayRuns ?? []).reduce((s: number, r: { max_pages: number }) => s + (r.max_pages ?? 0), 0)

      return c.json({
        ok: true,
        data: {
          runs: data ?? [],
          quota: {
            runsToday,
            pagesToday,
            maxRuns: quotaSettings?.crawl_max_runs_per_day ?? 8,
            maxPages: quotaSettings?.crawl_max_pages_per_day ?? 150,
            tddGensToday: (todayGens as unknown as { count: number } | null)?.count ?? 0,
            maxTddGens: quotaSettings?.tdd_max_gens_per_day ?? 20,
          },
        },
      })
    },
  )

  // ============================================================
  // Phase 2: Generate TDD test from an inventory user story
  // POST /v1/admin/inventory/:projectId/stories/:storyNodeId/generate-test
  // GET  /v1/admin/inventory/:projectId/stories/pending-review
  // ============================================================

  app.post(
    '/v1/admin/inventory/:projectId/stories/:storyNodeId/generate-test',
    adminOrApiKey({ scope: 'mcp:write' }),
    inventoryV2,
    async (c) => {
      const projectId = c.req.param('projectId')!
      const storyNodeId = c.req.param('storyNodeId')!
      const db = getServiceClient()
      const scope = await assertProjectWriteScope(c, projectId, db, 'generate tests')
      if (!scope.ok) return scope.response

      const body = await c.req.json().catch(() => ({})) as {
        automation_mode?: 'auto' | 'review' | 'approve'
        base_url?: string
        open_pr?: boolean
        with_pr_reason?: boolean
      }

      // Quota guard: count TDD tests generated today
      const todayUtcGen = new Date().toISOString().slice(0, 10)
      const [{ data: quotaSettingsGen }, { count: tddGensToday }] = await Promise.all([
        db
          .from('project_settings')
          .select('tdd_max_gens_per_day')
          .eq('project_id', projectId)
          .maybeSingle(),
        db
          .from('qa_stories')
          .select('id', { count: 'exact', head: true })
          .eq('project_id', projectId)
          // Match the map-runs meter: count TDD-engine generations
          // ('test_gen_from_story' + 'pdca'), not the non-existent 'tdd'.
          .in('source', ['test_gen_from_story', 'pdca'])
          .gte('created_at', `${todayUtcGen}T00:00:00Z`)
          .lt('created_at', `${todayUtcGen}T23:59:59Z`),
      ])
      const maxTddGens = quotaSettingsGen?.tdd_max_gens_per_day ?? 20
      if ((tddGensToday ?? 0) >= maxTddGens) {
        c.header('Retry-After', String(secondsToUtcMidnight()))
        return c.json({
          ok: false,
          error: {
            code: 'QUOTA_EXCEEDED',
            message: `Daily TDD generation limit reached (${tddGensToday}/${maxTddGens}). Resets at 00:00 UTC or raise it in Settings.`,
            data: { tddGensToday, maxTddGens },
          },
        }, 429)
      }

      const supabaseUrl = Deno.env.get('SUPABASE_URL')!
      const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

      const fnRes = await fetch(`${supabaseUrl}/functions/v1/test-gen-from-story`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${serviceKey}` },
        body: JSON.stringify({
          project_id: projectId,
          story_node_id: storyNodeId,
          automation_mode: body.automation_mode ?? 'review',
          base_url: body.base_url,
          open_pr: body.open_pr ?? true,
        }),
      })

      const result = await fnRes.json() as { data?: { prReason?: string } }
      // @mushi-mushi/mcp 0.39 and older list this tool's fields as closed, and a
      // strict client refuses an answer with another one. Newer ones ask for it.
      if (c.req.header('X-Mushi-Client')?.startsWith('mcp-stdio/') && !body.with_pr_reason) delete result.data?.prReason
      return c.json(result, fnRes.ok ? 200 : (fnRes.status as 200))
    },
  )

  app.get(
    '/v1/admin/inventory/:projectId/stories/pending-review',
    adminOrApiKey(),
    inventoryV2,
    async (c) => {
      const projectId = c.req.param('projectId')!
      const db = getServiceClient()
      const scope = await assertProjectScope(c, projectId, db)
      if (!scope.ok) return scope.response

      const { data, error } = await db
        .from('qa_stories')
        .select('id, name, source, origin_story_node_id, automation_mode, approval_status, generated_pr_url, created_at')
        .eq('project_id', projectId)
        .eq('approval_status', 'pending_review')
        .order('created_at', { ascending: false })

      if (error) return dbError(c, error)
      return c.json({ ok: true, data: { stories: data ?? [] } })
    },
  )

  app.patch(
    '/v1/admin/inventory/:projectId/stories/:qaStoryId/approval',
    adminOrApiKey({ scope: 'mcp:write' }),
    inventoryV2,
    async (c) => {
      const projectId = c.req.param('projectId')!
      const qaStoryId = c.req.param('qaStoryId')!
      const db = getServiceClient()
      const scope = await assertProjectWriteScope(c, projectId, db, 'approve or reject generated tests')
      if (!scope.ok) return scope.response

      const body = await c.req.json().catch(() => ({})) as { status: 'approved' | 'rejected' }
      if (!['approved', 'rejected'].includes(body.status)) {
        return c.json({ ok: false, error: { code: 'INVALID_STATUS', message: 'status must be approved or rejected' } }, 400)
      }

      // D20: approving an acceptance check here is its approval for E4, so it passes the person
      // gate first (2026-12-11, acceptance-approval.ts): never an agent's account, an automated
      // console or an API key (CLI, MCP), and only with a fresh passkey or authenticator check.
      // Read before writing, so a refusal changes nothing. 42703: the migration is pending.
      let stamp = false
      if (body.status === 'approved') {
        const { data: cur, error: readErr } = await db
          .from('qa_stories')
          .select('acceptance_check, acceptance_approved_at')
          .eq('id', qaStoryId)
          .eq('project_id', projectId)
          .maybeSingle()
        if (readErr && readErr.code !== '42703') return dbError(c, readErr)
        if (!readErr && stampsAcceptanceApproval(cur as AcceptanceApprovalRow | null, { approve: true })) {
          const gate = await acceptanceApprovalGate(c, db, body, qaStoryId)
          if (!gate.ok) return c.json({ ok: false, error: gate.error }, gate.status)
          stamp = true
        }
      }

      const { error } = await db
        .from('qa_stories')
        .update({ approval_status: body.status, enabled: body.status === 'approved' })
        .eq('id', qaStoryId)
        .eq('project_id', projectId)

      if (error) return dbError(c, error)
      // The first approval stands.
      if (stamp) {
        const { error: stampErr } = await db
          .from('qa_stories')
          .update({ acceptance_approved_by: scope.userId, acceptance_approved_at: new Date().toISOString() })
          .eq('id', qaStoryId)
          .eq('project_id', projectId)
          .eq('acceptance_check', true)
          .is('acceptance_approved_at', null)
        if (stampErr && stampErr.code !== '42703') return dbError(c, stampErr)
      }
      return c.json({ ok: true, data: { status: body.status } })
    },
  )
}
