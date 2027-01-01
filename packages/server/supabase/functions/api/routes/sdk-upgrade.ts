/**
 * FILE: packages/server/supabase/functions/api/routes/sdk-upgrade.ts
 * PURPOSE: One-click "Create Upgrade PR" for @mushi-mushi/* SDK packages.
 *
 * POST /v1/admin/projects/:pid/sdk-upgrade
 *   Enqueues a new sdk_upgrade_jobs row and fire-and-forgets the
 *   sdk-upgrade-worker. Gated on GitHub being connected (github_repo_url +
 *   resolvable token) — NOT on autofix_enabled (separate capability).
 *   In-flight dedupe: at most one queued/running job per project (DB unique index).
 *   Open-PR reuse: POST returns 200 { reused: true } when mushi/sdk-upgrade* is
 *   already open unless body.refresh / body.force is set.
 *
 * GET /v1/admin/projects/:pid/sdk-upgrade/:id
 *   Poll current job status.
 *
 * GET /v1/admin/projects/:pid/sdk-upgrade/:id/stream
 *   SSE stream — same polling pattern as fix-dispatch so the UI hook
 *   (`useSdkUpgrade`) can be a thin wrapper around the same SSE client.
 *
 * DELETE /v1/admin/projects/:pid/sdk-upgrade/:id
 *   Cancel a queued, running or awaiting_lockfile job (CAS guard).
 *
 * awaiting_lockfile (ADR 0019): the bump is pushed and the host's lockfile
 * workflow is running; sdk-release-sync opens the PR. It holds the project's
 * upgrade slot like queued/running but is never handed back to the runner.
 */

import type { Hono } from 'npm:hono@4'
import { streamSSE } from 'npm:hono@4/streaming'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { adminOrApiKey, jwtAuth } from '../../_shared/auth.ts'
import { toSseEvent, sanitizeSseString, sseHeartbeat } from '../../_shared/sse.ts'
import { githubRefusalError } from '../github-refusal-error.ts'
import { viewerOnly } from '../viewer-gate.ts'
import { dbErrorAs, dbError, callerCanAccessProject, stillHasAccess, STREAM_ACCESS_RECHECK_MS } from '../shared.ts'
import { runSdkUpgradeJob } from '../../_shared/sdk-upgrade-runner.ts'
import { log } from '../../_shared/logger.ts'
import { errorForLog } from '../../_shared/log-error.ts'
import { findOpenPrByHeadPrefix, ghFetchOptional } from '../../_shared/github-pr.ts'
import { pickSdkUpgradeRepo, type SdkUpgradeRepoRow } from '../../_shared/sdk-upgrade-repo.ts'
import { lockfileHelperState, openLockfileHelperPr } from '../../_shared/sdk-lockfile-helper-pr.ts'
import { githubRefusalOf } from '../../_shared/github-refusal.ts'
import { sameRepo } from '../../_shared/github-pr-checks.ts'
import {
  evaluateSdkUpgradePostGate,
  isUpgradePrStillRelevant,
  type SdkUpgradePostBody,
  SDK_UPGRADE_ACTIVE_STATUSES,
  SDK_UPGRADE_SETTLED_STATUSES,
  UPGRADE_BRANCH_PREFIX,
} from '../../_shared/sdk-upgrade-gates.ts'
import { parseGithubRepoUrl } from '../../_shared/github.ts'
import type { MergeMethod } from '../../_shared/fix-merge.ts'
import { gatedMergePullRequest } from '../../_shared/gated-merge.ts'
import { MERGE_ON_PULL_REQUESTS, PERSON_PROOF_REQUIRED } from '../../_shared/person-proof.ts'
import { requireAudit } from '../../_shared/audit-required.ts'
import { installationIdForRepo, resolveProjectGithubToken, type GithubRepoRef } from '../../_shared/github.ts'
import { GithubAppScopeError, githubJobScope } from '../../_shared/github-job-scope.ts'
import { syncSdkReleaseJob, type SdkReleaseJob } from '../../_shared/sdk-release-sync.ts'
import { sdkUpgradeGithubToken, sdkUpgradeNotConnectedMessage } from '../../_shared/sdk-upgrade-token.ts'

