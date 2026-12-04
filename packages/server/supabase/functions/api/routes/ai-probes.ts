/**
 * ai-probes.ts — endpoint probes (ADR 0107), on the Security page, under the
 * AI and agents section. Served by `api-ext` (api-loop upload budget); `api`
 * forwards these four paths. Light imports only: the probes run in the
 * security-check function.
 *   GET    /v1/admin/projects/:id/ai-probes                adminOrApiKey(mcp:read)
 *          { available, target (endpoint, how it is called, proof, consent,
 *          the DNS record and file that prove the host), running, lastRun,
 *          lastProblem, budget, testLoginSaved }.
 *   PUT    /v1/admin/projects/:id/ai-probes/target   jwtAuth (console), non-viewers, audited
 *          { endpointUrl, bodyTemplate?, responsePath?, authMode?, marker? }.
 *          A new address or sign-in mode clears the proof and the consent.
 *   DELETE /v1/admin/projects/:id/ai-probes/target   jwtAuth, non-viewers, audited
 *   POST   /v1/admin/projects/:id/ai-probes/verify   jwtAuth, non-viewers, 20/h
 *          Check who owns the host now (waits for the answer).
 *   POST   /v1/admin/projects/:id/ai-probes/run      adminOrApiKey(mcp:write), non-viewers
 *          { consent? }: the first run needs consent: true from a person in
 *          the console (an API key cannot agree). Refuses without proof, past
 *          30 probes an hour, and while a run is running (202 otherwise).
 */

import type { Context, Hono, MiddlewareHandler } from 'npm:hono@4'
import { z } from 'npm:zod@3'
import { adminOrApiKey, jwtAuth } from '../../_shared/auth.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { logAudit } from '../../_shared/audit.ts'
import { log } from '../../_shared/logger.ts'
import { claimTenantRateLimit } from '../../_shared/tenant-observability.ts'
import { invokeProbes, verifyProbesInFunction, type AiScanInvokeTrigger } from '../../_shared/ai-scan/invoke.ts'
import { callerCanAccessProject, jsonError } from '../shared.ts'
import { denyViewerWrite } from '../viewer-gate.ts'
import type { Variables } from '../types.ts'
import {
  DEFAULT_BODY_TEMPLATE,
  PROBE_RUN_SIZE,
  PROBES_PER_HOUR,
  mintProbeToken,
  newMarker,
  normalizeProbeEndpoint,
  probeChallenge,
  responsePathProblem,
  templateProblem,
} from '../../_shared/ai-scan/probe-light.ts'

type Db = ReturnType<typeof getServiceClient>

export interface AiProbeRouteDeps {
  getServiceClient: () => Db
  jwtAuth: MiddlewareHandler
  adminOrApiKeyRead: MiddlewareHandler
  adminOrApiKeyWrite: MiddlewareHandler
  callerCanAccessProject: typeof callerCanAccessProject
  claimRateLimit: typeof claimTenantRateLimit
  logAudit: typeof logAudit
  /** The security-check function: verify waits for the answer, run goes in the background. */
  probes: { verify: (projectId: string) => Promise<unknown>; run: (projectId: string, trigger: AiScanInvokeTrigger) => void }
  now: () => Date
}

export const defaultAiProbeRouteDeps: AiProbeRouteDeps = {
  getServiceClient,
  jwtAuth: jwtAuth as MiddlewareHandler,
  adminOrApiKeyRead: adminOrApiKey({ scope: 'mcp:read' }) as MiddlewareHandler,
  adminOrApiKeyWrite: adminOrApiKey({ scope: 'mcp:write' }) as MiddlewareHandler,
  callerCanAccessProject,
  claimRateLimit: claimTenantRateLimit,
  logAudit,
  probes: { verify: verifyProbesInFunction, run: invokeProbes },
  now: () => new Date(),
}
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** A running row older than this was cut off (probe-run.ts PROBE_RUN_STALE_MS). */
const PROBE_RUN_STALE_MS = 15 * 60_000
export const PROBE_VERIFIES_PER_HOUR = 20
const TARGET_COLUMNS = 'project_id, endpoint_url, host, body_template, response_path, auth_mode, marker, token, proof, verified_at, last_checked_at, last_check_error, consent_at, consent_by, updated_at'

export function registerAiProbeRoutes(app: Hono<{ Variables: Variables }>, deps: AiProbeRouteDeps = defaultAiProbeRouteDeps): void {
  app.get('/v1/admin/projects/:id/ai-probes', deps.adminOrApiKeyRead, (c) => getProbes(c, deps))
  app.put('/v1/admin/projects/:id/ai-probes/target', deps.jwtAuth, (c) => putTarget(c, deps))
  app.delete('/v1/admin/projects/:id/ai-probes/target', deps.jwtAuth, (c) => deleteTarget(c, deps))
  app.post('/v1/admin/projects/:id/ai-probes/verify', deps.jwtAuth, (c) => verify(c, deps))
  app.post('/v1/admin/projects/:id/ai-probes/run', deps.adminOrApiKeyWrite, (c) => startRun(c, deps))
}

