/**
 * ai-scan.ts — the AI and agents scan (ADR 0101), on the Security page.
 * Served by `api-loop` (api size budget); `api` forwards these paths.
 *
 *   GET  /v1/admin/projects/:id/ai-scan            adminOrApiKey(mcp:read)
 *        { available, githubConnected, running, lastRun, findings[], settings }.
 *        findings are the filed `ai_scan` reports, open first; lastRun's
 *        summary also lists what was not filed (guesses, low) and what did
 *        not run. Never file text. MCP list_ai_scan_findings.
 *   POST /v1/admin/projects/:id/ai-scan/scan       adminOrApiKey(mcp:write), non-viewers, 6/h
 *        { reportId? }: scan the connected GitHub repo now (202). 409 while
 *        one runs. With reportId, a re-test of that finding. MCP run_ai_scan.
 *   PUT  /v1/admin/projects/:id/ai-scan/settings   jwtAuth (console), non-viewers, audited
 *        { overrides?, approveTools? }: rules turned off, findings accepted
 *        as meant to be this way, and "approve the MCP tools of the latest
 *        CLI run" (their hashes become the pins). An agent cannot do these.
 *   POST /v1/admin/projects/:id/ai-scan/file       jwtAuth (console), non-viewers, audited
 *        { key }: "Fix it" on a "Worth a look" item: file that listed finding
 *        as an ai_scan report (in the security-check function), so Fix it and
 *        "Meant to be this way?" work on it. Only a key the last run listed.
 *   GET  /v1/admin/projects/:id/ai-scan/tokens     adminOrApiKey(mcp:read)
 *        ?days=1..90 (30): where the app's model tokens went per stage (calls,
 *        spend, input median/p95, cache read rate, models, failures) and plain
 *        suggestions (prompt caching, oversized context, a smaller model to try
 *        on the golden set, failing calls). From llm_invocations; no model.
 *   POST /v1/ingest/ai-scan                        adminOrApiKey(mcp:write), 30/h a project
 *        The CLI's push (`mushi security scan --push`): counts, per-scanner
 *        completeness, findings (rule, file, line, label) and MCP tool hashes.
 *        A key with an agent scope is refused from a browser, so the public
 *        SDK key can never push a clean run that closes findings.
 */

import type { Context, Hono, MiddlewareHandler } from 'npm:hono@4'
import { z } from 'npm:zod@3'
import { limitBody } from '../../_shared/body-limit.ts'
import { boundedArray, boundedRecord } from '../../_shared/bounded-array.ts'
import { adminOrApiKey, jwtAuth } from '../../_shared/auth.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { logAudit } from '../../_shared/audit.ts'
import { log } from '../../_shared/logger.ts'
import { claimTenantRateLimit } from '../../_shared/tenant-observability.ts'
import { fileListedInFunction, invokeAiScan, pushAiScanToFunction, type AiScanInvokeTrigger } from '../../_shared/ai-scan/invoke.ts'
// Light imports only: the scanner and the recorder run in the security-check function (api-loop upload budget).
import { AI_MAX_PINS, AI_OPEN_STATUSES, AI_RULE_ID_LIST, AI_SCAN_SOURCE, INJECTION_KINDS, injectionKinds, parseAiOverrides, parsePins, type AiPushBody, type AiPushResult } from '../../_shared/ai-scan/settings.ts'
import { tokenReport, type LlmRow } from '../../_shared/ai-scan/token-report.ts'
import { reportsBeingFixed } from '../../_shared/fix-in-flight.ts'
import { callerCanAccessProject, jsonError } from '../shared.ts'
import { denyViewerWrite } from '../viewer-gate.ts'
import { loadFreezeRefusal } from '../../_shared/load-freeze-gate.ts'
import type { Variables } from '../types.ts'
import { owaspIds2026 } from '../../_shared/ai-scan/owasp.ts'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const AI_SCANS_PER_HOUR = 6
export const AI_PUSHES_PER_HOUR = 30
/** A GitHub scan that has not finished in this long is treated as dead. */
export const AI_RUN_STALE_MS = 10 * 60 * 1000