interface UpgradeTarget {
  repoUrl: string
  owner: string
  repo: string
  installationId: number | null
  defaultBranch: string | null
}

/** The repo upgrade PRs go to (the runner's choice), for the lockfile workflow routes. */
async function upgradeTargetRepo(db: ReturnType<typeof getServiceClient>, projectId: string): Promise<UpgradeTarget | null> {
  const [{ data: repoRows }, { data: settings }] = await Promise.all([
    db.from('project_repos').select('repo_url, role, is_primary, default_branch, github_app_installation_id').eq('project_id', projectId),
    db.from('project_settings').select('github_repo_url').eq('project_id', projectId).maybeSingle(),
  ])
  const choice = pickSdkUpgradeRepo((repoRows ?? []) as SdkUpgradeRepoRow[], settings?.github_repo_url ?? null)
  const ref = parseGithubRepoUrl(choice?.repoUrl ?? null)
  if (!choice || !ref) return null
  return { repoUrl: choice.repoUrl, owner: ref.owner, repo: ref.repo, installationId: choice.installationId, defaultBranch: choice.defaultBranch }
}

/** GitHub's default branch (the repo row's column defaults to 'main' and can be stale). */
async function githubDefaultBranch(token: string, t: UpgradeTarget): Promise<string> {
  const info = await ghFetchOptional(`https://api.github.com/repos/${t.owner}/${t.repo}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
  })
  const branch = (info as { default_branch?: unknown } | null)?.default_branch
  return typeof branch === 'string' && branch ? branch : (t.defaultBranch ?? 'main')
}

function scheduleSdkUpgradeRun(jobId: string): void {
  const run = runSdkUpgradeJob(jobId).catch((err) => {
    log.warn('inline runner failed', { scope: 'sdk-upgrade', jobId, err: errorForLog(err) })
  })
  const edgeRuntime = (globalThis as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } })
    .EdgeRuntime
  if (edgeRuntime && typeof edgeRuntime.waitUntil === 'function') {
    edgeRuntime.waitUntil(run)
  }
}

export function registerSdkUpgradeRoutes(app: Hono<{ Variables: Variables }>): void {
  // -------------------------------------------------------------------------
  // POST — enqueue an upgrade job
  // -------------------------------------------------------------------------
  app.post('/v1/admin/projects/:pid/sdk-upgrade', adminOrApiKey({ scope: 'mcp:write' }), async (c) => {
    const userId = c.get('userId') as string
    const projectId = c.req.param('pid')!
    const db = getServiceClient()

    const body = await c.req.json().catch(() => ({} as SdkUpgradePostBody)) as SdkUpgradePostBody

    const access = await callerCanAccessProject(c, db, userId, projectId)
    if (!access.allowed) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Not a member of this project' } }, 403)
    }

    // Gate: GitHub must be connected (repo URL + token ref set).
    const { data: settings, error: settingsErr } = await db
      .from('project_settings')
      .select('github_repo_url, github_installation_token_ref')
      .eq('project_id', projectId)
      .maybeSingle()
    if (settingsErr) return dbError(c, settingsErr)

    // The repo's GitHub App installation: the runner mints its token from it
    // (sdk-upgrade-runner), so an App-only project needs no stored token.
    const repoRef = parseGithubRepoUrl(settings?.github_repo_url ?? null)
    const { data: repoRows } = await db
      .from('project_repos')
      .select('repo_url, is_primary, github_app_installation_id')
      .eq('project_id', projectId)
    const repoRow =
      (repoRows ?? []).find((r) => {
        const ref = parseGithubRepoUrl(r.repo_url ?? null)
        return ref !== null && repoRef !== null && sameRepo(ref, repoRef)
      }) ?? (repoRows ?? []).find((r) => r.is_primary === true)
    const installationId = Number(repoRow?.github_app_installation_id) > 0 ? Number(repoRow?.github_app_installation_id) : null

    // In-flight dedupe: one active job per project (DB unique index is the backstop).
    const { data: existing } = await db
      .from('sdk_upgrade_jobs')
      .select('id, status')
      .eq('project_id', projectId)
      .in('status', [...SDK_UPGRADE_ACTIVE_STATUSES])
      .limit(1)

    // Open-PR reuse guard — skip when operator explicitly asked to refresh.
    let openPr = null
    const token = await resolveProjectGithubToken(db, projectId, installationId)
    if (token && repoRef) {
      openPr = await findOpenPrByHeadPrefix(token, repoRef.owner, repoRef.repo, UPGRADE_BRANCH_PREFIX)
    }

    const decision = evaluateSdkUpgradePostGate(
      settings ? { ...settings, github_app_installation_id: installationId } : null,
      existing ?? [],
      openPr,
      body,
    )

    if (decision.action === 'reject') {
      // Kick a queued/running job; an awaiting_lockfile one belongs to sdk-release-sync.
      const blocking = existing?.find((j) => j.id === decision.jobId)
      if (decision.code === 'ALREADY_IN_PROGRESS' && decision.jobId && blocking?.status !== 'awaiting_lockfile') {
        void scheduleSdkUpgradeRun(decision.jobId)
      }
      // `data.jobId` too: the console's envelope keeps `data` on an error but
      // drops extra error fields, so the client could not follow the running
      // job and showed a raw "ALREADY_IN_PROGRESS" failure (QA #124).
      return c.json({
        ok: false,
        error: {
          code: decision.code,
          message: decision.message,
          ...(decision.jobId ? { jobId: decision.jobId } : {}),
        },
        ...(decision.jobId ? { data: { jobId: decision.jobId } } : {}),
      }, decision.status as 400 | 409)
    }

    if (decision.action === 'reuse') {
      // Surface the most recent job tied to this PR when available (cockpit resume).
      const { data: priorJob } = await db
        .from('sdk_upgrade_jobs')
        .select('id, status, pr_url, plan, release_status, pr_state, check_run_conclusion, deploy_status, deploy_url')
        .eq('project_id', projectId)
        .eq('pr_url', decision.prUrl)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle()

      return c.json({
        ok: true,
        data: {
          reused: true,
          prUrl: decision.prUrl,
          prNumber: decision.prNumber,
          branch: decision.branch,
          jobId: priorJob?.id ?? null,
          message: decision.message,
          priorJob: priorJob ?? null,
        },
      })
    }

    const { data: job, error: insertErr } = await db
      .from('sdk_upgrade_jobs')
      .insert({ project_id: projectId, requested_by: userId, status: 'queued' })
      .select('id, status, created_at')
      .single()

    if (insertErr || !job) {
      // Unique partial index race — another request won the active slot.
      if (insertErr?.code === '23505') {
        const { data: raced } = await db
          .from('sdk_upgrade_jobs')
          .select('id, status')
          .eq('project_id', projectId)
          .in('status', [...SDK_UPGRADE_ACTIVE_STATUSES])
          .limit(1)
          .maybeSingle()
        if (raced?.id) {
          if (raced.status !== 'awaiting_lockfile') void scheduleSdkUpgradeRun(raced.id)
          return c.json({
            ok: false,
            error: {
              code: 'ALREADY_IN_PROGRESS',
              message: 'An SDK upgrade is already in progress for this project.',
              jobId: raced.id,
            },
            data: { jobId: raced.id },
          }, 409)
        }
      }
      return dbErrorAs(c, insertErr, 'INSERT_FAILED', 'Could not start the upgrade. Try again in a moment.')
    }

    // Run inline in the same isolate (reliable vs edge-to-edge HTTP invoke).
    scheduleSdkUpgradeRun(job.id)

    return c.json({ ok: true, data: { jobId: job.id, status: job.status, createdAt: job.created_at } })
  })

  // -------------------------------------------------------------------------
  // GET — in-flight job for resume-on-mount (Connect page)
  // -------------------------------------------------------------------------
  app.get('/v1/admin/projects/:pid/sdk-upgrade/in-flight', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const projectId = c.req.param('pid')!
    const db = getServiceClient()

    const access = await callerCanAccessProject(c, db, userId, projectId)
    if (!access.allowed) return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'You do not have access to this.' } }, 403)

    const { data: active } = await db
      .from('sdk_upgrade_jobs')
      .select('id, status, pr_url, plan, error, created_at, pr_state, release_status, check_run_status, check_run_conclusion, deploy_status, deploy_url, merged_at')
      .eq('project_id', projectId)
      .in('status', [...SDK_UPGRADE_ACTIVE_STATUSES])
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()

    // Someone who may change the app sets a waiting job off by looking; the rest only see it.
    if (active?.status === 'queued' && !(await viewerOnly(db, userId, [projectId]))) {
      void scheduleSdkUpgradeRun(active.id)
    }

    if (active) {
      return c.json({ ok: true, data: active })
    }

    // No in-flight job — return the latest terminal job so reload/HMR still shows
    // "PR opened" / error state (Connect page resume-on-mount).
    const { data: recent } = await db
      .from('sdk_upgrade_jobs')
      .select('id, status, pr_url, plan, error, created_at, pr_state, release_status, check_run_status, check_run_conclusion, deploy_status, deploy_url, merged_at')
      .eq('project_id', projectId)
      .in('status', ['completed', 'completed_no_pr', 'failed', 'cancelled'])
      .gte('finished_at', new Date(Date.now() - 2 * 60 * 60_000).toISOString())
      .order('finished_at', { ascending: false })
      .limit(1)
      .maybeSingle()

    if (recent) return c.json({ ok: true, data: recent })

    // The last upgrade PR, however old, so the Update center can show it (open
    // with its CI state, or merged and waiting for the new version in
    // production) instead of offering a duplicate "Create Upgrade PR".
    // Closed-unmerged PRs are history, not state.
    const { data: lastPr } = await db
      .from('sdk_upgrade_jobs')
      .select('id, status, pr_url, plan, error, created_at, pr_state, release_status, check_run_status, check_run_conclusion, deploy_status, deploy_url, merged_at')
      .eq('project_id', projectId)
      .eq('status', 'completed')
      .not('pr_url', 'is', null)
      .gte('finished_at', new Date(Date.now() - 30 * 24 * 60 * 60_000).toISOString())
      .order('finished_at', { ascending: false })
      .limit(1)
      .maybeSingle()

    return c.json({ ok: true, data: lastPr && isUpgradePrStillRelevant(lastPr) ? lastPr : null })
  })

  // -------------------------------------------------------------------------
  // Lockfile workflow (ADR 0108). Registered before /:id so the path is not
  // read as a job id. GET: is it in the repo, is a PR adding it open?
  // POST: open that PR (or answer with the file or PR already there).
  // -------------------------------------------------------------------------
  app.get('/v1/admin/projects/:pid/sdk-upgrade/lockfile-helper', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const projectId = c.req.param('pid')!
    const db = getServiceClient()
    const access = await callerCanAccessProject(c, db, userId, projectId)
    if (!access.allowed) return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'You do not have access to this.' } }, 403)

    const target = await upgradeTargetRepo(db, projectId)
    if (!target) return c.json({ ok: false, error: { code: 'NO_REPO', message: sdkUpgradeNotConnectedMessage(null) } }, 400)
    const token = await sdkUpgradeGithubToken(db, projectId, target.repoUrl)
    if (!token) {
      return c.json({ ok: false, error: { code: 'GH_NOT_CONNECTED', message: sdkUpgradeNotConnectedMessage(target.repoUrl) } }, 422)
    }
    const branch = await githubDefaultBranch(token, target)
    const state = await lockfileHelperState(token, target.owner, target.repo, branch)
    return c.json({ ok: true, data: { ...state, repo: `${target.owner}/${target.repo}` } })
  })

  app.post('/v1/admin/projects/:pid/sdk-upgrade/lockfile-helper', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const projectId = c.req.param('pid')!
    const db = getServiceClient()
    const access = await callerCanAccessProject(c, db, userId, projectId)
    if (!access.allowed) return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Not a member of this project' } }, 403)
    if (access.role === 'viewer') return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Viewers cannot open PRs.' } }, 403)

    const target = await upgradeTargetRepo(db, projectId)
    if (!target) return c.json({ ok: false, error: { code: 'NO_REPO', message: sdkUpgradeNotConnectedMessage(null) } }, 400)
    const fullName = `${target.owner}/${target.repo}`
    // Adding a workflow file needs Workflows: write; a narrower installation
    // gets a 409 that names the missing permission, never a broader token.
    const token = await resolveProjectGithubToken(db, projectId, target.installationId, {
      scope: githubJobScope('sdk_lockfile_helper', fullName),
    }).catch((err) => (err instanceof GithubAppScopeError ? err : Promise.reject(err)))
    if (token instanceof GithubAppScopeError) return c.json({ ok: false, error: { code: token.code, message: token.message } }, 409)
    if (!token) {
      return c.json({ ok: false, error: { code: 'GH_NOT_CONNECTED', message: sdkUpgradeNotConnectedMessage(target.repoUrl) } }, 422)
    }
    try {
      const branch = await githubDefaultBranch(token, target)
      const result = await openLockfileHelperPr({ token, owner: target.owner, repo: target.repo, defaultBranch: branch })
      return c.json({ ok: true, data: { ...result, repo: fullName } })
    } catch (err) {
      const message = (err as Error).message.slice(0, 300)
      log.warn('lockfile helper PR failed', { scope: 'sdk-upgrade', projectId, err: message })
      const why = githubRefusalOf(err)
      if (why) return githubRefusalError(c, why)
      return c.json({ ok: false, error: { code: 'PR_FAILED', message: `GitHub refused the PR: ${message}` } }, 502)
    }
  })

  // -------------------------------------------------------------------------
  // GET — poll job status
  // -------------------------------------------------------------------------
  app.get('/v1/admin/projects/:pid/sdk-upgrade/:id', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const projectId = c.req.param('pid')!
    const jobId = c.req.param('id')!
    const db = getServiceClient()

    const access = await callerCanAccessProject(c, db, userId, projectId)
    if (!access.allowed) return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'You do not have access to this.' } }, 403)

    const { data: job } = await db
      .from('sdk_upgrade_jobs')
      .select('*')
      .eq('id', jobId)
      .eq('project_id', projectId)
      .single()
    if (!job) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Not found, or not yours to see.' } }, 404)

    return c.json({ ok: true, data: job })
  })

  // -------------------------------------------------------------------------
  // GET /stream — SSE status stream (mirrors fix-dispatch stream)
  // -------------------------------------------------------------------------
  app.get(
    '/v1/admin/projects/:pid/sdk-upgrade/:id/stream',
    adminOrApiKey({ scope: 'mcp:read' }),
    async (c) => {
      const userId = c.get('userId') as string
      const projectId = c.req.param('pid')!
      const jobId = c.req.param('id')!
      const db = getServiceClient()

      const access = await callerCanAccessProject(c, db, userId, projectId)
      if (!access.allowed) return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'You do not have access to this.' } }, 403)

      const { data: job } = await db
        .from('sdk_upgrade_jobs')
        .select('id, project_id, status, pr_url, plan, error')
        .eq('id', jobId)
        .eq('project_id', projectId)
        .single()
      if (!job) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Not found, or not yours to see.' } }, 404)

      // Ensure the runner is scheduled when the UI opens SSE on a queued job.
      if (job.status === 'queued' && !(await viewerOnly(db, userId, [projectId]))) {
        scheduleSdkUpgradeRun(jobId)
      }

      return streamSSE(c, async (stream) => {
        const POLL_MS = 1_500
        const HEARTBEAT_MS = 15_000
        const MAX_MS = 10 * 60_000
        let elapsed = 0
        let lastStatus = ''

        while (elapsed < MAX_MS && !stream.aborted) {
          // MB-106: someone removed from the team, or a revoked key, stops watching within a minute.
          if (elapsed > 0 && elapsed % STREAM_ACCESS_RECHECK_MS < POLL_MS) {
            const still = await stillHasAccess(c, db, userId, projectId).catch(() => null)
            if (still !== true) {
              await stream.write(toSseEvent({ code: still === null ? 'ACCESS_CHECK_FAILED' : 'ACCESS_ENDED' }, { event: 'error' }))
              break
            }
          }
          const { data: latest } = await db
            .from('sdk_upgrade_jobs')
            .select('status, pr_url, plan, error, started_at, finished_at')
            .eq('id', jobId)
            .single()

          if (!latest) {
            await stream.write(toSseEvent({ code: 'NOT_FOUND' }, { event: 'error' }))
            break
          }

          if (latest.status !== lastStatus) {
            lastStatus = latest.status
            const sanitizedError = latest.error
              ? sanitizeSseString(latest.error).slice(0, 500)
              : null
            await stream.write(
              toSseEvent(
                {
                  status: latest.status,
                  prUrl: latest.pr_url,
                  plan: latest.plan,
                  startedAt: latest.started_at,
                  finishedAt: latest.finished_at,
                  error: sanitizedError,
                },
                { event: 'status', id: `${jobId}:${Date.now()}` },
              ),
            )
          }

          // awaiting_lockfile settles the stream too: the PR opens minutes
          // later from sdk-release-sync, and the console polls slowly for it.
          if ((SDK_UPGRADE_SETTLED_STATUSES as readonly string[]).includes(latest.status)) {
            await stream.write(toSseEvent({ done: true }, { event: 'done' }))
            break
          }

          if (elapsed % HEARTBEAT_MS < POLL_MS) {
            await stream.write(sseHeartbeat())
          }

          await stream.sleep(POLL_MS)
          elapsed += POLL_MS
        }

        if (elapsed >= MAX_MS) {
          await stream.write(
            toSseEvent(
              { code: 'STREAM_TIMEOUT', message: 'Reconnect to keep watching' },
              { event: 'error' },
            ),
          )
        }
      }) as unknown as Promise<void>
    },
  )

  // -------------------------------------------------------------------------
  // DELETE — cancel a queued/running job
  // -------------------------------------------------------------------------
  app.delete('/v1/admin/projects/:pid/sdk-upgrade/:id', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const projectId = c.req.param('pid')!
    const jobId = c.req.param('id')!
    const db = getServiceClient()

    const access = await callerCanAccessProject(c, db, userId, projectId)
    if (!access.allowed) return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'You do not have access to this.' } }, 403)

    const { data: job } = await db
      .from('sdk_upgrade_jobs')
      .select('id, status')
      .eq('id', jobId)
      .eq('project_id', projectId)
      .single()
    if (!job) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Not found, or not yours to see.' } }, 404)

    if (!(SDK_UPGRADE_ACTIVE_STATUSES as readonly string[]).includes(job.status)) {
      return c.json({
        ok: false,
        error: { code: 'INVALID_STATE', message: `Job is already ${job.status}; cannot cancel.` },
      }, 409)
    }

    const { data: updated, error: updErr } = await db
      .from('sdk_upgrade_jobs')
      .update({ status: 'cancelled', finished_at: new Date().toISOString(), error: 'Cancelled by operator.' })
      .eq('id', jobId)
      .in('status', [...SDK_UPGRADE_ACTIVE_STATUSES])
      .select('id, status')
      .single()

    if (updErr || !updated) {
      return c.json({ ok: false, error: { code: 'INVALID_STATE', message: 'Job finished before cancel.' } }, 409)
    }

    return c.json({ ok: true, data: { id: updated.id, status: updated.status } })
  })

  // -------------------------------------------------------------------------
  // POST /:id/merge — merge the upgrade PR on GitHub and record the lifecycle
  // -------------------------------------------------------------------------
  // A person in the console merges (ADR 0088): an API key asks to merge only
  // through POST /v1/admin/fixes/:id/merge, where a person approves it.
  app.post('/v1/admin/projects/:pid/sdk-upgrade/:id/merge', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const projectId = c.req.param('pid')!
    const jobId = c.req.param('id')!
    const db = getServiceClient()

    const access = await callerCanAccessProject(c, db, userId, projectId)
    if (!access.allowed) return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Not a member of this project' } }, 403)
    if (access.role === 'viewer') return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Viewers cannot merge.' } }, 403)

    const body = await c.req.json().catch(() => ({} as Record<string, unknown>))
    const mergeMethod: MergeMethod = (['squash', 'merge', 'rebase'].includes(body.method as string)
      ? (body.method as MergeMethod)
      : 'squash')

    const { data: rawJob, error: jobErr } = await db
      .from('sdk_upgrade_jobs')
      .select('*')
      .eq('id', jobId)
      .eq('project_id', projectId)
      .maybeSingle()
    if (jobErr || !rawJob) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Job not found' } }, 404)

    // New release-cockpit columns added by migration 20260618124500
    const job = rawJob as Record<string, unknown> & typeof rawJob
    const prUrl = job.pr_url as string | null
    const prState = job['pr_state'] as string | null
    const commitSha = job.commit_sha as string | null

    if (!prUrl) return c.json({ ok: false, error: { code: 'NO_PR', message: 'This job has no PR to merge' } }, 400)
    if (prState === 'merged') {
      return c.json({ ok: true, alreadyMerged: true, sha: commitSha ?? null })
    }

    // The PR repo's App installation mints a token limited to that repo and the
    // merge's permissions (ADR 0088); without an installation, the stored token as before.
    const prRepo = parseGithubRepoUrl(prUrl.split('/pull/')[0])
    const prRepoName = prRepo ? `${prRepo.owner}/${prRepo.repo}` : null
    const prInstallationId = prRepoName ? await installationIdForRepo(db, projectId, prRepoName) : null
    const token = await resolveProjectGithubToken(db, projectId, prInstallationId, prRepoName ? { scope: githubJobScope('merge', prRepoName) } : {})
      .catch((err) => (err instanceof GithubAppScopeError ? err : Promise.reject(err)))
    if (token instanceof GithubAppScopeError) return c.json({ ok: false, error: { code: token.code, message: token.message } }, 409)
    if (!token) return c.json({ ok: false, error: { code: 'GH_NOT_CONNECTED', message: 'GitHub is not connected for this project' } }, 422)

    // Parse PR URL: https://github.com/owner/repo/pull/123
    const prUrlMatch = prUrl.match(/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/)
    if (!prUrlMatch) return c.json({ ok: false, error: { code: 'INVALID_PR_URL', message: 'Could not parse PR URL' } }, 400)
    const [, owner, repo, prNumberStr] = prUrlMatch
    const prNumber = parseInt(prNumberStr, 10)
    const ref: GithubRepoRef = { owner, repo }

    // Audit first (ADR 0090): no merge without its record.
    const refused = await requireAudit(c, db, {
      projectId,
      actorId: userId,
      action: 'pull_request.merged',
      resourceType: 'sdk_upgrade_job',
      resourceId: jobId,
      metadata: { stage: 'requested', pr_url: prUrl, method: mergeMethod },
    })
    if (refused) return refused

    await db.from('sdk_upgrade_jobs').update({ release_status: 'merging' }).eq('id', jobId)

    // ADR 0030: the one gated merge, like every merge path. An SDK upgrade PR
    // is normally not a fix PR and passes, but the gate is what guarantees
    // that, not this route's assumptions about where pr_url came from.
    let outcome
    try {
      outcome = await gatedMergePullRequest(db, {
        projectId,
        token,
        ref,
        number: prNumber,
        userId,
        override: false,
        overrideReason: null,
        confirmPendingReview: false,
        authMethod: c.get('authMethod') as string | undefined,
        role: access.role,
        merge: { mergeMethod },
        // ADR 0132: Mushi wrote this PR's description; it folds in no fix.
        listsNoFixes: true,
      })
    } catch (err) {
      await db.from('sdk_upgrade_jobs')
        .update({ release_status: 'pr_opened', merge_error: (err as Error).message.slice(0, 500) })
        .eq('id', jobId)
      return c.json({ ok: false, error: { code: 'MERGE_FAILED', message: (err as Error).message.slice(0, 200) } }, 502)
    }
    if (!outcome.ok) {
      await db.from('sdk_upgrade_jobs')
        .update({ release_status: 'pr_opened', merge_error: outcome.message })
        .eq('id', jobId)
      return c.json({ ok: false, error: { code: outcome.code, message: outcome.code === PERSON_PROOF_REQUIRED ? MERGE_ON_PULL_REQUESTS : outcome.message } }, outcome.status)
    }
    const result = outcome.result

    if (!result.merged) {
      await db.from('sdk_upgrade_jobs')
        .update({ release_status: 'pr_opened', merge_error: result.message ?? 'Merge failed' })
        .eq('id', jobId)
      return c.json({ ok: false, error: { code: 'MERGE_FAILED', message: result.message ?? 'Merge failed' } }, 422)
    }

    const now = new Date().toISOString()
    await db.from('sdk_upgrade_jobs')
      .update({
        pr_state: 'merged',
        merged_at: now,
        merge_method: mergeMethod,
        merge_error: null,
        release_status: 'merged',
        ...(result.sha ? { commit_sha: result.sha } : {}),
      })
      .eq('id', jobId)

    return c.json({ ok: true, alreadyMerged: result.alreadyMerged, sha: result.sha ?? null })
  })

  // -------------------------------------------------------------------------
  // POST /:id/sync — poll GitHub for PR/CI/deploy state and persist results
  // -------------------------------------------------------------------------
  app.post('/v1/admin/projects/:pid/sdk-upgrade/:id/sync', adminOrApiKey({ scope: 'mcp:write' }), async (c) => {
    const userId = c.get('userId') as string
    const projectId = c.req.param('pid')!
    const jobId = c.req.param('id')!
    const db = getServiceClient()

    const access = await callerCanAccessProject(c, db, userId, projectId)
    if (!access.allowed) return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Not a member of this project' } }, 403)

    const { data: rawJob, error: jobErr } = await db
      .from('sdk_upgrade_jobs')
      .select('*')
      .eq('id', jobId)
      .eq('project_id', projectId)
      .maybeSingle()
    if (jobErr || !rawJob) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Job not found' } }, 404)

    // New release-cockpit columns added by migration 20260618124500
    const job = rawJob as Record<string, unknown> & typeof rawJob
    const prUrl = job.pr_url as string | null
    if (!prUrl) return c.json({ ok: false, error: { code: 'NO_PR', message: 'Nothing to sync (no PR)' } }, 400)

    // The same installation the PR was opened with (the PR's repo), not only a
    // stored token: App-only projects answered "GitHub not connected" here
    // right after this console opened their PR.
    const token = await sdkUpgradeGithubToken(db, projectId, prUrl)
    if (!token) {
      return c.json({ ok: false, error: { code: 'GH_NOT_CONNECTED', message: sdkUpgradeNotConnectedMessage(prUrl) } }, 422)
    }

    // A failed GitHub read answers 502 and stores nothing, so the console
    // keeps the last known CI state instead of "not checked yet".
    const result = await syncSdkReleaseJob(db, token, job as unknown as SdkReleaseJob, { workflow: true })
    if (!result.ok) {
      const status = result.code === 'INVALID_PR_URL' ? 400 : result.code === 'GITHUB_UNAVAILABLE' ? 502 : 500
      return c.json({ ok: false, error: { code: result.code, message: result.message } }, status)
    }

    const { pr, checks, workflow, deploy } = result.github
    return c.json({
      ok: true,
      data: {
        jobId,
        releaseStatus: result.releaseStatus,
        prState: result.prState,
        prMergeable: pr?.mergeable ?? null,
        prMergeableState: pr?.mergeableState ?? null,
        checkRunStatus: checks?.status ?? null,
        checkRunConclusion: checks?.conclusion ?? null,
        workflowStatus: workflow?.status ?? null,
        workflowConclusion: workflow?.conclusion ?? null,
        workflowUrl: workflow?.htmlUrl ?? null,
        deployStatus: result.deployState,
        deployUrl: deploy?.environmentUrl ?? null,
        deployEnvironment: deploy?.environment ?? null,
      },
    })
  })
}