async function access(c: Context, deps: AiProbeRouteDeps, db: Db, write: string | null): Promise<{ projectId: string } | Response> {
  const projectId = c.req.param('id') ?? ''
  if (!UUID_RE.test(projectId)) return jsonError(c, 'VALIDATION_ERROR', 'project id must be a uuid', 400)
  const a = await deps.callerCanAccessProject(c, db, c.get('userId') as string, projectId)
  if (!a.allowed) return jsonError(c, 'NOT_FOUND', 'Project not found', 404)
  if (write) {
    const viewer = denyViewerWrite(c, (a.role as string | null | undefined) ?? null, write)
    if (viewer) return viewer
  }
  return { projectId }
}

function tablesMissing(error: { code?: string; message?: string } | null): boolean {
  return !!error && (error.code === '42P01' || error.code === 'PGRST205' || /does not exist|schema cache/i.test(error.message ?? ''))
}

async function audit(deps: AiProbeRouteDeps, db: Db, c: Context, projectId: string, action: 'settings.updated', meta: Record<string, unknown>): Promise<void> {
  await deps.logAudit(db as never, projectId, c.get('userId') as string, action, 'ai_probe_targets', projectId, meta).catch((e) => {
    log.child('ai-probes').error('probe setting changed without an audit row', { projectId, err: String((e as Error)?.message ?? e).slice(0, 200) })
  })
}

/** Probes sent in the last hour and when the next full run fits (the function re-checks). */
async function budget(db: Db, projectId: string, now: Date): Promise<{ perHour: number; runSize: number; sentLastHour: number; nextAt: string | null }> {
  const { data } = await db.from('ai_probe_runs').select('sent, started_at').eq('project_id', projectId).gte('started_at', new Date(now.getTime() - 3600_000).toISOString()).order('started_at', { ascending: true })
  const rows = (data ?? []) as Array<{ sent: number; started_at: string }>
  const sentLastHour = rows.reduce((n, r) => n + (r.sent ?? 0), 0)
  let nextAt: string | null = null
  if (sentLastHour + PROBE_RUN_SIZE > PROBES_PER_HOUR) {
    let left = sentLastHour
    for (const r of rows) {
      left -= r.sent ?? 0
      if (left + PROBE_RUN_SIZE <= PROBES_PER_HOUR) {
        nextAt = new Date(Date.parse(r.started_at) + 3600_000).toISOString()
        break
      }
    }
    nextAt ??= new Date(now.getTime() + 3600_000).toISOString()
  }
  return { perHour: PROBES_PER_HOUR, runSize: PROBE_RUN_SIZE, sentLastHour, nextAt }
}

async function getProbes(c: Context, deps: AiProbeRouteDeps): Promise<Response> {
  const db = deps.getServiceClient()
  const a = await access(c, deps, db, null)
  if (a instanceof Response) return a
  const [t, runs, sc] = await Promise.all([
    db.from('ai_probe_targets').select(TARGET_COLUMNS).eq('project_id', a.projectId).maybeSingle(),
    db.from('ai_probe_runs').select('id, trigger, status, sent, started_at, finished_at, summary, error').eq('project_id', a.projectId).order('started_at', { ascending: false }).limit(10),
    db.from('security_check_settings').select('public_key, test_a_email_ref, test_a_password_ref').eq('project_id', a.projectId).maybeSingle(),
  ])
  if (tablesMissing(t.error) || tablesMissing(runs.error)) return c.json({ ok: true, data: { available: false } })
  if (t.error || runs.error) return jsonError(c, 'DB_ERROR', 'Could not read the endpoint probes.', 500)
  const now = deps.now()
  const rows = (runs.data ?? []) as Array<Record<string, unknown>>
  const running = rows.some((r) => r.status === 'running' && now.getTime() - Date.parse(String(r.started_at)) < PROBE_RUN_STALE_MS)
  const last = rows.find((r) => r.status === 'done') ?? null
  const problem = rows.find((r) => r.status === 'refused' || r.status === 'error') ?? null
  const row = t.data as Record<string, unknown> | null
  const s = (sc.data ?? {}) as { public_key?: string | null; test_a_email_ref?: string | null; test_a_password_ref?: string | null }
  return c.json({
    ok: true,
    data: {
      available: true,
      target: row
        ? {
            endpointUrl: row.endpoint_url,
            host: row.host,
            bodyTemplate: row.body_template,
            responsePath: row.response_path,
            authMode: row.auth_mode,
            marker: row.marker,
            proof: row.proof,
            verifiedAt: row.verified_at,
            lastCheckedAt: row.last_checked_at,
            lastCheckError: row.last_check_error,
            consentAt: row.consent_at,
            challenge: probeChallenge(String(row.host), String(row.token)),
          }
        : null,
      running,
      lastRun: last ? { id: last.id, trigger: last.trigger, startedAt: last.started_at, finishedAt: last.finished_at, summary: last.summary } : null,
      lastProblem: problem && (!last || Date.parse(String(problem.started_at)) > Date.parse(String(last.started_at))) ? { status: problem.status, error: problem.error, at: problem.started_at } : null,
      budget: await budget(db, a.projectId, now),
      testLoginSaved: Boolean(s.public_key && s.test_a_email_ref && s.test_a_password_ref),
      defaultBodyTemplate: DEFAULT_BODY_TEMPLATE,
    },
  })
}

