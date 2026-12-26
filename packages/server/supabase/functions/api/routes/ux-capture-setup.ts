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
 *          workflowPath, actionsUrl,
 *          pr (the latest setup pull request: { url, number, state:
 *            open | merged | closed | null (GitHub did not say), appId } | null),
 *          keyPresent / variablePresent (the repo has the MUSHI_API_KEY secret /
 *            the MUSHI_PROJECT_ID variable; null = GitHub did not say),
 *          secretsUrl, projectId,
 *          appIds (the app ids the repo names: Capacitor, Expo, Gradle, the
 *            manifest, Xcode: [{ id, platform: android | ios | both, from }];
 *            looked up only while the workflow is not installed) }
 *        Live walk 2026-12-01: the console forgot the pull request on reload
 *        and asked the person to type an id the repo already has.
 *   POST /v1/admin/projects/:pid/ux-captures/automation/pr { appId, ios, bundleId?, iosScheme? }
 *        Opens the pull request: { prUrl, prNumber, branch }. 5 an hour.
 *        409 PR_OPEN while the last one is still open (no second pull request).
 *   POST /v1/admin/projects/:pid/ux-captures/automation/run { platform: android | ios }
 *        Android, when a computer of the person's can capture (a worker whose
 *        daemon found adb and an emulator, ADR 0079): queues one capture run
 *        (its pages planned and its AI budget reserved), then fires
 *        `repository_dispatch` with { platform, mushi_run }: the workflow only
 *        builds the APK and tells Mushi; that computer takes the screens.
 *        202 { actionsUrl, runId, capturedOn }. One open capture per app: a
 *        second press answers the open one (already: true), unless its build
 *        already failed on GitHub: that one ends, naming the step, and the
 *        press starts a new capture. 409 WORKFLOW_OUTDATED when the repo
 *        still has the old emulator workflow. Otherwise (iOS, or no computer
 *        can capture) it fires the dispatch as before: 202 { actionsUrl,
 *        reason } with the plain reason a computer cannot. 6 an hour.
 *   POST /v1/admin/projects/:pid/ux-captures/automation/setup { appId?, ios?, bundleId? }
 *        "Set it up for me" (owner 2026-12-01: nobody copies a key). Owner or
 *        admin. Sets MUSHI_PROJECT_ID, mints the capture key (mcp:write,
 *        label "Screens capture (GitHub Actions)"), saves it as the
 *        MUSHI_API_KEY secret and only then revokes the key it replaces (a
 *        refused save revokes the new key instead: nothing unused stays
 *        live), and opens the workflow pull request when the workflow is not
 *        in the repo and none is open. 200 { steps: [{ step, ok, message,
 *        permission?, fixUrl? }], prUrl?, needsAppId? }: each step says what
 *        happened; a refused one names the GitHub permission and where to
 *        grant it. The key is never returned or logged. 10 an hour.
 *
 * The GET also says workflowVersion (1: the old emulator workflow, 2: build
 * only, ADR 0079), worker ({ state, hostname, line }: whether a computer of
 * the person's captures, in one plain line) and workerRun (the newest worker
 * capture: { runId, status, step: building | waiting | capturing | done |
 * failed | stopped, startedAt, pages, why }).
 *
 * The GET also says, from GitHub: keyState (set | set_by_hand | stale |
 * missing | unknown: the secret's date against the key Mushi minted),
 * variableState (set | wrong | missing | unknown: the variable's value is
 * this app's id), prChecks (an open setup pull request's checks, for "Merge
 * it" through the console's merge route), lastRun (the workflow's newest
 * run) and, from Mushi, lastCapture (the newest capture the workflow sent)
 * and canManage.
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
import { captureRepoAccess, type CaptureRepoAccess } from '../../_shared/screens-capture-github.ts'
import { createPrFromFiles } from '../../_shared/github-pr.ts'
import { githubRefusalOf, isPermissionRefusal } from '../../_shared/github-refusal.ts'
import { checkRuns, requiredChecks } from '../../_shared/github-pr-checks.ts'
import { summarizeChecks, type PrChecks } from '../../_shared/ux-runs.ts'
import { mintProjectApiKey } from '../../_shared/api-key-mint.ts'
import { readActionsSecret, readActionsVariable, writeActionsSecret, writeActionsVariable, type GhRefused, type GhWrite } from '../../_shared/github-actions-secrets.ts'
import {
  appMissingWrites,
  captureRunStatus,
  type CaptureRunSummary,
  type FlowKeyRow,
  githubRefusal,
  SCREENS_KEY_LABEL,
  SCREENS_KEY_SCOPES,
  SCREENS_LANDED_STATUSES,
  SCREENS_SECRET_NAME,
  SCREENS_VARIABLE_NAME,
  SCREENS_WORKFLOW_SOURCES,
  screensKeyState,
  screensVariableState,
  type SetupStepResult,
} from '../../_shared/screens-setup.ts'
import {
  APP_ID_FALLBACK_PATHS,
  appIdCandidatePaths,
  appIdsFromFile,
  CAPTURE_DISPATCH_EVENT,
  CAPTURE_WORKFLOW_PATH,
  captureWorkflowVersion,
  CaptureRunInput,
  CaptureSetupInput,
  captureSetupFiles,
  captureSetupPrBody,
  type FoundAppId,
  mergeAppIds,
  prNumberFromUrl,
} from '../../_shared/ux-capture-workflow.ts'
import { toPublicSupabaseUrl } from '../../_shared/public-url.ts'
import { expireQueuedCaptures, failQueuedCapture, readCaptureRunner, settleStaleCapture, workerCaptureRuns } from '../../_shared/screens-capture-io.ts'
import { queueWorkerCapture } from '../../_shared/screens-capture-plan.ts'
import { captureBuildFailure, captureRunnerLine, captureRunnerUpdate, readWorkerCaptureProgress, workerCaptureView } from '../../_shared/screens-capture-queue.ts'
import { retryAfter } from '../../_shared/retry-after.ts'
import { githubRefusalError } from '../github-refusal-error.ts'
import { callerCanAccessProject, jsonError } from '../shared.ts'

const slog = log.child('ux-capture-setup')
const PRS_PER_HOUR = 5
const RUNS_PER_HOUR = 6
const SETUPS_PER_HOUR = 10

type Db = ReturnType<typeof getServiceClient>

type RepoAccess = CaptureRepoAccess

const repoFor = captureRepoAccess

const ghHeaders = (token: string) => ({ Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' })

/**
 * The repo's default branch, whether the workflow is on it (null = could not
 * tell) and which one it is (2: build only, ADR 0079; 1: the old emulator one;
 * null when it is not there or could not be read).
 */
async function workflowState(r: RepoAccess & { token: string }): Promise<{ branch: string; installed: boolean | null; version: 1 | 2 | null }> {
  const api = `https://api.github.com/repos/${r.owner}/${r.repo}`
  let branch = r.branch
  if (!branch) {
    const info = await fetch(api, { headers: ghHeaders(r.token), signal: AbortSignal.timeout(10_000) }).catch(() => null)
    branch = info?.ok ? (((await info.json()) as { default_branch?: string }).default_branch ?? 'main') : 'main'
  }
  const wf = await fetch(`${api}/contents/${CAPTURE_WORKFLOW_PATH}?ref=${encodeURIComponent(branch)}`, {
    headers: { ...ghHeaders(r.token), Accept: 'application/vnd.github.raw+json' },
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null)
  const installed = wf?.status === 404 ? false : wf?.ok ? true : null
  const text = installed ? await wf!.text().catch(() => null) : null
  return { branch, installed, version: installed && text !== null ? captureWorkflowVersion(text) : null }
}

/** This deployment's public API base, written into the workflow (the hosted one when unknown). */
function apiEndpoint(): string | null {
  const base = toPublicSupabaseUrl(typeof Deno !== 'undefined' ? (Deno.env.get('SUPABASE_URL') ?? null) : null)
  return base ? `${base.replace(/\/+$/, '')}/functions/v1/api` : null
}

/** The computer that captures and the newest worker capture, for the card. Best effort: an unreadable part is null. */
async function workerState(db: Db, projectId: string, now: Date) {
  const read = await readCaptureRunner(db, projectId, now).catch(() => null)
  const worker = read && 'runner' in read ? { state: read.runner.state, hostname: read.runner.hostname, line: captureRunnerLine(read.runner, read.version), update: captureRunnerUpdate(read.runner, read.version) } : null
  await expireQueuedCaptures(db, projectId, now).catch(() => 0)
  const runs = await workerCaptureRuns(db, projectId, 5).catch(() => [])
  let newest = runs[0] ?? null
  if (newest && (await settleStaleCapture(db, newest, now).catch(() => false))) newest = (await workerCaptureRuns(db, projectId, 5).catch(() => []))[0] ?? null
  return { worker, workerRun: newest ? workerCaptureView(newest) : null }
}

const gh = (url: string, token: string, accept?: string) =>
  fetch(url, { headers: { ...ghHeaders(token), ...(accept ? { Accept: accept } : {}) }, signal: AbortSignal.timeout(10_000) }).catch(() => null)

type PrState = 'open' | 'merged' | 'closed' | null

interface CapturePr {
  url: string
  number: number
  appId: string | null
  /** The pull request added the iOS job too (an update keeps it). */
  ios: boolean
}

/** The latest setup pull request for this repo, from the audit log (the PR route writes it there). */
async function latestCapturePr(db: Db, projectId: string, r: Pick<RepoAccess, 'owner' | 'repo'>): Promise<CapturePr | null> {
  const { data, error } = await db
    .from('audit_logs')
    .select('metadata, created_at')
    .eq('project_id', projectId)
    .eq('action', 'settings.updated')
    .eq('resource_type', 'project_repo')
    .not('metadata->>screensCapturePr', 'is', null)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (error || !data) return null
  const m = ((data as { metadata?: Record<string, unknown> | null }).metadata ?? {}) as Record<string, unknown>
  const url = typeof m.screensCapturePr === 'string' ? m.screensCapturePr : null
  // A pull request on a repo the app no longer uses is not this setup's.
  if (!url || !url.toLowerCase().includes(`github.com/${r.owner}/${r.repo}/pull/`.toLowerCase())) return null
  const number = typeof m.prNumber === 'number' ? m.prNumber : prNumberFromUrl(url)
  if (!number) return null
  return { url, number, appId: typeof m.appId === 'string' ? m.appId : null, ios: m.ios === true }
}

/** open, merged or closed, from GitHub; null when it did not answer. */
async function prState(r: RepoAccess & { token: string }, number: number): Promise<PrState> {
  const res = await gh(`https://api.github.com/repos/${r.owner}/${r.repo}/pulls/${number}`, r.token)
  if (!res?.ok) return null
  const j = (await res.json().catch(() => null)) as { state?: string; merged_at?: string | null } | null
  if (!j?.state) return null
  if (j.merged_at) return 'merged'
  return j.state === 'open' ? 'open' : j.state === 'closed' ? 'closed' : null
}

/** true / false when GitHub says whether the secret or variable is set; null when it would not say. */
async function present(url: string, token: string): Promise<boolean | null> {
  const res = await gh(url, token)
  return res?.status === 200 ? true : res?.status === 404 ? false : null
}

/** The app ids the repo names, read from its own files (never typed by hand). */
async function findAppIds(r: RepoAccess & { token: string }, branch: string): Promise<FoundAppId[]> {
  const api = `https://api.github.com/repos/${r.owner}/${r.repo}`
  const ref = encodeURIComponent(branch)
  let paths: string[] = [...APP_ID_FALLBACK_PATHS]
  const tree = await gh(`${api}/git/trees/${ref}?recursive=1`, r.token)
  if (tree?.ok) {
    const j = (await tree.json().catch(() => null)) as { tree?: Array<{ path?: string; type?: string }> } | null
    if (j?.tree?.length) paths = appIdCandidatePaths(j.tree.filter((t) => t.type === 'blob' && typeof t.path === 'string').map((t) => t.path!))
  }
  const found = await Promise.all(
    paths.map(async (p) => {
      const res = await gh(`${api}/contents/${p.split('/').map(encodeURIComponent).join('/')}?ref=${ref}`, r.token, 'application/vnd.github.raw+json')
      if (!res?.ok) return []
      const text = await res.text().catch(() => '')
      return text && text.length < 2_000_000 ? appIdsFromFile(p, text) : []
    }),
  )
  return mergeAppIds(found.flat())
}

/** The newest key "Set it up for me" minted for this app (active or not); null when it never ran. */
async function latestFlowKey(db: Db, projectId: string): Promise<FlowKeyRow | null> {
  const { data, error } = await db
    .from('project_api_keys')
    .select('created_at, is_active')
    .eq('project_id', projectId)
    .eq('label', SCREENS_KEY_LABEL)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  return error || !data ? null : (data as FlowKeyRow)
}

/** An open pull request's checks, for "Merge it" (null when GitHub did not say). */
async function prChecksFor(r: RepoAccess & { token: string }, number: number): Promise<PrChecks | null> {
  const res = await gh(`https://api.github.com/repos/${r.owner}/${r.repo}/pulls/${number}`, r.token)
  if (!res?.ok) return null
  const pull = (await res.json().catch(() => null)) as { head?: { sha?: string }; base?: { ref?: string } } | null
  if (!pull?.head?.sha || !pull.base?.ref) return null
  const ref = { owner: r.owner, repo: r.repo }
  try {
    const [req, runs] = await Promise.all([requiredChecks(r.token, ref, pull.base.ref), checkRuns(r.token, ref, pull.head.sha)])
    return summarizeChecks(req, runs)
  } catch {
    return null
  }
}

/** The newest capture the workflow sent (Maestro, adb or the iOS simulator) whose screens landed; null when none. */
async function lastWorkflowCapture(db: Db, projectId: string): Promise<{ at: string; platform: string | null; status: string | null } | null> {
  const { data, error } = await db
    .from('ux_runs')
    .select('started_at, platform, status')
    .eq('project_id', projectId)
    .in('capture_source', [...SCREENS_WORKFLOW_SOURCES])
    .in('status', [...SCREENS_LANDED_STATUSES])
    .order('started_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (error || !data) return null
  const row = data as { started_at: string; platform: string | null; status: string | null }
  return { at: row.started_at, platform: row.platform, status: row.status }
}

/** The capture workflow's newest run on GitHub (what "Capture now" started), with what ending a waiting capture needs. */
async function lastWorkflowRun(r: RepoAccess & { token: string }): Promise<(CaptureRunSummary & { id: number | null; event: string | null; ghStatus: string | null; conclusion: string | null }) | null> {
  const res = await gh(`https://api.github.com/repos/${r.owner}/${r.repo}/actions/workflows/mushi-screens.yml/runs?per_page=1`, r.token)
  if (!res?.ok) return null
  const j = (await res.json().catch(() => null)) as { workflow_runs?: Array<{ id?: number; event?: string; status?: string; conclusion?: string | null; html_url?: string; created_at?: string }> } | null
  const run = j?.workflow_runs?.[0]
  if (!run?.html_url || !run.created_at) return null
  return { status: captureRunStatus(run), url: run.html_url, startedAt: run.created_at, id: typeof run.id === 'number' ? run.id : null, event: run.event ?? null, ghStatus: run.status ?? null, conclusion: run.conclusion ?? null }
}

/** The name of the first failed step of a workflow run, or null (best effort). */
async function failedStepOf(r: RepoAccess & { token: string }, runId: number): Promise<string | null> {
  const res = await gh(`https://api.github.com/repos/${r.owner}/${r.repo}/actions/runs/${runId}/jobs?per_page=10`, r.token)
  if (!res?.ok) return null
  const j = (await res.json().catch(() => null)) as { jobs?: Array<{ steps?: Array<{ name?: string; conclusion?: string | null }> }> } | null
  for (const job of j?.jobs ?? []) for (const s of job.steps ?? []) if (s.conclusion === 'failure' && s.name) return s.name
  return null
}

/**
 * A capture still waiting for a build that already failed on GitHub ends now, naming the failed
 * step (re-capture 2026-12-04). The card's GET runs it while it polls; Capture now runs it first,
 * so a press after a failed build starts a new capture instead of answering the dead one
 * (lets-talk 2026-12-04: "Capture again" answered the queued capture and nothing ran). True when
 * one was ended.
 */
async function endCaptureWhoseBuildFailed(db: Db, projectId: string, r: RepoAccess & { token: string }, lastRun: Awaited<ReturnType<typeof lastWorkflowRun>>): Promise<boolean> {
  if (!lastRun || lastRun.ghStatus !== 'completed' || lastRun.conclusion === 'success') return false
  const open = (await workerCaptureRuns(db, projectId, 5).catch(() => [])).find((x) => x.status === 'queued') ?? null
  if (!open) return false
  const step = lastRun.id != null ? await failedStepOf(r, lastRun.id).catch(() => null) : null
  const why = captureBuildFailure(readWorkerCaptureProgress(open.current_progress), open, { event: lastRun.event, status: lastRun.ghStatus, conclusion: lastRun.conclusion, createdAt: lastRun.startedAt }, step)
  if (!why) return false
  await failQueuedCapture(db, open.id, why, new Date()).catch(() => undefined)
  return true
}

/** Open the setup pull request and remember it in the audit log (the GET reads it back). */
async function openCapturePr(db: Db, projectId: string, userId: string, r: RepoAccess & { token: string }, branch: string, input: CaptureSetupInput) {
  const now = new Date()
  const pr = await createPrFromFiles({
    token: r.token,
    owner: r.owner,
    repo: r.repo,
    defaultBranch: branch,
    branch: `mushi/screens-capture-${now.toISOString().slice(0, 10)}-${now.getTime().toString(36)}`,
    title: "ci: take the app's screens for Mushi Mushi Screens",
    body: captureSetupPrBody(input, projectId),
    files: captureSetupFiles(input, { apiEndpoint: apiEndpoint() }),
    markReady: true,
  })
  await logAudit(db, projectId, userId, 'settings.updated', 'project_repo', `${r.owner}/${r.repo}`, {
    screensCapturePr: pr.url,
    prNumber: pr.number,
    appId: input.appId,
    ...(input.bundleId ? { bundleId: input.bundleId } : {}),
    ios: input.ios,
  }).catch(() => null)
  return pr
}

/** Pure: the app id to use without asking, or the choices when the repo names none or several. @internal Exported for tests. */
export function pickAppId(found: readonly FoundAppId[]): { appId: string; bundleId: string | null } | null {
  const android = [...new Set(found.filter((f) => f.platform !== 'ios').map((f) => f.id))]
  if (android.length !== 1) return null
  const ios = [...new Set(found.filter((f) => f.platform !== 'android').map((f) => f.id))]
  return { appId: android[0]!, bundleId: ios.length === 1 && ios[0] !== android[0] ? ios[0]! : null }
}

export function registerUxCaptureSetupRoutes(app: Hono<{ Variables: Variables }>): void {
  app.get('/v1/admin/projects/:pid/ux-captures/automation', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const projectId = c.req.param('pid')!
    const db = getServiceClient()
    const access = await callerCanAccessProject(c, db, userId, projectId)
    if (!access.allowed) return jsonError(c, 'FORBIDDEN', 'Not a member of this project', 403)
    const canManage = access.role === 'owner' || access.role === 'admin'
    const r = await repoFor(db, projectId)
    const [flowKey, lastCapture, workers] = await Promise.all([
      latestFlowKey(db, projectId).catch(() => null),
      lastWorkflowCapture(db, projectId).catch(() => null),
      workerState(db, projectId, new Date()),
    ])
    const none = {
      workflowVersion: null,
      ...workers,
      pr: null,
      prChecks: null,
      keyPresent: null,
      variablePresent: null,
      keyState: 'unknown',
      variableState: 'unknown',
      keySetAt: flowKey?.is_active ? flowKey.created_at : null,
      lastRun: null,
      lastCapture,
      secretsUrl: null,
      projectId,
      appIds: [] as FoundAppId[],
      canManage,
    }
    if (!r) return c.json({ ok: true, data: { repo: null, connected: false, installed: null, workflowPath: CAPTURE_WORKFLOW_PATH, actionsUrl: null, ...none } })
    const repo = `${r.owner}/${r.repo}`
    const actionsUrl = `https://github.com/${repo}/actions/workflows/mushi-screens.yml`
    if (!r.token) return c.json({ ok: true, data: { repo, connected: false, installed: null, workflowPath: CAPTURE_WORKFLOW_PATH, actionsUrl, ...none } })
    const withToken = { ...r, token: r.token }
    const [state, pr] = await Promise.all([workflowState(withToken), latestCapturePr(db, projectId, r).catch(() => null)])
    const [prNow, secret, variable, appIds, lastRun] = await Promise.all([
      pr ? prState(withToken, pr.number) : Promise.resolve(null),
      readActionsSecret(r.owner, r.repo, SCREENS_SECRET_NAME, r.token).catch(() => null),
      readActionsVariable(r.owner, r.repo, SCREENS_VARIABLE_NAME, r.token).catch(() => null),
      state.installed === true ? Promise.resolve([] as FoundAppId[]) : findAppIds(withToken, state.branch).catch(() => [] as FoundAppId[]),
      state.installed === true ? lastWorkflowRun(withToken).catch(() => null) : Promise.resolve(null),
    ])
    // A capture still waiting for a build that already failed on GitHub ends now, naming the failed step (re-capture 2026-12-04).
    let workerNow = workers
    const waiting = workers.workerRun && workers.workerRun.status === 'queued' && lastRun?.ghStatus === 'completed' && lastRun.conclusion !== 'success'
    if (waiting && (await endCaptureWhoseBuildFailed(db, projectId, withToken, lastRun))) workerNow = await workerState(db, projectId, new Date())
    const prChecks = pr && prNow === 'open' ? await prChecksFor(withToken, pr.number).catch(() => null) : null
    return c.json({
      ok: true,
      data: {
        repo,
        connected: true,
        installed: state.installed,
        workflowPath: CAPTURE_WORKFLOW_PATH,
        actionsUrl,
        workflowVersion: state.version,
        ...workerNow,
        pr: pr ? { url: pr.url, number: pr.number, appId: pr.appId, state: prNow } : null,
        prChecks,
        keyPresent: secret ? secret.present : null,
        variablePresent: variable ? variable.present : null,
        keyState: screensKeyState(secret, flowKey),
        variableState: screensVariableState(variable, projectId),
        keySetAt: flowKey?.is_active ? flowKey.created_at : null,
        lastRun: lastRun ? { status: lastRun.status, url: lastRun.url, startedAt: lastRun.startedAt } : null,
        lastCapture,
        secretsUrl: `https://github.com/${repo}/settings/secrets/actions`,
        projectId,
        appIds,
        canManage,
      },
    })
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
    if (!r.token) return jsonError(c, 'GITHUB_NOT_CONNECTED', 'Connect GitHub for this app first (Integrations → GitHub).', 409)
    const state = await workflowState({ ...r, token: r.token })
    // The old emulator workflow (ADR 0079) is replaced by a pull request like a new one.
    if (state.installed === true && state.version !== 1) return jsonError(c, 'ALREADY_INSTALLED', `${CAPTURE_WORKFLOW_PATH} is already on ${state.branch}. Press Capture now.`, 409)
    // One setup pull request at a time: a second press (or a second tab) would open another.
    const last = await latestCapturePr(db, projectId, r).catch(() => null)
    if (last && (await prState({ ...r, token: r.token }, last.number)) === 'open') {
      return jsonError(c, 'PR_OPEN', `Pull request #${last.number} is still open. Merge it, or close it to start again.`, 409)
    }
    const rate = await claimTenantRateLimit(db, `project:${projectId}:ux_capture_setup_pr`, PRS_PER_HOUR, 3600)
    if (!rate.allowed) return retryAfter(rate.retryAfterSec ?? 3600, jsonError(c, 'RATE_LIMITED', `Mushi Mushi opens at most ${PRS_PER_HOUR} of these pull requests an hour.`, 429))
    try {
      const pr = await openCapturePr(db, projectId, userId, { ...r, token: r.token }, state.branch, parsed.data)
      return c.json({ ok: true, data: { prUrl: pr.url, prNumber: pr.number, branch: pr.branch } }, 201)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      const why = githubRefusalOf(err)
      slog.warn('screens capture PR failed', { projectId, code: why?.code ?? null, err: message.slice(0, 200) })
      if (why?.code === 'GITHUB_WORKFLOWS_WRITE_MISSING') {
        return githubRefusalError(c, why, `Mushi Mushi's GitHub access cannot add workflow files. Give the Mushi Mushi GitHub App "Workflows: Read and write", or add the files from docs/templates/ux-native/ yourself.`)
      }
      if (why) return githubRefusalError(c, why)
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
    if (!r.token) return jsonError(c, 'GITHUB_NOT_CONNECTED', 'Connect GitHub for this app first (Integrations → GitHub).', 409)
    const state = await workflowState({ ...r, token: r.token })
    // repository_dispatch runs only a workflow that is on the default branch.
    if (state.installed === false) return jsonError(c, 'WORKFLOW_MISSING', `Merge the pull request that adds ${CAPTURE_WORKFLOW_PATH} into ${state.branch} first.`, 409)
    const actionsUrl = `https://github.com/${r.owner}/${r.repo}/actions/workflows/mushi-screens.yml`
    const now = new Date()
    // Android goes to a computer of the person's that can drive an emulator (ADR 0079).
    const read = parsed.data.platform === 'android' ? await readCaptureRunner(db, projectId, now).catch(() => null) : null
    const runner = read && 'runner' in read ? read.runner : null
    const onWorker = runner?.state === 'ready' || runner?.state === 'busy'
    if (onWorker && state.version === 1) {
      return jsonError(c, 'WORKFLOW_OUTDATED', `Your capture workflow still starts an emulator on GitHub, which cannot run there. Press Set it up for me to update it, then capture on ${runner!.hostname ?? 'your computer'}.`, 409)
    }
    let queued: { runId: string; rowId: string } | null = null
    if (onWorker) {
      // A capture whose build already failed is ended first, so this press starts a new one.
      await endCaptureWhoseBuildFailed(db, projectId, { ...r, token: r.token }, await lastWorkflowRun({ ...r, token: r.token }).catch(() => null))
      const q = await queueWorkerCapture(db, { projectId, userId, repo: `${r.owner}/${r.repo}`, hostname: runner!.hostname, now, admit: async () => (await claimTenantRateLimit(db, `project:${projectId}:ux_capture_run`, RUNS_PER_HOUR, 3600)).allowed })
      if (!q.ok) return jsonError(c, q.code, q.message, q.status)
      // A capture already open: answer it instead of building again.
      if (!q.created) return c.json({ ok: true, data: { actionsUrl, runId: q.run.local_run_id, capturedOn: runner!.hostname, already: true } }, 202)
      queued = { runId: q.run.local_run_id, rowId: q.run.id }
    } else {
      const rate = await claimTenantRateLimit(db, `project:${projectId}:ux_capture_run`, RUNS_PER_HOUR, 3600)
      if (!rate.allowed) return retryAfter(rate.retryAfterSec ?? 3600, jsonError(c, 'RATE_LIMITED', `At most ${RUNS_PER_HOUR} captures an hour.`, 429))
    }
    const payload = queued ? { platform: parsed.data.platform, mushi_run: queued.runId } : { platform: parsed.data.platform }
    const res = await fetch(`https://api.github.com/repos/${r.owner}/${r.repo}/dispatches`, {
      method: 'POST',
      headers: { ...ghHeaders(r.token), 'Content-Type': 'application/json' },
      body: JSON.stringify({ event_type: CAPTURE_DISPATCH_EVENT, client_payload: payload }),
      signal: AbortSignal.timeout(10_000),
    }).catch(() => null)
    if (!res || res.status !== 204) {
      const refused = res?.status === 403 || res?.status === 404 || res?.status === 422
      const message = `GitHub did not start the capture (HTTP ${res?.status ?? 'timeout'}). Start "Mushi screens" from the Actions tab instead.`
      if (queued) await failQueuedCapture(db, queued.rowId, message, now)
      return jsonError(c, refused ? 'GH_DISPATCH_FORBIDDEN' : 'GH_DISPATCH_FAILED', message, refused ? 409 : 502)
    }
    await logAudit(db, projectId, userId, 'ux_run.cloud_requested', 'repository', `${r.owner}/${r.repo}`, { screensCapture: parsed.data.platform, ...(queued ? { runId: queued.runId, on: runner!.hostname } : {}) }).catch(() => null)
    if (queued) return c.json({ ok: true, data: { actionsUrl, runId: queued.runId, capturedOn: runner!.hostname } }, 202)
    // No computer of the person's can capture: the workflow runs as before, and the card says why in one line.
    const reason = runner ? captureRunnerLine(runner, read && 'runner' in read ? read.version : null) : null
    return c.json({ ok: true, data: { actionsUrl, ...(reason ? { reason } : {}) } }, 202)
  })

  // "Set it up for me": the key, the app id and the workflow pull request in one press. Nobody copies a key.
  app.post('/v1/admin/projects/:pid/ux-captures/automation/setup', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const projectId = c.req.param('pid')!
    const db = getServiceClient()
    const access = await callerCanAccessProject(c, db, userId, projectId)
    if (!access.allowed) return jsonError(c, 'FORBIDDEN', 'Not a member of this project', 403)
    // It mints a key: owners and admins only, as on the Keys page.
    if (access.role !== 'owner' && access.role !== 'admin') return jsonError(c, 'FORBIDDEN', 'Only an owner or admin of this app can set up captures.', 403)
    const raw = (await c.req.json().catch(() => ({}))) ?? {}
    const r = await repoFor(db, projectId)
    if (!r) return jsonError(c, 'NO_REPO', "Link the app's GitHub repo first (Code, Repos).", 409)
    if (!r.token || !r.source) return jsonError(c, 'GITHUB_NOT_CONNECTED', 'Connect GitHub for this app first (Integrations, GitHub).', 409)
    const rate = await claimTenantRateLimit(db, `project:${projectId}:ux_capture_setup`, SETUPS_PER_HOUR, 3600)
    if (!rate.allowed) return retryAfter(rate.retryAfterSec ?? 3600, jsonError(c, 'RATE_LIMITED', `Set it up runs at most ${SETUPS_PER_HOUR} times an hour.`, 429))
    const repo = `${r.owner}/${r.repo}`
    const withToken = { ...r, token: r.token }
    // An organization grants the App's permissions on its own settings page, a person on theirs.
    const ownerType = r.source === 'app'
      ? await gh(`https://api.github.com/repos/${repo}`, r.token).then(async (res) => (res?.ok ? ((await res.json().catch(() => null)) as { owner?: { type?: string } } | null)?.owner?.type ?? null : null))
      : null
    const ctx = { source: r.source, repo, installationId: r.installationId, owner: r.owner, ownerIsOrg: ownerType === 'Organization' }
    const steps: SetupStepResult[] = []
    const refuse = (step: SetupStepResult['step'], area: Parameters<typeof githubRefusal>[0], status: number, answer?: GhRefused['why']) => {
      // A 404 here is a missing permission: Mushi Mushi can read this repo. A
      // limit, a suspended App or an archived repo has its own sentence.
      if (answer && !isPermissionRefusal(answer) && answer.code !== 'GITHUB_REPO_NOT_FOUND') {
        steps.push({ step, ok: false, message: answer.message, permission: null, fixUrl: null, code: answer.code })
        return
      }
      const why = githubRefusal(area, status, ctx)
      steps.push({ step, ok: false, message: why.message, permission: why.permission, fixUrl: why.fixUrl })
    }

    // The App says up front what it may not write: no key is minted for a save GitHub would refuse.
    const missing = r.source === 'app' ? appMissingWrites(r.permissions, ['variables', 'secrets']) : []

    // 1. The app id, as the variable MUSHI_PROJECT_ID (left alone when it already holds this app's id).
    const current = await readActionsVariable(r.owner, r.repo, SCREENS_VARIABLE_NAME, r.token).catch(() => null)
    if (screensVariableState(current, projectId) === 'set') steps.push({ step: 'variable', ok: true, message: `${SCREENS_VARIABLE_NAME} was already set in ${repo}.` })
    else if (missing.includes('variables')) refuse('variable', 'variables', 403)
    else {
      const v = await writeActionsVariable(r.owner, r.repo, SCREENS_VARIABLE_NAME, projectId, r.token)
      if (v.ok) steps.push({ step: 'variable', ok: true, message: `${SCREENS_VARIABLE_NAME} is set in ${repo}.` })
      else refuse('variable', 'variables', v.status, v.why)
    }

    // 2. The key, as the secret MUSHI_API_KEY: mint, save, and only then revoke the one it replaces.
    let keyPrefix: string | null = null
    if (missing.includes('secrets')) refuse('key', 'secrets', 403)
    else {
      const mint = await mintProjectApiKey(db, { projectId, label: SCREENS_KEY_LABEL, scopes: SCREENS_KEY_SCOPES, createdBy: userId })
      if (!mint.ok) {
        steps.push({ step: 'key', ok: false, message: 'Mushi Mushi could not make the capture key. Try again in a minute.' })
      } else {
        keyPrefix = mint.minted.prefix
        const saved = await writeActionsSecret(r.owner, r.repo, SCREENS_SECRET_NAME, mint.minted.key, r.token).catch((): GhWrite => ({ ok: false, status: 0 }))
        const revokeAt = new Date().toISOString()
        if (saved.ok) {
          // The older capture keys stop working now that GitHub holds the new one.
          let older = db.from('project_api_keys').update({ is_active: false, revoked_at: revokeAt }).eq('project_id', projectId).eq('label', SCREENS_KEY_LABEL).eq('is_active', true)
          older = mint.minted.id ? older.neq('id', mint.minted.id) : older.neq('key_prefix', mint.minted.prefix)
          const { error } = await older
          if (error) slog.warn('older screens capture keys not revoked', { projectId, err: error.message })
          steps.push({ step: 'key', ok: true, message: `The capture key is saved in ${repo} as ${SCREENS_SECRET_NAME}.` })
        } else {
          // GitHub refused: the new key was never handed to anyone, so it goes.
          const drop = db.from('project_api_keys').update({ is_active: false, revoked_at: revokeAt }).eq('project_id', projectId)
          await (mint.minted.id ? drop.eq('id', mint.minted.id) : drop.eq('key_prefix', mint.minted.prefix))
          refuse('key', 'secrets', saved.status, saved.why)
        }
      }
    }

    // 3. The workflow: already in the repo, a pull request already open, or open one now.
    let prUrl: string | null = null
    let needsAppId: FoundAppId[] | null = null
    const state = await workflowState(withToken)
    // The old emulator workflow (ADR 0079) gets an update pull request: it builds only, a computer captures.
    const outdated = state.installed === true && state.version === 1
    if (state.installed === true && !outdated) {
      steps.push({ step: 'workflow', ok: true, message: `The capture workflow is already in ${repo}.` })
    } else {
      const last = await latestCapturePr(db, projectId, r).catch(() => null)
      const lastState = last ? await prState(withToken, last.number) : null
      if (last && (lastState === 'open' || (lastState === 'merged' && !outdated))) {
        prUrl = last.url
        steps.push({ step: 'workflow', ok: true, message: lastState === 'open' ? `Pull request #${last.number} adds the workflow: merge it.` : `Pull request #${last.number} is merged.` })
      } else {
        // The id the person picked, else the one id the repo names.
        const typed = CaptureSetupInput.safeParse(raw)
        // An update keeps the app id (and the iOS job) the first pull request used.
        const kept = !typed.success && outdated && last?.appId ? CaptureSetupInput.safeParse({ appId: last.appId, ios: last.ios }) : null
        let input: CaptureSetupInput | null = typed.success ? typed.data : kept?.success ? kept.data : null
        if (!input) {
          const found = await findAppIds(withToken, state.branch).catch(() => [] as FoundAppId[])
          const picked = pickAppId(found)
          const parsed = picked ? CaptureSetupInput.safeParse({ appId: picked.appId, ios: false }) : null
          if (parsed?.success) input = parsed.data
          else {
            needsAppId = found
            const ids = new Set(found.map((f) => f.id)).size
            steps.push({ step: 'workflow', ok: false, message: ids > 1 ? `Your repo names ${ids} app ids. Pick the one your debug build installs.` : "Mushi Mushi did not find your app's id in the repo. Enter it once." })
          }
        }
        if (input) {
          const prRate = await claimTenantRateLimit(db, `project:${projectId}:ux_capture_setup_pr`, PRS_PER_HOUR, 3600)
          if (!prRate.allowed) {
            steps.push({ step: 'workflow', ok: false, message: `Mushi Mushi opens at most ${PRS_PER_HOUR} of these pull requests an hour. Try again later.` })
          } else {
            try {
              const pr = await openCapturePr(db, projectId, userId, withToken, state.branch, input)
              prUrl = pr.url
              steps.push({ step: 'workflow', ok: true, message: outdated ? `Pull request #${pr.number} updates the workflow so your computer takes the screens: merge it.` : `Pull request #${pr.number} adds the workflow: merge it.` })
            } catch (err) {
              const message = err instanceof Error ? err.message : String(err)
              const why = githubRefusalOf(err)
              slog.warn('screens capture PR failed', { projectId, code: why?.code ?? null, err: message.slice(0, 200) })
              if (why?.code === 'GITHUB_WORKFLOWS_WRITE_MISSING') refuse('workflow', 'workflows', 403)
              else steps.push({ step: 'workflow', ok: false, message: why?.message ?? 'GitHub did not open the pull request. Try again in a minute.', code: why?.code })
            }
          }
        }
      }
    }

    // Never the key: its prefix only.
    await logAudit(db, projectId, userId, 'settings.updated', 'screens_capture', repo, {
      screensSetup: steps.map((s) => ({ step: s.step, ok: s.ok })),
      ...(keyPrefix ? { keyPrefix } : {}),
      ...(prUrl ? { prUrl } : {}),
    }).catch(() => null)
    return c.json({ ok: true, data: { steps, prUrl, needsAppId, done: steps.every((s) => s.ok) } })
  })
}
