/**
 * FILE: packages/server/supabase/functions/api/routes/ux-capture-setup.ts
 * PURPOSE: Screens' "Set up automatic captures" for a phone app, served by
 *          `api-loop` (`api` forwards the paths). Mushi never drives a device
 *          (ADR 0073): it opens a pull request that adds a capture workflow to
 *          the app's own repo, and "Capture now" fires the workflow
 *          (_shared/ux-capture-workflow.ts).
 *
 *   GET  /v1/admin/projects/:pid/ux-captures/automation
 *        { repo ("owner/repo" | null), connected (Mushi can write to it),
 *          installed (the workflow is on the default branch; null = unknown),
 *          workflowPath, actionsUrl }
 *   POST /v1/admin/projects/:pid/ux-captures/automation/pr { appId, ios, bundleId?, iosScheme? }
 *        Opens the pull request: { prUrl, prNumber, branch }. 5 an hour.
 *   POST /v1/admin/projects/:pid/ux-captures/automation/run { platform: android | ios }
 *        Fires `repository_dispatch` (mushi-screens-capture): 202 { actionsUrl }.
 *        6 an hour.
 *
 * Console session only (jwtAuth): it writes to the app's repo and spends the
 * repo's Actions minutes. Viewers cannot. Never the platform GitHub token.
 */

