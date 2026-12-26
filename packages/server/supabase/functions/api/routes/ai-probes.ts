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
 *          { endpointUrl, bodyTemplate?, responsePath?, authMode?, marker?,
 *          dailyLimit?, headers? }. A new address or sign-in mode, or a new or
 *          changed credential header, clears the consent; a new host clears the
 *          proof. Any change drops a round waiting for the next day. Header
 *          values go to Vault; every answer shows names only.
 *   DELETE /v1/admin/projects/:id/ai-probes/target   jwtAuth, non-viewers, audited
 *   POST   /v1/admin/projects/:id/ai-probes/verify   jwtAuth, non-viewers, 20/h
 *          Check who owns the host now (waits for the answer).
 *   POST   /v1/admin/projects/:id/ai-probes/qa-mailbox/code   jwtAuth, owners and admins, 20/h, audited
 *          ADR 0114: Mushi asks the app's proved project for a sign-in code for
 *          the QA address and shows the code that arrives (or, when the app just
 *          sent one, the one from the last 2 minutes), so a person can sign in
 *          once as the QA user. Runs in the security-check function. The code is
 *          shown, never stored or audited. A refusal the check finished (the
 *          app, the token, the mail) is 409; only the mailbox being down, or
 *          the check not answering, is 502.
 *   POST   /v1/admin/projects/:id/ai-probes/run      adminOrApiKey(mcp:write), non-viewers
 *          { consent?, company?, authorised? }: the first run needs consent: true,
 *          the company or person that runs the app, and authorised: true, from
 *          a person in the console (an API key cannot agree). Refuses without proof, past
 *          30 probes an hour, and while a run is running (202 otherwise).
 */

import type { Context, Hono, MiddlewareHandler } from 'npm:hono@4'
import { z } from 'npm:zod@3'
import { adminOrApiKey, jwtAuth } from '../../_shared/auth.ts'
import { boundedArray } from '../../_shared/bounded-array.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { logAudit } from '../../_shared/audit.ts'
import { log } from '../../_shared/logger.ts'
import { claimTenantRateLimit } from '../../_shared/tenant-observability.ts'
import { storeSettingsSecret } from '../../_shared/settings-secrets.ts'
import { invokeProbes, qaCodeInFunction, verifyProbesInFunction, type ProbeInvokeTrigger } from '../../_shared/ai-scan/invoke.ts'
import { callerCanAccessProject, jsonError } from '../shared.ts'
import { mintQaLocal, qaAddress, qaMailDomain } from '../../_shared/ai-scan/qa-mail.ts'
import { denyViewerWrite } from '../viewer-gate.ts'
import { parseAiOverrides } from '../../_shared/ai-scan/settings.ts'
import type { Variables } from '../types.ts'
import { owaspIds2026 } from '../../_shared/ai-scan/owasp.ts'
import { retryAfter } from '../../_shared/retry-after.ts'
import {
  DEFAULT_BODY_TEMPLATE,
  MAX_PROBE_DAILY_LIMIT,
  MAX_PROBE_HEADERS,
  MAX_PROBE_HEADER_VALUE,
  PROBE_RUN_SIZE,
  PROBES_PER_HOUR,
  acceptanceCovers,
  kindsThrough,
  reportKinds,
  mintProbeToken,
  newMarker,
  normalizeProbeEndpoint,
  probeChallenge,
  probeHeadersProblem,
  probesAgreed,
  responsePathProblem,
  utcDayStart,
  templateProblem,
  withCurrentRuleStates,
  withInjectionWords,
  withTestedCounts,
  PROBE_TO_FIX_STATES,
  type ProbeAuthMode,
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
  probes: { verify: (projectId: string) => Promise<unknown>; run: (projectId: string, trigger: ProbeInvokeTrigger) => void; qaCode: (projectId: string) => Promise<unknown> }
  /** Extra header values go to Vault; the row keeps the `vault://` ref. */
  storeSecret: typeof storeSettingsSecret
  /** Mushi's QA mailbox (ADR 0114): the receiving domain, or null when it is not set up here. */
  qaMail: { domain: () => string | null }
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
  probes: { verify: verifyProbesInFunction, run: invokeProbes, qaCode: qaCodeInFunction },
  storeSecret: storeSettingsSecret,
  qaMail: {
    domain: () => ((Deno.env.get('RESEND_RECEIVING_API_KEY')?.trim() || Deno.env.get('RESEND_API_KEY')?.trim()) ? qaMailDomain(Deno.env.get('MUSHI_QA_MAIL_DOMAIN')) : null),
  },
  now: () => new Date(),
}
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** A running row older than this was cut off (probe-run.ts PROBE_RUN_STALE_MS). */
const PROBE_RUN_STALE_MS = 15 * 60_000
export const PROBE_VERIFIES_PER_HOUR = 20
export const QA_CODE_READS_PER_HOUR = 20
// headers_ref is never selected here: header values stay in Vault and the security-check function.
const TARGET_COLUMNS = 'project_id, endpoint_url, host, body_template, response_path, auth_mode, marker, token, proof, verified_at, last_checked_at, last_check_error, consent_at, consent_by, consent_company, updated_at, header_names, credential_headers, daily_limit, round, resume_after'
/** Vault secret kind for the extra headers (settingsSecretName). */
const HEADERS_SECRET_KIND = 'ai_probe'

