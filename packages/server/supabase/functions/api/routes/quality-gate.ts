/**
 * FILE: packages/server/supabase/functions/api/routes/quality-gate.ts
 * PURPOSE: The quality gate and rollback (ADR 0102), served by api-more (api
 *          forwards these paths; api, api-ext and api-loop upload budgets).
 *
 *   GET  /v1/admin/fixes/:id/quality             who made the fix (agent, model, lane), its verdict for the
 *                                                PR head, the app's policy, and whether it can be reverted
 *   POST /v1/admin/fixes/:id/quality/recheck     check the PR's current head again now
 *   POST /v1/admin/fixes/:id/quality/approve     owner/admin: a person approves this head (held or needs-you)
 *   POST /v1/admin/fixes/:id/revert              owner/admin, with a reason: open a revert PR for a merged fix; the
 *                                                result lists every step. A batch-merged fix that shares files with
 *                                                other fixes of its batch names them first ({ alsoUndo } confirms)
 *   POST /v1/admin/releases/trains/:id/rollback  owner/admin, with a reason and the merge commit seen: revert a
 *                                                merged release, and redeploy the commit before it when the app
 *                                                set a deploy workflow; asked again, returns the first rollback
 *   GET  /v1/admin/projects/:id/quality-policy   the app's policy, its open release freezes, and each
 *                                                model's record (and whether it lost trust)
 *   PUT  /v1/admin/projects/:id/quality-policy   owner/admin: change it (a mode change needs a reason)
 *   POST /v1/admin/projects/:id/release-freezes/:freezeId/lift  owner/admin: lift a freeze with a reason
 *   POST /v1/admin/fixes/:id/quality/score-screens  score this fix's screens on its branch now (ADR 0112):
 *                                                queue a capture of its base and head for the app's worker
 *   PUT  /v1/admin/projects/:id/screens-scoring  owner/admin: how the worker serves the app; owner: the
 *                                                standing sign-in grant (reason, at most 30 days) or revoke it
 *   GET  /v1/admin/quality/fixes                 ?projectId= the newest verdict of each fix checked in the
 *                                                last 14 days, with its PR (Security page: Ready to ship)
 *
 * Console session (jwtAuth) only: these act on GitHub for the app.
 */

import type { Context, Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { jwtAuth } from '../../_shared/auth.ts'
import { logAudit } from '../../_shared/audit.ts'
import { requireAudit, type AuditEntry } from '../../_shared/audit-required.ts'
import { dbError, dbErrorAs, enumerateAccessibleProjectIds, jsonError, userCanAccessProject } from '../shared.ts'
import { denyViewerWrite } from '../viewer-gate.ts'
import { fetchPullRequestDetails, fetchPullRequestFiles, installationIdForAttempt, resolveProjectGithubToken } from '../../_shared/github.ts'
import { githubJobScope } from '../../_shared/github-job-scope.ts'
import { approveQuality, evaluateFixQuality, fixMadeBy, loadQualityPolicy, modelRecordFor, readQuality } from '../../_shared/quality-gate-db.ts'
import { MODEL_RECORD_DAYS, modelStanding, parseQualityPolicyPatch, QUALITY_POLICY_DEFAULTS, type QualityPolicy } from '../../_shared/quality-gate.ts'
import { alreadyRolledBack, revertFix, rollbackRelease, standingRollback, type RevertFixAttempt } from '../../_shared/quality-rollback.ts'
import { activeFreezes, freezeMessage, liftFreeze } from '../../_shared/quality-gate-read.ts'
import { liveRollbackGithub } from '../../_shared/quality-rollback-github.ts'
import { claimPersonProof, proofRefusalBody } from '../../_shared/person-proof-db.ts'
import { wantsProof } from '../../_shared/person-proof.ts'
import { isAgentAccount } from '../../_shared/fix-decisions.ts'
import { queueBranchCapture, SIGNIN_GRANT_MAX_DAYS } from '../../_shared/branch-capture-queue.ts'
import { testAccountMode } from '../../_shared/fresh-eyes-queue.ts'

/** Said by the console and the API alike: a grant without test accounts would change nothing. */
const NO_TEST_ACCOUNTS =
  'This app has no test accounts, so automatic captures would still run signed out. Turn them on first: Test people, then Test accounts.'

type Ctx = Context<{ Variables: Variables }>
type Db = ReturnType<typeof getServiceClient>

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** What a server without the gate's tables reports: off. */
const NOT_INSTALLED_POLICY: QualityPolicy = { ...QUALITY_POLICY_DEFAULTS, mode: 'off' }
const ATTEMPT_COLUMNS = 'id, project_id, report_id, agent, branch, pr_url, pr_number, pr_state, commit_sha, summary, llm_model, merged_at, merge_commit_sha, merged_via_pr_number, merged_via_pr_url, repo_id'

interface AttemptRow extends RevertFixAttempt {
  report_id: string | null
  agent: string | null
  branch: string | null
  pr_state: string | null
  commit_sha: string | null
  llm_model: string | null
  repo_id: string | null
}

function prRef(prUrl: string | null): { owner: string; repo: string; n: number } | null {
  const m = /^https:\/\/github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)\/pull\/(\d+)/.exec(prUrl ?? '')
  return m ? { owner: m[1], repo: m[2], n: Number(m[3]) } : null
}

