/**
 * security-check.ts — the security check for Supabase apps (ADR 0095).
 * Served by `api-loop` (api size budget); `api` forwards these paths.
 *
 *   GET  /v1/admin/projects/:id/security-check           adminOrApiKey(mcp:read)
 *        { available, lastRun, running, findings[], settings }: findings are
 *        the filed `security_check` reports, open first then worst first,
 *        each with its state (open … closed_proven) and live-test evidence.
 *        settings never carries a key or a login, only whether one is set.
 *   POST /v1/admin/projects/:id/security-check/scan      adminOrApiKey(mcp:write), non-viewers, 6/h
 *        Starts a check now (202). 409 RUN_IN_PROGRESS with Retry-After while
 *        a run holds the app. MCP run_security_check.
 *   POST /v1/admin/projects/:id/security-check/verify    adminOrApiKey(mcp:write), non-viewers, 6/h
 *        { reportId }: re-test one finding's app now. The report closes as
 *        "Closed, proven" only when the re-test no longer reproduces it.
 *        MCP verify_fix.
 *   PUT  /v1/admin/projects/:id/security-check/settings  jwtAuth (console), non-viewers
 *        { liveTests?, publicKey?, overrides?, testLogins? }: a person's
 *        choices, audited. A secret key is refused. Test logins go to Vault;
 *        only vault:// refs are stored. An agent cannot turn a rule off.
 *   POST /v1/admin/projects/:id/security-check/decide    jwtAuth (console), non-viewers
 *        { action: accept|later|reopen|remove, reportIds[1..100], reason?, until?, objects? }:
 *        a person's choice on many findings at once. The overrides and each
 *        finding's report change in the same request; one result per finding
 *        (done, or skipped and why). Audited. An agent cannot accept a finding.
 */

import type { Context, Hono, MiddlewareHandler } from 'npm:hono@4'
import { z } from 'npm:zod@3'
import { boundedArray, boundedRecord } from '../../_shared/bounded-array.ts'
import { adminOrApiKey, jwtAuth } from '../../_shared/auth.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { logAudit } from '../../_shared/audit.ts'
import { requireAudit } from '../../_shared/audit-required.ts'
import { log } from '../../_shared/logger.ts'
import { claimTenantRateLimit } from '../../_shared/tenant-observability.ts'
import { storeSettingsSecret } from '../../_shared/settings-secrets.ts'
import { invokeSecurityCheck, type SecurityCheckTrigger } from '../../_shared/security-check/invoke.ts'
import { latestSecurityRun, listSecurityFindings, securityLeaseHeldUntil, securityTablesMissing, type BeingFixed } from '../../_shared/security-check/read.ts'
import { reportsBeingFixed } from '../../_shared/fix-in-flight.ts'
import { parseOverrides, SEC_RULE_IDS } from '../../_shared/security-check/check.ts'
import { decideFindings } from '../../_shared/security-check/decide.ts'
import { runStatusTransitionSideEffects } from '../../_shared/report-transition.ts'
import { assertPublicKey } from '../../_shared/security-check/probe.ts'
import { isOneAppKey } from '../../_shared/one-app-key.ts'
import { callerCanAccessProject, jsonError } from '../shared.ts'
import { denyViewerWrite } from '../viewer-gate.ts'
import { loadFreezeRefusal } from '../../_shared/load-freeze-gate.ts'
import type { Variables } from '../types.ts'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const SECURITY_SCANS_PER_HOUR = 6

type Db = ReturnType<typeof getServiceClient>

