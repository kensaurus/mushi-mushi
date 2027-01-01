/**
 * FILE: packages/server/supabase/functions/api/routes/audit-pipelines.ts
 * PURPOSE: Start a read-only audit pipeline for one app (skill-audit-steps.ts). Served by api-repo
 *          (the payer and router modules it needs are already there); api forwards the path.
 *
 *   POST /v1/admin/projects/:id/audit-pipelines   jwtAuth (a console session), non-viewers, audited
 *     { skills?: string[], cursorKeyId?: string, focus?: string, repoId?: string, verifyRunId?: string }
 *     skills: 1–6 read-only skills from the synced catalog (audit-*, plan-*, or category audit/plan),
 *       run in order; default: the audit skills of AUDIT_DEFAULT_SKILLS the catalog has.
 *     cursorKeyId: the saved Cursor account that pays; left out (or "auto"), the app's next account.
 *       An account the app cannot use, or one that cannot pay now, is a 409 ACCOUNT_CANNOT_PAY.
 *     focus: optional text every step reads (what to look at), at most 4,000 characters.
 *     repoId: the linked repo to read (project_repos.id of this app); left out, the primary repo. Any
 *       other id is a 400 REPO_NOT_LINKED. A run reads one repo: its other linked repos are returned
 *       as audit_uncovered_repos, and named at the top of every stored answer.
 *     verifyRunId: verify that audit run's answer instead of auditing afresh. One step, the same skill;
 *       the model is never of the family that wrote the answer (avoidFamily, derived here from the run's
 *       model, never taken from the caller), and the router's pick is recorded under verify:<skill>.
 *       It reads the repo and commit that run read, so it takes no repoId.
 *   → 201 { run, steps }. The steps run as read-only Cursor agents started by agent-status-poll
 *     (no pull request; the router's plan model on the paying account); each step's answer is kept
 *     on the step (skill_pipeline_step_runs.output). Read the run with GET /v1/admin/skills/pipelines/:id.
 *
 *   GET /v1/admin/projects/:id/audit-pipelines/:runId/not-filed   jwtAuth, any member
 *     { foundNotFiled }: how many of the run's findings have no report (ADR 0145). Null for a
 *     verification, a run with no list of findings, or when it could not be read.
 *
 * Console only, like the fix payer choice: which account pays is a person's (or the agent
 * account's) console decision. At most 4 audit pipelines per app an hour.
 */

import type { Hono } from 'npm:hono@4'
import { jwtAuth } from '../../_shared/auth.ts'
import { logAudit } from '../../_shared/audit.ts'
import { foundNotFiled } from '../../_shared/found-not-filed.ts'
import { runInBackground } from '../../_shared/background.ts'
import { parseCursorKeyChoice } from '../../_shared/cursor-payer.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { log } from '../../_shared/logger.ts'
import { errorForLog } from '../../_shared/log-error.ts'
import { skillScope } from '../../_shared/skill-catalog.ts'
import { modelFamily } from '../../_shared/model-router.ts'
import { AUDIT_MAX_STEPS, isReadOnlySkill } from '../../_shared/skill-audit-steps.ts'
import { auditRepo, resolveAuditPayer } from '../../_shared/skill-audit-steps-db.ts'
import { claimTenantRateLimit } from '../../_shared/tenant-observability.ts'
import { callerCanAccessProject, dbError } from '../shared.ts'
import { denyViewerWrite } from '../viewer-gate.ts'
import type { Variables } from '../types.ts'

const alog = log.child('audit-pipelines')
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,79}$/
export const AUDIT_DEFAULT_SKILLS = ['audit-security', 'audit-ux-journeys', 'audit-performance', 'audit-accessibility'] as const
export const AUDIT_PIPELINES_PER_HOUR = 4
const FOCUS_MAX = 4_000

export interface AuditPipelineRouteDeps {
  getServiceClient: typeof getServiceClient
  payer: typeof resolveAuditPayer
  repo: typeof auditRepo
  rateLimit: typeof claimTenantRateLimit
  logAudit: typeof logAudit
  kick: () => void
}

/** Ask agent-status-poll to start the first step now instead of at its next cron tick. */
function kickPoller(): void {
  const url = Deno.env.get('SUPABASE_URL')
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!url || !key) return
  runInBackground(
    fetch(`${url}/functions/v1/agent-status-poll`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, body: '{}' })
      .then(() => undefined)
      .catch((err) => alog.warn('agent-status-poll trigger failed', { err: errorForLog(err) })),
    'audit-pipeline-start',
  )
}

const defaultDeps: AuditPipelineRouteDeps = {
  getServiceClient,
  payer: resolveAuditPayer,
  repo: auditRepo,
  rateLimit: claimTenantRateLimit,
  logAudit,
  kick: kickPoller,
}