type Db = ReturnType<typeof getServiceClient>

export interface AiScanRouteDeps {
  getServiceClient: () => Db
  jwtAuth: MiddlewareHandler
  adminOrApiKeyRead: MiddlewareHandler
  adminOrApiKeyWrite: MiddlewareHandler
  callerCanAccessProject: typeof callerCanAccessProject
  claimRateLimit: typeof claimTenantRateLimit
  logAudit: typeof logAudit
  invoke: (projectId: string, trigger: AiScanInvokeTrigger, runId: string | null) => void
  /** Record a CLI push (the security-check function in production). */
  recordPush: (db: Db, projectId: string, push: AiPushBody) => Promise<AiPushResult>
  /** File a listed finding (the security-check function in production). */
  fileListed: (db: Db, projectId: string, key: string) => Promise<{ reportId: string }>
  now: () => Date
  /** Reports with a fix on the way and no PR yet (fix-in-flight.ts); omitted = the real read. */
  beingFixed?: (db: Db, projectId: string, reportIds: readonly string[], now: Date) => Promise<Set<string>>
  /** The platform load freeze (load-freeze-gate.ts); omitted = the cached read. */
  loadFrozen?: () => Promise<boolean | null>
}

export const defaultAiScanRouteDeps: AiScanRouteDeps = {
  getServiceClient,
  jwtAuth: jwtAuth as MiddlewareHandler,
  adminOrApiKeyRead: adminOrApiKey({ scope: 'mcp:read' }) as MiddlewareHandler,
  adminOrApiKeyWrite: adminOrApiKey({ scope: 'mcp:write' }) as MiddlewareHandler,
  callerCanAccessProject,
  claimRateLimit: claimTenantRateLimit,
  logAudit,
  invoke: invokeAiScan,
  recordPush: (_db, projectId, push) => pushAiScanToFunction(projectId, push) as Promise<AiPushResult>,
  fileListed: (_db, projectId, key) => fileListedInFunction(projectId, key),
  now: () => new Date(),
}

export function registerAiScanRoutes(app: Hono<{ Variables: Variables }>, deps: AiScanRouteDeps = defaultAiScanRouteDeps): void {
  app.get('/v1/admin/projects/:id/ai-scan', deps.adminOrApiKeyRead, (c) => getScan(c, deps))
  app.post('/v1/admin/projects/:id/ai-scan/scan', deps.adminOrApiKeyWrite, (c) => startScan(c, deps))
  app.put('/v1/admin/projects/:id/ai-scan/settings', deps.jwtAuth, (c) => putSettings(c, deps))
  app.post('/v1/admin/projects/:id/ai-scan/file', deps.jwtAuth, (c) => fileListed(c, deps))
  app.get('/v1/admin/projects/:id/ai-scan/tokens', deps.adminOrApiKeyRead, (c) => getTokens(c, deps))
  app.post('/v1/ingest/ai-scan', deps.adminOrApiKeyWrite, limitBody('ci'), (c) => ingest(c, deps))
}

async function access(c: Context, deps: AiScanRouteDeps, db: Db, projectId: string): Promise<{ projectId: string; role: string | null } | Response> {
  if (!UUID_RE.test(projectId)) return jsonError(c, 'VALIDATION_ERROR', 'project id must be a uuid', 400)
  const a = await deps.callerCanAccessProject(c, db, c.get('userId') as string, projectId)
  if (!a.allowed) return jsonError(c, 'NOT_FOUND', 'Project not found', 404)
  return { projectId, role: (a.role as string | null | undefined) ?? null }
}

function tablesMissing(error: { code?: string; message?: string } | null): boolean {
  return !!error && (error.code === '42P01' || error.code === 'PGRST205' || /does not exist|schema cache/i.test(error.message ?? ''))
}

