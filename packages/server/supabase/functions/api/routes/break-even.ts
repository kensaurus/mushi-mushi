/**
 * break-even.ts — how many paying customers each app needs (ADR 0098).
 * Served by api-loop; api forwards these paths (api size budget).
 *
 *   GET  /v1/admin/orgs/:orgId/break-even                     adminOrApiKey(mcp:read)   every app's cost lines, payers, target
 *   GET  /v1/admin/orgs/:orgId/break-even/sources             adminOrApiKey(mcp:read), owner/admin
 *                                                             what the cost importer needs to read for each app
 *                                                             (repository, Supabase project ref, table prefixes, Sentry slugs)
 *   PUT  /v1/admin/orgs/:orgId/break-even/apps/:projectId     adminOrApiKey(mcp:write), owner/admin  prices, channel mix, category, table prefixes
 *   PUT  /v1/admin/orgs/:orgId/break-even/team                adminOrApiKey(mcp:write), owner/admin  the known monthly total
 *   PUT  /v1/admin/orgs/:orgId/break-even/overrides           adminOrApiKey(mcp:write), owner/admin  set or clear your own figure
 *   POST /v1/admin/orgs/:orgId/break-even/lines               adminOrApiKey(mcp:write), owner/admin  the importer's measured lines
 *
 * Same access rule as the spend ledger: an account-level key or a member
 * session, the caller's visible apps only, and writes for team owners and
 * admins. Money figures are never logged.
 */

import type { Hono, MiddlewareHandler } from 'npm:hono@4'
import { z } from 'npm:zod@3'
import { adminOrApiKey } from '../../_shared/auth.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { log } from '../../_shared/logger.ts'
import { errorForLog } from '../../_shared/log-error.ts'
import { readBodyCapped } from '../../_shared/read-body-capped.ts'
import { boundedArray, boundedRecord } from '../../_shared/bounded-array.ts'
import { buildBreakEven } from '../../_shared/break-even/derive.ts'
import { repoFullName } from '../../_shared/repo-target.ts'
import { BENCHMARK_CATEGORIES } from '../../_shared/break-even/vendor-fees.ts'
import { CURRENCIES, PRICE_PERIODS } from '../../_shared/break-even/model.ts'
import { jsonError } from '../shared.ts'
import type { Variables } from '../types.ts'
import { portfolioAccess } from './portfolio-access.ts'

const blog = log.child('break-even')
type Db = ReturnType<typeof getServiceClient>

export const MAX_LINES_PER_POST = 500
const MAX_BODY_BYTES = 512 * 1024

export interface BreakEvenRouteDeps {
  getServiceClient: () => Db
  adminOrApiKeyRead: MiddlewareHandler
  adminOrApiKeyWrite: MiddlewareHandler
  now: () => Date
}

export const defaultBreakEvenDeps: BreakEvenRouteDeps = {
  getServiceClient,
  adminOrApiKeyRead: adminOrApiKey({ scope: 'mcp:read' }) as MiddlewareHandler,
  adminOrApiKeyWrite: adminOrApiKey({ scope: 'mcp:write' }) as MiddlewareHandler,
  now: () => new Date(),
}

const money = z.number().finite().min(0).max(1_000_000)
const fraction = z.number().finite().min(0).max(1)

/** A price as sold. JPY is converted at the dated rate in vendor-fees.ts; nothing else is. */
const priceSchema = z.object({
  amount: z.number().finite().positive().max(10_000_000),
  currency: z.enum(CURRENCIES),
  period: z.enum(PRICE_PERIODS),
}).strict()

const appInputsSchema = z.object({
  /** The app's prices; empty clears them. They count only when no connector reads a price. */
  prices: boundedArray(priceSchema, 12),
  /** Table-name prefixes that are this app's on a shared Supabase project. */
  tablePrefixes: boundedArray(z.string().regex(/^[a-z0-9_]{1,40}$/, 'lower-case letters, digits and _ only'), 10).optional(),
  mix: z.object({ appStore: fraction, play: fraction, stripe: fraction }).nullable(),
  stripeFxShare: fraction,
  category: z.enum(BENCHMARK_CATEGORIES),
  conversionOverride: z.number().finite().gt(0).max(1).nullable(),
  /** The app is not sold (a free app, a portal): its cost counts, with no price and no target. Left out: keep what is stored. */
  notSold: z.boolean().optional(),
}).strict()