export function registerAuditPipelineRoutes(app: Hono<{ Variables: Variables }>, deps: AuditPipelineRouteDeps = defaultDeps): void {
  app.post('/v1/admin/projects/:id/audit-pipelines', jwtAuth, async (c) => {
    const projectId = c.req.param('id') ?? ''
    const userId = c.get('userId') as string
    if (!UUID_RE.test(projectId)) return c.json({ ok: false, error: { code: 'INVALID_PROJECT_ID', message: 'Project id must be a UUID' } }, 400)
    const body = (await c.req.json().catch(() => ({}))) as { skills?: unknown; cursorKeyId?: unknown; focus?: unknown; verifyRunId?: unknown; repoId?: unknown }

    const choice = parseCursorKeyChoice(body.cursorKeyId)
    if (!choice.ok) return c.json({ ok: false, error: { code: 'INVALID_CURSOR_KEY', message: choice.message } }, 400)
    if (body.focus != null && (typeof body.focus !== 'string' || body.focus.length > FOCUS_MAX)) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: `focus must be text of at most ${FOCUS_MAX} characters` } }, 400)
    }
    let asked: string[] | null = null
    if (body.skills != null) {
      if (!Array.isArray(body.skills) || body.skills.length < 1 || body.skills.length > AUDIT_MAX_STEPS || !body.skills.every((s) => typeof s === 'string' && SLUG_RE.test(s))) {
        return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: `skills must be 1 to ${AUDIT_MAX_STEPS} skill slugs` } }, 400)
      }
      asked = [...new Set(body.skills as string[])]
    }

    if (body.verifyRunId != null && (typeof body.verifyRunId !== 'string' || !UUID_RE.test(body.verifyRunId))) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'verifyRunId must be an audit run id' } }, 400)
    }
    if (body.repoId != null && (typeof body.repoId !== 'string' || !UUID_RE.test(body.repoId))) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: "repoId must be the id of one of this app's linked repos" } }, 400)
    }
    if (body.repoId != null && body.verifyRunId != null) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'A verification reads the same repo as the audit it checks. Leave out repoId.' } }, 400)
    }
    const db = deps.getServiceClient()
    const access = await callerCanAccessProject(c, db, userId, projectId)
    if (!access.allowed) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found' } }, 404)
    const viewerDenied = denyViewerWrite(c, access.role, 'start audits')
    if (viewerDenied) return viewerDenied

    // A verification: the audit run must be this app's, finished, with a stored answer and its model.
    let verify: { runId: string; skill: string; family: string; repoUrl: string | null; sha: string | null } | null = null
    if (typeof body.verifyRunId === 'string') {
      const { data: src, error: srcErr } = await db.from('skill_pipeline_runs').select('id, project_id, root_skill_slug, audit_repo_url, audit_repo_sha').eq('id', body.verifyRunId).eq('project_id', projectId).maybeSingle()
      if (srcErr) return dbError(c, srcErr)
      if (!src) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'No such audit run for this app.' } }, 404)
      const { data: st } = await db.from('skill_pipeline_step_runs').select('model, output, read_only').eq('run_id', body.verifyRunId).order('step_index', { ascending: true }).limit(1).maybeSingle()
      const step = st as { model?: string | null; output?: string | null; read_only?: boolean } | null
      if (!step?.read_only || !step.output || !step.model) return c.json({ ok: false, error: { code: 'NOTHING_TO_VERIFY', message: 'That run has no stored read-only answer to verify.' } }, 409)
      const from = src as { root_skill_slug: string; audit_repo_url?: string | null; audit_repo_sha?: string | null }
      verify = { runId: body.verifyRunId, skill: from.root_skill_slug, family: modelFamily(step.model), repoUrl: from.audit_repo_url ?? null, sha: from.audit_repo_sha ?? null }
    }

    // The skills: each must be in the catalog, active, and read-only.
    const wanted = verify ? [verify.skill] : asked ?? [...AUDIT_DEFAULT_SKILLS]
    const { data: rows, error: skillErr } = await db.from('agent_skills').select('slug, category').in('slug', wanted).in('source_id', (await skillScope(db, [projectId])).visible).eq('is_active', true)
    if (skillErr) return dbError(c, skillErr)
    const found = new Map(((rows ?? []) as Array<{ slug: string; category: string | null }>).map((r) => [r.slug, r.category]))
    const skills = wanted.filter((s) => found.has(s))
    if (asked) {
      const missing = asked.filter((s) => !found.has(s))
      if (missing.length) return c.json({ ok: false, error: { code: 'SKILL_NOT_FOUND', message: `Not in the synced catalog: ${missing.join(', ')}. Run skill sync first.` } }, 404)
      const writes = asked.filter((s) => !isReadOnlySkill(s, { category: found.get(s) }))
      if (writes.length) return c.json({ ok: false, error: { code: 'NOT_READ_ONLY', message: `An audit pipeline runs read-only skills only (audit-*, plan-*): ${writes.join(', ')}` } }, 400)
    }
    if (!skills.length) return c.json({ ok: false, error: { code: 'SKILL_NOT_FOUND', message: 'No audit skill is in the synced catalog. Run skill sync first.' } }, 404)

    const repo = await deps.repo(db, projectId, typeof body.repoId === 'string' ? { id: body.repoId } : verify?.repoUrl ? { url: verify.repoUrl } : {})
    if (!repo && body.repoId != null) return c.json({ ok: false, error: { code: 'REPO_NOT_LINKED', message: 'That repo is not linked to this app. Choose one of its linked repos.' } }, 400)
    if (!repo && verify?.repoUrl) return c.json({ ok: false, error: { code: 'NOTHING_TO_VERIFY', message: 'The repo that audit read is no longer linked to this app.' } }, 409)
    if (!repo) return c.json({ ok: false, error: { code: 'NO_REPO', message: 'Connect a GitHub repo to this app first.' } }, 400)
    // Who pays is checked before anything is written: a wrong account starts nothing.
    const payer = await deps.payer(db, projectId, choice.id, { repoUrl: repo.url, viewerId: userId })
    if (!payer.ok) return c.json({ ok: false, error: { code: 'ACCOUNT_CANNOT_PAY', message: payer.message } }, 409)

    const rate = await deps.rateLimit(db, `project:${projectId}:audit_pipeline_start`, AUDIT_PIPELINES_PER_HOUR, 3600)
    if (!rate.allowed) {
      c.header('Retry-After', String(rate.retryAfterSec ?? 3600))
      return c.json({ ok: false, error: { code: 'RATE_LIMITED', message: `At most ${AUDIT_PIPELINES_PER_HOUR} audit pipelines per app an hour.`, retry_after_sec: rate.retryAfterSec } }, 429)
    }

    const now = new Date().toISOString()
    const focus = typeof body.focus === 'string' && body.focus.trim() ? body.focus.trim() : null
    const { data: run, error: runErr } = await db
      .from('skill_pipeline_runs')
      .insert({
        project_id: projectId,
        root_skill_slug: skills[0],
        chain_slugs: skills.slice(1),
        mode: 'cloud',
        status: 'running',
        context_packet: focus ? `Focus for this audit: ${focus}` : null,
        created_by: userId,
        // A named account only: left out, each step takes the app's next account when it starts.
        cursor_key_id: choice.id ? payer.keyId : null,
        // What it reads; the commit is kept when the first step starts (a verification keeps the audit's).
        audit_repo_url: repo.url,
        audit_uncovered_repos: repo.uncovered,
        ...(verify ? { verifies_run_id: verify.runId, avoid_family: verify.family, audit_repo_sha: verify.sha } : {}),
        started_at: now,
      })
      .select('id, project_id, root_skill_slug, chain_slugs, mode, status, cursor_key_id, avoid_family, verifies_run_id, audit_repo_url, audit_repo_sha, audit_uncovered_repos, created_at')
      .single()
    if (runErr) return dbError(c, runErr)
    const runId = (run as { id: string }).id
    const { data: steps, error: stepErr } = await db
      .from('skill_pipeline_step_runs')
      .insert(skills.map((slug, i) => ({ run_id: runId, step_index: i, skill_slug: slug, status: 'pending', read_only: true })))
      .select('id, step_index, skill_slug, status, read_only')
    if (stepErr) {
      await db.from('skill_pipeline_runs').update({ status: 'failed', finished_at: now }).eq('id', runId)
      return dbError(c, stepErr)
    }
    await deps.logAudit(db, projectId, userId, 'settings.updated', 'skill_pipeline_run', runId, { audit: true, skills, repo: repo.url, payer: choice.id ? 'chosen' : 'auto', ...(verify ? { verifies: verify.runId, avoid_family: verify.family } : {}) }).catch(() => {})
    deps.kick()
    return c.json({ ok: true, data: { run, steps } }, 201)
  })

  app.get('/v1/admin/projects/:id/audit-pipelines/:runId/not-filed', jwtAuth, async (c) => {
    const projectId = c.req.param('id') ?? ''
    const runId = c.req.param('runId') ?? ''
    if (!UUID_RE.test(projectId) || !UUID_RE.test(runId)) return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'project id and run id must be UUIDs' } }, 400)
    const db = deps.getServiceClient()
    const access = await callerCanAccessProject(c, db, c.get('userId') as string, projectId)
    if (!access.allowed) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Audit run not found.' } }, 404)
    const { data: run, error } = await db.from('skill_pipeline_runs').select('id, project_id, verifies_run_id').eq('id', runId).eq('project_id', projectId).maybeSingle()
    if (error) return dbError(c, error)
    if (!run) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Audit run not found.' } }, 404)
    const { data: steps, error: stepErr } = await db.from('skill_pipeline_step_runs').select('output').eq('run_id', runId).eq('read_only', true)
    const r = run as { id: string; project_id: string; verifies_run_id: string | null }
    const count = r.verifies_run_id || stepErr ? null : await foundNotFiled(db, r, ((steps ?? []) as Array<{ output: string | null }>).map((s) => s.output))
    return c.json({ ok: true, data: { runId, foundNotFiled: count } })
  })
}