export interface SecurityRouteDeps {
  getServiceClient: () => Db
  jwtAuth: MiddlewareHandler
  adminOrApiKeyRead: MiddlewareHandler
  adminOrApiKeyWrite: MiddlewareHandler
  callerCanAccessProject: typeof callerCanAccessProject
  claimRateLimit: typeof claimTenantRateLimit
  logAudit: typeof logAudit
  storeSecret: typeof storeSettingsSecret
  invoke: (projectId: string, trigger: SecurityCheckTrigger) => void
  /** The shared "report status changed" side effects (plugin event, Sentry links), as the reports PATCH runs them. */
  transition: typeof runStatusTransitionSideEffects
  now: () => Date
  /** Reports with a fix on the way and no PR yet (fix-in-flight.ts); omitted = the real read. */
  beingFixed?: BeingFixed
  /** The platform load freeze (load-freeze-gate.ts); omitted = the cached read. */
  loadFrozen?: () => Promise<boolean | null>
}

export const defaultSecurityRouteDeps: SecurityRouteDeps = {
  getServiceClient,
  jwtAuth: jwtAuth as MiddlewareHandler,
  adminOrApiKeyRead: adminOrApiKey({ scope: 'mcp:read' }) as MiddlewareHandler,
  adminOrApiKeyWrite: adminOrApiKey({ scope: 'mcp:write' }) as MiddlewareHandler,
  callerCanAccessProject,
  claimRateLimit: claimTenantRateLimit,
  logAudit,
  storeSecret: storeSettingsSecret,
  invoke: invokeSecurityCheck,
  transition: runStatusTransitionSideEffects,
  now: () => new Date(),
}

export function registerSecurityCheckRoutes(app: Hono<{ Variables: Variables }>, deps: SecurityRouteDeps = defaultSecurityRouteDeps): void {
  app.get('/v1/admin/projects/:id/security-check', deps.adminOrApiKeyRead, (c) => getCheck(c, deps))
  app.post('/v1/admin/projects/:id/security-check/scan', deps.adminOrApiKeyWrite, (c) => startCheck(c, deps, null))
  app.post('/v1/admin/projects/:id/security-check/verify', deps.adminOrApiKeyWrite, async (c) => {
    const body = (await c.req.json().catch(() => null)) as { reportId?: unknown } | null
    const reportId = typeof body?.reportId === 'string' ? body.reportId : ''
    if (!UUID_RE.test(reportId)) return jsonError(c, 'VALIDATION_ERROR', 'reportId must be a uuid', 400)
    return startCheck(c, deps, reportId)
  })
  // A person's choices in a console session: jwtAuth refuses API keys, so an agent cannot turn a rule off.
  app.put('/v1/admin/projects/:id/security-check/settings', deps.jwtAuth, (c) => putSettings(c, deps))
  app.post('/v1/admin/projects/:id/security-check/decide', deps.jwtAuth, (c) => decide(c, deps))
}

async function projectAccess(c: Context, deps: SecurityRouteDeps, db: Db): Promise<{ projectId: string; role: string | null } | Response> {
  const projectId = c.req.param('id') ?? ''
  if (!UUID_RE.test(projectId)) return jsonError(c, 'VALIDATION_ERROR', 'id must be a uuid', 400)
  const access = await deps.callerCanAccessProject(c, db, c.get('userId') as string, projectId)
  if (!access.allowed) return jsonError(c, 'NOT_FOUND', 'Project not found', 404)
  return { projectId, role: (access.role as string | null | undefined) ?? null }
}

/** The settings a caller may see: choices and whether a key or login is set, never the values. */
export function settingsView(row: Record<string, unknown> | null): Record<string, unknown> {
  const r = row ?? {}
  const ov = parseOverrides(r.overrides)
  return {
    liveTests: r.live_tests !== false,
    publicKeySet: typeof r.public_key === 'string' && r.public_key.length > 0,
    testLoginsSet: ['test_a_email_ref', 'test_a_password_ref', 'test_b_email_ref', 'test_b_password_ref'].every((k) => typeof r[k] === 'string'),
    // Login A alone is enough to sign endpoint probes; the two-user read test needs B too.
    testLoginASet: ['test_a_email_ref', 'test_a_password_ref'].every((k) => typeof r[k] === 'string'),
    rulesOff: SEC_RULE_IDS.filter((id) => ov.rules?.[id]?.enabled === false).map((id) => ({ ruleId: id, reason: ov.rules?.[id]?.reason ?? null })),
    severityOverrides: SEC_RULE_IDS.filter((id) => ov.rules?.[id]?.severity).map((id) => ({ ruleId: id, severity: ov.rules?.[id]?.severity })),
    accepted: ov.accepted ?? [],
    // The tenancy model a person confirmed (tenancy findings are filed only then), or "no tenants".
    tenancy: ov.tenancy ?? null,
    updatedAt: typeof r.updated_at === 'string' ? r.updated_at : null,
  }
}