const teamSchema = z.object({
  knownMonthlyUsd: money.nullable(),
  knownAsOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  note: z.string().max(500).nullable(),
}).strict()

const COMPONENT = z.string().regex(/^[a-z0-9_.-]{2,80}$/)
const VENDOR = z.string().regex(/^[a-z0-9_-]{2,40}$/)

const overrideSchema = z.object({
  projectId: z.string().uuid().nullable(),
  component: COMPONENT,
  vendor: VENDOR.optional(),
  /** Null clears the override. */
  monthlyUsd: money.nullable(),
  note: z.string().max(300).nullable().optional(),
}).strict()

const lineSchema = z.object({
  projectId: z.string().uuid().nullable(),
  component: COMPONENT,
  vendor: VENDOR,
  label: z.string().min(1).max(120),
  monthlyUsd: money,
  p90Usd: money.nullable().optional(),
  formula: z.string().min(1).max(500),
  inputs: boundedRecord(z.string().max(60), z.union([z.string().max(200), z.number().finite(), z.boolean(), z.null()]), 30, 'at most 30 inputs').optional(),
  source: z.enum(['measured', 'repo_derived', 'list_price', 'assumption']),
  confidence: z.enum(['high', 'medium', 'low']),
  asOf: z.string().datetime({ offset: true }),
  share: z.object({ key: z.string().min(1).max(120), fraction, basis: z.string().min(1).max(200), totalUsd: money }).nullable().optional(),
}).strict()

const linesSchema = z.object({
  lines: boundedArray(lineSchema, MAX_LINES_PER_POST, { min: 1 }),
  /** Remove this team's importer lines for these components that the post does not include (a component that is gone). */
  replaceComponents: boundedArray(COMPONENT, 100).optional(),
}).strict()

async function isOrgAdmin(db: Db, orgId: string, userId: string): Promise<boolean> {
  const { data } = await db.from('organization_members').select('role').eq('organization_id', orgId).eq('user_id', userId).maybeSingle()
  const role = (data as { role?: string } | null)?.role
  return role === 'owner' || role === 'admin'
}

async function readJson(c: { req: { raw: Request; header: (n: string) => string | undefined } }): Promise<{ ok: true; body: unknown } | { ok: false; status: 400 | 413 }> {
  if (Number(c.req.header('content-length') ?? '0') > MAX_BODY_BYTES) return { ok: false, status: 413 }
  const text = await readBodyCapped(c.req.raw, MAX_BODY_BYTES)
  if (text === null) return { ok: false, status: 413 }
  try {
    return { ok: true, body: JSON.parse(text) }
  } catch {
    return { ok: false, status: 400 }
  }
}

const issues = (e: z.ZodError) => e.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ')