/** Report status → the state the page shows. */
/**
 * `merged`: when the fix merged (reports.fixed_at) and when a re-scan last saw it still there
 * (custom_metadata.ai_scan.checkedAt with live = still_open). Only a re-scan after the merge
 * can say "still found"; before that the fix waits for its re-scan.
 */
export function reportState(
  status: string,
  resolutionKind: string | null,
  merged: { fixedAt?: string | null; stillOpenAt?: string | null } = {},
  /** A fix is on the way with no PR yet (a dispatch, a worker claim or queue): Fix all must not leave the rows reading Open. */
  inFlight = false,
): 'open' | 'fixing' | 'reopened' | 'merged_rescan_pending' | 'merged_still_open' | 'dismissed' | 'closed_proven' | 'closed' {
  if (status === 'fixing' || status === 'in_progress') return 'fixing'
  const open = status === 'reopened' || (AI_OPEN_STATUSES as readonly string[]).includes(status)
  if (open && inFlight) return 'fixing'
  if (status === 'reopened') return 'reopened'
  if (open) return 'open'
  if (status === 'fixed') {
    const seen = merged.stillOpenAt ? Date.parse(merged.stillOpenAt) : NaN
    const fixed = merged.fixedAt ? Date.parse(merged.fixedAt) : NaN
    return Number.isFinite(seen) && (!Number.isFinite(fixed) || seen >= fixed) ? 'merged_still_open' : 'merged_rescan_pending'
  }
  if (status === 'dismissed') return 'dismissed'
  if ((status === 'verified' || status === 'resolved') && (resolutionKind === 'ai_rescan' || resolutionKind === 'ai_probe')) return 'closed_proven'
  return 'closed'
}

export function aiSettingsView(row: Record<string, unknown> | null): Record<string, unknown> {
  const r = row ?? {}
  const ov = parseAiOverrides(r.overrides)
  const pins = parsePins(r.mcp_pins)
  return {
    rulesOff: AI_RULE_ID_LIST.filter((id) => ov.rules?.[id]?.enabled === false).map((id) => ({ ruleId: id, reason: ov.rules?.[id]?.reason ?? null })),
    accepted: ov.accepted ?? [],
    pinnedTools: Object.keys(pins).length,
    updatedAt: typeof r.updated_at === 'string' ? r.updated_at : null,
  }
}