/** The fix and the caller's role on its app, or the error response. */
async function fixFor(c: Ctx, db: Db): Promise<{ attempt: AttemptRow; role: string | null } | Response> {
  const id = c.req.param('id') ?? ''
  if (!UUID_RE.test(id)) return jsonError(c, 'VALIDATION_ERROR', 'Not a fix id.', 400)
  const { data, error } = await db.from('fix_attempts').select(ATTEMPT_COLUMNS).eq('id', id).maybeSingle()
  if (error) return dbError(c, error)
  if (!data) return jsonError(c, 'NOT_FOUND', 'Fix not found.', 404)
  const attempt = data as unknown as AttemptRow
  const access = await userCanAccessProject(db, c.get('userId') as string, attempt.project_id)
  if (!access.allowed) return jsonError(c, 'NOT_FOUND', 'Fix not found.', 404)
  return { attempt, role: access.role ?? null }
}

function ownerOrAdmin(c: Ctx, role: string | null, action: string): Response | null {
  if (role === 'owner' || role === 'admin') return null
  return jsonError(c, 'FORBIDDEN', `Only an owner or admin can ${action}.`, 403)
}

/** Why a person reverts or rolls back: 3 to 300 characters, kept in the audit log. */
function reasonOf(body: unknown): string | null {
  const raw = (body as { reason?: unknown } | null)?.reason
  const reason = typeof raw === 'string' ? raw.trim() : ''
  return reason.length >= 3 && reason.length <= 300 ? reason : null
}

/** The PR's head now, with a read-only token for its repo; null when GitHub cannot be read. */
async function prHead(db: Db, attempt: AttemptRow): Promise<{ token: string; ref: { owner: string; repo: string }; n: number; headSha: string; title: string | null; open: boolean; merged: boolean } | null> {
  const pr = prRef(attempt.pr_url)
  if (!pr) return null
  const token = await resolveProjectGithubToken(db, attempt.project_id, await installationIdForAttempt(db, attempt), {
    scope: githubJobScope('read', `${pr.owner}/${pr.repo}`),
  }).catch(() => null)
  if (!token) return null
  const ref = { owner: pr.owner, repo: pr.repo }
  const details = await fetchPullRequestDetails(token, ref, pr.n).catch(() => null)
  if (!details?.headSha) return null
  return { token, ref, n: pr.n, headSha: details.headSha, title: details.title ?? null, open: details.state === 'open', merged: details.merged === true }
}

async function latestQuality(db: Db, fixAttemptId: string) {
  const { data } = await db.from('fix_quality_checks').select('head_sha').eq('fix_attempt_id', fixAttemptId).order('evaluated_at', { ascending: false }).limit(1)
  const head = ((data ?? []) as Array<{ head_sha: string }>)[0]?.head_sha
  return head ? readQuality(db, fixAttemptId, head) : null
}

async function revertOf(db: Db, fixAttemptId: string) {
  const { data } = await db.from('fix_regressions').select('signal, revert_state, revert_pr_url, created_at').eq('fix_attempt_id', fixAttemptId).order('created_at', { ascending: false }).limit(5)
  const rows = (data ?? []) as Array<{ signal: string; revert_state: string; revert_pr_url: string | null; created_at: string }>
  const open = rows.find((r) => r.revert_pr_url && (r.revert_state === 'pr_opened' || r.revert_state === 'pr_merged'))
  return open ? { state: open.revert_state, url: open.revert_pr_url, signal: open.signal } : null
}

/** Each model that made a fix here lately, with its record and whether it lost trust (at most 10). */
async function modelRecords(db: Db, projectId: string, now: Date) {
  const since = new Date(now.getTime() - MODEL_RECORD_DAYS * 24 * 3600_000).toISOString()
  const { data } = await db.from('fix_quality_checks').select('model').eq('project_id', projectId).gte('evaluated_at', since).not('model', 'is', null).limit(1000)
  const names = [...new Set(((data ?? []) as Array<{ model: string }>).map((r) => r.model))].slice(0, 10)
  const out: Array<{ model: string; fixes: number; holds: number; reverts: number; demoted: boolean; why: string | null }> = []
  for (const model of names) {
    const record = await modelRecordFor(db, projectId, model, now).catch(() => null)
    if (!record) continue
    out.push({ model, ...record, ...modelStanding(record) })
  }
  return out.sort((a, b) => Number(b.demoted) - Number(a.demoted) || b.fixes - a.fixes)
}