/**
 * Other apps whose Supabase project ref is this app's: their names when they are in this
 * app's workspace, and how many are elsewhere. Null when no other app uses the ref.
 * On a shared database Mushi cannot yet tell which app owns an object made outside the
 * migrations, so the drift finding is read-only there (nothing offered for removal).
 */
export async function sharedDatabase(db: Db, projectId: string, ref: string | null | undefined): Promise<{ apps: string[]; elsewhere: number } | null> {
  if (!ref) return null
  const { data: rows, error } = await db.from('project_settings').select('project_id').eq('supabase_project_ref', ref).neq('project_id', projectId)
  // Unreadable: treat as shared, so a read error never offers a removal.
  if (error) return { apps: [], elsewhere: 0 }
  const ids = ((rows ?? []) as Array<{ project_id: string }>).map((r) => r.project_id)
  if (ids.length === 0) return null
  const [mine, others] = await Promise.all([
    db.from('projects').select('organization_id').eq('id', projectId).maybeSingle(),
    db.from('projects').select('id, name, organization_id').in('id', ids),
  ])
  const org = (mine.data as { organization_id?: string | null } | null)?.organization_id ?? null
  const list = (others.data ?? []) as Array<{ id: string; name: string | null; organization_id: string | null }>
  const here = list.filter((p) => org && p.organization_id === org).map((p) => p.name ?? 'Untitled app').sort((a, b) => a.localeCompare(b))
  return { apps: here, elsewhere: Math.max(0, ids.length - here.length) }
}

/** A key made for one app learns how many other apps share the database, not which. */
function namesForCaller(c: Context, shared: { apps: string[]; elsewhere: number } | null): { apps: string[]; elsewhere: number } | null {
  return shared && isOneAppKey(c) ? { apps: shared.apps.map(() => 'another app of this team'), elsewhere: shared.elsewhere } : shared
}

/** The one line the page and a refused removal show. */
export function sharedDatabaseLine(shared: { apps: string[]; elsewhere: number }, attributed = false): string {
  const names = [...shared.apps, ...(shared.elsewhere ? [shared.elsewhere === 1 ? 'another app' : `${shared.elsewhere} other apps`] : [])]
  const who = names.length === 0 ? 'other apps' : names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
  // attributed: the scan sorted the objects by owner (drift-owner.ts), so this app's own can be removed.
  return attributed
    ? `This database is shared by ${who}. Only objects Mushi Mushi can tell are this app's own can be removed.`
    : `This database is shared by ${who}. Mushi Mushi can't tell which app owns these objects yet, so it won't drop any.`
}

async function getCheck(c: Context, deps: SecurityRouteDeps): Promise<Response> {
  const db = deps.getServiceClient()
  const access = await projectAccess(c, deps, db)
  if (access instanceof Response) return access
  if (await securityTablesMissing(db)) return c.json({ ok: true, data: { available: false } })
  const [lastRun, findings, heldUntil, settingsRes, psRes] = await Promise.all([
    latestSecurityRun(db, access.projectId, deps.now()),
    listSecurityFindings(db, access.projectId, deps.now(), deps.beingFixed ?? (reportsBeingFixed as BeingFixed)),
    securityLeaseHeldUntil(db, access.projectId, deps.now()),
    db.from('security_check_settings').select('overrides, live_tests, public_key, test_a_email_ref, test_a_password_ref, test_b_email_ref, test_b_password_ref, updated_at').eq('project_id', access.projectId).maybeSingle(),
    db.from('project_settings').select('supabase_project_ref').eq('project_id', access.projectId).maybeSingle(),
  ])
  if (findings === null) return jsonError(c, 'DB_ERROR', 'Could not read the security findings.', 500)
  const ref = (psRes.data as { supabase_project_ref?: string | null } | null)?.supabase_project_ref ?? null
  return c.json({
    ok: true,
    data: {
      available: true,
      supabaseConnected: Boolean(ref),
      // Shared with other apps: the drift finding is read-only (see sharedDatabase).
      sharedDatabase: namesForCaller(c, await sharedDatabase(db, access.projectId, ref)),
      running: Boolean(heldUntil),
      lastRun,
      findings,
      settings: settingsView(settingsRes.data as Record<string, unknown> | null),
      // For a console from before 2026-12-24, which shows Security › Encryption only when told to.
      encryptionAvailable: true,
    },
  })
}

