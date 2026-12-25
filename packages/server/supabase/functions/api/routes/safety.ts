/**
 * FILE: packages/server/supabase/functions/api/routes/safety.ts
 * PURPOSE: Automatic safety stops and kill switches in the console (ADR 0092).
 *
 *   GET   /v1/admin/projects/:pid/safety                 open and recent stops, both switch rows,
 *                                                        thresholds, behaviour trend, history (members)
 *   POST  /v1/admin/projects/:pid/safety/stops/:id/reset { reason } owner or admin, console session
 *   PUT   /v1/admin/projects/:pid/safety/switches        { fix, dispatch, merge, llm, reason } owner or admin
 *   PATCH /v1/admin/projects/:pid/safety/settings        thresholds within bounds, owner or admin
 *   PUT   /v1/admin/safety/platform                      { fix, dispatch, merge, llm, loadFreeze?, reason } the operator only
 *   PUT   /v1/admin/projects/:pid/safety/widget          { paused, versions?, reason } owner or admin (ADR 0122)
 *   PUT   /v1/admin/safety/platform/widget               { paused, versions?, reason } the operator only
 *   PUT   /v1/admin/projects/:pid/safety/ring            { ring: 0 | 1, reason } owner or admin (ADR 0122)
 *   PUT   /v1/admin/safety/flags/:name                   { stage, reason } the operator only (ADR 0122)
 *
 * A reset, a switch change or a threshold change writes its audit row first
 * (requireAudit, ADR 0090): when the row cannot be written, nothing changes
 * and the caller gets 503 AUDIT_UNAVAILABLE. The SQL functions then write the
 * stop or switch and its safety_events row (migration 20261202230000). The
 * platform switch has no project, so its record is the safety_events row.
 * A key (API or MCP) can read, never reset or switch: those need a person
 * signed in to the console.
 */