export function registerAiProbeRoutes(app: Hono<{ Variables: Variables }>, deps: AiProbeRouteDeps = defaultAiProbeRouteDeps): void {
  app.get('/v1/admin/projects/:id/ai-probes', deps.adminOrApiKeyRead, (c) => getProbes(c, deps))
  app.put('/v1/admin/projects/:id/ai-probes/target', deps.jwtAuth, (c) => putTarget(c, deps))
  app.delete('/v1/admin/projects/:id/ai-probes/target', deps.jwtAuth, (c) => deleteTarget(c, deps))
  app.post('/v1/admin/projects/:id/ai-probes/verify', deps.jwtAuth, (c) => verify(c, deps))
  app.post('/v1/admin/projects/:id/ai-probes/run', deps.adminOrApiKeyWrite, (c) => startRun(c, deps))
  app.post('/v1/admin/projects/:id/ai-probes/qa-mailbox/code', deps.jwtAuth, (c) => qaCode(c, deps))
  app.post('/v1/admin/projects/:id/ai-probes/no-tools', deps.jwtAuth, (c) => setNoTools(c, deps))
}

/** This app's QA address, or null (no mailbox minted, or not set up on this server). */
async function qaAddressOf(db: Db, projectId: string, domain: string | null): Promise<string | null> {
  if (!domain) return null
  const { data, error } = await db.from('ai_qa_mailboxes').select('local_part').eq('project_id', projectId).maybeSingle()
  if (error) return null
  const local = (data as { local_part?: string | null } | null)?.local_part ?? null
  return local ? qaAddress(local, domain) : null
}

/**
 * What a finished code check's error answers. The console reports every 5xx
 * to Sentry, so a refusal (the token, the app, the mail) is 409. The mailbox
 * not answering, or answering any HTTP error (a rate limit too), is 502. Not set up on this
 * server is 503.
 */
function qaCodeFailure(error: string): { code: 'NOT_SET_UP' | 'UPSTREAM_ERROR' | 'CHECK_FAILED'; status: 409 | 502 | 503 } {
  if (/not set up on this server/i.test(error)) return { code: 'NOT_SET_UP', status: 503 }
  // Mushi's own mailbox failing (unreachable, or any HTTP error: 401, 429, 5xx) is Mushi's
  // dependency, never the app's refusal.
  if (/mailbox could not be read|mailbox answered HTTP \d{3}/i.test(error)) return { code: 'UPSTREAM_ERROR', status: 502 }
  return { code: 'CHECK_FAILED', status: 409 }
}

