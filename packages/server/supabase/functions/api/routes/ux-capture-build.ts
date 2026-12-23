/**
 * FILE: packages/server/supabase/functions/api/routes/ux-capture-build.ts
 * PURPOSE: The app's capture workflow says its debug build is ready (ADR
 *          0079), served by `api-loop` (`api` forwards the path).
 *
 *   POST /v1/ux/captures/build-ready { runId?, githubRunId, artifact, appId }
 *        The workflow built the debug APK and uploaded it as the
 *        `mushi-debug-apk` artifact. Mushi checks the run with its own GitHub
 *        access (the run is in the app's repo, it is mushi-screens.yml, the
 *        artifact is there), records the artifact on the queued capture, and
 *        a computer of the person's that can drive an emulator claims it.
 *        `runId` is the capture "Capture now" queued; without one (the
 *        workflow started by hand) a capture is queued now when a computer
 *        can take it. 200 { runId, capturedOn }. 409 NO_COMPUTER with the
 *        plain reason when none can: the workflow run fails with that line,
 *        and the Screens card shows it. The download address is never stored:
 *        the server resolves a fresh one at each claim (GitHub's lasts about a
 *        minute).
 *
 * Auth: the app's capture key (mcp:write, the repo's MUSHI_API_KEY secret) or
 * a console session; the caller must be a non-viewer member of the app.
 */

import type { Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { adminOrApiKey } from '../../_shared/auth.ts'
import { limitBody } from '../../_shared/body-limit.ts'
import { log } from '../../_shared/logger.ts'
import { logAudit } from '../../_shared/audit.ts'
import { captureRepoAccess, findCaptureArtifact } from '../../_shared/screens-capture-github.ts'
import { CAPTURE_WORKFLOW_PATH } from '../../_shared/ux-capture-workflow.ts'
import { CAPTURE_RUN_COLUMNS, readCaptureRunner, type CaptureRunRow } from '../../_shared/screens-capture-io.ts'
import { queueWorkerCapture } from '../../_shared/screens-capture-plan.ts'
import { captureRunnerLine, parseBuildReady, readWorkerCaptureProgress } from '../../_shared/screens-capture-queue.ts'
import { callerCanAccessProject, dbError, jsonError } from '../shared.ts'

const blog = log.child('ux-capture-build')
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const WORKFLOW_FILE = CAPTURE_WORKFLOW_PATH.split('/').pop()!

export function registerUxCaptureBuildRoutes(app: Hono<{ Variables: Variables }>): void {
  app.post('/v1/ux/captures/build-ready', adminOrApiKey({ scope: 'mcp:write' }), limitBody('sdk'), async (c) => {
    const userId = c.get('userId') as string
    const parsed = parseBuildReady(await c.req.json().catch(() => null))
    if (!parsed.ok) return jsonError(c, 'VALIDATION_ERROR', parsed.message)
    const body = parsed.value
    // The app: the key's own, else the one named. A named app that is not the key's is refused.
    const bound = c.get('authMethod') === 'apiKey' ? ((c.get('projectId') as string | undefined) ?? null) : null
    const named = c.req.header('x-mushi-project-id') ?? null
    if (named && !UUID_RE.test(named)) return jsonError(c, 'VALIDATION_ERROR', 'X-Mushi-Project-Id must be a UUID.')
    if (bound && named && bound.toLowerCase() !== named.toLowerCase()) return jsonError(c, 'FORBIDDEN', 'This key belongs to another app.', 403)
    const projectId = (bound ?? named)?.toLowerCase() ?? null
    if (!projectId) return jsonError(c, 'VALIDATION_ERROR', 'Name the app: the X-Mushi-Project-Id header (the MUSHI_PROJECT_ID variable).')
    const db = getServiceClient()
    const access = await callerCanAccessProject(c, db, userId, projectId)
    if (!access.allowed) return jsonError(c, 'FORBIDDEN', 'Not a member of this project', 403)
    if (access.role === 'viewer') return jsonError(c, 'FORBIDDEN', 'Viewers cannot start a capture.', 403)
    const now = new Date()

    // Mushi's own GitHub access checks the run: never an id the workflow sends on its own.
    const r = await captureRepoAccess(db, projectId)
    if (!r?.token) return jsonError(c, 'GITHUB_NOT_CONNECTED', "Mushi Mushi cannot read this app's GitHub repo. Connect GitHub for it on Integrations.", 409)
    const art = await findCaptureArtifact({ owner: r.owner, repo: r.repo, token: r.token }, body.githubRunId, WORKFLOW_FILE)
    if (!art.ok) return jsonError(c, 'BUILD_NOT_FOUND', art.message, 409)

    let run: CaptureRunRow | null = null
    let capturedOn: string | null = null
    if (body.runId) {
      const { data, error } = await db.from('ux_runs').select(CAPTURE_RUN_COLUMNS).eq('project_id', projectId).eq('local_run_id', body.runId).maybeSingle()
      if (error) return dbError(c, error)
      const row = data as CaptureRunRow | null
      if (!row || !readWorkerCaptureProgress(row.current_progress)) return jsonError(c, 'NOT_FOUND', 'No capture with that run id in this app.', 404)
      if (row.status !== 'queued') return jsonError(c, 'RUN_ENDED', `That capture already ${row.status === 'running' ? 'started' : 'ended'}${row.error ? `: ${row.error}` : '.'}`, 409)
      run = row
    } else {
      // Started by hand from the Actions tab: queue a capture now when a computer can take it.
      const read = await readCaptureRunner(db, projectId, now).catch(() => null)
      const runner = read && 'runner' in read ? read.runner : null
      if (!runner || (runner.state !== 'ready' && runner.state !== 'busy')) {
        const why = runner ? captureRunnerLine(runner, read && 'runner' in read ? read.version : null) : 'Mushi Mushi could not tell which computer takes captures.'
        return jsonError(c, 'NO_COMPUTER', `The build is ready, but no computer of yours can take the screens. ${why}`, 409)
      }
      const q = await queueWorkerCapture(db, { projectId, userId, repo: `${r.owner}/${r.repo}`, hostname: runner.hostname, now })
      if (!q.ok) return jsonError(c, q.code, q.message, q.status)
      if (q.run.status !== 'queued') return jsonError(c, 'CAPTURE_RUNNING', 'Another capture of this app is running. Press Capture now when it ends.', 409)
      run = q.run
    }
    const p = readWorkerCaptureProgress(run.current_progress)!
    capturedOn = p.hostname
    const next = { ...p, appId: body.appId, githubRunId: body.githubRunId, artifactId: art.artifactId, buildReadyAt: now.toISOString() }
    const { data: moved, error: upErr } = await db
      .from('ux_runs')
      .update({ current_progress: next, updated_at: now.toISOString() })
      .eq('id', run.id)
      .eq('status', 'queued')
      .select('id')
    if (upErr) return dbError(c, upErr)
    if (!moved || (moved as unknown[]).length === 0) return jsonError(c, 'RUN_ENDED', 'That capture ended before its build was ready.', 409)
    await logAudit(db, projectId, userId, 'ux_captures.uploaded', 'ux_run', run.local_run_id, { source: 'worker_build_ready', github_run_id: body.githubRunId, on: capturedOn }, { actorType: c.get('authMethod') === 'apiKey' ? 'api_key' : 'user' }).catch(() => null)
    blog.info('capture build ready', { projectId, runId: run.local_run_id })
    return c.json({ ok: true, data: { runId: run.local_run_id, capturedOn, message: `The build is ready. ${capturedOn ? `Your computer ${capturedOn}` : 'Your computer'} takes the screens next.` } })
  })
}