export function registerBreakEvenRoutes(app: Hono<{ Variables: Variables }>, deps: BreakEvenRouteDeps = defaultBreakEvenDeps): void {
  app.get('/v1/admin/orgs/:orgId/break-even', deps.adminOrApiKeyRead, async (c) => {
    const db = deps.getServiceClient()
    const access = await portfolioAccess(c, db, c.req.param('orgId') ?? '')
    if (!access.ok) return access.response
    const ids = access.projectIds
    const { data: rows, error } = ids.length ? await db.from('projects').select('id, name, slug').in('id', ids) : { data: [], error: null }
    if (error) return jsonError(c, 'DB_ERROR', 'The apps could not be read. Try again in a minute.', 500)
    try {
      const canEdit = await isOrgAdmin(db, access.orgId, c.get('userId') as string)
      const data = await buildBreakEven(db, {
        organizationId: access.orgId,
        projects: ((rows ?? []) as Array<{ id: string; name: string | null; slug: string | null }>).map((p) => ({ id: p.id, name: p.name ?? p.slug ?? p.id.slice(0, 8), slug: p.slug })),
        canEdit,
        now: deps.now(),
      })
      return c.json({ ok: true, data })
    } catch (err) {
      blog.error('break-even build failed', { orgId: access.orgId, err: errorForLog(err) })
      return jsonError(c, 'BREAK_EVEN_FAILED', 'The break-even view could not be built. Try again in a minute.', 500)
    }
  })

  app.get('/v1/admin/orgs/:orgId/break-even/sources', deps.adminOrApiKeyRead, async (c) => {
    const db = deps.getServiceClient()
    const access = await portfolioAccess(c, db, c.req.param('orgId') ?? '')
    if (!access.ok) return access.response
    if (!(await isOrgAdmin(db, access.orgId, c.get('userId') as string))) return jsonError(c, 'FORBIDDEN', 'Only team owners and admins can read the importer sources.', 403)
    const ids = access.projectIds
    if (ids.length === 0) return c.json({ ok: true, data: { organizationId: access.orgId, apps: [] } })
    const [{ data: projects, error: pErr }, { data: settings, error: sErr }, { data: inputs, error: iErr }] = await Promise.all([
      db.from('projects').select('id, name, slug').in('id', ids),
      // Non-secret columns only: no token, key or webhook secret leaves here.
      db.from('project_settings').select('project_id, github_repo_url, supabase_project_ref, sentry_org_slug, sentry_project_slug').in('project_id', ids),
      db.from('break_even_app_inputs').select('project_id, table_prefixes').eq('organization_id', access.orgId).in('project_id', ids),
    ])
    if (pErr || sErr || iErr) return jsonError(c, 'DB_ERROR', 'The apps could not be read. Try again in a minute.', 500)
    const byId = new Map(((settings ?? []) as Array<Record<string, string | null>>).map((s) => [s.project_id, s]))
    const prefixesOf = new Map(((inputs ?? []) as Array<{ project_id: string; table_prefixes: unknown }>).map((r) => [r.project_id, Array.isArray(r.table_prefixes) ? (r.table_prefixes as string[]) : []]))
    return c.json({
      ok: true,
      data: {
        organizationId: access.orgId,
        apps: ((projects ?? []) as Array<{ id: string; name: string | null; slug: string | null }>).map((p) => {
          const s = byId.get(p.id)
          return {
            projectId: p.id,
            name: p.name ?? p.slug ?? p.id.slice(0, 8),
            slug: p.slug,
            // The importer looks GitHub's own repository names up in this, so a name keeps its dots.
            repo: repoFullName(s?.github_repo_url),
            supabaseRef: s?.supabase_project_ref ?? null,
            tablePrefixes: prefixesOf.get(p.id) ?? [],
            sentry: s?.sentry_org_slug ? { org: s.sentry_org_slug, project: s.sentry_project_slug ?? null } : null,
          }
        }),
      },
    })
  })

  app.put('/v1/admin/orgs/:orgId/break-even/apps/:projectId', deps.adminOrApiKeyWrite, async (c) => {
    const db = deps.getServiceClient()
    const access = await portfolioAccess(c, db, c.req.param('orgId') ?? '')
    if (!access.ok) return access.response
    const userId = c.get('userId') as string
    if (!(await isOrgAdmin(db, access.orgId, userId))) return jsonError(c, 'FORBIDDEN', 'Only team owners and admins can set prices.', 403)
    const projectId = c.req.param('projectId') ?? ''
    if (!access.projectIds.includes(projectId)) return jsonError(c, 'NOT_FOUND', 'That app is not in this team.', 404)
    const raw = await readJson(c)
    if (!raw.ok) return raw.status === 413 ? jsonError(c, 'PAYLOAD_TOO_LARGE', 'The request is too large.', 413) : jsonError(c, 'VALIDATION_ERROR', 'body: the request is not valid JSON', 400)
    const parsed = appInputsSchema.safeParse(raw.body)
    if (!parsed.success) return jsonError(c, 'VALIDATION_ERROR', issues(parsed.error), 400)
    const b = parsed.data
    if (b.mix && b.mix.appStore + b.mix.play + b.mix.stripe <= 0) return jsonError(c, 'VALIDATION_ERROR', 'mix: at least one channel needs a share above 0', 400)
    const { error } = await db.from('break_even_app_inputs').upsert({
      organization_id: access.orgId,
      project_id: projectId,
      prices: b.prices,
      // Left out of the body: keep what is stored.
      ...(b.tablePrefixes ? { table_prefixes: [...new Set(b.tablePrefixes)] } : {}),
      mix_app_store: b.mix?.appStore ?? null,
      mix_play: b.mix?.play ?? null,
      mix_stripe: b.mix?.stripe ?? null,
      stripe_fx_share: b.stripeFxShare,
      category: b.category,
      conversion_override: b.conversionOverride,
      ...(b.notSold !== undefined ? { not_sold: b.notSold } : {}),
      updated_by: userId,
      updated_at: deps.now().toISOString(),
    }, { onConflict: 'project_id' })
    if (error) {
      blog.error('break-even inputs write failed', { orgId: access.orgId, err: errorForLog(error) })
      return jsonError(c, 'DB_ERROR', 'The price could not be saved.', 500)
    }
    return c.json({ ok: true, data: { projectId } })
  })

  app.put('/v1/admin/orgs/:orgId/break-even/team', deps.adminOrApiKeyWrite, async (c) => {
    const db = deps.getServiceClient()
    const access = await portfolioAccess(c, db, c.req.param('orgId') ?? '')
    if (!access.ok) return access.response
    const userId = c.get('userId') as string
    if (!(await isOrgAdmin(db, access.orgId, userId))) return jsonError(c, 'FORBIDDEN', 'Only team owners and admins can set the known total.', 403)
    const raw = await readJson(c)
    if (!raw.ok) return raw.status === 413 ? jsonError(c, 'PAYLOAD_TOO_LARGE', 'The request is too large.', 413) : jsonError(c, 'VALIDATION_ERROR', 'body: the request is not valid JSON', 400)
    const parsed = teamSchema.safeParse(raw.body)
    if (!parsed.success) return jsonError(c, 'VALIDATION_ERROR', issues(parsed.error), 400)
    const { error } = await db.from('break_even_org_inputs').upsert({
      organization_id: access.orgId,
      known_monthly_total_usd: parsed.data.knownMonthlyUsd,
      known_as_of: parsed.data.knownAsOf,
      note: parsed.data.note,
      updated_by: userId,
      updated_at: deps.now().toISOString(),
    }, { onConflict: 'organization_id' })
    if (error) {
      blog.error('break-even team write failed', { orgId: access.orgId, err: errorForLog(error) })
      return jsonError(c, 'DB_ERROR', 'The known total could not be saved.', 500)
    }
    return c.json({ ok: true, data: { organizationId: access.orgId } })
  })

  app.put('/v1/admin/orgs/:orgId/break-even/overrides', deps.adminOrApiKeyWrite, async (c) => {
    const db = deps.getServiceClient()
    const access = await portfolioAccess(c, db, c.req.param('orgId') ?? '')
    if (!access.ok) return access.response
    const userId = c.get('userId') as string
    if (!(await isOrgAdmin(db, access.orgId, userId))) return jsonError(c, 'FORBIDDEN', 'Only team owners and admins can change a cost.', 403)
    const raw = await readJson(c)
    if (!raw.ok) return raw.status === 413 ? jsonError(c, 'PAYLOAD_TOO_LARGE', 'The request is too large.', 413) : jsonError(c, 'VALIDATION_ERROR', 'body: the request is not valid JSON', 400)
    const parsed = overrideSchema.safeParse(raw.body)
    if (!parsed.success) return jsonError(c, 'VALIDATION_ERROR', issues(parsed.error), 400)
    const b = parsed.data
    if (b.projectId && !access.projectIds.includes(b.projectId)) return jsonError(c, 'NOT_FOUND', 'That app is not in this team.', 404)
    if (b.monthlyUsd === null) {
      const del = db.from('cost_model_overrides').delete().eq('organization_id', access.orgId).eq('component', b.component)
      const { error } = await (b.projectId ? del.eq('project_id', b.projectId) : del.is('project_id', null))
      if (error) return jsonError(c, 'DB_ERROR', 'The figure could not be cleared.', 500)
      return c.json({ ok: true, data: { cleared: true } })
    }
    const row = {
      organization_id: access.orgId,
      project_id: b.projectId,
      component: b.component,
      vendor: b.vendor ?? 'override',
      monthly_usd: b.monthlyUsd,
      note: b.note ?? null,
      set_by: userId,
      updated_at: deps.now().toISOString(),
    }
    const { error } = await db.from('cost_model_overrides').upsert(row, { onConflict: 'organization_id,project_id,component' })
    if (error) {
      blog.error('break-even override write failed', { orgId: access.orgId, err: errorForLog(error) })
      return jsonError(c, 'DB_ERROR', 'The figure could not be saved.', 500)
    }
    return c.json({ ok: true, data: { cleared: false } })
  })

  app.post('/v1/admin/orgs/:orgId/break-even/lines', deps.adminOrApiKeyWrite, async (c) => {
    const db = deps.getServiceClient()
    const access = await portfolioAccess(c, db, c.req.param('orgId') ?? '')
    if (!access.ok) return access.response
    const userId = c.get('userId') as string
    if (!(await isOrgAdmin(db, access.orgId, userId))) return jsonError(c, 'FORBIDDEN', 'Only team owners and admins can post cost lines.', 403)
    const raw = await readJson(c)
    if (!raw.ok) return raw.status === 413 ? jsonError(c, 'PAYLOAD_TOO_LARGE', `At most ${MAX_LINES_PER_POST} lines a post.`, 413) : jsonError(c, 'VALIDATION_ERROR', 'body: the request is not valid JSON', 400)
    const parsed = linesSchema.safeParse(raw.body)
    if (!parsed.success) return jsonError(c, 'VALIDATION_ERROR', issues(parsed.error), 400)
    const { lines, replaceComponents } = parsed.data
    const outside = lines.find((l) => l.projectId && !access.projectIds.includes(l.projectId))
    if (outside) return jsonError(c, 'NOT_FOUND', `App ${outside.projectId} is not in this team.`, 404)
    const seen = new Set<string>()
    for (const l of lines) {
      const k = `${l.projectId ?? '-'}|${l.component}`
      if (seen.has(k)) return jsonError(c, 'VALIDATION_ERROR', `lines: ${l.component} appears twice for the same app`, 400)
      seen.add(k)
    }
    const nowIso = deps.now().toISOString()
    const rows = lines.map((l) => ({
      organization_id: access.orgId,
      project_id: l.projectId,
      component: l.component,
      vendor: l.vendor,
      label: l.label,
      monthly_usd: l.monthlyUsd,
      p90_usd: l.p90Usd ?? null,
      formula: l.formula,
      inputs: l.inputs ?? {},
      source: l.source,
      confidence: l.confidence,
      as_of: l.asOf,
      share_key: l.share?.key ?? null,
      share_fraction: l.share?.fraction ?? null,
      share_basis: l.share?.basis ?? null,
      share_total_usd: l.share?.totalUsd ?? null,
      posted_by: userId,
      updated_at: nowIso,
    }))
    const { error } = await db.from('cost_model_lines').upsert(rows, { onConflict: 'organization_id,project_id,component' })
    if (error) {
      blog.error('cost lines write failed', { orgId: access.orgId, count: rows.length, err: errorForLog(error) })
      return jsonError(c, 'DB_ERROR', 'The lines could not be saved. Nothing was changed.', 500)
    }
    let removed = 0
    if (replaceComponents?.length) {
      const { data: old, error: readErr } = await db.from('cost_model_lines').select('id, project_id, component').eq('organization_id', access.orgId).in('component', replaceComponents)
      if (readErr) return jsonError(c, 'DB_ERROR', 'The lines were saved, but older ones could not be checked. Post again.', 500)
      const stale = ((old ?? []) as Array<{ id: string; project_id: string | null; component: string }>).filter((r) => !seen.has(`${r.project_id ?? '-'}|${r.component}`)).map((r) => r.id)
      if (stale.length) {
        const { error: delErr } = await db.from('cost_model_lines').delete().eq('organization_id', access.orgId).in('id', stale)
        if (delErr) return jsonError(c, 'DB_ERROR', 'The lines were saved, but older ones could not be removed. Post again.', 500)
        removed = stale.length
      }
    }
    return c.json({ ok: true, data: { saved: rows.length, removed } })
  })
}