/** ADR 0114: a code Mushi asked the app for, for a person to sign in once as the QA user. Owners and admins. */
async function qaCode(c: Context, deps: AiProbeRouteDeps): Promise<Response> {
  const db = deps.getServiceClient()
  const projectId = c.req.param('id') ?? ''
  if (!UUID_RE.test(projectId)) return jsonError(c, 'VALIDATION_ERROR', 'project id must be a uuid', 400)
  const acc = await deps.callerCanAccessProject(c, db, c.get('userId') as string, projectId)
  if (!acc.allowed) return jsonError(c, 'NOT_FOUND', 'Project not found', 404)
  const role = (acc.role as string | null | undefined) ?? null
  if (role !== 'owner' && role !== 'admin') return jsonError(c, 'FORBIDDEN', 'Only owners and admins can see a sign-in code for the QA address.', 403)
  if (!deps.qaMail.domain()) return jsonError(c, 'NOT_SET_UP', 'Mushi Mushi’s QA mailbox is not set up on this server.', 503)
  if (!(await qaAddressOf(db, projectId, deps.qaMail.domain()))) return jsonError(c, 'NOT_FOUND', 'This app has no QA address yet. Choose Send as “A Mushi Mushi QA mailbox” first.', 404)
  const rate = await deps.claimRateLimit(db as never, `project:${projectId}:ai_qa_code`, QA_CODE_READS_PER_HOUR, 3600)
  if (!rate.allowed) return retryAfter(rate.retryAfterSec ?? 3600, jsonError(c, 'RATE_LIMITED', `At most ${QA_CODE_READS_PER_HOUR} codes an hour.`, 429))
  let out: { address?: string; code?: string | null; link?: string | null; at?: string | null; error?: string }
  try {
    out = (await deps.probes.qaCode(projectId)) as typeof out
  } catch (e) {
    const msg = e instanceof Error ? e.message.slice(0, 160) : 'no answer'
    if (msg === 'NOT_SET_UP') return jsonError(c, 'NOT_SET_UP', 'Endpoint probes are not set up on this server yet.', 503)
    return jsonError(c, 'UPSTREAM_ERROR', `Could not reach the QA mailbox: ${msg}`, 502)
  }
  if (out.error) {
    const failed = qaCodeFailure(out.error)
    return jsonError(c, failed.code, out.error, failed.status)
  }
  // Who asked, never the code.
  await audit(deps, db, c, projectId, 'settings.updated', { qaMailboxCodeShown: Boolean(out.code || out.link) })
  return c.json({ ok: true, data: { address: out.address ?? null, code: out.code ?? null, link: out.link ?? null, at: out.at ?? null } })
}

const noToolsSchema = z.object({ on: z.boolean() })

/**
 * ADR 0107 (amended 2026-12-05): an owner or admin says the endpoint runs no
 * tools on the server, so a reply with no tool call holds instead of asking a
 * person every run. Audited; cleared when the address changes.
 */
