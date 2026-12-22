/**
 * FILE: packages/server/supabase/functions/api/routes/ux-upload-review.ts
 * PURPOSE: The server reviews a folder of screenshots once the console has
 *          stored them (report 7e8b054a: the review ran in the console tab and
 *          stopped when it closed). Served by `api-loop` beside the scorecard
 *          routes it calls; registered by ux-site-check.ts, whose loop, tick
 *          and Cancel it shares.
 *
 *   POST /v1/admin/projects/:pid/ux-scorecard/:runId/review  { app? }
 *        First call (the uploader's console session, the run still open with
 *        no job): starts the review. Every call makes sure it is moving and
 *        answers where it is, { status, total, scored, handled, failed, step }.
 *        Refused: a viewer, another member's upload (NOT_YOURS), a check that
 *        runs by itself (a website check, a phone capture: NOT_AN_UPLOAD).
 *
 * A step takes the lease (compare-and-set on updated_at) before any score
 * call, so two drivers never score the same screen. Scoring and closing go
 * through the scorecard's own routes as the member who uploaded (rubric,
 * score cache, run budget unchanged). Every stored screen is read, never a
 * first page of them.
 */

import type { Context, Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { jwtAuth } from '../../_shared/auth.ts'
import { log } from '../../_shared/logger.ts'
import { siteCheckStale } from '../../_shared/ux-site-check.ts'
import { newUploadReviewProgress, readUploadReviewProgress, uploadReviewLeased, uploadReviewStatus, type UploadReviewProgress } from '../../_shared/upload-review.ts'
import { checkpointUploadReviewFinalization, closeRun, completeUploadReviewFinalization, driveUploadReview, failRun, holdsUploadReviewCloseClaim, readPages, recordCloseRefusal, stepUploadReview, UPLOAD_REVIEW_RUN_COLUMNS, type RunRow, type UploadReviewDeps } from '../../_shared/upload-review-drive.ts'
import { callerCanAccessProject, dbError, jsonError } from '../shared.ts'

export type { UploadReviewDeps } from '../../_shared/upload-review-drive.ts'

const rlog = log.child('ux-upload-review')
type Db = ReturnType<typeof getServiceClient>
type Ctx = Context<{ Variables: Variables }>

const TICK_READ = 20
const TICK_RUNS = 5

export function registerUxUploadReviewRoutes(app: Hono<{ Variables: Variables }>, deps: UploadReviewDeps): void {
  app.post('/v1/admin/projects/:pid/ux-scorecard/:runId/review', jwtAuth, async (c) => {
    const db = getServiceClient()
    const userId = c.get('userId') as string
    const loaded = await loadRun(c, db, 'Viewers cannot review screens.')
    if (!loaded.ok) return loaded.res
    const run = loaded.run
    const answer = (p: UploadReviewProgress | null, status: string) => c.json({ ok: true, data: { status, ...(p ? uploadReviewStatus(p) : { total: 0, scored: 0, failed: [], step: 'done' }) } })
    let progress = readUploadReviewProgress(run.current_progress)
    if (!progress) {
      if (run.status !== 'running') return answer(null, run.status)
      if (run.current_progress != null || run.start_url) return jsonError(c, 'NOT_AN_UPLOAD', 'This check is not a folder of screenshots: it runs by itself.', 409)
      if (run.created_by !== userId) return jsonError(c, 'NOT_YOURS', 'Only the person who uploaded these screens can start their review.', 403)
      const body = (await c.req.json().catch(() => null)) as { app?: unknown } | null
      const pages = await readPages(db, run.id)
      if (!pages.length) return jsonError(c, 'NO_SCREENS', 'This check holds no screens yet. Upload them, then try again.', 409)
      const fresh = newUploadReviewProgress(typeof body?.app === 'string' ? body.app : '', pages)
      const at = new Date().toISOString()
      const { data, error } = await db.from('ux_runs').update({ current_progress: fresh, updated_at: at }).eq('id', run.id).eq('status', 'running').is('current_progress', null).select('id')
      if (error) return dbError(c, error)
      if (data && (data as unknown[]).length) {
        progress = fresh
        run.updated_at = at
        run.current_progress = fresh
      } else {
        const { data: now } = await db.from('ux_runs').select(UPLOAD_REVIEW_RUN_COLUMNS).eq('id', run.id).maybeSingle()
        const p = readUploadReviewProgress((now as RunRow | null)?.current_progress)
        if (!p) return jsonError(c, 'NOT_AN_UPLOAD', 'This check is not a folder of screenshots: it runs by itself.', 409)
        return answer(p, (now as RunRow).status)
      }
    }
    if (run.status === 'running' && run.created_by && !uploadReviewLeased(progress, new Date())) {
      const bg = deps.background()
      if (bg) bg(driveUploadReview(db, run.id, deps).catch((err) => rlog.error('upload review loop failed', { run: run.id, err: String(err).slice(0, 300) })))
      else {
        const r = await stepUploadReview(db, run, deps)
        return answer(r.progress, r.status)
      }
    }
    return answer(progress, run.status)
  })
}

/** "Cancel" on Screens' running line: close the review with the screens already reviewed. Null when the run is no upload review. */
export async function cancelUploadReview(c: Ctx, db: Db, deps: UploadReviewDeps): Promise<Response | null> {
  const loaded = await loadRun(c, db, 'Viewers cannot stop a check.')
  if (!loaded.ok) return null
  let run = loaded.run
  let progress = readUploadReviewProgress(run.current_progress)
  if (!progress) return null
  while (run.status === 'running' && !progress.finalizing) {
    const claimed = await checkpointUploadReviewFinalization(db, run.id, run.updated_at, progress, {
      status: 'stopped',
      causes: [],
      error: null,
    })
    if (claimed) {
      progress = claimed.progress
      run = { ...run, updated_at: claimed.updatedAt, current_progress: progress }
      if (!(await holdsUploadReviewCloseClaim(db, run.id, claimed.updatedAt))) break
      const closed = await closeRun(run, deps.ownAs(c.get('userId') as string), 'stopped', [], null)
      const budgetReleased =
        !!closed.data &&
        typeof closed.data === 'object' &&
        (closed.data as { budgetReleased?: unknown }).budgetReleased === true
      if (closed.ok) await completeUploadReviewFinalization(db, run.id, 'stopped', progress, budgetReleased)
      else await recordCloseRefusal(db, run.id, claimed.updatedAt, progress, closed.message ?? 'failed')
      break
    }
    const { data: changed } = await db.from('ux_runs').select(UPLOAD_REVIEW_RUN_COLUMNS).eq('id', run.id).maybeSingle()
    if (!changed) break
    run = changed as RunRow
    const latest = readUploadReviewProgress(run.current_progress)
    if (!latest) break
    progress = latest
  }
  const { data } = await db.from('ux_runs').select('status, current_progress').eq('id', run.id).maybeSingle()
  const now = data as { status?: string; current_progress?: unknown } | null
  const shown = readUploadReviewProgress(now?.current_progress) ?? progress
  return c.json({ ok: true, data: { status: now?.status ?? run.status, ...uploadReviewStatus(shown) } })
}

/** The minute tick: every review no loop holds gets one again; one running past 3 hours is stopped with its reason. */
export async function tickUploadReviews(db: Db, deps: UploadReviewDeps, now: Date): Promise<number> {
  const { data, error } = await db.from('ux_runs').select(UPLOAD_REVIEW_RUN_COLUMNS).eq('kind', 'scorecard').in('status', ['running', 'done', 'stopped', 'failed']).eq('current_progress->>kind', 'upload_review').or('status.eq.running,current_progress->finalizing.not.is.null').order('updated_at', { ascending: true }).limit(TICK_READ)
  if (error) throw new Error(error.message)
  let picked = 0
  for (const run of (data ?? []) as RunRow[]) {
    const p = readUploadReviewProgress(run.current_progress)
    if (!p) continue
    if (run.status !== 'running') {
      if (p.finalizing) await completeUploadReviewFinalization(db, run.id, run.status, p)
      continue
    }
    // A saved close request is finished, never timed out: the review's result is already decided.
    if (siteCheckStale(run.started_at, now) && !p.finalizing) {
      await failRun(db, run, p, 'The review ran for more than 3 hours and was stopped. The screens it reviewed are kept.')
      continue
    }
    if (uploadReviewLeased(p, now) || picked >= TICK_RUNS) continue
    picked += 1
    const bg = deps.background()
    const loop = driveUploadReview(db, run.id, deps).catch((err) => rlog.error('upload review loop failed', { run: run.id, err: String(err).slice(0, 300) }))
    // No background runtime (a self-hosted server): the tick drives the review itself before it answers.
    if (bg) bg(loop)
    else await loop
  }
  return picked
}

async function loadRun(c: Ctx, db: Db, deny: string): Promise<{ ok: true; run: RunRow } | { ok: false; res: Response }> {
  const userId = c.get('userId') as string
  const projectId = c.req.param('pid')!
  const access = await callerCanAccessProject(c, db, userId, projectId)
  if (!access.allowed) return { ok: false, res: jsonError(c, 'FORBIDDEN', 'Not a member of this project', 403) }
  if (access.role === 'viewer') return { ok: false, res: jsonError(c, 'FORBIDDEN', deny, 403) }
  const { data, error } = await db.from('ux_runs').select(UPLOAD_REVIEW_RUN_COLUMNS).eq('project_id', projectId).eq('local_run_id', c.req.param('runId')!).eq('kind', 'scorecard').maybeSingle()
  if (error) return { ok: false, res: dbError(c, error) }
  if (!data) return { ok: false, res: jsonError(c, 'NOT_FOUND', 'No check with that id in this app.', 404) }
  return { ok: true, run: data as RunRow }
}