async function getScan(c: Context, deps: AiScanRouteDeps): Promise<Response> {
  const db = deps.getServiceClient()
  const a = await access(c, deps, db, c.req.param('id') ?? '')
  if (a instanceof Response) return a
  const [runs, reports, settings, repo] = await Promise.all([
    db.from('ai_scan_runs').select('id, origin, trigger, status, commit_sha, started_at, finished_at, summary, error').eq('project_id', a.projectId).order('started_at', { ascending: false }).limit(10),
    db.from('reports').select('id, status, severity, summary, pattern_key, environment, custom_metadata, fixed_at, created_at, updated_at').eq('project_id', a.projectId).eq('source', AI_SCAN_SOURCE).is('parent_report_id', null).order('created_at', { ascending: false }).limit(300),
    db.from('ai_scan_settings').select('overrides, mcp_pins, updated_at').eq('project_id', a.projectId).maybeSingle(),
    db.from('project_repos').select('repo_url').eq('project_id', a.projectId).eq('is_primary', true).maybeSingle(),
  ])
  if (tablesMissing(runs.error) || tablesMissing(settings.error)) return c.json({ ok: true, data: { available: false } })
  if (runs.error || reports.error) return jsonError(c, 'DB_ERROR', 'Could not read the AI and agents scan.', 500)
  const rows = (runs.data ?? []) as Array<Record<string, unknown>>
  const nowMs = deps.now().getTime()
  const running = rows.some((r) => r.status === 'running' && nowMs - Date.parse(String(r.started_at)) < AI_RUN_STALE_MS)
  const last = rows.find((r) => r.status === 'done') ?? null
  const lastProblem = rows.find((r) => r.status === 'error' || r.status === 'not_connected')
  const seen = new Set<string>()
  const reportRows = (reports.data ?? []) as Array<Record<string, unknown>>
  const openIds = reportRows.filter((r) => r.status === 'reopened' || (AI_OPEN_STATUSES as readonly string[]).includes(String(r.status))).map((r) => String(r.id))
  const inFlight = await (deps.beingFixed ?? reportsBeingFixed)(db, a.projectId, openIds, deps.now()).catch(() => new Set<string>())
  const findings = (reportRows as Array<Record<string, unknown>>)
    .filter((r) => {
      const k = String(r.pattern_key ?? r.id)
      if (seen.has(k)) return false
      seen.add(k)
      return true
    })
    .map((r) => {
      const meta = ((r.environment ?? {}) as { aiScan?: { ruleId?: string; scanner?: string; file?: string; line?: number; owasp?: string[]; title?: string; why?: string; fix?: string; kinds?: unknown } }).aiScan ?? {}
      const cm = (r.custom_metadata ?? {}) as { resolution?: { kind?: string; proof?: string; at?: string }; ai_scan?: { live?: string; checkedAt?: string }; regressed?: { newKinds?: unknown } }
      const resolution = cm.resolution ?? null
      const stillOpenAt = cm.ai_scan?.live === 'still_open' ? cm.ai_scan.checkedAt ?? null : null
      const ruleId = (AI_RULE_ID_LIST as readonly string[]).includes(meta.ruleId ?? '') ? meta.ruleId! : null
      return {
        reportId: r.id,
        key: r.pattern_key,
        ruleId,
        // The rule's words were stored with the report (record.ts), so this route needs no rule table.
        title: meta.title ?? r.summary,
        why: meta.why ?? null,
        fix: meta.fix ?? null,
        severity: r.severity,
        scanner: meta.scanner ?? null,
        file: meta.file ?? null,
        line: meta.line ?? null,
        owasp: owaspIds2026(meta.owasp),
        state: reportState(String(r.status), resolution?.kind ?? null, { fixedAt: (r.fixed_at as string | null) ?? null, stillOpenAt }, inFlight.has(String(r.id))),
        proof: resolution?.kind === 'ai_rescan' || resolution?.kind === 'ai_probe' ? resolution.proof ?? null : null,
        updatedAt: r.updated_at,
        // Endpoint probes: the kinds of instruction the finding is about, and the ones that opened it again.
        kinds: injectionKinds(meta.kinds),
        newKinds: injectionKinds(cm.regressed?.newKinds),
      }
    })
  return c.json({
    ok: true,
    data: {
      available: true,
      githubConnected: Boolean((repo.data as { repo_url?: string | null } | null)?.repo_url),
      running,
      lastRun: last ? { id: last.id, origin: last.origin, trigger: last.trigger, commitSha: last.commit_sha, startedAt: last.started_at, finishedAt: last.finished_at, summary: last.summary } : null,
      lastProblem: lastProblem && (!last || Date.parse(String(lastProblem.started_at)) > Date.parse(String(last.started_at))) ? { status: lastProblem.status, error: lastProblem.error, at: lastProblem.started_at } : null,
      findings,
      settings: aiSettingsView(settings.data as Record<string, unknown> | null),
    },
  })
}