async function startCheck(c: Context, deps: SecurityRouteDeps, reportId: string | null): Promise<Response> {
  const db = deps.getServiceClient()
  const access = await projectAccess(c, deps, db)
  if (access instanceof Response) return access
  const viewer = denyViewerWrite(c, access.role, 'start a security check')
  if (viewer) return viewer
  // A full check of the database, also when it verifies one finding: refused under a load freeze.
  const frozen = await loadFreezeRefusal(c, deps.loadFrozen)
  if (frozen) return frozen
  if (await securityTablesMissing(db)) return jsonError(c, 'NOT_SET_UP', 'The security check is not set up on this server yet.', 503)
  if (reportId) {
    const { data: r } = await db.from('reports').select('id, source').eq('id', reportId).eq('project_id', access.projectId).maybeSingle()
    if (!r || (r as { source?: string }).source !== 'security_check') return jsonError(c, 'NOT_FOUND', 'No security finding with that id in this project.', 404)
  }
  const heldUntil = await securityLeaseHeldUntil(db, access.projectId, deps.now())
  if (heldUntil) {
    c.header('Retry-After', String(Math.max(1, Math.ceil((Date.parse(heldUntil) - deps.now().getTime()) / 1000))))
    return jsonError(c, 'RUN_IN_PROGRESS', 'A security check of this app is running. Its result appears here when it finishes.', 409)
  }
  const rate = await deps.claimRateLimit(db as never, `project:${access.projectId}:security_check`, SECURITY_SCANS_PER_HOUR, 3600)
  if (!rate.allowed) {
    c.header('Retry-After', String(rate.retryAfterSec ?? 3600))
    return jsonError(c, 'RATE_LIMITED', `An app can be checked ${SECURITY_SCANS_PER_HOUR} times an hour.`, 429)
  }
  const viaKey = c.get('authMethod') === 'apiKey'
  deps.invoke(access.projectId, reportId ? 'verify_fix' : viaKey ? 'mcp' : 'manual')
  return c.json({ ok: true, data: { queued: true, projectId: access.projectId, reportId, startedAt: deps.now().toISOString() } }, 202)
}

const loginSchema = z.object({ email: z.string().trim().email().max(320), password: z.string().min(1).max(500) })
const settingsSchema = z.object({
  liveTests: z.boolean().optional(),
  publicKey: z.string().trim().max(2000).nullable().optional(),
  overrides: z.object({
    // One entry per rule id; parseOverrides drops ids it does not know.
    rules: boundedRecord(z.string().max(100), z.object({ enabled: z.boolean().optional(), severity: z.enum(['high', 'medium', 'low']).optional(), reason: z.string().max(300).optional() }), 200).optional(),
    accepted: boundedArray(z.object({ target: z.string().min(3).max(220), reason: z.string().max(300).optional(), at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), only: boundedArray(z.string().min(1).max(200), 500).optional() }), 200).optional(),
  }).optional(),
  // The tenancy model: confirm the tenant column and its table, say the app has no tenants, or clear it (null).
  tenancy: z.union([
    z.object({ column: z.string().regex(/^[a-z_][a-z0-9_]{0,62}$/), root: z.string().regex(/^[a-z_][a-z0-9_]{0,62}$/) }).strict(),
    z.object({ none: z.literal(true) }).strict(),
    z.null(),
  ]).optional(),
  // null removes both logins. B is optional: A alone signs endpoint probes.
  testLogins: z.object({ a: loginSchema, b: loginSchema.optional() }).nullable().optional(),
})