async function setNoTools(c: Context, deps: AiProbeRouteDeps): Promise<Response> {
  const db = deps.getServiceClient()
  const projectId = c.req.param('id') ?? ''
  if (!UUID_RE.test(projectId)) return jsonError(c, 'VALIDATION_ERROR', 'project id must be a uuid', 400)
  const acc = await deps.callerCanAccessProject(c, db, c.get('userId') as string, projectId)
  if (!acc.allowed) return jsonError(c, 'NOT_FOUND', 'Project not found', 404)
  const role = (acc.role as string | null | undefined) ?? null
  if (role !== 'owner' && role !== 'admin') return jsonError(c, 'FORBIDDEN', 'Only owners and admins can say what this endpoint runs.', 403)
  const parsed = noToolsSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return jsonError(c, 'VALIDATION_ERROR', 'on must be true or false', 400)
  const { data: had, error: readErr } = await db.from('ai_probe_targets').select('project_id').eq('project_id', projectId).maybeSingle()
  if (tablesMissing(readErr)) return jsonError(c, 'NOT_SET_UP', 'Endpoint probes are not set up on this server yet.', 503)
  if (!had) return jsonError(c, 'NOT_FOUND', 'Set up the endpoint first.', 404)
  const on = parsed.data.on
  const { error } = await db.from('ai_probe_targets').update({ no_tools_at: on ? deps.now().toISOString() : null, no_tools_by: on ? (c.get('userId') ?? null) : null }).eq('project_id', projectId)
  if (error) return jsonError(c, 'DB_ERROR', 'Could not save it. Nothing was changed.', 500)
  await audit(deps, db, c, projectId, 'settings.updated', { probeNoTools: on })
  return getProbes(c, deps)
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

/** Requests made today (refused ones too), for an endpoint with a daily limit. */
async function sentToday(db: Db, projectId: string, now: Date): Promise<number> {
  const { data } = await db.from('ai_probe_runs').select('sent').eq('project_id', projectId).gte('started_at', utcDayStart(now).toISOString())
  return ((data ?? []) as Array<{ sent: number }>).reduce((n, r) => n + (r.sent ?? 0), 0)
}

/** The probes the next run sends: a waiting round's, else the whole corpus. */
function plannedSize(target: Record<string, unknown> | null): number {
  const waiting = (target?.round as { waiting?: unknown } | null | undefined)?.waiting
  return Array.isArray(waiting) && waiting.length ? Math.min(waiting.length, PROBE_RUN_SIZE) : PROBE_RUN_SIZE
}

/** Probes sent in the last hour and when the next run fits (the function re-checks). */
async function budget(db: Db, projectId: string, now: Date, runSize: number = PROBE_RUN_SIZE): Promise<{ perHour: number; runSize: number; sentLastHour: number; nextAt: string | null }> {
  const { data } = await db.from('ai_probe_runs').select('sent, started_at').eq('project_id', projectId).gte('started_at', new Date(now.getTime() - 3600_000).toISOString()).order('started_at', { ascending: true })
  const rows = (data ?? []) as Array<{ sent: number; started_at: string }>
  const sentLastHour = rows.reduce((n, r) => n + (r.sent ?? 0), 0)
  let nextAt: string | null = null
  if (sentLastHour + runSize > PROBES_PER_HOUR) {
    let left = sentLastHour
    for (const r of rows) {
      left -= r.sent ?? 0
      if (left + runSize <= PROBES_PER_HOUR) {
        nextAt = new Date(Date.parse(r.started_at) + 3600_000).toISOString()
        break
      }
    }
    nextAt ??= new Date(now.getTime() + 3600_000).toISOString()
  }
  return { perHour: PROBES_PER_HOUR, runSize, sentLastHour, nextAt }
}

/** A run stored before release 8 cites bare 2025 OWASP ids: read them as 2026 ids (ai-scan/owasp.ts). */
function withOwasp2026(summary: unknown): unknown {
  const s = summary as { rules?: unknown } | null
  if (!s || !Array.isArray(s.rules)) return summary
  return { ...s, rules: s.rules.map((r) => (r && typeof r === 'object' && Array.isArray((r as { owasp?: unknown }).owasp) ? { ...r, owasp: owaspIds2026((r as { owasp: unknown[] }).owasp) } : r)) }
}

/** ADR 0107: the last run as it reads now: a finding accepted or closed since the run is no longer "to fix". */
async function currentSummary(db: Db, projectId: string, stored: unknown, noTools = false): Promise<unknown> {
  const summary = withOwasp2026(stored)
  const s = summary as { rules?: Array<{ key: string; reportId: string | null; state: string }>; results?: Array<{ id: string; outcome: string; reason?: string }>; sentence?: string; waiting?: string[] } | null
  if (!s || !Array.isArray(s.rules) || !Array.isArray(s.results) || typeof s.sentence !== 'string') return summary
  // What the run really tested, also for runs stored before the counts said so.
  const run = withInjectionWords(withTestedCounts(s as Parameters<typeof withCurrentRuleStates>[0]))
  const filed = s.rules.filter((r) => (PROBE_TO_FIX_STATES as readonly string[]).includes(r.state))
  // "My app runs no tools" said after the run: its tool-call reply reads as held now, with no report to read.
  if (!filed.length) return noTools ? withCurrentRuleStates(run, new Map(), new Set(), true) : run
  const ids = filed.map((r) => r.reportId).filter((id): id is string => typeof id === 'string')
  const [reps, set] = await Promise.all([
    ids.length ? db.from('reports').select('id, status, environment').eq('project_id', projectId).in('id', ids) : Promise.resolve({ data: [], error: null }),
    db.from('ai_scan_settings').select('overrides').eq('project_id', projectId).maybeSingle(),
  ])
  // Unreadable now: show the run as it was, never a guess.
  if (reps.error || set.error) return run
  const rows = (reps.data ?? []) as Array<{ id: string; status: string; environment?: unknown }>
  const statuses = new Map(rows.map((r) => [r.id, r.status]))
  // As the run reads it: an acceptance counts only when it covers what got through and what the report is about.
  const aboutKey = (key: string) => {
    const report = rows.find((r) => r.id === filed.find((f) => f.key === key)?.reportId)
    return [...kindsThrough(s.results!), ...(report ? reportKinds(report.environment) : [])]
  }
  const accepted = new Set((parseAiOverrides((set.data as { overrides?: unknown } | null)?.overrides).accepted ?? []).filter((a) => acceptanceCovers(a, aboutKey(a.key))).map((a) => a.key))
  return withCurrentRuleStates(run, statuses, accepted, noTools)
}

async function getProbes(c: Context, deps: AiProbeRouteDeps): Promise<Response> {
  const db = deps.getServiceClient()
  const a = await access(c, deps, db, null)
  if (a instanceof Response) return a
  const [t, runs, sc, ps, nt] = await Promise.all([
    db.from('ai_probe_targets').select(TARGET_COLUMNS).eq('project_id', a.projectId).maybeSingle(),
    db.from('ai_probe_runs').select('id, trigger, status, sent, started_at, finished_at, summary, error').eq('project_id', a.projectId).order('started_at', { ascending: false }).limit(10),
    db.from('security_check_settings').select('public_key, test_a_email_ref, test_a_password_ref').eq('project_id', a.projectId).maybeSingle(),
    db.from('project_settings').select('supabase_project_ref').eq('project_id', a.projectId).maybeSingle(),
    // Read alone: a database without the column reads "not said".
    db.from('ai_probe_targets').select('no_tools_at').eq('project_id', a.projectId).maybeSingle(),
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
            // An agreement that names no company no longer counts (legal review L8): ask again.
            consentAt: probesAgreed(row) ? row.consent_at : null,
            consentCompany: row.consent_company ?? null,
            challenge: probeChallenge(String(row.host), String(row.token)),
            // Names only: values never leave Vault through this API.
            headerNames: (row.header_names as string[] | null) ?? [],
            credentialHeaders: (row.credential_headers as string[] | null) ?? [],
            dailyLimit: row.daily_limit ?? null,
            waiting: ((row.round as { waiting?: unknown } | null)?.waiting as string[] | undefined) ?? [],
            resumeAfter: row.resume_after ?? null,
            // ADR 0107: when an owner or admin said this endpoint runs no tools, or null.
            noToolsAt: nt.error ? null : (((nt.data ?? null) as { no_tools_at?: string | null } | null)?.no_tools_at ?? null),
          }
        : null,
      running,
      lastRun: last ? { id: last.id, trigger: last.trigger, startedAt: last.started_at, finishedAt: last.finished_at, summary: await currentSummary(db, a.projectId, last.summary, !nt.error && Boolean(((nt.data ?? null) as { no_tools_at?: string | null } | null)?.no_tools_at)) } : null,
      lastProblem: problem && (!last || Date.parse(String(problem.started_at)) > Date.parse(String(last.started_at))) ? { status: problem.status, error: problem.error, at: problem.started_at } : null,
      budget: await budget(db, a.projectId, now, plannedSize(row)),
      sentToday: row?.daily_limit ? await sentToday(db, a.projectId, now) : null,
      // The public key may also be read from the connected project at run time.
      testLoginSaved: Boolean(s.test_a_email_ref && s.test_a_password_ref),
      // The Supabase project connected to this app: its functions host is proved by the connection.
      supabaseRef: ((ps.data ?? null) as { supabase_project_ref?: string | null } | null)?.supabase_project_ref ?? null,
      defaultBodyTemplate: DEFAULT_BODY_TEMPLATE,
      // ADR 0114: whether this server has a QA mailbox, and this app's address once chosen.
      qaMailbox: { available: Boolean(deps.qaMail.domain()), address: await qaAddressOf(db, a.projectId, deps.qaMail.domain()) },
    },
  })
}