async function startScan(c: Context, deps: AiScanRouteDeps): Promise<Response> {
  const db = deps.getServiceClient()
  const a = await access(c, deps, db, c.req.param('id') ?? '')
  if (a instanceof Response) return a
  const viewer = denyViewerWrite(c, a.role, 'start an AI and agents scan')
  if (viewer) return viewer
  const frozen = await loadFreezeRefusal(c, deps.loadFrozen)
  if (frozen) return frozen
  const body = (await c.req.json().catch(() => ({}))) as { reportId?: unknown }
  const reportId = typeof body?.reportId === 'string' ? body.reportId : null
  if (reportId !== null) {
    if (!UUID_RE.test(reportId)) return jsonError(c, 'VALIDATION_ERROR', 'reportId must be a uuid', 400)
    const { data: r } = await db.from('reports').select('id, source').eq('id', reportId).eq('project_id', a.projectId).maybeSingle()
    if (!r || (r as { source?: string }).source !== AI_SCAN_SOURCE) return jsonError(c, 'NOT_FOUND', 'No AI and agents finding with that id in this project.', 404)
  }
  const { data: repo } = await db.from('project_repos').select('repo_url').eq('project_id', a.projectId).eq('is_primary', true).maybeSingle()
  if (!(repo as { repo_url?: string | null } | null)?.repo_url) {
    return jsonError(c, 'NOT_CONNECTED', 'Connect a GitHub repo first, or run npx mushi-mushi security scan --push in your repo.', 409)
  }
  const { data: active, error: actErr } = await db.from('ai_scan_runs').select('id, started_at').eq('project_id', a.projectId).eq('status', 'running').order('started_at', { ascending: false }).limit(1)
  if (tablesMissing(actErr)) return jsonError(c, 'NOT_SET_UP', 'The AI and agents scan is not set up on this server yet.', 503)
  const nowMs = deps.now().getTime()
  const live = ((active ?? []) as Array<{ started_at: string }>).find((r) => nowMs - Date.parse(r.started_at) < AI_RUN_STALE_MS)
  if (live) {
    c.header('Retry-After', '60')
    return jsonError(c, 'RUN_IN_PROGRESS', 'A scan of this app is running. Its result appears here when it finishes.', 409)
  }
  const rate = await deps.claimRateLimit(db as never, `project:${a.projectId}:ai_scan`, AI_SCANS_PER_HOUR, 3600)
  if (!rate.allowed) {
    c.header('Retry-After', String(rate.retryAfterSec ?? 3600))
    return jsonError(c, 'RATE_LIMITED', `An app can be scanned ${AI_SCANS_PER_HOUR} times an hour.`, 429)
  }
  const trigger: AiScanInvokeTrigger = c.get('authMethod') === 'apiKey' ? 'mcp' : 'manual'
  const { data: run, error } = await db.from('ai_scan_runs').insert({ project_id: a.projectId, origin: 'github', trigger, status: 'running', started_at: deps.now().toISOString() }).select('id').maybeSingle()
  if (error || !run) return jsonError(c, 'DB_ERROR', 'Could not start the scan.', 500)
  const runId = (run as { id: string }).id
  deps.invoke(a.projectId, trigger, runId)
  return c.json({ ok: true, data: { queued: true, projectId: a.projectId, runId, reportId, startedAt: deps.now().toISOString() } }, 202)
}

/** Newest rows read for the token report; the report says when it is a sample. */
export const TOKEN_REPORT_MAX_ROWS = 10_000

async function getTokens(c: Context, deps: AiScanRouteDeps): Promise<Response> {
  const db = deps.getServiceClient()
  const a = await access(c, deps, db, c.req.param('id') ?? '')
  if (a instanceof Response) return a
  const days = Math.min(90, Math.max(1, Number.parseInt(c.req.query('days') ?? '30', 10) || 30))
  const since = new Date(deps.now().getTime() - days * 86_400_000).toISOString()
  const rows: LlmRow[] = []
  for (let from = 0; from < TOKEN_REPORT_MAX_ROWS; from += 1000) {
    const { data, error } = await db
      .from('llm_invocations')
      .select('stage, function_name, used_model, status, input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens, cost_usd')
      .eq('project_id', a.projectId)
      .gte('created_at', since)
      .order('created_at', { ascending: false })
      .range(from, from + 999)
    if (error) return jsonError(c, 'DB_ERROR', 'Could not read the model calls.', 500)
    const page = (data ?? []) as LlmRow[]
    rows.push(...page)
    if (page.length < 1000) break
  }
  return c.json({ ok: true, data: { days, sampled: rows.length >= TOKEN_REPORT_MAX_ROWS, ...tokenReport(rows) } })
}

