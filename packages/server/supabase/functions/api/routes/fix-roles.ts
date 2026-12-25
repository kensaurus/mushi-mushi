/**
 * fix-roles.ts — which Cursor model plans, writes and reviews an app's fixes (ADR 0140).
 *
 *   GET /v1/admin/projects/:id/fix-roles   jwtAuth (a console session)
 *     { on, can_change, roles: { plan|write|review: { setting, choices[], last } }, plan_mode }
 *     `on`: the operators' feature fix_role_router is on for this app. `setting` null = the optimiser.
 *     `choices`: the live Cursor models with evidence for the role, their own or inherited. `last`: the latest pick and
 *     why (model, source, quality mean, its 90% interval and draw, cost and where it came from, λ_opp,
 *     λ_pace, pool, candidates; for plan, whether the step ran, its sampled uplift and threshold).
 *   PUT /v1/admin/projects/:id/fix-roles   jwtAuth, owner or admin, audited
 *     { role, model: string | null }: null hands the role back to the optimiser; a model is
 *     checked against the live list first (validateModelSpec), so a bad name never reaches Cursor.
 *     { plan_mode: 'on' | 'off' | null }: force the plan step on or off; null = the optimiser.
 *
 * Console only, like cursor-turns.ts: which models spend an app's Cursor credit is a console
 * decision. Served by api-repo (the router it imports is heavy); api forwards the path.
 */

import type { Hono } from 'npm:hono@4'
import { jwtAuth } from '../../_shared/auth.ts'
import { logAudit } from '../../_shared/audit.ts'
import { canToggleAutofix } from '../../_shared/autofix-toggle.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { log } from '../../_shared/logger.ts'
import { FIX_ROLES, isFixRole, validateModelSpec, type FixRole } from '../../_shared/model-router.ts'
import { loadRouterCatalog, loadRouterPriors, readRoleSettings, routerAccounts, routerFlagOn, withInheritedPriors } from '../../_shared/model-router-db.ts'
import { callerCanAccessProject, dbError } from '../shared.ts'
import type { Variables } from '../types.ts'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const COLUMN: Record<FixRole, string> = { plan: 'fix_plan_model', write: 'fix_write_model', review: 'fix_review_model' }
const LAST_BASE = 'role, source, model, model_id, pool, lambda, quality_mean, quality_sample, cost_value, cost_unit, cost_source, candidates, why, created_at'
// Columns of migration 20261217140000 (read without them before it is applied).
const LAST_COLUMNS = `${LAST_BASE}, lambda_opp, lambda_pace, ci_low, ci_high, report_kind, risk_tier, plan_ran, plan_uplift, plan_threshold`

export interface FixRolesRouteDeps {
  getServiceClient: typeof getServiceClient
  logAudit: typeof logAudit
}

const defaultDeps: FixRolesRouteDeps = {
  getServiceClient,
  logAudit,
}

type Db = ReturnType<typeof getServiceClient>

async function catalogFor(db: Db, projectId: string) {
  const accounts = await routerAccounts(db, projectId, { anyActive: true }).catch(() => [])
  return loadRouterCatalog(db, accounts[0]?.key ?? null)
}