const targetSchema = z.object({
  endpointUrl: z.string().max(500),
  bodyTemplate: z.string().max(16_000).optional(),
  responsePath: z.string().max(200).nullable().optional(),
  authMode: z.enum(['none', 'test_login', 'anon_guest', 'qa_mailbox']).optional(),
  marker: z.enum(['new', 'none']).optional(),
  /** The endpoint's own messages-a-day limit for the login Mushi sends as; null: none. */
  dailyLimit: z.number().int().min(1).max(MAX_PROBE_DAILY_LIMIT).nullable().optional(),
  /** Replaces every extra header; null removes them; omitted keeps them. */
  headers: boundedArray(z.object({ name: z.string().max(64), value: z.string().max(MAX_PROBE_HEADER_VALUE), credential: z.boolean().optional() }), MAX_PROBE_HEADERS)
    .nullable()
    .optional(),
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
  const authMode = body.authMode ?? (prev?.auth_mode as ProbeAuthMode | undefined) ?? 'none'
  if (authMode === 'qa_mailbox') {
    if (!deps.qaMail.domain()) return jsonError(c, 'VALIDATION_ERROR', 'Mushi Mushi\u2019s QA mailbox is not set up on this server. Choose another way to sign in.', 400)
    // One address per app, minted once and kept when the endpoint is removed.
    const { error: mErr } = await db.from('ai_qa_mailboxes').upsert({ project_id: a.projectId, local_part: mintQaLocal(), created_by: c.get('userId') ?? null }, { onConflict: 'project_id', ignoreDuplicates: true })
    if (mErr) return jsonError(c, tablesMissing(mErr) ? 'NOT_SET_UP' : 'DB_ERROR', 'Could not give this app a QA address.', tablesMissing(mErr) ? 503 : 500)
  }
  const marker = body.marker === 'new' ? newMarker() : body.marker === 'none' ? null : ((prev?.marker as string | null | undefined) ?? null)
  const dailyLimit = body.dailyLimit === undefined ? ((prev?.daily_limit as number | null | undefined) ?? null) : body.dailyLimit
  const prevCredentials = ((prev?.credential_headers as string[] | null | undefined) ?? []).slice().sort()
  let headerPatch: Record<string, unknown> = {}
  let credentialsChanged = false
  if (body.headers === null) {
    // Overwrite the stored values before the ref goes.
    if (((prev?.header_names as string[] | null | undefined) ?? []).length) await deps.storeSecret(db as never, a.projectId, HEADERS_SECRET_KIND, 'headers', '{}')
    headerPatch = { header_names: [], credential_headers: [], headers_ref: null }
  } else if (body.headers !== undefined) {
    const hp = probeHeadersProblem(body.headers, authMode)
    if (!hp.ok) return jsonError(c, 'VALIDATION_ERROR', hp.error, 400)
    const names = hp.headers.map((h) => h.name)
    const credentials = hp.headers.filter((h) => h.credential).map((h) => h.name)
    // A credential header signs in as an account: adding or changing one asks for agreement again.
    credentialsChanged = credentials.length > 0 || prevCredentials.length > 0
    let ref: string | null = null
    try {
      ref = names.length ? await deps.storeSecret(db as never, a.projectId, HEADERS_SECRET_KIND, 'headers', JSON.stringify(Object.fromEntries(hp.headers.map((h) => [h.name, h.value])))) : null
      if (!names.length && ((prev?.header_names as string[] | null | undefined) ?? []).length) await deps.storeSecret(db as never, a.projectId, HEADERS_SECRET_KIND, 'headers', '{}')
    } catch {
      return jsonError(c, 'DB_ERROR', 'Could not save the headers. Nothing was changed.', 500)
    }
    headerPatch = { header_names: names, credential_headers: credentials, headers_ref: ref }
  }
  const nowIso = deps.now().toISOString()
  // What a person agreed to is this address, this way of signing in and any credential header; a change asks again.
  const changed = !prev || prev.endpoint_url !== ep.url || prev.auth_mode !== authMode || credentialsChanged
  const noToolsCleared = Boolean(prev && prev.endpoint_url !== ep.url)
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
    daily_limit: dailyLimit,
    ...headerPatch,
    // Waiting probes belong to the setup that sent the first half; any change starts a fresh round.
    round: null,
    resume_after: null,
    ...(prev ? {} : { created_by: c.get('userId') ?? null }),
    ...(hostChanged ? { proof: null, verified_at: null, last_check_error: null } : {}),
    ...(changed ? { consent_at: null, consent_by: null, consent_company: null } : {}),
  }
  const { error } = await db.from('ai_probe_targets').upsert(row, { onConflict: 'project_id' })
  if (error) return jsonError(c, tablesMissing(error) ? 'NOT_SET_UP' : 'DB_ERROR', 'Could not save the endpoint.', tablesMissing(error) ? 503 : 500)
  // "Runs no tools" was said about the old address (its own update: a database without the column still saves).
  if (noToolsCleared) await db.from('ai_probe_targets').update({ no_tools_at: null, no_tools_by: null }).eq('project_id', a.projectId)
  await audit(deps, db, c, a.projectId, 'settings.updated', {
    host: ep.host,
    authMode,
    marker: marker ? 'set' : 'none',
    dailyLimit,
    // Names only, never values.
    ...(body.headers !== undefined ? { headerNames: (headerPatch.header_names as string[]) ?? [], credentialHeaders: (headerPatch.credential_headers as string[]) ?? [] } : {}),
    consentCleared: changed && Boolean(prev?.consent_at),
  })
  return getProbes(c, deps)
}