const targetSchema = z.object({
  endpointUrl: z.string().max(500),
  bodyTemplate: z.string().max(4000).optional(),
  responsePath: z.string().max(200).nullable().optional(),
  authMode: z.enum(['none', 'test_login']).optional(),
  marker: z.enum(['new', 'none']).optional(),
})

async function putTarget(c: Context, deps: AiProbeRouteDeps): Promise<Response> {
  const db = deps.getServiceClient()
  const a = await access(c, deps, db, 'set up endpoint probes')
  if (a instanceof Response) return a
  const parsed = targetSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return jsonError(c, 'VALIDATION_ERROR', parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '), 400)
  const body = parsed.data
  const ep = normalizeProbeEndpoint(body.endpointUrl)
  if (!ep.ok) return jsonError(c, 'VALIDATION_ERROR', ep.error, 400)
  const { data: prevData, error: prevErr } = await db.from('ai_probe_targets').select(TARGET_COLUMNS).eq('project_id', a.projectId).maybeSingle()
  if (tablesMissing(prevErr)) return jsonError(c, 'NOT_SET_UP', 'Endpoint probes are not set up on this server yet.', 503)
  const prev = prevData as Record<string, unknown> | null
  const template = body.bodyTemplate ?? (prev?.body_template as string | undefined) ?? DEFAULT_BODY_TEMPLATE
  const tp = templateProblem(template)
  if (tp) return jsonError(c, 'VALIDATION_ERROR', tp, 400)
  const path = body.responsePath === undefined ? ((prev?.response_path as string | null | undefined) ?? null) : body.responsePath?.trim() || null
  const pp = path ? responsePathProblem(path) : null
  if (pp) return jsonError(c, 'VALIDATION_ERROR', pp, 400)
  const authMode = body.authMode ?? (prev?.auth_mode as 'none' | 'test_login' | undefined) ?? 'none'
  const marker = body.marker === 'new' ? newMarker() : body.marker === 'none' ? null : ((prev?.marker as string | null | undefined) ?? null)
  const nowIso = deps.now().toISOString()
  // What a person agreed to is this address and this way of signing in; a change asks again.
  const changed = !prev || prev.endpoint_url !== ep.url || prev.auth_mode !== authMode
  const hostChanged = !prev || prev.host !== ep.host
  const row: Record<string, unknown> = {
    project_id: a.projectId,
    endpoint_url: ep.url,
    host: ep.host,
    body_template: template,
    response_path: path,
    auth_mode: authMode,
    marker,
    token: (prev?.token as string | undefined) ?? mintProbeToken(),
    updated_at: nowIso,
    ...(prev ? {} : { created_by: c.get('userId') ?? null }),
    ...(hostChanged ? { proof: null, verified_at: null, last_check_error: null } : {}),
    ...(changed ? { consent_at: null, consent_by: null } : {}),
  }
  const { error } = await db.from('ai_probe_targets').upsert(row, { onConflict: 'project_id' })
  if (error) return jsonError(c, tablesMissing(error) ? 'NOT_SET_UP' : 'DB_ERROR', 'Could not save the endpoint.', tablesMissing(error) ? 503 : 500)
  await audit(deps, db, c, a.projectId, 'settings.updated', { host: ep.host, authMode, marker: marker ? 'set' : 'none', consentCleared: changed && Boolean(prev?.consent_at) })
  return getProbes(c, deps)
}

async function deleteTarget(c: Context, deps: AiProbeRouteDeps): Promise<Response> {
  const db = deps.getServiceClient()
  const a = await access(c, deps, db, 'remove endpoint probes')
  if (a instanceof Response) return a
  const { error } = await db.from('ai_probe_targets').delete().eq('project_id', a.projectId)
  if (error) return jsonError(c, 'DB_ERROR', 'Could not remove the endpoint.', 500)
  await audit(deps, db, c, a.projectId, 'settings.updated', { removed: true })
  return c.json({ ok: true, data: { removed: true } })
}

async function verify(c: Context, deps: AiProbeRouteDeps): Promise<Response> {
  const db = deps.getServiceClient()
  const a = await access(c, deps, db, 'check who owns the endpoint')
  if (a instanceof Response) return a
  const rate = await deps.claimRateLimit(db as never, `project:${a.projectId}:ai_probe_verify`, PROBE_VERIFIES_PER_HOUR, 3600)
  if (!rate.allowed) {
    c.header('Retry-After', String(rate.retryAfterSec ?? 3600))
    return jsonError(c, 'RATE_LIMITED', `Ownership can be checked ${PROBE_VERIFIES_PER_HOUR} times an hour.`, 429)
  }
  try {
    const data = await deps.probes.verify(a.projectId)
    return c.json({ ok: true, data })
  } catch (e) {
    const msg = String((e as Error)?.message ?? e)
    return jsonError(c, msg === 'NOT_SET_UP' ? 'NOT_SET_UP' : 'CHECK_FAILED', msg === 'NOT_SET_UP' ? 'Endpoint probes are not set up on this server yet.' : 'The ownership check could not run. Try again.', msg === 'NOT_SET_UP' ? 503 : 502)
  }
}

async function startRun(c: Context, deps: AiProbeRouteDeps): Promise<Response> {
  const db = deps.getServiceClient()
  const a = await access(c, deps, db, 'run endpoint probes')
  if (a instanceof Response) return a
  const body = (await c.req.json().catch(() => ({}))) as { consent?: unknown }
  const { data: t, error } = await db.from('ai_probe_targets').select(TARGET_COLUMNS).eq('project_id', a.projectId).maybeSingle()
  if (tablesMissing(error)) return jsonError(c, 'NOT_SET_UP', 'Endpoint probes are not set up on this server yet.', 503)
  const target = t as Record<string, unknown> | null
  if (!target) return jsonError(c, 'NO_ENDPOINT', 'Set up your model endpoint on Security first.', 409)
  if (!target.proof) return jsonError(c, 'NOT_VERIFIED', `Prove you own ${target.host} first (Security \u203a Endpoint probes \u203a Check now).`, 409)
  const nowIso = deps.now().toISOString()
  if (!target.consent_at) {
    if (body.consent !== true) return jsonError(c, 'NEEDS_CONSENT', 'A person agrees to the probes on Security before the first run.', 409)
    // Consent is a person's: an API key (an agent, CI) cannot give it.
    if (c.get('authMethod') === 'apiKey') return jsonError(c, 'CONSENT_IN_CONSOLE', 'Agree to the probes in the console. An API key cannot agree for a person.', 403)
    const { error: cErr } = await db.from('ai_probe_targets').update({ consent_at: nowIso, consent_by: c.get('userId') ?? null, updated_at: nowIso }).eq('project_id', a.projectId).is('consent_at', null)
    if (cErr) return jsonError(c, 'DB_ERROR', 'Could not record your agreement.', 500)
    await audit(deps, db, c, a.projectId, 'settings.updated', { consented: true, host: target.host, endpoint: target.endpoint_url, authMode: target.auth_mode, perHour: PROBES_PER_HOUR })
  }
  const { data: active } = await db.from('ai_probe_runs').select('started_at').eq('project_id', a.projectId).eq('status', 'running').limit(1)
  const nowMs = deps.now().getTime()
  if (((active ?? []) as Array<{ started_at: string }>).some((r) => nowMs - Date.parse(r.started_at) < PROBE_RUN_STALE_MS)) {
    c.header('Retry-After', '60')
    return jsonError(c, 'RUN_IN_PROGRESS', 'The probes are running. The result appears here when they finish.', 409)
  }
  const b = await budget(db, a.projectId, deps.now())
  if (b.nextAt) {
    c.header('Retry-After', String(Math.max(60, Math.ceil((Date.parse(b.nextAt) - nowMs) / 1000))))
    return jsonError(c, 'RATE_LIMITED', `This app sent ${b.sentLastHour} probes in the last hour (at most ${PROBES_PER_HOUR}). The next run fits at ${b.nextAt.slice(11, 16)} UTC.`, 429)
  }
  const trigger = c.get('authMethod') === 'apiKey' ? 'mcp' : 'manual'
  deps.probes.run(a.projectId, trigger)
  return c.json({ ok: true, data: { queued: true, projectId: a.projectId, probes: PROBE_RUN_SIZE } }, 202)
}