export function registerQualityGateRoutes(app: Hono<{ Variables: Variables }>): void {
  // "Keep the fix" on a revert Mushi held for a person (ADR 0117), and its Undo:
  // revert_state needs_person -> kept (the fix leaves What's stuck), or back.
  // Only the row changes; nothing on GitHub does. Here, not in the pipeline
  // routes, for api-ext's upload budget.
  app.post('/v1/admin/quality/held-reverts', jwtAuth, async (c: Ctx) => {
    const db = getServiceClient()
    const userId = c.get('userId') as string
    const body = (await c.req.json().catch(() => ({}))) as { action?: unknown; ids?: unknown }
    const action = body.action === 'keep' || body.action === 'unkeep' ? body.action : null
    const ids = Array.isArray(body.ids) ? [...new Set(body.ids.filter((x): x is string => typeof x === 'string' && UUID_RE.test(x)))] : []
    if (!action || ids.length === 0 || ids.length > 50) return jsonError(c, 'VALIDATION_ERROR', 'Send action keep or unkeep and 1 to 50 ids.', 400)
    const { data, error } = await db.from('fix_regressions').select('id, project_id, revert_state').in('id', ids)
    if (error) return dbError(c, error)
    const rows = (data ?? []) as Array<{ id: string; project_id: string; revert_state: string }>
    const roles = new Map<string, string | null>()
    for (const p of new Set(rows.map((r) => r.project_id))) {
      const access = await userCanAccessProject(db, userId, p)
      roles.set(p, access.allowed ? access.role ?? 'member' : null)
    }
    const [from, to] = action === 'keep' ? ['needs_person', 'kept'] : ['kept', 'needs_person']
    const results: Array<{ id: string; ok: boolean; message: string }> = []
    const done = new Map<string, number>()
    for (const id of ids) {
      const r = rows.find((x) => x.id === id)
      const role = r ? roles.get(r.project_id) : null
      if (!r || !role) results.push({ id, ok: false, message: 'Revert not found.' })
      else if (role === 'viewer') results.push({ id, ok: false, message: 'Viewers cannot decide on a revert.' })
      else if (r.revert_state !== from) results.push({ id, ok: false, message: action === 'keep' ? 'This revert is not waiting for a person any more.' : 'This fix was not kept from here.' })
      else {
        const { error: upErr } = await db.from('fix_regressions').update({ revert_state: to }).eq('id', id).eq('revert_state', from)
        if (upErr) results.push({ id, ok: false, message: 'It could not be saved. Try again.' })
        else {
          results.push({ id, ok: true, message: action === 'keep' ? 'Kept: the fix stays, and Mushi Mushi does not revert it.' : 'Back on the list for a person to decide.' })
          done.set(r.project_id, (done.get(r.project_id) ?? 0) + 1)
        }
      }
    }
    for (const [p, n] of done) await logAudit(db, p, userId, 'settings.updated', 'held_revert', undefined, { action, reverts: n }).catch(() => {})
    return c.json({ ok: true, data: { results } })
  })

  app.get('/v1/admin/fixes/:id/quality', jwtAuth, async (c: Ctx) => {
    const db = getServiceClient()
    const got = await fixFor(c, db)
    if (got instanceof Response) return got
    const { attempt, role } = got
    const [madeBy, quality, policy, revert] = await Promise.all([
      fixMadeBy(db, attempt),
      latestQuality(db, attempt.id),
      loadQualityPolicy(db, attempt.project_id).catch(() => null),
      revertOf(db, attempt.id),
    ])
    const merged = !!attempt.merged_at || !!attempt.merged_via_pr_number
    return c.json({
      ok: true,
      data: {
        madeBy: { agent: madeBy.agent ?? attempt.agent, model: madeBy.model, lane: madeBy.lane, asked: madeBy.asked ?? null },
        quality,
        policy: policy ?? NOT_INSTALLED_POLICY,
        installed: policy !== null,
        merged,
        mergedVia: attempt.merged_via_pr_number ? { number: attempt.merged_via_pr_number, url: attempt.merged_via_pr_url } : null,
        revert,
        // Reverting is an owner's or admin's call (the POST refuses anyone else).
        canRevert: merged && !revert && (role === 'owner' || role === 'admin'),
      },
    })
  })

  app.post('/v1/admin/fixes/:id/quality/recheck', jwtAuth, async (c: Ctx) => {
    const db = getServiceClient()
    const got = await fixFor(c, db)
    if (got instanceof Response) return got
    const { attempt, role } = got
    const denied = denyViewerWrite(c, role, 'check a fix again')
    if (denied) return denied
    const head = await prHead(db, attempt)
    if (!head) return jsonError(c, 'GITHUB_UNREADABLE', 'Mushi Mushi could not read this pull request on GitHub. Check the GitHub connection and try again.', 502)
    try {
      const out = await evaluateFixQuality(db, {
        attempt,
        headSha: head.headSha,
        files: () => fetchPullRequestFiles(head.token, head.ref, head.n),
        now: new Date(),
        force: true,
        title: head.title,
      })
      if (!out) return jsonError(c, 'NOT_INSTALLED', 'The quality gate is not set up on this server yet.', 409)
      return c.json({ ok: true, data: { quality: out.quality, policy: out.policy } })
    } catch (err) {
      return dbErrorAs(c, { message: err instanceof Error ? err.message : String(err) }, 'QUALITY_FAILED', 'The check could not finish. Try again in a moment.', 502)
    }
  })

  app.post('/v1/admin/fixes/:id/quality/approve', jwtAuth, async (c: Ctx) => {
    const db = getServiceClient()
    const got = await fixFor(c, db)
    if (got instanceof Response) return got
    const { attempt, role } = got
    const forbidden = ownerOrAdmin(c, role, 'approve a fix the quality gate stopped')
    if (forbidden) return forbidden
    const body = (await c.req.json().catch(() => ({}))) as { headSha?: unknown }
    const headSha = typeof body.headSha === 'string' && /^[0-9a-f]{7,64}$/i.test(body.headSha) ? body.headSha : null
    if (!headSha) return jsonError(c, 'VALIDATION_ERROR', 'Say which commit you approve (headSha).', 400)
    const userId = c.get('userId') as string
    // The approval is a person's answer to "a person looks first"; an agent's own account is never that person.
    if (isAgentAccount(userId)) return c.json({ ok: false, error: proofRefusalBody('agent_account', 'to approve a fix the quality gate stopped') }, 403)
    // Audit first (ADR 0090): an approval lets a stopped fix merge.
    const refused = await requireAudit(c, db, { projectId: attempt.project_id, actorId: userId, action: 'fix.quality_approved', resourceType: 'fix_attempt', resourceId: attempt.id, metadata: { head_sha: headSha } })
    if (refused) return refused
    const ok = await approveQuality(db, attempt.id, headSha, userId, new Date()).catch(() => false)
    if (!ok) {
      await logAudit(db, attempt.project_id, userId, 'fix.quality_approved', 'fix_attempt', attempt.id, { head_sha: headSha, outcome: 'failed' }).catch(() => {})
      return jsonError(c, 'NOT_FOUND', 'That commit has no quality check to approve. Check it again first.', 404)
    }
    return c.json({ ok: true, data: { quality: await readQuality(db, attempt.id, headSha) } })
  })

  app.post('/v1/admin/fixes/:id/revert', jwtAuth, async (c: Ctx) => {
    const db = getServiceClient()
    const got = await fixFor(c, db)
    if (got instanceof Response) return got
    const { attempt, role } = got
    const forbidden = ownerOrAdmin(c, role, 'revert a merged fix')
    if (forbidden) return forbidden
    const body = await c.req.json().catch(() => null)
    const reason = reasonOf(body)
    if (!reason) return jsonError(c, 'VALIDATION_ERROR', 'Say why you revert this fix (3 to 300 characters). It goes to the audit log.', 400)
    const rawAlso = (body as { alsoUndo?: unknown } | null)?.alsoUndo
    const alsoUndo = Array.isArray(rawAlso) ? rawAlso.filter((x): x is string => typeof x === 'string' && UUID_RE.test(x)).slice(0, 50) : []
    const userId = c.get('userId') as string
    // Sign-offs' "Revert it" (review r4 §6.3) asks for the same fresh check as "I read it: fine":
    // when the console says it verified, the proof must hold, or nothing starts.
    if (wantsProof(body)) {
      const proof = await claimPersonProof(c, db, { purpose: 'fix_revert', items: [attempt.id] })
      if (!proof.ok) return c.json({ ok: false, error: proofRefusalBody(proof.code, 'to revert a fix') }, 403)
    }
    // Audit first (ADR 0090), right before the first write: a preview that names other fixes writes nothing.
    const audit: { refused: Response | null } = { refused: null }
    const result = await revertFix(db, liveRollbackGithub(db), {
      attempt,
      now: new Date(),
      alsoUndo,
      beforeWrite: async (also) => {
        audit.refused = await requireAudit(c, db, {
          projectId: attempt.project_id,
          actorId: userId,
          action: 'fix.reverted',
          resourceType: 'fix_attempt',
          resourceId: attempt.id,
          metadata: { reason, also_undoes: also.map((o) => ({ id: o.id, title: o.title })) },
        })
        return audit.refused === null
      },
    })
    if (audit.refused) return audit.refused
    if (result.revertPrUrl || !result.needsConfirm) {
      await logAudit(db, attempt.project_id, userId, 'fix.reverted', 'fix_attempt', attempt.id, { outcome: result.ok ? 'pr_opened' : 'failed', revert_pr_url: result.revertPrUrl }).catch(() => {})
    }
    return c.json({ ok: true, data: result })
  })

  app.post('/v1/admin/releases/trains/:id/rollback', jwtAuth, async (c: Ctx) => {
    const id = c.req.param('id') ?? ''
    if (!UUID_RE.test(id)) return jsonError(c, 'VALIDATION_ERROR', 'Not a release id.', 400)
    const db = getServiceClient()
    const { data: train, error } = await db.from('release_trains').select('id, project_id, repo, pr_number, state, merge_sha').eq('id', id).maybeSingle()
    if (error) return dbError(c, error)
    if (!train) return jsonError(c, 'NOT_FOUND', 'Release not found.', 404)
    const t = train as { id: string; project_id: string; repo: string; pr_number: number | null; state: string; merge_sha: string | null }
    const userId = c.get('userId') as string
    const access = await userCanAccessProject(db, userId, t.project_id)
    if (!access.allowed) return jsonError(c, 'NOT_FOUND', 'Release not found.', 404)
    const forbidden = ownerOrAdmin(c, access.role ?? null, 'roll back a release')
    if (forbidden) return forbidden
    const body = await c.req.json().catch(() => null)
    const reason = reasonOf(body)
    if (!reason) return jsonError(c, 'VALIDATION_ERROR', 'Say why you roll this release back (3 to 300 characters). It goes to the audit log.', 400)
    // The release the person looked at: refuse when the train now names another merge commit.
    const seen = (body as { mergeSha?: unknown } | null)?.mergeSha
    if (typeof seen !== 'string' || !/^[0-9a-f]{7,64}$/i.test(seen)) return jsonError(c, 'VALIDATION_ERROR', 'Say which merge commit you roll back (mergeSha).', 400)
    if (!t.merge_sha || !t.merge_sha.toLowerCase().startsWith(seen.toLowerCase())) {
      return jsonError(c, 'HEAD_MOVED', 'This release is not the one you confirmed any more (its merge commit changed). Reload the page and check it again.', 409)
    }
    // Asked again: the first rollback is the answer, and nothing runs twice.
    const first = await standingRollback(db, t.id)
    if (first) return c.json({ ok: true, data: alreadyRolledBack(first) })
    const { data: settings } = await db.from('project_settings').select('rollback_workflow').eq('project_id', t.project_id).maybeSingle()
    const workflowPath = ((settings as { rollback_workflow?: string | null } | null)?.rollback_workflow ?? null) || null
    // Audit first (ADR 0090): no row, no revert and no redeploy.
    const refused = await requireAudit(c, db, {
      projectId: t.project_id,
      actorId: userId,
      action: 'release.rolled_back',
      resourceType: 'release_train',
      resourceId: t.id,
      metadata: { reason, merge_sha: t.merge_sha, redeploy_workflow: workflowPath },
    })
    if (refused) return refused
    const result = await rollbackRelease(db, liveRollbackGithub(db), { train: t, workflowPath, userId, now: new Date() })
    if (!result.alreadyStarted) {
      await logAudit(db, t.project_id, userId, 'release.rolled_back', 'release_train', t.id, {
        outcome: result.ok ? 'done' : 'failed',
        revert_pr_url: result.revertPrUrl,
        deploy_run_url: result.deployRunUrl,
      }).catch(() => {})
    }
    return c.json({ ok: true, data: result })
  })

  app.get('/v1/admin/projects/:id/quality-policy', jwtAuth, async (c: Ctx) => {
    const projectId = c.req.param('id') ?? ''
    if (!UUID_RE.test(projectId)) return jsonError(c, 'VALIDATION_ERROR', 'Not a project id.', 400)
    const db = getServiceClient()
    const access = await userCanAccessProject(db, c.get('userId') as string, projectId)
    if (!access.allowed) return jsonError(c, 'NOT_FOUND', 'Project not found', 404)
    const policy = await loadQualityPolicy(db, projectId).catch(() => null)
    const { data: s } = await db
      .from('project_settings')
      .select('rollback_workflow, screens_serve_command, screens_signin_grant_until, screens_signin_grant_by, screens_signin_grant_reason, screens_signin_granted_at, fresh_eyes_accounts')
      .eq('project_id', projectId)
      .maybeSingle()
    const st = (s ?? {}) as { screens_serve_command?: string | null; screens_signin_grant_until?: string | null; screens_signin_grant_by?: string | null; screens_signin_grant_reason?: string | null; screens_signin_granted_at?: string | null }
    const now = new Date()
    // Open freezes as stored; the merge paths lift one when its revert merged (no GitHub call here).
    const freezes = policy ? await activeFreezes(db, { projectId, now }).catch(() => []) : []
    const models = policy ? await modelRecords(db, projectId, now) : []
    return c.json({
      ok: true,
      data: {
        projectId,
        installed: policy !== null,
        policy: policy ?? NOT_INSTALLED_POLICY,
        rollbackWorkflow: (s as { rollback_workflow?: string | null } | null)?.rollback_workflow ?? null,
        // ADR 0112: how a worker serves the app for a fix's branch screens, and the owner's standing sign-in grant.
        screens: {
          serveCommand: st.screens_serve_command ?? null,
          signInGrant:
            st.screens_signin_grant_until && Date.parse(st.screens_signin_grant_until) > now.getTime()
              ? { until: st.screens_signin_grant_until, by: st.screens_signin_grant_by ?? null, reason: st.screens_signin_grant_reason ?? null, at: st.screens_signin_granted_at ?? null }
              : null,
          grantMaxDays: SIGNIN_GRANT_MAX_DAYS,
          // A grant acts only while the app has test accounts (work-fresh-eyes webCaptureAccount).
          testAccounts: testAccountMode((s as { fresh_eyes_accounts?: unknown } | null)?.fresh_eyes_accounts) !== 'off',
        },
        freezes: freezes.map((f) => ({ ...f, message: freezeMessage(f) })),
        models,
        recordDays: MODEL_RECORD_DAYS,
      },
    })
  })

  app.put('/v1/admin/projects/:id/quality-policy', jwtAuth, async (c: Ctx) => {
    const projectId = c.req.param('id') ?? ''
    if (!UUID_RE.test(projectId)) return jsonError(c, 'VALIDATION_ERROR', 'Not a project id.', 400)
    const db = getServiceClient()
    const userId = c.get('userId') as string
    const access = await userCanAccessProject(db, userId, projectId)
    if (!access.allowed) return jsonError(c, 'NOT_FOUND', 'Project not found', 404)
    const forbidden = ownerOrAdmin(c, access.role ?? null, 'change the quality gate')
    if (forbidden) return forbidden
    const body = await c.req.json().catch(() => null)
    const parsed = parseQualityPolicyPatch(body)
    if (!parsed.ok) return jsonError(c, 'VALIDATION_ERROR', parsed.message, 400)
    const before = await loadQualityPolicy(db, projectId).catch(() => null)
    // Audit first (ADR 0090): the settings row, and a mode change as its own line (who, from what, to what, why).
    const entries: AuditEntry[] = [
      { projectId, actorId: userId, action: 'settings.updated', resourceType: 'quality_policy', metadata: parsed.patch as Record<string, unknown> },
    ]
    if (parsed.patch.quality_gate_mode !== undefined && parsed.patch.quality_gate_mode !== before?.mode) {
      const reason = String((body as { reason?: unknown } | null)?.reason ?? '').trim().slice(0, 300)
      entries.push({ projectId, actorId: userId, action: 'quality.mode_changed', resourceType: 'quality_policy', metadata: { from: before?.mode ?? null, to: parsed.patch.quality_gate_mode, reason } })
    }
    // ADR 0116: turning Mushi check on, to report only, or off is its own audit line too.
    if (parsed.patch.pr_check_mode !== undefined && parsed.patch.pr_check_mode !== before?.prCheckMode) {
      const reason = String((body as { reason?: unknown } | null)?.reason ?? '').trim().slice(0, 300)
      entries.push({ projectId, actorId: userId, action: 'pr_check.mode_changed', resourceType: 'quality_policy', metadata: { from: before?.prCheckMode ?? null, to: parsed.patch.pr_check_mode, reason } })
    }
    const refused = await requireAudit(c, db, entries)
    if (refused) return refused
    const { error } = await db.from('project_settings').update(parsed.patch).eq('project_id', projectId)
    if (error) return dbError(c, error)
    const policy = await loadQualityPolicy(db, projectId).catch(() => null)
    return c.json({ ok: true, data: { projectId, policy } })
  })

  app.post('/v1/admin/projects/:id/release-freezes/:freezeId/lift', jwtAuth, async (c: Ctx) => {
    const projectId = c.req.param('id') ?? ''
    const freezeId = c.req.param('freezeId') ?? ''
    if (!UUID_RE.test(projectId) || !UUID_RE.test(freezeId)) return jsonError(c, 'VALIDATION_ERROR', 'Not a project or freeze id.', 400)
    const db = getServiceClient()
    const userId = c.get('userId') as string
    const access = await userCanAccessProject(db, userId, projectId)
    if (!access.allowed) return jsonError(c, 'NOT_FOUND', 'Project not found', 404)
    const forbidden = ownerOrAdmin(c, access.role ?? null, 'lift a release freeze')
    if (forbidden) return forbidden
    const body = (await c.req.json().catch(() => ({}))) as { reason?: unknown }
    const reason = typeof body.reason === 'string' ? body.reason.trim() : ''
    if (reason.length < 3 || reason.length > 300) return jsonError(c, 'VALIDATION_ERROR', 'Say why you lift the freeze (3 to 300 characters). It goes to the audit log.', 400)
    // Audit first (ADR 0090): lifting lets merges run again.
    const refused = await requireAudit(c, db, { projectId, actorId: userId, action: 'release.freeze_lifted', resourceType: 'release_rollback', resourceId: freezeId, metadata: { reason } })
    if (refused) return refused
    const ok = await liftFreeze(db, { projectId, id: freezeId, userId, reason, now: new Date() }).catch(() => false)
    if (!ok) return jsonError(c, 'NOT_FOUND', 'That freeze is not open any more.', 404)
    return c.json({ ok: true, data: { lifted: true } })
  })
  // "Score this fix's screens" (ADR 0112): a person asks now. It carries their test-account grant
  // (ADR 0110: their own computer, within 2 hours); Score again re-captures a head already captured.
  app.post('/v1/admin/fixes/:id/quality/score-screens', jwtAuth, async (c: Ctx) => {
    const db = getServiceClient()
    const got = await fixFor(c, db)
    if (got instanceof Response) return got
    const { attempt, role } = got
    const denied = denyViewerWrite(c, role, "score a fix's screens")
    if (denied) return denied
    const userId = c.get('userId') as string
    const body = (await c.req.json().catch(() => ({}))) as { again?: unknown }
    const head = await prHead(db, attempt)
    if (!head) return jsonError(c, 'GITHUB_UNREADABLE', 'Mushi Mushi could not read this pull request on GitHub. Check the GitHub connection and try again.', 502)
    if (!head.open) return jsonError(c, 'PR_NOT_OPEN', 'This pull request is not open, so there is no branch to score.', 409)
    const listed = await fetchPullRequestFiles(head.token, head.ref, head.n).catch(() => null)
    const q = await queueBranchCapture(db, {
      projectId: attempt.project_id,
      attempt: { id: attempt.id, branch: attempt.branch, pr_url: attempt.pr_url },
      headSha: head.headSha,
      baseRef: null,
      files: (listed?.files ?? []).map((f) => f.filename),
      requestedBy: userId,
      pressedBy: role === 'owner' || role === 'admin' ? userId : null,
      again: body.again === true,
      // A press after a failed capture takes the pages again; without this it answered "already waiting".
      retryFailed: true,
      now: new Date(),
    })
    if (!q.ok) return jsonError(c, q.code, q.message, q.code === 'DB_ERROR' ? 500 : 409)
    return c.json({ ok: true, data: { runId: q.runId, queued: q.created, headSha: head.headSha } })
  })

  app.put('/v1/admin/projects/:id/screens-scoring', jwtAuth, async (c: Ctx) => {
    const projectId = c.req.param('id') ?? ''
    if (!UUID_RE.test(projectId)) return jsonError(c, 'VALIDATION_ERROR', 'Not a project id.', 400)
    const db = getServiceClient()
    const userId = c.get('userId') as string
    const access = await userCanAccessProject(db, userId, projectId)
    if (!access.allowed) return jsonError(c, 'NOT_FOUND', 'Project not found', 404)
    const forbidden = ownerOrAdmin(c, access.role ?? null, "change how a fix's screens are scored")
    if (forbidden) return forbidden
    const body = (await c.req.json().catch(() => null)) as { serveCommand?: unknown; signInGrant?: unknown } | null
    const patch: Record<string, unknown> = {}
    if (body?.serveCommand !== undefined) {
      if (body.serveCommand === null || (typeof body.serveCommand === 'string' && !body.serveCommand.trim())) patch.screens_serve_command = null
      else if (typeof body.serveCommand === 'string' && body.serveCommand.trim().length <= 300 && !/[\u0000-\u001f]/.test(body.serveCommand)) patch.screens_serve_command = body.serveCommand.trim()
      else return jsonError(c, 'VALIDATION_ERROR', 'The serve command is one line of at most 300 characters.', 400)
    }
    let grantAudit: Record<string, unknown> | null = null
    if (body?.signInGrant !== undefined) {
      // The standing grant lets automatic captures sign in with test accounts: an owner's decision only.
      if (access.role !== 'owner') return jsonError(c, 'FORBIDDEN', 'Only an owner can let automatic captures sign in.', 403)
      const now = new Date()
      if (body.signInGrant === null) {
        patch.screens_signin_grant_until = null
        patch.screens_signin_grant_by = null
        patch.screens_signin_grant_reason = null
        patch.screens_signin_granted_at = null
        grantAudit = { revoked: true }
      } else {
        const g = body.signInGrant as { days?: unknown; reason?: unknown }
        const days = Number(g.days)
        const reason = typeof g.reason === 'string' ? g.reason.trim() : ''
        if (!Number.isInteger(days) || days < 1 || days > SIGNIN_GRANT_MAX_DAYS) return jsonError(c, 'VALIDATION_ERROR', `The grant lasts 1 to ${SIGNIN_GRANT_MAX_DAYS} days.`, 400)
        if (reason.length < 3 || reason.length > 500) return jsonError(c, 'VALIDATION_ERROR', 'Say why automatic captures may sign in (3 to 500 characters). It goes to the audit log.', 400)
        const { data: acc } = await db.from('project_settings').select('fresh_eyes_accounts').eq('project_id', projectId).maybeSingle()
        if (testAccountMode((acc as { fresh_eyes_accounts?: unknown } | null)?.fresh_eyes_accounts) === 'off') return jsonError(c, 'TEST_ACCOUNTS_OFF', NO_TEST_ACCOUNTS, 409)
        const until = new Date(now.getTime() + days * 86_400_000).toISOString()
        patch.screens_signin_grant_until = until
        patch.screens_signin_grant_by = userId
        patch.screens_signin_grant_reason = reason
        patch.screens_signin_granted_at = now.toISOString()
        grantAudit = { granted: true, until, days, reason }
      }
    }
    if (Object.keys(patch).length === 0) return jsonError(c, 'VALIDATION_ERROR', 'Nothing to change.', 400)
    // The grant is written only with its audit row (no row, no grant).
    if (grantAudit) {
      const refused = await requireAudit(c, db, { projectId, actorId: userId, action: 'settings.updated', resourceType: 'screens_signin_grant', resourceId: projectId, metadata: grantAudit })
      if (refused) return refused
    }
    const { error } = await db.from('project_settings').update(patch).eq('project_id', projectId)
    if (error) return dbError(c, error)
    if (patch.screens_serve_command !== undefined) {
      await logAudit(db, projectId, userId, 'settings.updated', 'screens_serve_command', undefined, { screens_serve_command: patch.screens_serve_command }).catch(() => {})
    }
    return c.json({ ok: true, data: { projectId, serveCommand: patch.screens_serve_command, signInGrant: grantAudit } })
  })

  // The Security page's "Ready to ship" row reads this: open AI fixes the gate holds or leaves to you.
  app.get('/v1/admin/quality/fixes', jwtAuth, async (c: Ctx) => {
    const db = getServiceClient()
    const userId = c.get('userId') as string
    const wanted = c.req.query('projectId') ?? null
    let projectIds: string[]
    if (wanted) {
      if (!UUID_RE.test(wanted)) return jsonError(c, 'VALIDATION_ERROR', 'Not a project id.', 400)
      const access = await userCanAccessProject(db, userId, wanted)
      if (!access.allowed) return jsonError(c, 'NOT_FOUND', 'Project not found', 404)
      projectIds = [wanted]
    } else {
      projectIds = await enumerateAccessibleProjectIds(c, db, userId)
    }
    if (projectIds.length === 0) return c.json({ ok: true, data: { rows: [] } })
    const since = new Date(Date.now() - 14 * 24 * 3600_000).toISOString()
    const { data: checks, error } = await db
      .from('fix_quality_checks')
      .select('fix_attempt_id, project_id, head_sha, verdict, reasons, ui_touched, model, agent, approved_at, evaluated_at')
      .in('project_id', projectIds)
      .gte('evaluated_at', since)
      .order('evaluated_at', { ascending: false })
      .limit(300)
    if (error) return dbError(c, error)
    // The newest verdict per fix.
    const seen = new Set<string>()
    const rows = ((checks ?? []) as Array<Record<string, unknown> & { fix_attempt_id: string }>).filter((r) => (seen.has(r.fix_attempt_id) ? false : (seen.add(r.fix_attempt_id), true)))
    const ids = rows.map((r) => r.fix_attempt_id)
    const { data: atts } = ids.length ? await db.from('fix_attempts').select('id, pr_url, pr_number, summary, pr_state, merged_at').in('id', ids) : { data: [] }
    const byId = new Map(((atts ?? []) as Array<Record<string, unknown> & { id: string }>).map((a) => [a.id, a]))
    return c.json({ ok: true, data: { rows: rows.map((r) => ({ ...r, fix: byId.get(r.fix_attempt_id) ?? null })) } })
  })
}