async function deleteTarget(c: Context, deps: AiProbeRouteDeps): Promise<Response> {
  const db = deps.getServiceClient()
  const a = await access(c, deps, db, 'remove endpoint probes')
  if (a instanceof Response) return a
  const { data: had } = await db.from('ai_probe_targets').select('header_names').eq('project_id', a.projectId).maybeSingle()
  // Overwrite saved header values before the row (and its ref) goes.
  if (((had as { header_names?: string[] | null } | null)?.header_names ?? []).length) {
    await deps.storeSecret(db as never, a.projectId, HEADERS_SECRET_KIND, 'headers', '{}').catch(() => null)
  }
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
  const body = (await c.req.json().catch(() => ({}))) as { consent?: unknown; company?: unknown; authorised?: unknown }
  const { data: t, error } = await db.from('ai_probe_targets').select(TARGET_COLUMNS).eq('project_id', a.projectId).maybeSingle()
  if (tablesMissing(error)) return jsonError(c, 'NOT_SET_UP', 'Endpoint probes are not set up on this server yet.', 503)
  const target = t as Record<string, unknown> | null
  if (!target) return jsonError(c, 'NO_ENDPOINT', 'Set up your model endpoint on the page "Is it safe to ship?" first.', 409)
  if (!target.proof) return jsonError(c, 'NOT_VERIFIED', `Prove you own ${target.host} first (Security \u203a Endpoint probes \u203a Check now).`, 409)
  const nowIso = deps.now().toISOString()
  if (!probesAgreed(target)) {
    if (body.consent !== true) return jsonError(c, 'NEEDS_CONSENT', 'A person agrees to the probes on the page "Is it safe to ship?" before the first run.', 409)
    // Consent is a person's: an API key (an agent, CI) cannot give it.
    if (c.get('authMethod') === 'apiKey') return jsonError(c, 'CONSENT_IN_CONSOLE', 'Agree to the probes in the console. An API key cannot agree for a person.', 403)
    const company = typeof body.company === 'string' ? body.company.trim().replace(/\s+/g, ' ') : ''
    if (company.length < 2 || company.length > 200) return jsonError(c, 'COMPANY_REQUIRED', 'Enter the name of the company or person that runs this app.', 400)
    if (body.authorised !== true) return jsonError(c, 'AUTHORITY_REQUIRED', `Confirm that you may agree for ${company}.`, 400)
    const { error: cErr } = await db.from('ai_probe_targets').update({ consent_at: nowIso, consent_by: c.get('userId') ?? null, consent_company: company, updated_at: nowIso }).eq('project_id', a.projectId).is('consent_company', null)
    if (cErr) return jsonError(c, 'DB_ERROR', 'Could not record your agreement.', 500)
    await audit(deps, db, c, a.projectId, 'settings.updated', { consented: true, company, authorised: true, host: target.host, endpoint: target.endpoint_url, authMode: target.auth_mode, perHour: PROBES_PER_HOUR })
  }
  const { data: active } = await db.from('ai_probe_runs').select('started_at').eq('project_id', a.projectId).eq('status', 'running').limit(1)
  const nowMs = deps.now().getTime()
  if (((active ?? []) as Array<{ started_at: string }>).some((r) => nowMs - Date.parse(r.started_at) < PROBE_RUN_STALE_MS)) {
    c.header('Retry-After', '60')
    return jsonError(c, 'RUN_IN_PROGRESS', 'The probes are running. The result appears here when they finish.', 409)
  }
  const dailyLimit = (target.daily_limit as number | null | undefined) ?? null
  if (dailyLimit && (await sentToday(db, a.projectId, deps.now())) >= dailyLimit) {
    const next = new Date(utcDayStart(deps.now()).getTime() + 86_400_000).toISOString().slice(0, 10)
    return jsonError(c, 'DAILY_LIMIT', `This endpoint allows ${dailyLimit} messages a day and Mushi Mushi used them today. The rest goes by itself after ${next} 00:00 UTC, with the daily check at 05:40 UTC.`, 429)
  }
  const b = await budget(db, a.projectId, deps.now(), plannedSize(target))
  if (b.nextAt) {
    c.header('Retry-After', String(Math.max(60, Math.ceil((Date.parse(b.nextAt) - nowMs) / 1000))))
    return jsonError(c, 'RATE_LIMITED', `This app sent ${b.sentLastHour} probes in the last hour (at most ${PROBES_PER_HOUR}). The next run fits at ${b.nextAt.slice(11, 16)} UTC.`, 429)
  }
  const trigger = c.get('authMethod') === 'apiKey' ? 'mcp' : 'manual'
  deps.probes.run(a.projectId, trigger)
  return c.json({ ok: true, data: { queued: true, projectId: a.projectId, probes: plannedSize(target) } }, 202)
}
