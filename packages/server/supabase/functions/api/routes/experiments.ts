// experiments.ts — A/B experiment admin endpoints + SDK assignment endpoint
//
// Admin:
//   GET  /v1/admin/experiments                      — list experiments
//   POST /v1/admin/experiments                      — create experiment
//   GET  /v1/admin/experiments/:id                  — experiment detail + variants
//   PATCH /v1/admin/experiments/:id                 — update experiment
//   DELETE /v1/admin/experiments/:id                — delete draft experiment
//   POST /v1/admin/experiments/:id/variants         — add variant
//   PATCH /v1/admin/experiments/:id/variants/:vid   — update variant
//   DELETE /v1/admin/experiments/:id/variants/:vid  — remove variant
//   POST /v1/admin/experiments/:id/analyze          — run experiment-analyzer
//   POST /v1/admin/experiments/:id/launch           — set status = 'running'
//   POST /v1/admin/experiments/:id/stop             — set status = 'stopped'
//
// SDK (project API key):
//   POST /v1/sdk/experiment/assign  — assign a reporter token to a variant
//   POST /v1/sdk/experiment/convert — record a conversion event
//
// Access: checkProjectAccessIfNamed only checks a project_id it is handed, and the
// :id routes carry none, so every :id handler resolves the experiment's
// project and runs the same fail-closed check (experimentAccess). The SDK
// routes are bound to the key's project. Until 2026-09-22 any signed-in
// account could read, edit, launch, stop or delete another organization's
// experiments by id, create one in any project, and anyone at all could
// write assignments and conversions.
//
// Phase 5 — Mushi closed-loop evolution

import { Hono, type Context } from 'npm:hono@4'
import { z } from 'npm:zod@3'
import { requireAuth } from '../middleware/auth.ts'
import { checkProjectAccessIfNamed } from '../middleware/project.ts'
import { apiKeyAuth } from '../../_shared/auth.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { reporterKey } from '../../_shared/reporter-token.ts'
import { experimentTransitionError, type ExperimentAction } from '../../_shared/experiment-lifecycle.ts'
import { readWorkerResult } from '../../_shared/worker-result.ts'
import { assertTargetProjectAccess, ownedProjectIds, resolveOwnedProject } from '../shared.ts'
import { dbError } from '../shared.ts'
import type { Variables } from '../types.ts'
import { projectOrgRow } from '../../_shared/project-org.ts'

function db() { return getServiceClient() }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function notFound(c: Context) {
  return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Not found' } }, 404)
}

/** null when the caller may act on this experiment, else the refusal. */
async function experimentAccess(c: Context<{ Variables: Variables }>, experimentId: string): Promise<Response | null> {
  if (!UUID_RE.test(experimentId)) return notFound(c)
  const { data } = await db().from('experiments').select('project_id').eq('id', experimentId).maybeSingle()
  if (!data?.project_id) return notFound(c)
  const access = await assertTargetProjectAccess(c, db(), c.get('userId') as string, data.project_id as string)
  return access.ok ? null : access.response
}

/**
 * The experiment's status and variant count, or the 404 to send. Used to
 * gate launch / stop / delete on experimentTransitionError.
 */
async function loadForTransition(
  c: Context<{ Variables: Variables }>,
  experimentId: string,
  action: ExperimentAction,
): Promise<Response | null> {
  const { data, error } = await db()
    .from('experiments')
    .select('status, experiment_variants(id)')
    .eq('id', experimentId)
    .maybeSingle()
  if (error) return dbError(c, error)
  if (!data) return notFound(c)
  const variants = (data as { experiment_variants?: unknown[] | null }).experiment_variants ?? []
  const reason = experimentTransitionError(action, data.status as string, variants.length)
  if (reason) return c.json({ ok: false, error: { code: 'INVALID_STATE', message: reason } }, 409)
  return null
}

const variantCreateSchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().max(5000).nullish(),
  config: z.record(z.unknown()).nullish(),
  traffic_weight: z.number().min(0).max(1).optional(),
})