const settingsSchema = z.object({
  overrides: z.object({
    rules: boundedRecord(z.string().max(100), z.object({ enabled: z.boolean().optional(), reason: z.string().max(300).optional() }), 100).optional(),
    accepted: boundedArray(z.object({ key: z.string().min(8).max(300), reason: z.string().max(300).optional(), at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), kinds: boundedArray(z.enum(INJECTION_KINDS), 2).optional() }), 500).optional(),
  }).optional(),
  // 'latest': the MCP tools the latest CLI run listed become the approved pins.
  approveTools: z.literal('latest').optional(),
})

async function fileListed(c: Context, deps: AiScanRouteDeps): Promise<Response> {
  const db = deps.getServiceClient()
  const a = await access(c, deps, db, c.req.param('id') ?? '')
  if (a instanceof Response) return a
  const viewer = denyViewerWrite(c, a.role, 'file a finding to fix')
  if (viewer) return viewer
  const body = (await c.req.json().catch(() => null)) as { key?: unknown } | null
  const key = typeof body?.key === 'string' ? body.key.trim() : ''
  if (!key.startsWith('ai_scan:') || key.length > 300) return jsonError(c, 'VALIDATION_ERROR', 'key must be a finding key from the last scan.', 400)
  let out: { reportId: string }
  try {
    out = await deps.fileListed(db, a.projectId, key)
  } catch (e) {
    return jsonError(c, 'NOT_FILED', e instanceof Error ? e.message.slice(0, 200) : 'The finding could not be filed.', 409)
  }
  await deps.logAudit(db as never, a.projectId, c.get('userId') as string, 'report.created', 'reports', out.reportId, { from: 'ai_scan_worth_a_look', key }).catch((e) => {
    log.child('ai-scan').error('finding filed without an audit row', { projectId: a.projectId, err: String((e as Error)?.message ?? e).slice(0, 200) })
  })
  return c.json({ ok: true, data: out })
}