import type { Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { jwtAuth } from '../../_shared/auth.ts'
import { log } from '../../_shared/logger.ts'
import { logAudit } from '../../_shared/audit.ts'
import { claimTenantRateLimit } from '../../_shared/tenant-observability.ts'
import { parseGithubRepoUrl, resolveProjectGithubToken } from '../../_shared/github.ts'
import { createPrFromFiles } from '../../_shared/github-pr.ts'
import { pickUxRepo, type UxRepoRow } from '../../_shared/ux-cloud.ts'
import {
  CAPTURE_DISPATCH_EVENT,
  CAPTURE_WORKFLOW_PATH,
  CaptureRunInput,
  CaptureSetupInput,
  captureSetupFiles,
  captureSetupPrBody,
} from '../../_shared/ux-capture-workflow.ts'
import { callerCanAccessProject, jsonError } from '../shared.ts'

const slog = log.child('ux-capture-setup')
const PRS_PER_HOUR = 5
const RUNS_PER_HOUR = 6

type Db = ReturnType<typeof getServiceClient>

interface RepoAccess {
  owner: string
  repo: string
  token: string | null
  branch: string | null
}

async function repoFor(db: Db, projectId: string): Promise<RepoAccess | null> {
  const [{ data: rows }, { data: settings }] = await Promise.all([
    db.from('project_repos').select('repo_url, role, is_primary, default_branch, github_app_installation_id').eq('project_id', projectId),
    db.from('project_settings').select('github_repo_url').eq('project_id', projectId).maybeSingle(),
  ])
  const choice = pickUxRepo((rows ?? []) as UxRepoRow[], (settings as { github_repo_url?: string | null } | null)?.github_repo_url ?? null)
  const ref = parseGithubRepoUrl(choice?.repoUrl ?? null)
  if (!choice || !ref) return null
  // Never the platform token: it could reach repos this project does not own.
  const token = await resolveProjectGithubToken(db, projectId, choice.installationId, { allowEnvFallback: false }).catch(() => null)
  return { owner: ref.owner, repo: ref.repo, token, branch: choice.defaultBranch }
}

const ghHeaders = (token: string) => ({ Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' })

/** The repo's default branch and whether the workflow is on it (null = could not tell). */
async function workflowState(r: RepoAccess & { token: string }): Promise<{ branch: string; installed: boolean | null }> {
  const api = `https://api.github.com/repos/${r.owner}/${r.repo}`
  let branch = r.branch
  if (!branch) {
    const info = await fetch(api, { headers: ghHeaders(r.token), signal: AbortSignal.timeout(10_000) }).catch(() => null)
    branch = info?.ok ? (((await info.json()) as { default_branch?: string }).default_branch ?? 'main') : 'main'
  }
  const wf = await fetch(`${api}/contents/${CAPTURE_WORKFLOW_PATH}?ref=${encodeURIComponent(branch)}`, { headers: ghHeaders(r.token), signal: AbortSignal.timeout(10_000) }).catch(() => null)
  return { branch, installed: wf?.status === 404 ? false : wf?.ok ? true : null }
}

export function registerUxCaptureSetupRoutes(app: Hono<{ Variables: Variables }>): void {
  app.get('/v1/admin/projects/:pid/ux-captures/automation', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const projectId = c.req.param('pid')!
    const db = getServiceClient()
    const access = await callerCanAccessProject(c, db, userId, projectId)
    if (!access.allowed) return jsonError(c, 'FORBIDDEN', 'Not a member of this project', 403)
    const r = await repoFor(db, projectId)
    if (!r) return c.json({ ok: true, data: { repo: null, connected: false, installed: null, workflowPath: CAPTURE_WORKFLOW_PATH, actionsUrl: null } })
    const repo = `${r.owner}/${r.repo}`
    const actionsUrl = `https://github.com/${repo}/actions/workflows/mushi-screens.yml`
    if (!r.token) return c.json({ ok: true, data: { repo, connected: false, installed: null, workflowPath: CAPTURE_WORKFLOW_PATH, actionsUrl } })
    const state = await workflowState({ ...r, token: r.token })
    return c.json({ ok: true, data: { repo, connected: true, installed: state.installed, workflowPath: CAPTURE_WORKFLOW_PATH, actionsUrl } })
  })

  app.post('/v1/admin/projects/:pid/ux-captures/automation/pr', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const projectId = c.req.param('pid')!
    const db = getServiceClient()
    const access = await callerCanAccessProject(c, db, userId, projectId)
    if (!access.allowed) return jsonError(c, 'FORBIDDEN', 'Not a member of this project', 403)
    if (access.role === 'viewer') return jsonError(c, 'FORBIDDEN', 'Viewers cannot open a pull request.', 403)
    const parsed = CaptureSetupInput.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return jsonError(c, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Give the app id.')
    const r = await repoFor(db, projectId)
    if (!r) return jsonError(c, 'NO_REPO', "Link the app's GitHub repo first (Code, Repos).", 409)
    if (!r.token) return jsonError(c, 'GITHUB_NOT_CONNECTED', 'Connect GitHub for this app first (Settings, GitHub).', 409)
    const state = await workflowState({ ...r, token: r.token })
    if (state.installed === true) return jsonError(c, 'ALREADY_INSTALLED', `${CAPTURE_WORKFLOW_PATH} is already on ${state.branch}. Press Capture now.`, 409)
    const rate = await claimTenantRateLimit(db, `project:${projectId}:ux_capture_setup_pr`, PRS_PER_HOUR, 3600)
    if (!rate.allowed) return jsonError(c, 'RATE_LIMITED', `Mushi opens at most ${PRS_PER_HOUR} of these pull requests an hour.`, 429)
    const now = new Date()
    try {
      const pr = await createPrFromFiles({
        token: r.token,
        owner: r.owner,
        repo: r.repo,
        defaultBranch: state.branch,
        branch: `mushi/screens-capture-${now.toISOString().slice(0, 10)}-${now.getTime().toString(36)}`,
        title: 'ci: take the app\'s screens for Mushi Screens',
        body: captureSetupPrBody(parsed.data, projectId),
        files: captureSetupFiles(parsed.data),
        markReady: true,
      })
      await logAudit(db, projectId, userId, 'settings.updated', 'project_repo', `${r.owner}/${r.repo}`, { screensCapturePr: pr.url, ios: parsed.data.ios }).catch(() => null)
      return c.json({ ok: true, data: { prUrl: pr.url, prNumber: pr.number, branch: pr.branch } }, 201)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      // GitHub refuses writes under .github/workflows without the workflows permission.
      if (/→ (403|404)/.test(message)) {
        return jsonError(c, 'GITHUB_WORKFLOWS_WRITE_MISSING', 'Mushi\'s GitHub access cannot add workflow files. Give the Mushi GitHub App "Workflows: Read and write", or add the files from docs/templates/ux-native/ yourself.', 403)
      }
      slog.warn('screens capture PR failed', { projectId, err: message.slice(0, 200) })
      return jsonError(c, 'GITHUB_ERROR', 'GitHub did not open the pull request. Try again.', 502)
    }
  })

  app.post('/v1/admin/projects/:pid/ux-captures/automation/run', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const projectId = c.req.param('pid')!
    const db = getServiceClient()
    const access = await callerCanAccessProject(c, db, userId, projectId)
    if (!access.allowed) return jsonError(c, 'FORBIDDEN', 'Not a member of this project', 403)
    if (access.role === 'viewer') return jsonError(c, 'FORBIDDEN', 'Viewers cannot start a capture.', 403)
    const parsed = CaptureRunInput.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return jsonError(c, 'VALIDATION_ERROR', 'platform is android or ios.')
    const r = await repoFor(db, projectId)
    if (!r) return jsonError(c, 'NO_REPO', "Link the app's GitHub repo first (Code, Repos).", 409)
    if (!r.token) return jsonError(c, 'GITHUB_NOT_CONNECTED', 'Connect GitHub for this app first (Settings, GitHub).', 409)
    const state = await workflowState({ ...r, token: r.token })
    // repository_dispatch runs only a workflow that is on the default branch.
    if (state.installed === false) return jsonError(c, 'WORKFLOW_MISSING', `Merge the pull request that adds ${CAPTURE_WORKFLOW_PATH} into ${state.branch} first.`, 409)
    const rate = await claimTenantRateLimit(db, `project:${projectId}:ux_capture_run`, RUNS_PER_HOUR, 3600)
    if (!rate.allowed) return jsonError(c, 'RATE_LIMITED', `At most ${RUNS_PER_HOUR} captures an hour.`, 429)
    const res = await fetch(`https://api.github.com/repos/${r.owner}/${r.repo}/dispatches`, {
      method: 'POST',
      headers: { ...ghHeaders(r.token), 'Content-Type': 'application/json' },
      body: JSON.stringify({ event_type: CAPTURE_DISPATCH_EVENT, client_payload: { platform: parsed.data.platform } }),
      signal: AbortSignal.timeout(10_000),
    }).catch(() => null)
    if (!res || res.status !== 204) {
      const refused = res?.status === 403 || res?.status === 404 || res?.status === 422
      return jsonError(c, refused ? 'GH_DISPATCH_FORBIDDEN' : 'GH_DISPATCH_FAILED', `GitHub did not start the capture (HTTP ${res?.status ?? 'timeout'}). Start "Mushi screens" from the Actions tab instead.`, refused ? 409 : 502)
    }
    await logAudit(db, projectId, userId, 'ux_run.cloud_requested', 'repository', `${r.owner}/${r.repo}`, { screensCapture: parsed.data.platform }).catch(() => null)
    return c.json({ ok: true, data: { actionsUrl: `https://github.com/${r.owner}/${r.repo}/actions/workflows/mushi-screens.yml` } }, 202)
  })
}
