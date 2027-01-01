/**
 * FILE: packages/server/supabase/functions/api/routes/ux-runs.ts
 * PURPOSE: Console mirror of local `mushi-ux` runs (Plan 021 Phase 2, ADR 0020).
 *
 * PUT  /v1/admin/projects/:pid/ux-runs/:localRunId           — CLI: upsert a run snapshot (idempotent)
 * POST /v1/admin/projects/:pid/ux-runs/:localRunId/uploads   — CLI: signed upload URLs for screenshots
 * GET  /v1/admin/projects/:pid/ux-runs                        — list runs
 * GET  /v1/admin/projects/:pid/ux-runs/:localRunId           — one run, its screens (signed image URLs) and attempts
 * POST /v1/admin/projects/:pid/ux-runs/:localRunId/surfaces/:key/report — "File as bug"
 * GET  /v1/admin/projects/:pid/ux-runs/:localRunId/pull-request — the run's PR, checks and mergeability, live from GitHub
 * POST /v1/admin/projects/:pid/ux-runs/:localRunId/merge        — merge that PR on a person's click (console session only; ADR 0017)
 *
 * The CLI authenticates with a project API key (mcp:write); the console with
 * its JWT. Every route checks the caller can access the project. Writes go
 * through the service client because members only have SELECT under RLS.
 */

import type { Context, Hono } from 'npm:hono@4'
import { z } from 'npm:zod@3'
import { boundedArray, boundedRecord } from '../../_shared/bounded-array.ts'
import { limitBody } from '../../_shared/body-limit.ts'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { adminOrApiKey, jwtAuth } from '../../_shared/auth.ts'
import { callerCanAccessProject, dbError, jsonError } from '../shared.ts'
import { logAudit } from '../../_shared/audit.ts'
import { requireAudit } from '../../_shared/audit-required.ts'
import { parsePrRepoRef } from '../../_shared/fix-merge.ts'
import { gatedMergePullRequest } from '../../_shared/gated-merge.ts'
import { MERGE_ON_PULL_REQUESTS, PERSON_PROOF_REQUIRED } from '../../_shared/person-proof.ts'
import { canonicalPrUrl, parsePullRequestUrl } from '../../_shared/pr-substance.ts'
import { fetchPullRequestDetails, type GithubRepoRef } from '../../_shared/github.ts'
import { checkRuns, connectedRepoRefs, prTitle, repoTokenResolver, requiredChecks, sameRepo, stripCiSkips } from '../../_shared/github-pr-checks.ts'
import { GithubAppScopeError } from '../../_shared/github-job-scope.ts'
import { toPublicSupabaseUrl } from '../../_shared/public-url.ts'
import { priceLlmCall } from '../../_shared/llm-cost.ts'
import { log } from '../../_shared/logger.ts'
import { errorForLog } from '../../_shared/log-error.ts'
import { pgSafeText } from '../../_shared/pg-text.ts'
import {
  addedShots,
  buildUxLoopReport,
  countStatuses,
  rowUnchanged,
  summarizeChecks,
  type CheckRunLike,
  uxCapturePath,
  uxShotPaths,
  UX_CAPTURES_BUCKET,
  type UxSurfaceForReport,
} from '../../_shared/ux-runs.ts'

const RUN_ID_RE = /^[0-9]{8}-[0-9]{6}-[a-z0-9]{4}$/
const PR_URL_RE = /^https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/[0-9]+$/
const SURFACE_KEY_RE = /^[a-z0-9][a-z0-9-]{0,79}$/
const READ_URL_TTL_SEC = 3600
const rlog = log.child('ux-runs')
/** PostgREST answers with at most this many rows; a run of 200 screens can have more attempts. */
const READ_PAGE = 1000
/** Pictures per signing call. */
const SIGN_BATCH = 500
/** Upload links minted at once. */
const MINT_AT_ONCE = 10

type Rows = Array<Record<string, unknown>>
type Db = ReturnType<typeof getServiceClient>

/** Every row of a run in one of its two tables, page by page. */
async function rowsOfRun(db: Db, table: 'ux_surfaces' | 'ux_iterations', columns: string, runId: string): Promise<{ rows: Rows; error: { message?: string } | null }> {
  const rows: Rows = []
  for (let from = 0; ; from += READ_PAGE) {
    const q = db.from(table).select(columns).eq('run_id', runId)
    const { data, error } = await (table === 'ux_iterations' ? q.order('n', { ascending: true }) : q).order('id', { ascending: true }).range(from, from + READ_PAGE - 1)
    if (error) return { rows, error }
    const page = (data ?? []) as unknown as Rows
    rows.push(...page)
    if (page.length < READ_PAGE) return { rows, error: null }
  }
}