const sdkAssignSchema = z.object({
  experiment_id: z.string().uuid(),
  reporter_token: z.string().min(1).max(256),
  end_user_id: z.string().uuid().nullish(),
})

const sdkConvertSchema = z.object({
  experiment_id: z.string().uuid(),
  reporter_token: z.string().min(1).max(256),
  conversion_value: z.number().finite().nullish(),
})

const experimentPatchSchema = z
  .object({
    name: z.string().min(1).max(200).optional(),
    description: z.string().max(5000).nullable().optional(),
    hypothesis: z.string().max(5000).nullable().optional(),
    traffic_split: z.number().min(0).max(100).optional(),
    bandit_enabled: z.boolean().optional(),
    status: z.enum(['draft', 'running', 'stopped', 'completed']).optional(),
  })
  .strict()

const experimentCreateSchema = z.object({
  project_id: z.string().uuid(),
  name: z.string().trim().min(1).max(200),
  description: z.string().max(5000).nullable().optional(),
  hypothesis: z.string().max(5000).nullable().optional(),
  traffic_split: z.number().min(0).max(100).optional(),
  bandit_enabled: z.boolean().optional(),
})

const variantPatchSchema = z
  .object({
    name: z.string().min(1).max(200).optional(),
    description: z.string().max(5000).nullable().optional(),
    config: z.record(z.unknown()).optional(),
    traffic_weight: z.number().min(0).max(100).optional(),
    bandit_alpha: z.number().positive().optional(),
    bandit_beta: z.number().positive().optional(),
  })
  .strict()