import { askSettingGuard, sendSettingMarks } from '../../_shared/setting-guard.ts'
import type { Context, Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { adminOrApiKey, jwtAuth } from '../../_shared/auth.ts'
import { logAudit } from '../../_shared/audit.ts'
import { requireAudit } from '../../_shared/audit-required.ts'
import { resetHealthSignalsCache } from '../../_shared/health-signals.ts'
import { isOperatorProject, isOperatorUser } from '../../_shared/operator-gate.ts'
import { callerCanAccessProject } from '../shared.ts'
import { parseWidgetSwitch } from '../../_shared/sdk-config.ts'
import type { ReleaseStage } from '../../_shared/rollout-flags.ts'
import { KNOWN_FLAGS, knownFlag, parseRing, resetRolloutCache, stageWithRow } from '../../_shared/rollout.ts'
import { changeFailureFor } from '../../_shared/change-failure.ts'

type Ctx = Context<{ Variables: Variables }>
type Db = ReturnType<typeof getServiceClient>
type Role = 'owner' | 'admin' | 'member' | 'viewer' | null

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Bounds match the CHECK constraint project_settings_safety_bounds. */
export const SAFETY_SETTING_BOUNDS = {
  windowHours: { column: 'safety_window_hours', min: 6, max: 168, integer: true },
  regressionsMax: { column: 'safety_regressions_max', min: 2, max: 100, integer: true },
  spendMultiplier: { column: 'safety_spend_multiplier', min: 1.5, max: 50, integer: false },
  spendFloorUsd: { column: 'safety_spend_floor_usd', min: 1, max: 10000, integer: false },
  spendCeilingUsd: { column: 'safety_spend_ceiling_usd', min: 1, max: 100000, integer: false },
  failureStreak: { column: 'safety_failure_streak', min: 3, max: 100, integer: true },
  monthlyAlertUsd: { column: 'monthly_llm_alert_usd', min: 1, max: 1000000, integer: false, nullable: true },
} as const

const SETTINGS_COLUMNS = Object.values(SAFETY_SETTING_BOUNDS).map((b) => b.column).join(', ')

/** The project_settings patch for a body, or the first problem in plain words. */
export function parseSafetySettings(body: Record<string, unknown>): { ok: true; patch: Record<string, number | null> } | { ok: false; message: string } {
  const patch: Record<string, number | null> = {}
  for (const [key, b] of Object.entries(SAFETY_SETTING_BOUNDS)) {
    if (!(key in body)) continue
    const raw = body[key]
    if (raw === null && 'nullable' in b && b.nullable) {
      patch[b.column] = null
      continue
    }
    const n = typeof raw === 'number' ? raw : Number.NaN
    if (!Number.isFinite(n) || n < b.min || n > b.max || (b.integer && !Number.isInteger(n))) {
      return { ok: false, message: `${key} must be ${b.integer ? 'a whole number' : 'a number'} from ${b.min} to ${b.max}.` }
    }
    patch[b.column] = n
  }
  if (!Object.keys(patch).length) return { ok: false, message: 'Nothing to change.' }
  return { ok: true, patch }
}

/**
 * A switch body, or the problem. Every flag is required, so a missing one is never read as "on".
 * `loadFreeze` (the platform load freeze) is optional: absent keeps the stored value.
 */
export function parseSwitches(body: Record<string, unknown>): { ok: true; value: { fix: boolean; dispatch: boolean; merge: boolean; llm: boolean; loadFreeze?: boolean; reason: string } } | { ok: false; message: string } {
  for (const k of ['fix', 'dispatch', 'merge', 'llm']) {
    if (typeof body[k] !== 'boolean') return { ok: false, message: `${k} must be true or false.` }
  }
  if (body.loadFreeze !== undefined && typeof body.loadFreeze !== 'boolean') return { ok: false, message: 'loadFreeze must be true or false.' }
  const reason = typeof body.reason === 'string' ? body.reason.trim() : ''
  if (reason.length < 5) return { ok: false, message: 'Say why in a few words (at least 5 characters).' }
  const value = { fix: body.fix as boolean, dispatch: body.dispatch as boolean, merge: body.merge as boolean, llm: body.llm as boolean, reason: reason.slice(0, 500) }
  return { ok: true, value: typeof body.loadFreeze === 'boolean' ? { ...value, loadFreeze: body.loadFreeze } : value }
}

export interface SafetyRouteDeps {
  getServiceClient: () => Db
  readAuth: (c: Ctx, next: () => Promise<void>) => Promise<unknown>
  jwtAuth: (c: Ctx, next: () => Promise<void>) => Promise<unknown>
  access: (c: Ctx, db: Db, userId: string, projectId: string) => Promise<{ allowed: boolean; role: Role }>
  isOperator: (userId: string) => boolean
  logAudit: typeof logAudit
  now: () => Date
}

export const defaultSafetyRouteDeps: SafetyRouteDeps = {
  getServiceClient,
  readAuth: adminOrApiKey({ scope: 'mcp:read' }) as SafetyRouteDeps['readAuth'],
  jwtAuth: jwtAuth as SafetyRouteDeps['jwtAuth'],
  access: (c, db, userId, projectId) => callerCanAccessProject(c, db, userId, projectId) as Promise<{ allowed: boolean; role: Role }>,
  isOperator: isOperatorUser,
  logAudit,
  now: () => new Date(),
}

function fail(c: Ctx, code: string, message: string, status: 400 | 403 | 404 | 409 | 500): Response {
  return c.json({ ok: false, error: { code, message } }, status)
}

function canManage(c: Ctx, role: Role): boolean {
  return c.get('authMethod') === 'jwt' && (role === 'owner' || role === 'admin')
}

const MANAGE_ONLY = 'Only an owner or admin, signed in to the console, can change safety stops.'

export function registerSafetyRoutes(app: Hono<{ Variables: Variables }>, deps: SafetyRouteDeps = defaultSafetyRouteDeps): void {
  async function project(c: Ctx): Promise<{ db: Db; projectId: string; userId: string; role: Role } | Response> {
    const projectId = c.req.param('pid') ?? ''
    if (!UUID_RE.test(projectId)) return fail(c, 'VALIDATION_ERROR', 'Not a project id.', 400)
    const userId = c.get('userId') as string
    const db = deps.getServiceClient()
    const access = await deps.access(c, db, userId, projectId)
    if (!access.allowed) return fail(c, 'NOT_FOUND', 'Project not found', 404)
    return { db, projectId, userId, role: access.role }
  }

  app.get('/v1/admin/projects/:pid/safety', deps.readAuth as never, async (c: Ctx) => {
    const p = await project(c)
    if (p instanceof Response) return p
    const { db, projectId, userId, role } = p
    const now = deps.now()
    const yesterday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1)).toISOString().slice(0, 10)
    const since = new Date(now.getTime() - 35 * 86_400_000).toISOString().slice(0, 10)
    const [stops, switches, settings, events, daily, drift, widget, freeze] = await Promise.all([
      db.from('safety_stops').select('id, scope, cause, message, detail, tripped_at, reset_at, reset_by, reset_reason').eq('project_id', projectId).order('tripped_at', { ascending: false }).limit(30),
      db.from('automation_switches').select('project_id, fix_paused, dispatch_paused, merge_paused, llm_paused, reason, updated_at').or(`project_id.is.null,project_id.eq.${projectId}`),
      db.from('project_settings').select(SETTINGS_COLUMNS).eq('project_id', projectId).maybeSingle(),
      db.from('safety_events').select('kind, reason, detail, created_at, actor_id').eq('project_id', projectId).order('created_at', { ascending: false }).limit(30),
      db.from('agent_behaviour_daily').select('day, reviews, reviews_merge, reviews_hold, merged, reverted, fix_runs, fix_runs_failed, longest_failure_streak, fix_cost_usd').eq('project_id', projectId).gte('day', since).order('day', { ascending: true }),
      db.rpc('agent_behaviour_drift', { p_project: projectId, p_day: yesterday }),
      // ADR 0122, read on its own: before its migration lands the rest of the page still loads.
      db.from('automation_switches').select('project_id, widget_paused, widget_paused_versions, widget_reason, widget_updated_at').or(`project_id.is.null,project_id.eq.${projectId}`),
      // The platform load freeze, read on its own: before its migration lands the page still loads.
      db.from('automation_switches').select('load_frozen').is('project_id', null).maybeSingle(),
    ])
    // ADR 0122: the app's release ring and the flags in flight, read on their own like the widget.
    const [ringRow, flagRows, changeFailure, ownApp] = await Promise.all([
      db.from('project_settings').select('release_ring').eq('project_id', projectId).maybeSingle(),
      db.from('release_flags').select('name, stage, reason, updated_at'),
      // ADR 0122: change failure rate per model and source; null when a read failed.
      changeFailureFor(db, projectId, now).catch(() => null),
      isOperatorProject(db as never, projectId).catch(() => false),
    ])
    const failed = [stops, switches, settings, events, daily].find((r) => r.error)
    if (failed?.error) return fail(c, 'DB_ERROR', 'Could not read the safety stops. Try again in a minute.', 500)
    const rows = (switches.data ?? []) as Array<{ project_id: string | null; fix_paused: boolean; dispatch_paused: boolean; merge_paused: boolean; llm_paused: boolean; reason: string | null; updated_at: string }>
    const view = (r: (typeof rows)[number] | undefined) =>
      r ? { fix: r.fix_paused, dispatch: r.dispatch_paused, merge: r.merge_paused, llm: r.llm_paused, reason: r.reason, updatedAt: r.updated_at } : { fix: false, dispatch: false, merge: false, llm: false, reason: null, updatedAt: null }
    const widgetRows = (widget.data ?? []) as Array<{ project_id: string | null; widget_paused: boolean; widget_paused_versions: string[] | null; widget_reason: string | null; widget_updated_at: string | null }>
    const widgetView = (r: (typeof widgetRows)[number] | undefined) =>
      r ? { paused: r.widget_paused, versions: r.widget_paused_versions, reason: r.widget_reason, updatedAt: r.widget_updated_at } : { paused: false, versions: null, reason: null, updatedAt: null }
    const s = (settings.data ?? {}) as Record<string, unknown>
    const thresholds = Object.fromEntries(Object.entries(SAFETY_SETTING_BOUNDS).map(([k, b]) => [k, s[b.column] == null ? null : Number(s[b.column])]))
    return c.json({
      ok: true,
      data: {
        projectId,
        stops: stops.data ?? [],
        switches: { platform: view(rows.find((r) => r.project_id == null)), project: view(rows.find((r) => r.project_id === projectId)) },
        // null: the widget switch could not be read (or its migration has not landed).
        ring: ringRow.error
          ? null
          : {
              value: parseRing((ringRow.data as { release_ring?: unknown } | null)?.release_ring) ?? 1,
              flags: KNOWN_FLAGS.map((f) => {
                const o = flagRows.error ? undefined : (flagRows.data ?? []).find((r: { name: string }) => r.name === f.name) as { stage: ReleaseStage; reason: string; updated_at: string } | undefined
                return { name: f.name, description: f.description, stage: stageWithRow(f, o?.stage), codeStage: f.stage, removeBy: f.removeBy, operatorsOnly: f.operators !== null, why: f.operators?.why ?? null, opensWhen: f.operators?.opensWhen ?? null, override: o ? { reason: o.reason, updatedAt: o.updated_at } : null }
                // In ring 0 an ownerOnly flag never reaches another account's app, so it is not listed there.
              }).filter((f) => ownApp || f.stage === 'everyone' || !knownFlag(f.name)?.ownerOnly),
            },
        // null: the load freeze could not be read (or its migration has not landed).
        loadFreeze: freeze.error ? null : Boolean((freeze.data as { load_frozen?: boolean } | null)?.load_frozen),
        widget: widget.error ? null : { platform: widgetView(widgetRows.find((r) => r.project_id == null)), project: widgetView(widgetRows.find((r) => r.project_id === projectId)) },
        thresholds,
        bounds: SAFETY_SETTING_BOUNDS,
        events: events.data ?? [],
        daily: daily.data ?? [],
        drift: drift.error ? null : drift.data,
        changeFailure,
        canManage: canManage(c, role),
        canManagePlatform: c.get('authMethod') === 'jwt' && deps.isOperator(userId),
      },
    })
  })

  app.post('/v1/admin/projects/:pid/safety/stops/:id/reset', deps.jwtAuth as never, async (c: Ctx) => {
    const p = await project(c)
    if (p instanceof Response) return p
    if (!canManage(c, p.role)) return fail(c, 'FORBIDDEN', MANAGE_ONLY, 403)
    const stopId = c.req.param('id') ?? ''
    if (!UUID_RE.test(stopId)) return fail(c, 'VALIDATION_ERROR', 'Not a stop id.', 400)
    const body = (await c.req.json().catch(() => ({}))) as { reason?: unknown }
    const reason = typeof body.reason === 'string' ? body.reason.trim() : ''
    if (reason.length < 5) return fail(c, 'VALIDATION_ERROR', 'Say why it is safe to resume (at least 5 characters).', 400)
    // The stop must belong to this project: a stop id from another app is "not found".
    const { data: stop, error: readErr } = await p.db.from('safety_stops').select('id, project_id, scope, cause, reset_at').eq('id', stopId).eq('project_id', p.projectId).maybeSingle()
    if (readErr) return fail(c, 'DB_ERROR', 'Could not read the stop.', 500)
    if (!stop) return fail(c, 'NOT_FOUND', 'No such safety stop in this app.', 404)
    const open = stop as { scope: string; cause: string; reset_at: string | null }
    if (open.reset_at) return fail(c, 'ALREADY_RESET', 'This stop was already reset.', 409)
    const meta = { scope: open.scope, cause: open.cause, reason: reason.slice(0, 500) }
    const refused = await requireAudit(c, p.db, { projectId: p.projectId, actorId: p.userId, action: 'safety_stop.reset', resourceType: 'safety_stop', resourceId: stopId, metadata: meta })
    if (refused) return refused
    const { data, error } = await p.db.rpc('safety_reset', { p_stop: stopId, p_actor: p.userId, p_reason: reason })
    if (error) {
      await deps.logAudit(p.db, p.projectId, p.userId, 'safety_stop.reset', 'safety_stop', stopId, { ...meta, outcome: 'failed' }).catch(() => {})
      return fail(c, 'DB_ERROR', 'Could not reset the stop. Try again in a minute.', 500)
    }
    return c.json({ ok: true, data: { stop: data } })
  })

  app.put('/v1/admin/projects/:pid/safety/switches', deps.jwtAuth as never, async (c: Ctx) => {
    const p = await project(c)
    if (p instanceof Response) return p
    if (!canManage(c, p.role)) return fail(c, 'FORBIDDEN', MANAGE_ONLY, 403)
    const parsed = parseSwitches((await c.req.json().catch(() => ({}))) as Record<string, unknown>)
    if (!parsed.ok) return fail(c, 'VALIDATION_ERROR', parsed.message, 400)
    const v = parsed.value
    if (v.loadFreeze !== undefined) return fail(c, 'VALIDATION_ERROR', 'The load freeze is a platform switch: only the Mushi Mushi operator sets it.', 400)
    const meta = { fix: v.fix, dispatch: v.dispatch, merge: v.merge, llm: v.llm, reason: v.reason }
    const refused = await requireAudit(c, p.db, { projectId: p.projectId, actorId: p.userId, action: 'safety_switch.changed', resourceType: 'automation_switches', metadata: meta })
    if (refused) return refused
    const { data, error } = await p.db.rpc('safety_set_switches', { p_project: p.projectId, p_actor: p.userId, p_fix: v.fix, p_dispatch: v.dispatch, p_merge: v.merge, p_llm: v.llm, p_reason: v.reason })
    if (error) {
      await deps.logAudit(p.db, p.projectId, p.userId, 'safety_switch.changed', 'automation_switches', undefined, { ...meta, outcome: 'failed' }).catch(() => {})
      return fail(c, 'DB_ERROR', 'Could not change the switches. Try again in a minute.', 500)
    }
    return c.json({ ok: true, data: { switches: data } })
  })

  app.patch('/v1/admin/projects/:pid/safety/settings', deps.jwtAuth as never, async (c: Ctx) => {
    const p = await project(c)
    if (p instanceof Response) return p
    if (!canManage(c, p.role)) return fail(c, 'FORBIDDEN', MANAGE_ONLY, 403)
    const parsed = parseSafetySettings((await c.req.json().catch(() => ({}))) as Record<string, unknown>)
    if (!parsed.ok) return fail(c, 'VALIDATION_ERROR', parsed.message, 400)
    const refused = await requireAudit(c, p.db, { projectId: p.projectId, actorId: p.userId, action: 'safety_settings.updated', resourceType: 'project_settings', metadata: parsed.patch })
    if (refused) return refused
    const { error } = await p.db.from('project_settings').update(parsed.patch).eq('project_id', p.projectId)
    if (error) {
      await deps.logAudit(p.db, p.projectId, p.userId, 'safety_settings.updated', 'project_settings', undefined, { ...parsed.patch, outcome: 'failed' }).catch(() => {})
      return fail(c, 'DB_ERROR', 'Could not save the thresholds.', 500)
    }
    await p.db.from('safety_events').insert({ project_id: p.projectId, kind: 'settings_changed', actor_id: p.userId, detail: parsed.patch })
    return c.json({ ok: true, data: { projectId: p.projectId, ...parsed.patch } })
  })

  // ADR 0122: the widget on this app's sites. Off reaches each site within about 6 minutes
  // (the config cache), in SDK versions that know the switch.
  app.put('/v1/admin/projects/:pid/safety/widget', deps.jwtAuth as never, async (c: Ctx) => {
    const p = await project(c)
    if (p instanceof Response) return p
    if (!canManage(c, p.role)) return fail(c, 'FORBIDDEN', MANAGE_ONLY, 403)
    const parsed = parseWidgetSwitch((await c.req.json().catch(() => ({}))) as Record<string, unknown>)
    if (!parsed.ok) return fail(c, 'VALIDATION_ERROR', parsed.message, 400)
    const v = parsed.value
    const meta = { paused: v.paused, versions: v.versions, reason: v.reason }
    const refused = await requireAudit(c, p.db, { projectId: p.projectId, actorId: p.userId, action: 'safety_widget.changed', resourceType: 'automation_switches', metadata: meta })
    if (refused) return refused
    const { data, error } = await p.db.rpc('safety_set_widget_switch', { p_project: p.projectId, p_actor: p.userId, p_paused: v.paused, p_versions: v.versions, p_reason: v.reason })
    if (error) {
      await deps.logAudit(p.db, p.projectId, p.userId, 'safety_widget.changed', 'automation_switches', undefined, { ...meta, outcome: 'failed' }).catch(() => {})
      return fail(c, 'DB_ERROR', 'Could not change the widget switch. Try again in a minute.', 500)
    }
    return c.json({ ok: true, data: { switches: data } })
  })

  app.put('/v1/admin/safety/platform/widget', deps.jwtAuth as never, async (c: Ctx) => {
    const userId = c.get('userId') as string
    if (c.get('authMethod') !== 'jwt' || !deps.isOperator(userId)) return fail(c, 'FORBIDDEN', 'Only the Mushi Mushi operator can change the platform switches.', 403)
    const parsed = parseWidgetSwitch((await c.req.json().catch(() => ({}))) as Record<string, unknown>)
    if (!parsed.ok) return fail(c, 'VALIDATION_ERROR', parsed.message, 400)
    const v = parsed.value
    const db = deps.getServiceClient()
    const { data, error } = await db.rpc('safety_set_widget_switch', { p_project: null, p_actor: userId, p_paused: v.paused, p_versions: v.versions, p_reason: v.reason })
    if (error) return fail(c, 'DB_ERROR', 'Could not change the platform widget switch.', 500)
    return c.json({ ok: true, data: { switches: data } })
  })

  // ADR 0122: "Get Mushi changes first". Ring 0 gets flagged behaviour changes before everyone.
  app.put('/v1/admin/projects/:pid/safety/ring', deps.jwtAuth as never, async (c: Ctx) => {
    const p = await project(c)
    if (p instanceof Response) return p
    if (!canManage(c, p.role)) return fail(c, 'FORBIDDEN', MANAGE_ONLY, 403)
    const body = (await c.req.json().catch(() => ({}))) as { ring?: unknown; reason?: unknown }
    const ring = parseRing(body.ring)
    if (ring === null) return fail(c, 'VALIDATION_ERROR', 'ring must be 0 (early) or 1 (everyone).', 400)
    const reason = typeof body.reason === 'string' ? body.reason.trim() : ''
    if (reason.length < 5) return fail(c, 'VALIDATION_ERROR', 'Say why in a few words (at least 5 characters).', 400)
    const { data: now, error: nowError } = await p.db.from('project_settings').select('release_ring').eq('project_id', p.projectId).maybeSingle()
    if (nowError) return fail(c, 'DB_ERROR', 'Could not read the release ring. Try again in a minute.', 500)
    const changes = [{ key: 'release_ring' as const, from: parseRing((now as { release_ring?: unknown } | null)?.release_ring) ?? 1, to: ring }]
    const guard = await askSettingGuard(c, p.projectId, changes)
    if (guard instanceof Response) return guard
    const meta = { ring, reason: reason.slice(0, 500) }
    const refused = await requireAudit(c, p.db, { projectId: p.projectId, actorId: p.userId, action: 'release_ring.changed', resourceType: 'project_settings', metadata: meta })
    if (refused) return refused
    const { error } = await p.db.from('project_settings').update({ release_ring: ring }).eq('project_id', p.projectId)
    if (error) {
      await deps.logAudit(p.db, p.projectId, p.userId, 'release_ring.changed', 'project_settings', undefined, { ...meta, outcome: 'failed' }).catch(() => {})
      return fail(c, 'DB_ERROR', 'Could not save the release ring. Try again in a minute.', 500)
    }
    await sendSettingMarks(p.projectId, p.userId, changes, guard.proofId)
    return c.json({ ok: true, data: { projectId: p.projectId, ring } })
  })

  // ADR 0122: the operator pulls a flag back (off) or moves it on without a deploy.
  app.put('/v1/admin/safety/flags/:name', deps.jwtAuth as never, async (c: Ctx) => {
    const userId = c.get('userId') as string
    if (c.get('authMethod') !== 'jwt' || !deps.isOperator(userId)) return fail(c, 'FORBIDDEN', 'Only the Mushi Mushi operator can change a release flag.', 403)
    const name = c.req.param('name') ?? ''
    const flag = knownFlag(name)
    if (!flag) return fail(c, 'NOT_FOUND', 'No such release flag.', 404)
    const body = (await c.req.json().catch(() => ({}))) as { stage?: unknown; reason?: unknown }
    const stage = body.stage
    if (stage !== 'off' && stage !== 'ring0' && stage !== 'everyone') return fail(c, 'VALIDATION_ERROR', 'stage must be off, ring0 or everyone.', 400)
    if (flag.operators && stage === 'everyone') return fail(c, 'VALIDATION_ERROR', 'This feature stays with operators, so it can only be on for them or off. Opening it to everyone takes a code change.', 400)
    const reason = typeof body.reason === 'string' ? body.reason.trim() : ''
    if (reason.length < 5) return fail(c, 'VALIDATION_ERROR', 'Say why in a few words (at least 5 characters).', 400)
    const db = deps.getServiceClient()
    const { data: now, error: nowError } = await db.from('release_flags').select('stage').eq('name', name).maybeSingle()
    if (nowError) return fail(c, 'DB_ERROR', 'Could not read the release flag. Try again in a minute.', 500)
    const from = (now as { stage?: string } | null)?.stage ?? flag.stage
    const changes = [{ key: 'release_flag' as const, part: name, from, to: stage }]
    const guard = await askSettingGuard(c, null, changes)
    if (guard instanceof Response) return guard
    const { error } = await db.from('release_flags').upsert({ name, stage, reason: reason.slice(0, 500), updated_by: userId, updated_at: deps.now().toISOString() }, { onConflict: 'name' })
    if (error) return fail(c, 'DB_ERROR', 'Could not change the release flag.', 500)
    resetRolloutCache()
    await sendSettingMarks(null, userId, changes, guard.proofId)
    return c.json({ ok: true, data: { name, stage } })
  })

  app.put('/v1/admin/safety/platform', deps.jwtAuth as never, async (c: Ctx) => {
    const userId = c.get('userId') as string
    if (c.get('authMethod') !== 'jwt' || !deps.isOperator(userId)) return fail(c, 'FORBIDDEN', 'Only the Mushi Mushi operator can change the platform switches.', 403)
    const parsed = parseSwitches((await c.req.json().catch(() => ({}))) as Record<string, unknown>)
    if (!parsed.ok) return fail(c, 'VALIDATION_ERROR', parsed.message, 400)
    const v = parsed.value
    const db = deps.getServiceClient()
    // p_load_freeze is sent only when the body set it: left out, the stored freeze stays as it is.
    const args = { p_project: null, p_actor: userId, p_fix: v.fix, p_dispatch: v.dispatch, p_merge: v.merge, p_llm: v.llm, p_reason: v.reason }
    const { data, error } = await db.rpc('safety_set_switches', v.loadFreeze === undefined ? args : { ...args, p_load_freeze: v.loadFreeze })
    if (error) return fail(c, 'DB_ERROR', 'Could not change the platform switches.', 500)
    if (v.loadFreeze !== undefined) resetHealthSignalsCache()
    return c.json({ ok: true, data: { switches: data } })
  })
}