async function putSettings(c: Context, deps: AiScanRouteDeps): Promise<Response> {
  const db = deps.getServiceClient()
  const a = await access(c, deps, db, c.req.param('id') ?? '')
  if (a instanceof Response) return a
  const viewer = denyViewerWrite(c, a.role, 'change the AI and agents scan settings')
  if (viewer) return viewer
  const parsed = settingsSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return jsonError(c, 'VALIDATION_ERROR', parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '), 400)
  const body = parsed.data
  const nowIso = deps.now().toISOString()
  const patch: Record<string, unknown> = { project_id: a.projectId, updated_at: nowIso, updated_by: c.get('userId') ?? null }
  const audit: Record<string, unknown> = {}
  if (body.overrides) {
    const ov = parseAiOverrides(body.overrides)
    patch.overrides = ov
    audit.rulesOff = AI_RULE_ID_LIST.filter((id) => ov.rules?.[id]?.enabled === false)
    audit.accepted = (ov.accepted ?? []).map((x) => x.key).slice(0, 50)
  }
  if (body.approveTools === 'latest') {
    const { data: runs } = await db.from('ai_scan_runs').select('summary').eq('project_id', a.projectId).eq('status', 'done').eq('origin', 'cli').order('started_at', { ascending: false }).limit(5)
    const hashes = ((runs ?? []) as Array<{ summary?: { toolHashes?: Record<string, string> | null } }>).find((r) => r.summary?.toolHashes)?.summary?.toolHashes ?? null
    if (!hashes) return jsonError(c, 'NOTHING_TO_APPROVE', 'No CLI run listed MCP tools yet. Run npx mushi-mushi security scan --list-tools --push first.', 409)
    const pins = parsePins({ pins: hashes })
    patch.mcp_pins = { pins, approvedAt: nowIso, approvedBy: c.get('userId') ?? null }
    audit.approvedTools = Object.keys(pins).length
  }
  const { data, error } = await db.from('ai_scan_settings').upsert(patch, { onConflict: 'project_id' }).select('overrides, mcp_pins, updated_at').maybeSingle()
  if (error) return jsonError(c, tablesMissing(error) ? 'NOT_SET_UP' : 'DB_ERROR', 'Could not save the AI and agents scan settings.', tablesMissing(error) ? 503 : 500)
  await deps.logAudit(db as never, a.projectId, c.get('userId') as string, 'settings.updated', 'ai_scan_settings', a.projectId, audit).catch((e) => {
    log.child('ai-scan').error('ai scan settings changed without an audit row', { projectId: a.projectId, err: String((e as Error)?.message ?? e).slice(0, 200) })
  })
  return c.json({ ok: true, data: aiSettingsView(data as Record<string, unknown> | null) })
}

const scannerCounts = z.object({ agent_rules: z.number().int().min(0).max(1_000_000), mcp_config: z.number().int().min(0).max(1_000_000), llm_calls: z.number().int().min(0).max(1_000_000) })
const pushSchema = z.object({
  projectId: z.string().regex(UUID_RE).optional(),
  commitSha: z.string().regex(/^[0-9a-f]{7,64}$/i).nullable().optional(),
  scanned: scannerCounts,
  complete: z.object({ agent_rules: z.boolean(), mcp_config: z.boolean(), llm_calls: z.boolean() }),
  modelCallFiles: z.number().int().min(0).max(1_000_000),
  findings: boundedArray(z.object({
    ruleId: z.string().max(60),
    file: z.string().min(1).max(300),
    line: z.number().int().min(0).max(10_000_000),
    subject: z.string().max(200),
    message: z.string().max(600),
  }), 2000),
  toolHashes: boundedRecord(z.string().min(3).max(200), z.string().regex(/^[a-f0-9]{16,128}$/), AI_MAX_PINS).nullable().optional(),
  notChecked: boundedArray(z.string().max(300), 20).optional(),
})

async function ingest(c: Context, deps: AiScanRouteDeps): Promise<Response> {
  const parsed = pushSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return jsonError(c, 'VALIDATION_ERROR', parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ').slice(0, 500), 400)
  const body = parsed.data
  const keyProject = c.get('projectId') as string | null | undefined
  const projectId = keyProject ?? body.projectId ?? ''
  if (!projectId) return jsonError(c, 'PROJECT_REQUIRED', 'Use a key bound to one project, or send projectId.', 400)
  const db = deps.getServiceClient()
  const a = await access(c, deps, db, projectId)
  if (a instanceof Response) return a
  const viewer = denyViewerWrite(c, a.role, 'push an AI and agents scan')
  if (viewer) return viewer
  const rate = await deps.claimRateLimit(db as never, `project:${a.projectId}:ai_scan_push`, AI_PUSHES_PER_HOUR, 3600)
  if (!rate.allowed) {
    c.header('Retry-After', String(rate.retryAfterSec ?? 3600))
    return jsonError(c, 'RATE_LIMITED', `At most ${AI_PUSHES_PER_HOUR} scans a project an hour.`, 429)
  }
  try {
    const data = await deps.recordPush(db, a.projectId, {
      commitSha: body.commitSha ?? null,
      scanned: body.scanned,
      complete: body.complete,
      modelCallFiles: body.modelCallFiles,
      findings: body.findings,
      toolHashes: body.toolHashes ?? null,
      notChecked: body.notChecked ?? [],
    })
    return c.json({ ok: true, data })
  } catch (err) {
    const message = String((err as Error)?.message ?? err)
    if (message === 'NOT_SET_UP' || tablesMissing({ message })) return jsonError(c, 'NOT_SET_UP', 'The AI and agents scan is not set up on this server yet.', 503)
    log.child('ai-scan').error('ai scan push failed', { projectId: a.projectId, err: message.slice(0, 300) })
    return jsonError(c, 'AI_SCAN_FAILED', 'The scan could not be stored. Try again in a minute.', 500)
  }
}