async function putSettings(c: Context, deps: SecurityRouteDeps): Promise<Response> {
  const db = deps.getServiceClient()
  const access = await projectAccess(c, deps, db)
  if (access instanceof Response) return access
  const viewer = denyViewerWrite(c, access.role, 'change the security check settings')
  if (viewer) return viewer
  const parsed = settingsSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return jsonError(c, 'VALIDATION_ERROR', parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '), 400)
  const body = parsed.data
  const patch: Record<string, unknown> = { project_id: access.projectId, updated_at: deps.now().toISOString(), updated_by: c.get('userId') ?? null }
  const audit: Record<string, unknown> = {}
  if (body.liveTests !== undefined) {
    patch.live_tests = body.liveTests
    audit.liveTests = body.liveTests
  }
  if (body.publicKey !== undefined) {
    if (body.publicKey) {
      try {
        assertPublicKey(body.publicKey)
      } catch {
        return jsonError(c, 'SECRET_DETECTED', 'That is a secret key. Paste the publishable (anon) key instead, and rotate the secret key in Supabase if it was shared anywhere.', 400)
      }
    }
    patch.public_key = body.publicKey || null
    audit.publicKeySet = Boolean(body.publicKey)
  }
  if (body.overrides !== undefined) {
    // Accepting an advisor lint covers the targets it named in the latest run, never ones that appear later.
    // An entry sent back unchanged (same reason and day) keeps the targets it was accepted for, so a
    // client that drops `only` while saving another choice never widens an earlier acceptance.
    const advisorAccepts = (body.overrides.accepted ?? []).filter((a) => (a.target.startsWith('advisor:') || a.target.startsWith('drift:') || a.target.startsWith('tenancy:')) && !a.only)
    if (advisorAccepts.length) {
      const { data: cur } = await db.from('security_check_settings').select('overrides').eq('project_id', access.projectId).maybeSingle()
      const stored = parseOverrides((cur as { overrides?: unknown } | null)?.overrides).accepted ?? []
      let seen: Array<{ target?: { kind?: string; name?: string }; targets?: string[] }> | null = null
      for (const a of advisorAccepts) {
        const prev = stored.find((s) => s.target === a.target && s.only && (s.reason ?? null) === (a.reason ?? null) && (s.at ?? null) === (a.at ?? null))
        if (prev) {
          a.only = prev.only!
          continue
        }
        seen ??= (((await latestSecurityRun(db as never, access.projectId))?.summary as { findings?: typeof seen } | null)?.findings ?? [])
        const f = seen!.find((x) => (x.target?.kind === 'advisor' || x.target?.kind === 'drift' || x.target?.kind === 'tenancy') && `${x.target.kind}:${x.target.name}` === a.target)
        a.only = Array.isArray(f?.targets) ? f!.targets!.slice(0, 500) : []
      }
    }
    const ov = parseOverrides(body.overrides)
    patch.overrides = ov
    audit.rulesOff = SEC_RULE_IDS.filter((id) => ov.rules?.[id]?.enabled === false)
    audit.accepted = (ov.accepted ?? []).map((a) => a.target).slice(0, 50)
  }
  if (body.overrides !== undefined || body.tenancy !== undefined) {
    // The tenancy choice rides in overrides: a client that saves other choices without it keeps the stored one.
    const { data: cur } = await db.from('security_check_settings').select('overrides').eq('project_id', access.projectId).maybeSingle()
    const stored = parseOverrides((cur as { overrides?: unknown } | null)?.overrides)
    const base = (patch.overrides as ReturnType<typeof parseOverrides> | undefined) ?? stored
    const day = deps.now().toISOString().slice(0, 10)
    const tenancy = body.tenancy === undefined
      ? (stored.tenancy ?? null)
      : body.tenancy === null
        ? null
        : 'none' in body.tenancy
          ? { none: true as const, at: day }
          : { column: body.tenancy.column, root: body.tenancy.root, confirmed: true as const, at: day }
    const { tenancy: _drop, ...rest } = base
    patch.overrides = { ...rest, ...(tenancy ? { tenancy } : {}) }
    if (body.tenancy !== undefined) audit.tenancy = tenancy ?? 'cleared'
  }
  if (body.testLogins !== undefined) {
    if (body.testLogins === null) {
      Object.assign(patch, { test_a_email_ref: null, test_a_password_ref: null, test_b_email_ref: null, test_b_password_ref: null })
      audit.testLogins = 'removed'
    } else {
      const { a, b } = body.testLogins
      if (b && a.email.toLowerCase() === b.email.toLowerCase()) return jsonError(c, 'VALIDATION_ERROR', 'Use two different test accounts.', 400)
      try {
        const kind = 'security-check'
        patch.test_a_email_ref = await deps.storeSecret(db as never, access.projectId, kind, 'test_a_email', a.email)
        patch.test_a_password_ref = await deps.storeSecret(db as never, access.projectId, kind, 'test_a_password', a.password)
        patch.test_b_email_ref = b ? await deps.storeSecret(db as never, access.projectId, kind, 'test_b_email', b.email) : null
        patch.test_b_password_ref = b ? await deps.storeSecret(db as never, access.projectId, kind, 'test_b_password', b.password) : null
      } catch {
        return jsonError(c, 'DB_ERROR', 'Could not store the test logins safely, so nothing was saved.', 500)
      }
      audit.testLogins = b ? 'set' : 'set_a_only'
    }
  }
  const { data, error } = await db.from('security_check_settings').upsert(patch, { onConflict: 'project_id' }).select('overrides, live_tests, public_key, test_a_email_ref, test_a_password_ref, test_b_email_ref, test_b_password_ref, updated_at').maybeSingle()
  if (error) return jsonError(c, 'DB_ERROR', 'Could not save the security check settings.', 500)
  await deps.logAudit(db as never, access.projectId, c.get('userId') as string, 'settings.updated', 'security_check_settings', access.projectId, audit).catch((e) => {
    // The change is saved; say loudly that its audit row is missing.
    log.child('security-check').error('security check settings changed without an audit row', { projectId: access.projectId, err: String((e as Error)?.message ?? e).slice(0, 200) })
  })
  return c.json({ ok: true, data: settingsView(data as Record<string, unknown> | null) })
}

const decideSchema = z.object({
  action: z.enum(['accept', 'later', 'reopen', 'remove']),
  reportIds: boundedArray(z.string().regex(UUID_RE, 'each report id must be a uuid'), 100, { min: 1, minMessage: 'pick at least one finding' }),
  reason: z.string().trim().max(300).optional(),
  until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  // "remove": the live-only objects to drop on one drift finding (none keeps them all).
  objects: boundedArray(z.string().min(1).max(220), 500).optional(),
})

async function decide(c: Context, deps: SecurityRouteDeps): Promise<Response> {
  const db = deps.getServiceClient()
  const access = await projectAccess(c, deps, db)
  if (access instanceof Response) return access
  const viewer = denyViewerWrite(c, access.role, 'change a security finding')
  if (viewer) return viewer
  const parsed = decideSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return jsonError(c, 'VALIDATION_ERROR', parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '), 400)
  const body = parsed.data
  const reason = body.reason?.trim() || null
  if (body.action !== 'reopen' && !reason) return jsonError(c, 'VALIDATION_ERROR', 'Say why. It is kept in the audit log.', 400)
  if (body.action === 'later' && !body.until) return jsonError(c, 'VALIDATION_ERROR', 'Pick the day it comes back.', 400)
  if (body.action === 'remove' && !body.objects) return jsonError(c, 'VALIDATION_ERROR', 'Name the objects to remove (none keeps them all).', 400)
  // On a database other apps share, only the objects the latest scan found to be this app's own can be
  // removed (drift-owner.ts); decideFindings refuses the rest with this line.
  let sharedLine: string | null = null
  if (body.action === 'remove' && (body.objects?.length ?? 0) > 0) {
    const { data: ps } = await db.from('project_settings').select('supabase_project_ref').eq('project_id', access.projectId).maybeSingle()
    const shared = await sharedDatabase(db, access.projectId, (ps as { supabase_project_ref?: string | null } | null)?.supabase_project_ref ?? null)
    if (shared) sharedLine = sharedDatabaseLine(shared, true)
  }
  // A scan in progress read the choices at its start and would undo this one when it files.
  const heldUntil = await securityLeaseHeldUntil(db, access.projectId, deps.now())
  if (heldUntil) {
    c.header('Retry-After', String(Math.max(1, Math.ceil((Date.parse(heldUntil) - deps.now().getTime()) / 1000))))
    return jsonError(c, 'RUN_IN_PROGRESS', 'A security check of this app is running. Try again when it finishes.', 409)
  }
  const userId = c.get('userId') as string
  // Audit first (ADR 0090): accepting a risk, putting it off, reopening or removing is recorded
  // before anything changes. No row, no change. The per-finding outcomes follow below.
  const refused = await requireAudit(c, db as never, {
    projectId: access.projectId,
    actorId: userId,
    action: 'security_check.decided',
    resourceType: 'security_check_settings',
    resourceId: access.projectId,
    metadata: { decision: body.action, reason, until: body.until ?? null, reportIds: body.reportIds.slice(0, 100), ...(body.objects ? { objects: body.objects.slice(0, 100) } : {}) },
  })
  if (refused) return refused
  const out = await decideFindings(db, access.projectId, userId, { action: body.action, reportIds: body.reportIds, reason, until: body.until ?? null, objects: body.objects ?? null, sharedLine }, deps.now())
  if ('error' in out) return jsonError(c, out.conflict ? 'CONFLICT' : 'VALIDATION_ERROR', out.error, out.conflict ? 409 : 400)
  for (const t of out.transitions) {
    deps.transition(db as never, { reportId: t.reportId, projectId: access.projectId, reporterTokenHash: t.reporterTokenHash, previousStatus: t.from, newStatus: t.to, actor: { kind: 'admin', id: userId }, closedReason: t.closedReason, notifyReporter: false })
  }
  const noAuditRow = (e: unknown) => {
    log.child('security-check').error('security finding decision without an audit row', { projectId: access.projectId, err: String((e as Error)?.message ?? e).slice(0, 200) })
  }
  if (body.action === 'remove') {
    // Keep or remove: one audit row per live-only object, so the log says who chose what for each.
    await Promise.all(out.objectChoices.slice(0, 100).map((o) =>
      deps.logAudit(db as never, access.projectId, userId, 'security_check.decided', 'report', o.reportId, { decision: o.choice, object: o.object, reason }).catch(noAuditRow),
    ))
  } else {
    await deps.logAudit(db as never, access.projectId, userId, 'security_check.decided', 'security_check_settings', access.projectId, {
      decision: body.action,
      reason,
      until: body.until ?? null,
      // Each finding and what happened to it, so the audit log says more than a count.
      outcomes: out.results.slice(0, 100).map((r) => ({ reportId: r.reportId, outcome: r.outcome })),
    }).catch(noAuditRow)
  }
  const settings = out.settings ?? (await db.from('security_check_settings').select('overrides, live_tests, public_key, test_a_email_ref, test_a_password_ref, test_b_email_ref, test_b_password_ref, updated_at').eq('project_id', access.projectId).maybeSingle()).data
  return c.json({ ok: true, data: { results: out.results, settings: settingsView(settings as Record<string, unknown> | null) } })
}