const Probe = z
  .object({
    axe: boundedArray(z.object({ id: z.string().max(80), impact: z.string().max(20).nullable(), help: z.string().max(300), count: z.number().int().min(0) }), 60),
    overflowX: z.boolean(),
    smallTargets: z.number().int().min(0),
    consoleErrors: z.number().int().min(0),
    cls: z.number().min(0),
    layout: z.number().int().min(0).optional(),
  })
  .nullable()

const Judge = boundedArray(
  z.object({
    viewport: z.string().max(20),
    model: z.string().max(120),
    preferred: z.enum(['before', 'after', 'tie']),
    confidence: z.enum(['low', 'medium', 'high']),
    summary: z.string().max(2000),
    worse: boundedArray(z.object({ what: z.string().max(500), why: z.string().max(500) }), 20).optional(),
    better: boundedArray(z.object({ what: z.string().max(500), why: z.string().max(500) }), 20).optional(),
    error: z.string().max(500).optional(),
  }),
  4,
).nullable()

const Snapshot = z.object({
  // 'cloud' = the run executed on the host's CI (Plan 021 Phase 4), not on a laptop.
  mode: z.enum(['local', 'cloud']).default('local'),
  status: z.enum(['running', 'done', 'failed', 'stopped']),
  agent: z.string().min(1).max(40),
  skill: z.string().max(120).nullable().default(null),
  base_ref: z.string().max(200).nullable().default(null),
  phase: z.enum(['starting', 'worktree', 'install', 'dev-server', 'mapping', 'working', 'reviewing', 'done', 'failed']).nullable().default(null),
  phase_detail: z.string().max(300).nullable().default(null),
  current_surface: z.string().regex(SURFACE_KEY_RE).nullable().default(null),
  current_attempt: z.number().int().min(1).max(20).nullable().default(null),
  // What the agent is doing now; a running mushi-ux refreshes it every 30 s.
  current_progress: z
    .object({
      steps: z.number().int().min(0).max(100_000),
      last_step: z.string().max(300).nullable(),
      files: boundedArray(z.string().max(300), 20),
      started_at: z.string().datetime(),
      timeout_ms: z.number().int().min(0).max(4 * 3_600_000).nullable(),
    })
    .nullable()
    .default(null),
  error: z.string().max(1000).nullable().default(null),
  model: z.string().max(120).nullable(),
  judge_model: z.string().max(120).nullable(),
  // ADR 0072: what the final review spent; absent from CLIs before 2026-11-27.
  judge_usage: z
    .object({
      model: z.string().min(1).max(120),
      judged: z.number().int().min(0).max(10_000),
      reused: z.number().int().min(0).max(10_000),
      input_tokens: z.number().int().min(0).max(1e9),
      output_tokens: z.number().int().min(0).max(1e9),
      cache_read_input_tokens: z.number().int().min(0).max(1e9),
      cache_creation_input_tokens: z.number().int().min(0).max(1e9),
    })
    .optional(),
  branch: z.string().max(200).nullable(),
  base_sha: z.string().regex(/^[0-9a-f]{7,40}$/).nullable(),
  cli_version: z.string().max(40).nullable(),
  // The draft PR the studio opened from the run's branch; absent = unchanged.
  pr: z
    .object({ url: z.string().regex(PR_URL_RE), number: z.number().int().positive() })
    .nullable()
    .optional(),
  started_at: z.string().datetime(),
  finished_at: z.string().datetime().nullable(),
  surfaces: boundedArray(z.object({
        surface_key: z.string().regex(SURFACE_KEY_RE),
        kind: z.enum(['page', 'tab', 'dialog', 'menu']),
        path: z.string().startsWith('/').max(500),
        label: z.string().max(300),
        status: z.enum(['pending', 'baseline', 'iterating', 'accepted', 'reverted', 'skipped', 'regressed', 'blocked']),
        note: z.string().max(1000).nullable(),
        penalty_before: z.number().int().nullable(),
        penalty_after: z.number().int().nullable(),
        probe_before: Probe,
        probe_after: Probe,
        judge: Judge,
        thumbs: z
          .object({ before: z.string().nullable(), after: z.string().nullable(), diff: z.string().nullable() })
          .partial()
          .optional(),
        shots: boundedRecord(z.string(), z.string().max(200), 20).optional(),
        // Small-steps mode: the screen's plan, one entry per step.
        plan: boundedArray(z.object({
              text: z.string().max(300),
              status: z.enum(['pending', 'done', 'skipped', 'failed']),
              attempt: z.number().int().min(1).max(20).nullable().optional(),
            }), 8)
          .nullable()
          .optional(),
        iterations: boundedArray(z.object({
              n: z.number().int().min(1).max(20),
              agent: z.string().min(1).max(40),
              model: z.string().max(120).nullable(),
              duration_ms: z.number().int().min(0).nullable(),
              outcome: z.enum(['accepted', 'rejected', 'agent_failed', 'capture_failed', 'no_change']),
              reason: z.string().max(1000).nullable(),
              commit_sha: z.string().regex(/^[0-9a-f]{7,40}$/).nullable(),
              pixel_diff: boundedRecord(z.string(), z.number(), 20).default({}),
              penalty_after: z.number().int().nullable().optional(),
              // What the agent did, one readable step per line ("[edit] app/page.tsx").
              steps: z.string().max(2000).nullable().optional(),
              // Small-steps mode: the plan step this attempt made.
              step: z.string().max(300).nullable().optional(),
              shots: boundedRecord(z.string(), z.string().max(200), 20).optional(),
            }), 20),
      }), 300),
})