export function registerFixRolesRoutes(app: Hono<{ Variables: Variables }>, deps: FixRolesRouteDeps = defaultDeps): void {
  app.get('/v1/admin/projects/:id/fix-roles', jwtAuth, async (c) => {
    const projectId = c.req.param('id') ?? ''
    const userId = c.get('userId') as string
    const db = deps.getServiceClient()
    if (!UUID_RE.test(projectId)) return c.json({ ok: false, error: { code: 'INVALID_PROJECT_ID', message: 'Project id must be a UUID' } }, 400)
    const access = await callerCanAccessProject(c, db, userId, projectId)
    if (!access.allowed) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found' } }, 404)
    const on = await routerFlagOn(db, projectId)
    if (!on) return c.json({ ok: true, data: { on: false } })
    const [settings, storedPriors, catalog] = await Promise.all([readRoleSettings(db, projectId), loadRouterPriors(db), catalogFor(db, projectId)])
    const priors = await withInheritedPriors(storedPriors, catalog)
    const listed = new Set(catalog.map((m) => m.id.toLowerCase()))
    const roles: Record<string, unknown> = {}
    for (const role of FIX_ROLES) {
      const read = (cols: string) => db.from('model_router_decisions').select(cols).eq('project_id', projectId).eq('role', role).order('created_at', { ascending: false }).limit(1).maybeSingle()
      let { data: last, error: lastErr } = await read(LAST_COLUMNS)
      if (lastErr) ({ data: last } = await read(LAST_BASE))
      const choices = [...new Set(priors.filter((p) => p.model_id && p.roles.includes(role) && listed.has(p.model_id.toLowerCase())).map((p) => p.model_id!.toLowerCase()))].sort()
      roles[role] = { setting: settings[role], choices, last: last ?? null }
    }
    const { data: modeRow } = await db.from('project_settings').select('fix_plan_mode').eq('project_id', projectId).maybeSingle()
    const planMode = (modeRow as { fix_plan_mode?: unknown } | null)?.fix_plan_mode
    return c.json({ ok: true, data: { on: true, can_change: canToggleAutofix(access.role), roles, plan_mode: planMode === 'on' || planMode === 'off' ? planMode : null } })
  })

  app.put('/v1/admin/projects/:id/fix-roles', jwtAuth, async (c) => {
    const projectId = c.req.param('id') ?? ''
    const userId = c.get('userId') as string
    const db = deps.getServiceClient()
    if (!UUID_RE.test(projectId)) return c.json({ ok: false, error: { code: 'INVALID_PROJECT_ID', message: 'Project id must be a UUID' } }, 400)
    const access = await callerCanAccessProject(c, db, userId, projectId)
    if (!access.allowed) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found' } }, 404)
    if (!canToggleAutofix(access.role)) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: "Only the app's owners and admins can choose its fix models." } }, 403)
    }
    const body = (await c.req.json().catch(() => null)) as { role?: unknown; model?: unknown; plan_mode?: unknown } | null
    if (body && 'plan_mode' in body) {
      const mode = body.plan_mode
      if (mode !== null && mode !== 'on' && mode !== 'off') return c.json({ ok: false, error: { code: 'INVALID_PLAN_MODE', message: "plan_mode must be 'on', 'off' or null." } }, 400)
      const { data: prev } = await db.from('project_settings').select('fix_plan_mode').eq('project_id', projectId).maybeSingle()
      // Read the old value before writing: a client may hand back the row it then updates.
      const from = (prev as { fix_plan_mode?: string | null } | null)?.fix_plan_mode ?? null
      const { error } = await db.from('project_settings').upsert({ project_id: projectId, fix_plan_mode: mode }, { onConflict: 'project_id' })
      if (error) return dbError(c, error)
      await deps
        .logAudit(db, projectId, userId, 'settings.updated', 'fix_roles', projectId, { action: 'fix_plan_mode.set', from, to: mode, via: 'console' })
        .catch((err: unknown) => log.warn('fix plan mode audit write failed', { projectId, userId, err: err instanceof Error ? err.message : String(err) }))
      return c.json({ ok: true, data: { plan_mode: mode } })
    }
    if (!isFixRole(body?.role)) return c.json({ ok: false, error: { code: 'INVALID_ROLE', message: `role must be one of ${FIX_ROLES.join(', ')}.` } }, 400)
    const role = body.role
    let model: string | null = null
    if (body.model !== null && body.model !== undefined && body.model !== '') {
      if (typeof body.model !== 'string') return c.json({ ok: false, error: { code: 'INVALID_MODEL', message: 'model must be a Cursor model id or null.' } }, 400)
      const catalog = await catalogFor(db, projectId)
      if (!catalog.length) return c.json({ ok: false, error: { code: 'MODELS_UNREADABLE', message: "Cursor's model list could not be read. Try again, or leave it on Auto." } }, 503)
      const checked = validateModelSpec(body.model, catalog)
      if (!checked.ok) return c.json({ ok: false, error: { code: 'INVALID_MODEL', message: checked.why } }, 400)
      model = checked.spec
    }
    const { data: before } = await db.from('project_settings').select(COLUMN[role]).eq('project_id', projectId).maybeSingle()
    const from = ((before as Record<string, string | null> | null) ?? {})[COLUMN[role]] ?? null
    const { error } = await db.from('project_settings').upsert({ project_id: projectId, [COLUMN[role]]: model }, { onConflict: 'project_id' })
    if (error) return dbError(c, error)
    await deps
      .logAudit(db, projectId, userId, 'settings.updated', 'fix_roles', projectId, {
        action: 'fix_role_model.set',
        role,
        from,
        to: model,
        via: 'console',
      })
      .catch((err: unknown) => log.warn('fix role audit write failed', { projectId, userId, err: err instanceof Error ? err.message : String(err) }))
    return c.json({ ok: true, data: { role, model } })
  })
}