export function registerExperimentsRoutes(parent: Hono<{ Variables: Variables }>) {
  // GET /v1/admin/experiments/stats — posture banner + EXPERIMENTS SNAPSHOT.
  parent.get('/v1/admin/experiments/stats', requireAuth, async (c) => {
    const userId = c.get('userId') as string

    const empty = {
      hasAnyProject: false,
      projectId: null as string | null,
      projectName: null as string | null,
      projectCount: 0,
      totalExperiments: 0,
      draftCount: 0,
      runningCount: 0,
      stoppedCount: 0,
      completedCount: 0,
      winnersFound: 0,
      draftsReadyToLaunch: 0,
      banditEnabledCount: 0,
      totalVariants: 0,
      totalAssignments: 0,
      totalConversions: 0,
      conversionRatePct: 0,
      lastExperimentAt: null as string | null,
      topPriority: 'no_project' as
        | 'no_project'
        | 'no_experiments'
        | 'running'
        | 'draft_ready'
        | 'winners_found'
        | 'draft_incomplete'
        | 'healthy',
      topPriorityLabel: null as string | null,
      topPriorityTo: null as string | null,
    }

    const projectIds = await ownedProjectIds(db(), userId)
    if (projectIds.length === 0) {
      return c.json({ ok: true, data: empty })
    }

    const resolvedProject = await resolveOwnedProject(c, db(), userId, {
      noProjectResponse: () =>
        c.json({
          ok: true,
          data: { ...empty, hasAnyProject: true, projectCount: projectIds.length },
        }),
    })
    if ('response' in resolvedProject) return resolvedProject.response
    const activeProject = resolvedProject.project
    const pid = activeProject.id

    const experimentsRes = await db()
      .from('experiments')
      .select('id, status, bandit_enabled, winner_variant_id, created_at')
      .eq('project_id', pid)
      .order('created_at', { ascending: false })

    const experiments = experimentsRes.data ?? []
    const experimentIds = experiments.map((e) => e.id)

    const [variantsRes, totalAssignmentsRes, totalConversionsRes] =
      experimentIds.length > 0
        ? await Promise.all([
            db().from('experiment_variants').select('id, experiment_id').in('experiment_id', experimentIds),
            // Server-side count avoids loading every assignment row into memory —
            // this table grows with end-user SDK traffic (one row per user per experiment).
            db()
              .from('experiment_assignments')
              .select('id', { count: 'exact', head: true })
              .in('experiment_id', experimentIds),
            db()
              .from('experiment_assignments')
              .select('id', { count: 'exact', head: true })
              .in('experiment_id', experimentIds)
              .eq('converted', true),
          ])
        : [
            { data: [] as Array<{ id: string; experiment_id: string }> },
            { count: 0 },
            { count: 0 },
          ]

    const variants = variantsRes.data ?? []

    const variantCountByExp = variants.reduce<Record<string, number>>((acc, v) => {
      const expId = v.experiment_id as string
      acc[expId] = (acc[expId] ?? 0) + 1
      return acc
    }, {})

    const draftCount = experiments.filter((e) => e.status === 'draft').length
    const runningCount = experiments.filter((e) => e.status === 'running').length
    const stoppedCount = experiments.filter((e) => e.status === 'stopped').length
    const completedCount = experiments.filter((e) => e.status === 'completed').length
    const winnersFound = experiments.filter((e) => e.winner_variant_id != null).length
    const banditEnabledCount = experiments.filter((e) => e.bandit_enabled).length
    const draftsReadyToLaunch = experiments.filter(
      (e) => e.status === 'draft' && (variantCountByExp[e.id] ?? 0) >= 2,
    ).length
    const draftIncomplete = experiments.filter(
      (e) => e.status === 'draft' && (variantCountByExp[e.id] ?? 0) < 2,
    ).length

    const totalAssignments = totalAssignmentsRes.count ?? 0
    const totalConversions = totalConversionsRes.count ?? 0
    const conversionRatePct =
      totalAssignments > 0 ? Math.round((totalConversions / totalAssignments) * 1000) / 10 : 0

    let topPriority = empty.topPriority
    let topPriorityLabel: string | null = null
    let topPriorityTo: string | null = null

    if (experiments.length === 0) {
      topPriority = 'no_experiments'
      topPriorityLabel = 'Create your first A/B test to compare UI variants with mSPRT significance tracking.'
      topPriorityTo = '/experiments?tab=new'
    } else if (runningCount > 0) {
      topPriority = 'running'
      topPriorityLabel = `${totalAssignments} assignment${totalAssignments === 1 ? '' : 's'} · ${conversionRatePct}% conversion — run Analyze for always-valid p-values.`
      topPriorityTo = '/experiments?tab=experiments'
    } else if (draftsReadyToLaunch > 0) {
      topPriority = 'draft_ready'
      topPriorityLabel = `${draftsReadyToLaunch} draft${draftsReadyToLaunch === 1 ? '' : 's'} with ≥2 variants — launch to start SDK assignment.`
      topPriorityTo = '/experiments?tab=experiments'
    } else if (winnersFound > 0) {
      topPriority = 'winners_found'
      topPriorityLabel = `${winnersFound} experiment${winnersFound === 1 ? '' : 's'} with a declared winner — review and ship the winning variant.`
      topPriorityTo = '/experiments?tab=experiments'
    } else if (draftIncomplete > 0) {
      topPriority = 'draft_incomplete'
      topPriorityLabel = `${draftIncomplete} draft${draftIncomplete === 1 ? '' : 's'} need at least 2 variants before launch.`
      topPriorityTo = '/experiments?tab=experiments'
    } else {
      topPriority = 'healthy'
      topPriorityLabel = `${experiments.length} experiment${experiments.length === 1 ? '' : 's'} · none running · ${winnersFound} winner${winnersFound === 1 ? '' : 's'}.`
      topPriorityTo = '/experiments?tab=experiments'
    }

    return c.json({
      ok: true,
      data: {
        hasAnyProject: true,
        projectId: pid,
        projectName: activeProject.name ?? null,
        projectCount: projectIds.length,
        totalExperiments: experiments.length,
        draftCount,
        runningCount,
        stoppedCount,
        completedCount,
        winnersFound,
        draftsReadyToLaunch,
        banditEnabledCount,
        totalVariants: variants.length,
        totalAssignments,
        totalConversions,
        conversionRatePct,
        lastExperimentAt: experiments[0]?.created_at ?? null,
        topPriority,
        topPriorityLabel,
        topPriorityTo,
      },
    })
  })

  // Admin routes
  const admin = new Hono<{ Variables: Variables }>()
  admin.use('*', requireAuth, checkProjectAccessIfNamed)

  admin.get('/', async (c) => {
    const projectId = c.req.query('project_id')
    if (!projectId) return c.json({ ok: false, error: { code: 'ERROR', message: 'project_id required' } }, 400)
    const status = c.req.query('status')
    let q = db()
      .from('experiments')
      .select('*, experiment_variants(id, name, traffic_weight, bandit_alpha, bandit_beta)', { count: 'exact' })
      .eq('project_id', projectId)
      .order('created_at', { ascending: false })
    if (status) q = q.eq('status', status)
    const { data, error, count } = await q
    if (error) return dbError(c, error)
    return c.json({ ok: true, data, total: count })
  })

  admin.post('/', async (c) => {
    let raw: unknown
    try {
      raw = await c.req.json()
    } catch {
      return c.json({ ok: false, error: { code: 'BAD_JSON', message: 'Invalid JSON body' } }, 400)
    }
    const parsed = experimentCreateSchema.safeParse(raw)
    if (!parsed.success) {
      const first = parsed.error.issues[0]
      return c.json({
        ok: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: first ? `${first.path.join('.')}: ${first.message}` : 'Invalid experiment payload',
          fieldErrors: Object.fromEntries(
            parsed.error.issues.map((i) => [i.path.join('.') || '_', i.message]),
          ),
        },
      }, 400)
    }
    const { project_id, name, description, hypothesis, traffic_split, bandit_enabled } = parsed.data
    const access = await assertTargetProjectAccess(c, db(), c.get('userId') as string, project_id)
    if (!access.ok) return access.response
    const { data, error } = await db().from('experiments').insert({ project_id, name, description, hypothesis, traffic_split, bandit_enabled }).select().single()
    if (error) return dbError(c, error)
    return c.json({ ok: true, data }, 201)
  })

  admin.get('/:id', async (c) => {
    const denied = await experimentAccess(c, c.req.param('id')!)
    if (denied) return denied
    const { data, error } = await db().from('experiments').select('*, experiment_variants(*)').eq('id', c.req.param('id')!).single()
    if (error) return c.json({ ok: false, error: { code: 'ERROR', message: 'Not found' } }, 404)
    return c.json({ ok: true, data })
  })

  admin.patch('/:id', async (c) => {
    const denied = await experimentAccess(c, c.req.param('id')!)
    if (denied) return denied
    const body = await c.req.json()
    const parsed = experimentPatchSchema.safeParse(body)
    if (!parsed.success) {
      return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: parsed.error.message } }, 400)
    }
    if (Object.keys(parsed.data).length === 0) {
      return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'No valid fields to update' } }, 400)
    }
    const { error } = await db().from('experiments').update(parsed.data).eq('id', c.req.param('id')!)
    if (error) return dbError(c, error)
    return c.json({ ok: true })
  })

  admin.delete('/:id', async (c) => {
    const denied = await experimentAccess(c, c.req.param('id')!)
    if (denied) return denied
    const blocked = await loadForTransition(c, c.req.param('id')!, 'delete')
    if (blocked) return blocked
    const { error } = await db().from('experiments').delete().eq('id', c.req.param('id')!).eq('status', 'draft')
    if (error) return dbError(c, error)
    return c.json({ ok: true })
  })

  admin.post('/:id/variants', async (c) => {
    const denied = await experimentAccess(c, c.req.param('id')!)
    if (denied) return denied
    const parsed = variantCreateSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) {
      const first = parsed.error.issues[0]
      return c.json({
        ok: false,
        error: { code: 'VALIDATION_ERROR', message: first ? `${first.path.join('.') || 'variant'}: ${first.message}` : 'Invalid variant' },
      }, 400)
    }
    const { name, description, config, traffic_weight } = parsed.data
    const { data, error } = await db().from('experiment_variants').insert({ experiment_id: c.req.param('id')!, name, description, config, traffic_weight }).select().single()
    if (error) return dbError(c, error)
    return c.json({ ok: true, data }, 201)
  })

  admin.patch('/:id/variants/:vid', async (c) => {
    const denied = await experimentAccess(c, c.req.param('id')!)
    if (denied) return denied
    const body = await c.req.json()
    const parsed = variantPatchSchema.safeParse(body)
    if (!parsed.success) {
      return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: parsed.error.message } }, 400)
    }
    if (Object.keys(parsed.data).length === 0) {
      return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'No valid fields to update' } }, 400)
    }
    const { error } = await db().from('experiment_variants').update(parsed.data).eq('id', c.req.param('vid')!).eq('experiment_id', c.req.param('id')!)
    if (error) return dbError(c, error)
    return c.json({ ok: true })
  })

  admin.delete('/:id/variants/:vid', async (c) => {
    const denied = await experimentAccess(c, c.req.param('id')!)
    if (denied) return denied
    await db().from('experiment_variants').delete().eq('id', c.req.param('vid')!).eq('experiment_id', c.req.param('id')!)
    return c.json({ ok: true })
  })

  admin.post('/:id/analyze', async (c) => {
    const denied = await experimentAccess(c, c.req.param('id')!)
    if (denied) return denied
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    const res = await fetch(`${supabaseUrl}/functions/v1/experiment-analyzer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${serviceKey}` },
      body: JSON.stringify({ experiment_id: c.req.param('id')! }),
    })
    const result = await readWorkerResult(res, 'The analysis could not finish. Try again in a moment.')
    if (!result.ok) {
      return c.json({ ok: false, error: { code: 'WORKER_FAILED', message: result.message } }, result.status as 502)
    }
    return c.json({ ...result.body, ok: true })
  })

  admin.post('/:id/launch', async (c) => {
    const denied = await experimentAccess(c, c.req.param('id')!)
    if (denied) return denied
    const blocked = await loadForTransition(c, c.req.param('id')!, 'launch')
    if (blocked) return blocked
    const { data, error } = await db()
      .from('experiments')
      .update({ status: 'running', start_at: new Date().toISOString() })
      .eq('id', c.req.param('id')!)
      .eq('status', 'draft')
      .select('*, experiment_variants(*)')
      .maybeSingle()
    if (error) return dbError(c, error)
    if (!data) return c.json({ ok: false, error: { code: 'INVALID_STATE', message: 'This experiment changed while you were looking at it. Refresh and try again.' } }, 409)
    return c.json({ ok: true, data })
  })

  admin.post('/:id/stop', async (c) => {
    const denied = await experimentAccess(c, c.req.param('id')!)
    if (denied) return denied
    const blocked = await loadForTransition(c, c.req.param('id')!, 'stop')
    if (blocked) return blocked
    const { data, error } = await db()
      .from('experiments')
      .update({ status: 'stopped', end_at: new Date().toISOString() })
      .eq('id', c.req.param('id')!)
      .eq('status', 'running')
      .select('*, experiment_variants(*)')
      .maybeSingle()
    if (error) return dbError(c, error)
    if (!data) return c.json({ ok: false, error: { code: 'INVALID_STATE', message: 'This experiment changed while you were looking at it. Refresh and try again.' } }, 409)
    return c.json({ ok: true, data })
  })

  parent.route('/v1/admin/experiments', admin)

  // SDK endpoints (project API key via X-Mushi-Api-Key, bound to its project)
  const sdk = new Hono<{ Variables: Variables }>()
  sdk.use('*', apiKeyAuth)

  // Assign reporter to variant (deterministic by reporter key, or bandit).
  // reporter_token is stored as the one-way reporter key, never as sent.
  sdk.post('/assign', async (c) => {
    const parsed = sdkAssignSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ ok: false, error: { code: 'ERROR', message: 'experiment_id and reporter_token required' } }, 400)
    const { experiment_id } = parsed.data
    const projectId = c.get('projectId') as string
    const reporter_token = await reporterKey(parsed.data.reporter_token)

    // Load experiment variants — only this key's project
    const { data: exp } = await db()
      .from('experiments')
      .select('*, experiment_variants(*)')
      .eq('id', experiment_id)
      .eq('project_id', projectId)
      .maybeSingle()
    if (!exp || exp.status !== 'running') return c.json({ ok: false, error: { code: 'ERROR', message: 'Experiment not running' } }, 404)

    // Check existing assignment
    const { data: existing } = await db()
      .from('experiment_assignments')
      .select('variant_id')
      .eq('experiment_id', experiment_id)
      .eq('reporter_token', reporter_token)
      .maybeSingle()
    if (existing) return c.json({ ok: true, variant_id: existing.variant_id, from_cache: true })

    // A client-supplied end user must belong to this project's organization.
    let end_user_id: string | null = null
    if (parsed.data.end_user_id) {
      const { data: project } = await projectOrgRow(db(), projectId)
      const { data: endUser } = await db()
        .from('end_users')
        .select('id')
        .eq('id', parsed.data.end_user_id)
        .eq('organization_id', (project?.organization_id as string | undefined) ?? '')
        .maybeSingle()
      end_user_id = (endUser?.id as string | undefined) ?? null
    }

    const variants = (exp.experiment_variants as Array<{ id: string; traffic_weight: number; bandit_alpha: number; bandit_beta: number }>) ?? []
    if (!variants.length) return c.json({ ok: false, error: { code: 'ERROR', message: 'No variants' } }, 404)

    let chosenVariant: typeof variants[0]

    if (exp.bandit_enabled) {
      // Thompson sampling: draw Beta(alpha, beta) for each variant
      const samples = variants.map(v => {
        // Approximate Beta sample: mode + jitter
        const mode = (v.bandit_alpha - 1) / (v.bandit_alpha + v.bandit_beta - 2 + 1e-9)
        return Math.max(0, Math.min(1, mode + (Math.random() - 0.5) * 0.2))
      })
      const maxIdx = samples.indexOf(Math.max(...samples))
      chosenVariant = variants[maxIdx]
    } else {
      // Weighted random assignment (deterministic by hash)
      const hash = [...reporter_token].reduce((h, c) => (h * 31 + c.charCodeAt(0)) & 0xffffffff, 0)
      const totalWeight = variants.reduce((s, v) => s + v.traffic_weight, 0)
      let cursor = Math.abs(hash) % 1000 / 1000 * totalWeight
      chosenVariant = variants.at(-1)!
      for (const v of variants) {
        cursor -= v.traffic_weight
        if (cursor <= 0) { chosenVariant = v; break }
      }
    }

    await db().from('experiment_assignments').upsert(
      { experiment_id, variant_id: chosenVariant.id, reporter_token, end_user_id },
      { onConflict: 'experiment_id, reporter_token', ignoreDuplicates: true },
    )

    return c.json({ variant_id: chosenVariant.id, from_cache: false })
  })

  // Record a conversion
  sdk.post('/convert', async (c) => {
    const parsed = sdkConvertSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ ok: false, error: { code: 'ERROR', message: 'experiment_id and reporter_token required' } }, 400)
    const { experiment_id, conversion_value } = parsed.data
    const { data: exp } = await db()
      .from('experiments')
      .select('id')
      .eq('id', experiment_id)
      .eq('project_id', c.get('projectId') as string)
      .maybeSingle()
    if (!exp) return c.json({ ok: false, error: { code: 'ERROR', message: 'Experiment not found' } }, 404)
    const reporter_token = await reporterKey(parsed.data.reporter_token)
    await db().from('experiment_assignments').update({
      converted: true,
      converted_at: new Date().toISOString(),
      conversion_value: conversion_value ?? null,
    }).eq('experiment_id', experiment_id).eq('reporter_token', reporter_token)
    return c.json({ ok: true })
  })

  parent.route('/v1/sdk/experiment', sdk)
}