export function registerUxRunsRoutes(app: Hono<{ Variables: Variables }>): void {
  // ── PUT snapshot (CLI) ────────────────────────────────────────────────────
  app.put('/v1/admin/projects/:pid/ux-runs/:runId', adminOrApiKey({ scope: 'mcp:write' }), limitBody('ci'), async (c) => {
    const userId = c.get('userId') as string
    const projectId = c.req.param('pid')!
    const localRunId = c.req.param('runId')!
    if (!RUN_ID_RE.test(localRunId)) return jsonError(c, 'VALIDATION_ERROR', 'Malformed run id.')
    const db = getServiceClient()
    const access = await callerCanAccessProject(c, db, userId, projectId)
    if (!access.allowed) return jsonError(c, 'FORBIDDEN', 'Not a member of this project', 403)
    if (access.role === 'viewer') return jsonError(c, 'FORBIDDEN', 'Viewers cannot sync UX runs.', 403)

    // One NUL or half an emoji in a page's title would refuse the whole run (pg-text.ts).
    const sent = await c.req.json().catch(() => null)
    const parsed = Snapshot.safeParse(JSON.parse(JSON.stringify(sent, (_k, v) => (typeof v === 'string' ? pgSafeText(v) : v)) ?? 'null'))
    if (!parsed.success) return jsonError(c, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid run snapshot')
    const snap = parsed.data
    // ADR 0030: one spelling per PR, and the number must be the URL's own;
    // a run's PR feeds the gated merge, which looks reviews up by repo + number.
    if (snap.pr) {
      const canonical = canonicalPrUrl(snap.pr.url)
      if (!canonical || parsePullRequestUrl(canonical)?.number !== snap.pr.number) {
        return jsonError(c, 'INVALID_PR_URL', 'pr.url must be https://github.com/<owner>/<repo>/pull/<number>, and pr.number must match it.')
      }
      snap.pr = { url: canonical, number: snap.pr.number }
    }
    // A merge is stored on the run (pr_state), and it belongs to the PR it was made on: another PR starts without one.
    let otherPr = false
    if (snap.pr !== undefined) {
      const { data: stored, error: storedErr } = await db
        .from('ux_runs')
        .select('pr_url, pr_number')
        .eq('project_id', projectId)
        .eq('local_run_id', localRunId)
        .maybeSingle()
      if (storedErr) return dbError(c, storedErr)
      const had = stored as { pr_url: string | null; pr_number: number | null } | null
      otherPr = had !== null && ((had.pr_number ?? null) !== (snap.pr?.number ?? null) || (had.pr_url ?? null) !== (snap.pr?.url ?? null))
    }
    const nowIso = new Date().toISOString()
    // ADR 0072: price the review's tokens once, on the server's price table.
    const judgeCost = snap.judge_usage
      ? await priceLlmCall({
          model: snap.judge_usage.model,
          inputTokens: snap.judge_usage.input_tokens,
          outputTokens: snap.judge_usage.output_tokens,
          cacheReadTokens: snap.judge_usage.cache_read_input_tokens,
          cacheWriteTokens: snap.judge_usage.cache_creation_input_tokens,
        })
      : null

    const { data: run, error: runErr } = await db
      .from('ux_runs')
      .upsert(
        {
          project_id: projectId,
          created_by: userId,
          local_run_id: localRunId,
          mode: snap.mode,
          status: snap.status,
          agent: snap.agent,
          model: snap.model,
          judge_model: snap.judge_model,
          skill: snap.skill,
          base_ref: snap.base_ref,
          phase: snap.phase,
          phase_detail: snap.phase_detail,
          current_surface: snap.current_surface,
          current_attempt: snap.current_attempt,
          current_progress: snap.current_progress,
          error: snap.error,
          branch: snap.branch,
          base_sha: snap.base_sha,
          cli_version: snap.cli_version,
          ...(snap.pr !== undefined ? { pr_url: snap.pr?.url ?? null, pr_number: snap.pr?.number ?? null } : {}),
          ...(otherPr ? { pr_state: null, pr_merged_at: null } : {}),
          ...(snap.judge_usage && judgeCost
            ? {
                cost_usd: judgeCost.costUsd,
                cost: {
                  judged: snap.judge_usage.judged,
                  cached: snap.judge_usage.reused,
                  unpriced: judgeCost.costUsd == null ? snap.judge_usage.judged : 0,
                  input_tokens: snap.judge_usage.input_tokens,
                  output_tokens: snap.judge_usage.output_tokens,
                },
              }
            : {}),
          counts: countStatuses(snap.surfaces.map((s) => s.status)),
          started_at: snap.started_at,
          finished_at: snap.finished_at,
          updated_at: nowIso,
        },
        { onConflict: 'project_id,local_run_id' },
      )
      .select('id')
      .single()
    if (runErr || !run) return dbError(c, runErr)
    const runId = (run as { id: string }).id

    const thumb = (name: string | null | undefined) => {
      if (!name) return null
      return uxCapturePath(projectId, runId, name)
    }
    if (snap.surfaces.length > 0) {
      const [haveScreens, haveAttempts] = await Promise.all([
        rowsOfRun(
          db,
          'ux_surfaces',
          'id, run_id, project_id, surface_key, kind, path, label, status, note, penalty_before, penalty_after, probe_before, probe_after, judge, thumb_before, thumb_after, thumb_diff, thumbs, plan',
          runId,
        ),
        rowsOfRun(
          db,
          'ux_iterations',
          'id, run_id, surface_id, project_id, n, agent, model, duration_ms, outcome, reason, commit_sha, pixel_diff, penalty_after, steps, step, thumbs',
          runId,
        ),
      ])
      if (haveScreens.error) return dbError(c, haveScreens.error)
      if (haveAttempts.error) return dbError(c, haveAttempts.error)
      const screenOf = new Map(haveScreens.rows.map((r) => [r.surface_key as string, r]))
      const attemptOf = new Map(haveAttempts.rows.map((r) => [`${r.surface_id} ${r.n}`, r]))
      const idByKey = new Map(haveScreens.rows.map((r) => [r.surface_key as string, r.id as string]))
      const screens = snap.surfaces
        .map((s) => {
          // A mushi-ux that starts again (Resume, "Open draft PR") names no picture at first; versions
          // before 2026-12-30 always do that. It means "nothing new", never "take them away".
          const stored = screenOf.get(s.surface_key)
          const shots = uxShotPaths(projectId, runId, s.surface_key, s.shots, 'surface')
          const named = Object.keys(shots).length > 0 || Boolean(s.thumbs?.before || s.thumbs?.after || s.thumbs?.diff)
          const legacy = (slot: 'before' | 'after' | 'diff') => (named ? thumb(s.thumbs?.[slot]) : ((stored?.[`thumb_${slot}`] as string | null | undefined) ?? null))
          return {
            run_id: runId,
            project_id: projectId,
            surface_key: s.surface_key,
            kind: s.kind,
            path: s.path,
            label: s.label,
            status: s.status,
            note: s.note,
            penalty_before: s.penalty_before,
            penalty_after: s.penalty_after,
            probe_before: s.probe_before,
            probe_after: s.probe_after,
            judge: s.judge,
            thumb_before: legacy('before'),
            thumb_after: legacy('after'),
            thumb_diff: legacy('diff'),
            thumbs: named ? shots : (stored?.thumbs ?? {}),
            plan: s.plan ?? null,
            updated_at: nowIso,
          }
        })
        .filter((row) => !rowUnchanged(row, screenOf.get(row.surface_key)))
      if (screens.length > 0) {
        const { data: rows, error: surfErr } = await db.from('ux_surfaces').upsert(screens, { onConflict: 'run_id,surface_key' }).select('id, surface_key')
        if (surfErr) return dbError(c, surfErr)
        for (const r of (rows ?? []) as Array<{ id: string; surface_key: string }>) idByKey.set(r.surface_key, r.id)
      }
      const iterations = snap.surfaces.flatMap((s) =>
        s.iterations.map((it) => ({
          run_id: runId,
          surface_id: idByKey.get(s.surface_key),
          project_id: projectId,
          n: it.n,
          agent: it.agent,
          model: it.model,
          duration_ms: it.duration_ms,
          outcome: it.outcome,
          reason: it.reason,
          commit_sha: it.commit_sha,
          pixel_diff: it.pixel_diff,
          penalty_after: it.penalty_after ?? null,
          steps: it.steps ?? null,
          step: it.step ?? null,
          thumbs: addedShots(
            uxShotPaths(projectId, runId, s.surface_key, it.shots, 'iteration'),
            attemptOf.get(`${idByKey.get(s.surface_key)} ${it.n}`)?.thumbs as Record<string, string> | null | undefined,
          ),
        })),
      ).filter((it) => it.surface_id && !rowUnchanged(it, attemptOf.get(`${it.surface_id} ${it.n}`)))
      if (iterations.length > 0) {
        const { error: itErr } = await db.from('ux_iterations').upsert(iterations, { onConflict: 'surface_id,n' })
        if (itErr) return dbError(c, itErr)
      }
    }
    return c.json({ ok: true, data: { id: runId, local_run_id: localRunId } })
  })

  // ── POST signed upload URLs (CLI) ─────────────────────────────────────────
  app.post('/v1/admin/projects/:pid/ux-runs/:runId/uploads', adminOrApiKey({ scope: 'mcp:write' }), async (c) => {
    const userId = c.get('userId') as string
    const projectId = c.req.param('pid')!
    const localRunId = c.req.param('runId')!
    const db = getServiceClient()
    const access = await callerCanAccessProject(c, db, userId, projectId)
    if (!access.allowed) return jsonError(c, 'FORBIDDEN', 'Not a member of this project', 403)
    if (access.role === 'viewer') return jsonError(c, 'FORBIDDEN', 'Viewers cannot sync UX runs.', 403)
    const body = z.object({ names: boundedArray(z.string(), 60, { min: 1 }) }).safeParse(await c.req.json().catch(() => null))
    if (!body.success) return jsonError(c, 'VALIDATION_ERROR', 'Send { names: ["<surface>/<before|after|diff>-<desktop|mobile>.png", …] }')

    const { data: run, error } = await db
      .from('ux_runs')
      .select('id')
      .eq('project_id', projectId)
      .eq('local_run_id', localRunId)
      .maybeSingle()
    if (error) return dbError(c, error)
    if (!run) return jsonError(c, 'NOT_FOUND', 'Sync the run (PUT) before uploading its screenshots.', 404)

    const wanted: Array<{ name: string; path: string }> = []
    for (const name of body.data.names) {
      const path = uxCapturePath(projectId, (run as { id: string }).id, name)
      if (!path) return jsonError(c, 'VALIDATION_ERROR', `Bad screenshot name "${name.slice(0, 120)}"`)
      wanted.push({ name, path })
    }
    const uploads: Array<{ name: string; path: string; signedUrl: string; token: string }> = []
    for (let i = 0; i < wanted.length; i += MINT_AT_ONCE) {
      const minted = await Promise.all(
        wanted.slice(i, i + MINT_AT_ONCE).map(async (w) => ({ ...w, ...(await db.storage.from(UX_CAPTURES_BUCKET).createSignedUploadUrl(w.path, { upsert: true })) })),
      )
      for (const { name, path, data, error: signErr } of minted) {
        if (signErr || !data) return jsonError(c, 'UPSTREAM_ERROR', 'Could not mint an upload URL. Retry in a moment.', 502)
        uploads.push({ name, path, signedUrl: toPublicSupabaseUrl(data.signedUrl), token: data.token })
      }
    }
    return c.json({ ok: true, data: { bucket: UX_CAPTURES_BUCKET, uploads } })
  })

  // ── GET list ──────────────────────────────────────────────────────────────
  app.get('/v1/admin/projects/:pid/ux-runs', adminOrApiKey({ scope: 'mcp:read' }), async (c) => {
    const userId = c.get('userId') as string
    const projectId = c.req.param('pid')!
    const db = getServiceClient()
    const access = await callerCanAccessProject(c, db, userId, projectId)
    if (!access.allowed) return jsonError(c, 'FORBIDDEN', 'Not a member of this project', 403)
    const { data, error } = await db
      .from('ux_runs')
      .select('id, local_run_id, mode, status, agent, model, judge_model, skill, branch, counts, cost_usd, cost, started_at, finished_at, updated_at')
      .eq('project_id', projectId)
      // Fresh-eyes runs (ADR 0053) share the table and have their own tab.
      .eq('kind', 'loop')
      .order('started_at', { ascending: false })
      .limit(50)
    if (error) return dbError(c, error)
    return c.json({ ok: true, data: { runs: data ?? [] } })
  })

  // ── GET one run ───────────────────────────────────────────────────────────
  app.get('/v1/admin/projects/:pid/ux-runs/:runId', adminOrApiKey({ scope: 'mcp:read' }), async (c) => {
    const userId = c.get('userId') as string
    const projectId = c.req.param('pid')!
    const localRunId = c.req.param('runId')!
    const db = getServiceClient()
    const access = await callerCanAccessProject(c, db, userId, projectId)
    if (!access.allowed) return jsonError(c, 'FORBIDDEN', 'Not a member of this project', 403)
    const { data: run, error } = await db
      .from('ux_runs')
      .select('*')
      .eq('project_id', projectId)
      .eq('local_run_id', localRunId)
      .maybeSingle()
    if (error) return dbError(c, error)
    if (!run) return jsonError(c, 'NOT_FOUND', 'No such run', 404)
    const runRow = run as { id: string }
    const [surfaces, iterations] = await Promise.all([rowsOfRun(db, 'ux_surfaces', '*', runRow.id), rowsOfRun(db, 'ux_iterations', '*', runRow.id)])
    if (surfaces.error) return dbError(c, surfaces.error)
    if (iterations.error) return dbError(c, iterations.error)

    const { rows } = surfaces
    const { rows: iterRows } = iterations
    const mapOf = (v: unknown) => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {})
    // The kept version and its attempt name the same picture: sign it once.
    const paths = [
      ...new Set(
        [
          ...rows.flatMap((s) => [s.thumb_before, s.thumb_after, s.thumb_diff, ...Object.values(mapOf(s.thumbs))]),
          ...iterRows.flatMap((i) => Object.values(mapOf(i.thumbs))),
        ].filter((p): p is string => typeof p === 'string'),
      ),
    ]
    const signed = new Map<string, string>()
    // Storage not answering is not "no pictures": the page has to say which of the two it is.
    let picturesUnread = false
    const batches = Array.from({ length: Math.ceil(paths.length / SIGN_BATCH) }, (_, i) => paths.slice(i * SIGN_BATCH, (i + 1) * SIGN_BATCH))
    for (const { data: urls, error: signErr } of await Promise.all(batches.map((part) => db.storage.from(UX_CAPTURES_BUCKET).createSignedUrls(part, READ_URL_TTL_SEC)))) {
      if (signErr) picturesUnread = true
      for (const u of urls ?? []) if (u.path && u.signedUrl) signed.set(u.path, toPublicSupabaseUrl(u.signedUrl))
    }
    const urlsOf = (v: unknown) =>
      Object.fromEntries(
        Object.entries(mapOf(v))
          .map(([slot, p]) => [slot, typeof p === 'string' ? (signed.get(p) ?? null) : null])
          .filter(([, u]) => u),
      )
    const withUrls = rows.map((s) => ({
      ...s,
      thumb_before_url: signed.get(s.thumb_before as string) ?? null,
      thumb_after_url: signed.get(s.thumb_after as string) ?? null,
      thumb_diff_url: signed.get(s.thumb_diff as string) ?? null,
      thumb_urls: urlsOf(s.thumbs),
    }))
    const itersWithUrls = iterRows.map((i) => ({ ...i, thumb_urls: urlsOf(i.thumbs) }))
    return c.json({ ok: true, data: { run, surfaces: withUrls, iterations: itersWithUrls, pictures_unread: picturesUnread } })
  })

  // ── GET the run's pull request, live from GitHub ─────────────────────────
  app.get('/v1/admin/projects/:pid/ux-runs/:runId/pull-request', adminOrApiKey({ scope: 'mcp:read' }), async (c) => {
    const ctx = await prContext(c)
    if ('response' in ctx) return ctx.response
    const { token, ref, number } = ctx
    try {
      const pr = await fetchPullRequestDetails(token, ref, number)
      if (!pr) return jsonError(c, 'NO_PR', `Pull request #${number} is gone from GitHub.`, 404)
      const [title, required, runs] = await Promise.all([
        prTitle(token, ref, number),
        pr.baseRef ? requiredChecks(token, ref, pr.baseRef) : Promise.resolve([] as string[]),
        pr.headSha ? checkRuns(token, ref, pr.headSha) : Promise.resolve([] as CheckRunLike[]),
      ])
      const merged = pr.merged || ctx.run.pr_state === 'merged'
      const mergedAt = ctx.run.pr_merged_at ?? pr.mergedAt ?? null
      // Merged on GitHub, not here: keep it on the run, so the page stops asking for this merge.
      if (pr.merged && ctx.run.pr_state !== 'merged') {
        const { error } = await getServiceClient().from('ux_runs').update({ pr_state: 'merged', pr_merged_at: mergedAt ?? new Date().toISOString() }).eq('id', ctx.run.id)
        if (error) rlog.warn('pr_merged_not_kept', { runId: ctx.run.id, error: errorForLog(error) })
      }
      return c.json({
        ok: true,
        data: {
          url: pr.htmlUrl ?? ctx.run.pr_url,
          number,
          title,
          state: merged ? 'merged' : pr.state === 'closed' ? 'closed' : pr.draft ? 'draft' : 'open',
          mergeable: pr.mergeable,
          mergeableState: pr.mergeableState,
          baseRef: pr.baseRef,
          headRef: pr.headRef,
          checks: summarizeChecks(required, runs),
          mergedAt,
        },
      })
    } catch (err) {
      return jsonError(c, 'UPSTREAM_ERROR', `GitHub did not answer: ${(err as Error).message.slice(0, 200)}`, 502)
    }
  })

  // ── POST merge the run's pull request (a person's click; ADR 0017) ───────
  // Console session only (jwtAuth): an API key cannot merge, a person clicks Merge.
  app.post('/v1/admin/projects/:pid/ux-runs/:runId/merge', jwtAuth, async (c) => {
    const ctx = await prContext(c, { write: true })
    if ('response' in ctx) return ctx.response
    const body = z
      .object({
        method: z.enum(['squash', 'merge', 'rebase']).default('squash'),
        override: z.boolean().optional(),
        overrideReason: z.string().max(500).optional(),
        confirmPendingReview: z.boolean().optional(),
      })
      .safeParse((await c.req.json().catch(() => ({}))) ?? {})
    if (!body.success) return jsonError(c, 'VALIDATION_ERROR', 'method must be squash, merge or rebase')
    // GitHub's default squash message lists every commit's subject, and one "[skip ci]" in it
    // (a bot's baseline commit) silences every workflow on the merge, a store release included
    // (glot.it #146, 2026-10-07). Write the message instead.
    const title = await prTitle(ctx.token, ctx.ref, ctx.number).catch(() => null)
    // ADR 0030: the run's PR URL comes from a snapshot an API key can write, so
    // it can name any PR of a connected repo, a held fix PR included. Merge
    // through the one gated merge (_shared/gated-merge.ts) like every route.
    const db = getServiceClient()
    // Audit first (ADR 0090): no merge without its record.
    const refused = await requireAudit(c, db, {
      projectId: ctx.projectId,
      actorId: ctx.userId,
      action: 'ux_run.merged',
      resourceType: 'ux_run',
      resourceId: ctx.run.id,
      metadata: { stage: 'requested', pr_number: ctx.number, method: body.data.method, override: body.data.override === true },
    })
    if (refused) return refused
    let outcome
    try {
      outcome = await gatedMergePullRequest(db, {
        projectId: ctx.projectId,
        token: ctx.token,
        ref: ctx.ref,
        number: ctx.number,
        userId: ctx.userId,
        override: body.data.override === true,
        overrideReason: body.data.overrideReason?.trim() || null,
        confirmPendingReview: body.data.confirmPendingReview === true,
        authMethod: c.get('authMethod') as string | undefined,
        role: ctx.role,
        // ADR 0132: Mushi wrote this PR's description; it folds in no fix.
        listsNoFixes: true,
        merge: {
          mergeMethod: body.data.method,
          ...(body.data.method === 'rebase'
            ? {}
            : {
                commitTitle: title ? `${stripCiSkips(title)} (#${ctx.number})` : undefined,
                commitMessage: `Merged from the Mushi Mushi console (UX run ${c.req.param('runId')}).`,
              }),
        },
      })
    } catch (err) {
      return jsonError(c, 'UPSTREAM_ERROR', `GitHub did not merge: ${(err as Error).message.slice(0, 200)}`, 502)
    }
    if (!outcome.ok) {
      // Every gate that refused, and whether this person may merge anyway (ADR 0088).
      return c.json({ ok: false, error: { code: outcome.code, message: outcome.code === PERSON_PROOF_REQUIRED ? MERGE_ON_PULL_REQUESTS : outcome.message }, data: { review: outcome.review, gates: outcome.gates ?? [], overridable: outcome.overridable === true } }, outcome.status)
    }
    const result = outcome.result
    if (!result.merged) return jsonError(c, result.headMoved ? 'HEAD_MOVED' : 'MERGE_REJECTED', result.message ?? 'GitHub refused the merge.', 409)
    const mergedAt = result.mergedAt ?? new Date().toISOString()
    const { error } = await db.from('ux_runs').update({ pr_state: 'merged', pr_merged_at: mergedAt }).eq('id', ctx.run.id)
    if (error) return dbError(c, error)
    await logAudit(db, ctx.projectId, ctx.userId, 'ux_run.merged', 'ux_run', ctx.run.id, {
      stage: 'merged',
      pr_number: ctx.number,
      method: body.data.method,
      already_merged: result.alreadyMerged,
      ...outcome.audit,
    }).catch(() => null)
    return c.json({ ok: true, data: { merged: true, alreadyMerged: result.alreadyMerged, sha: result.sha, message: result.message } })
  })

  // ── POST File as bug ──────────────────────────────────────────────────────
  app.post('/v1/admin/projects/:pid/ux-runs/:runId/surfaces/:key/report', adminOrApiKey({ scope: 'mcp:write' }), async (c) => {
    const userId = c.get('userId') as string
    const projectId = c.req.param('pid')!
    const localRunId = c.req.param('runId')!
    const key = c.req.param('key')!
    if (!SURFACE_KEY_RE.test(key)) return jsonError(c, 'VALIDATION_ERROR', 'Malformed screen key.')
    const db = getServiceClient()
    const access = await callerCanAccessProject(c, db, userId, projectId)
    if (!access.allowed) return jsonError(c, 'FORBIDDEN', 'Not a member of this project', 403)
    if (access.role === 'viewer') return jsonError(c, 'FORBIDDEN', 'Viewers cannot file reports.', 403)

    const { data: run, error: runErr } = await db
      .from('ux_runs')
      .select('id')
      .eq('project_id', projectId)
      .eq('local_run_id', localRunId)
      .maybeSingle()
    if (runErr) return dbError(c, runErr)
    if (!run) return jsonError(c, 'NOT_FOUND', 'No such run', 404)
    const runId = (run as { id: string }).id
    const { data: surface, error: sErr } = await db
      .from('ux_surfaces')
      .select('id, surface_key, kind, path, label, status, note, penalty_before, penalty_after, probe_before, probe_after, judge, report_id')
      .eq('run_id', runId)
      .eq('surface_key', key)
      .maybeSingle()
    if (sErr) return dbError(c, sErr)
    if (!surface) return jsonError(c, 'NOT_FOUND', 'No such screen in this run', 404)
    const s = surface as UxSurfaceForReport & { id: string; report_id: string | null }
    if (s.report_id) return c.json({ ok: true, data: { report_id: s.report_id, reused: true } })

    const { data: report, error: repErr } = await db
      .from('reports')
      .insert(buildUxLoopReport(projectId, runId, s, new Date()))
      .select('id')
      .single()
    if (repErr || !report) return dbError(c, repErr)
    const reportId = (report as { id: string }).id
    const { data: linked, error: linkErr } = await db
      .from('ux_surfaces')
      .update({ report_id: reportId })
      .eq('id', s.id)
      .is('report_id', null)
      .select('id')
    if (linkErr) return dbError(c, linkErr)
    if (!linked || (linked as unknown[]).length === 0) {
      // Two clicks raced and the other linked first: drop this one's report
      // (created a moment ago, never shown) and answer with the winner's.
      await db.from('reports').delete().eq('id', reportId).eq('project_id', projectId)
      const { data: winner } = await db.from('ux_surfaces').select('report_id').eq('id', s.id).maybeSingle()
      const winnerId = (winner as { report_id: string | null } | null)?.report_id
      if (winnerId) return c.json({ ok: true, data: { report_id: winnerId, reused: true } })
      return jsonError(c, 'CONFLICT', 'The screen changed while filing; try again.', 409)
    }
    return c.json({ ok: true, data: { report_id: reportId, reused: false } }, 201)
  })
}

interface RunPrRow {
  id: string
  pr_url: string | null
  pr_number: number | null
  pr_state: string | null
  pr_merged_at: string | null
}

type PrContext =
  | { response: Response }
  | { userId: string; projectId: string; run: RunPrRow; token: string; ref: GithubRepoRef; number: number; role: string | null }

/**
 * The run, its PR and a token for it. The PR must be in a repo connected to
 * this project: the URL comes from the CLI's sync, and the stored token may
 * reach other repos.
 */
async function prContext(c: Context<{ Variables: Variables }>, opts: { write?: boolean } = {}): Promise<PrContext> {
  const userId = c.get('userId') as string
  const projectId = c.req.param('pid')!
  const localRunId = c.req.param('runId')!
  if (!RUN_ID_RE.test(localRunId)) return { response: jsonError(c, 'VALIDATION_ERROR', 'Malformed run id.') }
  const db = getServiceClient()
  const access = await callerCanAccessProject(c, db, userId, projectId)
  if (!access.allowed) return { response: jsonError(c, 'FORBIDDEN', 'Not a member of this project', 403) }
  if (opts.write && access.role === 'viewer') return { response: jsonError(c, 'FORBIDDEN', 'Viewers cannot merge.', 403) }
  const { data: run, error } = await db
    .from('ux_runs')
    .select('id, pr_url, pr_number, pr_state, pr_merged_at')
    .eq('project_id', projectId)
    .eq('local_run_id', localRunId)
    .maybeSingle()
  if (error) return { response: dbError(c, error) }
  const row = run as RunPrRow | null
  if (!row) return { response: jsonError(c, 'NOT_FOUND', 'No such run', 404) }
  const ref = row.pr_url ? parsePrRepoRef(row.pr_url) : null
  if (!row.pr_url || !row.pr_number || !ref) {
    return { response: jsonError(c, 'NO_PR', 'This run has no pull request yet. Open one from the studio.', 404) }
  }
  const own = await connectedRepoRefs(db, projectId)
  if (!own.some((r) => sameRepo(r, ref))) {
    return { response: jsonError(c, 'FORBIDDEN', `${ref.owner}/${ref.repo} is not connected to this project.`, 403) }
  }
  // The merge (write) gets a token limited to this repo and the merge's permissions (ADR 0088).
  const token = await (await repoTokenResolver(db, projectId, opts.write ? { job: 'merge' } : {}))(ref).catch((err) => err instanceof GithubAppScopeError ? err : Promise.reject(err))
  if (token instanceof GithubAppScopeError) return { response: jsonError(c, token.code, token.message, 409) }
  if (!token) return { response: jsonError(c, 'GITHUB_NOT_CONNECTED', 'Connect GitHub for this project (App or token) to see and merge its pull requests.', 409) }
  return { userId, projectId, run: row, token, ref, number: row.pr_number, role: access.role ?? null }
}
