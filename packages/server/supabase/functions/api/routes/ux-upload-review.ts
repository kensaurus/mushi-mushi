/**
 * FILE: packages/server/supabase/functions/api/routes/ux-upload-review.ts
 * PURPOSE: The review of a dropped folder of screenshots, run by the server
 *          (report 7e8b054a): it goes on when the page that sent the folder
 *          closes. Served by `api-loop` (`api` forwards the console paths).
 *
 *   POST /v1/admin/projects/:pid/ux-upload-review/:runId/start
 *        The console calls it once every picture is stored. Refused with 409
 *        UPLOAD_INCOMPLETE while a screen or its picture is missing, and with
 *        404 for any run the console did not open for this review (a website
 *        check, a phone capture, a terminal's own upload). Calling it again is
 *        safe: it answers where the review is.
 *   GET  /v1/admin/projects/:pid/ux-upload-review/:runId
 *        { status, phase, total, scored, waiting, notReviewed, failures
 *          (the first few, with their reason), error }
 *   POST /v1/admin/projects/:pid/ux-upload-review/:runId/stop
 *        Ends it with the screens already reviewed and gives back the unused
 *        budget. A review that is saving its result at that moment finishes.
 *
 * The minute tick is the website check's (ux-site-check.ts calls
 * tickUploadReviews), so no second cron job exists. It also starts a folder
 * that arrived in full and was never started, 15 minutes after it was opened.
 *
 * One step reviews up to 3 waiting screens, or writes the summary and closes
 * the check. A step starts by changing `current_progress.token`, compared in
 * the database together with `status = running`; every later write of the
 * step compares its own token. See _shared/upload-review.ts.
 *
 * Console session only (jwtAuth): it spends the AI budget. Viewers cannot.
 */

import type { Context, Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { jwtAuth } from '../../_shared/auth.ts'
import { log } from '../../_shared/logger.ts'
import { errorForLog } from '../../_shared/log-error.ts'
import { releaseRunBudget } from '../../_shared/llm-reservations.ts'
import { UX_CAPTURES_BUCKET } from '../../_shared/ux-runs.ts'
import { scorecardShotPath, uploadShotNames, UX_SCORECARD_RUN_ID_RE } from '../../_shared/ux-scorecard-io.ts'
import { shotHashOf } from '../../_shared/missed-screen.ts'
import { budgetNotScoredNote, isBudgetLeftSurface, UX_CAPTURES_MAX_RUN_PAGES } from '../../_shared/ux-captures.ts'
import { canStartStep } from '../../_shared/ux-site-check.ts'
import {
  countUploadReview,
  notReviewedNote,
  readUploadReview,
  reviewFailure,
  reviewRetryNote,
  reviewStartedNote,
  reviewTriesUsed,
  UPLOAD_CLOSE_TRIES,
  UPLOAD_GROUP_TRIES,
  UPLOAD_NOT_REVIEWED_NOTE,
  UPLOAD_REVIEW_BATCH,
  UPLOAD_REVIEW_KIND,
  UPLOAD_REVIEW_LEASE_MS,
  UPLOAD_REVIEW_MAX_MS,
  UPLOAD_REVIEW_TRIES,
  uploadReviewLeased,
  uploadReviewOverdue,
  uploadReviewStaleReason,
  type UploadReviewProgress,
} from '../../_shared/upload-review.ts'
import { callerCanAccessProject, dbError, jsonError } from '../shared.ts'
import { edgeWaitUntil, ownAsActor, type OwnCall } from './ux-actor-calls.ts'

const slog = log.child('ux-upload-review')

/** Rows one page of a read takes, in a fixed order. */
const READ_PAGE = 100
/** The picture check only asks whether each file exists. */
const PICTURE_CHECK_TTL_SEC = 60
/** Running reviews one tick reads, and the most it picks up. */
const TICK_READ = 20
const TICK_RUNS = 5
/** Failures the status answer names. */
const FAILURES_SHOWN = 5

const RUN_COLUMNS = 'id, project_id, local_run_id, status, started_at, created_by, current_progress, counts, error'

interface RunRow {
  id: string
  project_id: string
  local_run_id: string
  status: string
  started_at: string
  created_by: string | null
  current_progress: unknown
  counts: { pages?: unknown } | null
  error?: string | null
}

type Db = ReturnType<typeof getServiceClient>
type Ctx = Context<{ Variables: Variables }>

/** What the routes reach out to; tests replace them. */
export interface UploadReviewDeps {
  /** The scorecard's routes, as a member of the app. */
  ownAs: (actorUserId: string) => OwnCall
  /** Keep a promise running after the response, or null where there is none. */
  background: () => ((p: Promise<unknown>) => void) | null
}

const defaultDeps: UploadReviewDeps = { ownAs: ownAsActor, background: edgeWaitUntil }

export function registerUxUploadReviewRoutes(app: Hono<{ Variables: Variables }>, given: Partial<UploadReviewDeps> = {}): void {
  const deps: UploadReviewDeps = { ...defaultDeps, ...given }
  app.get('/v1/admin/projects/:pid/ux-upload-review/:runId', jwtAuth, async (c) => {
    const db = getServiceClient()
    const loaded = await loadRun(c, db, null)
    return loaded.ok ? answer(c, db, loaded.run) : loaded.res
  })
  app.post('/v1/admin/projects/:pid/ux-upload-review/:runId/start', jwtAuth, async (c) => start(c, deps))
  app.post('/v1/admin/projects/:pid/ux-upload-review/:runId/stop', jwtAuth, async (c) => stop(c, deps))
}

async function loadRun(c: Ctx, db: Db, deny: string | null): Promise<{ ok: true; run: RunRow; progress: UploadReviewProgress; userId: string } | { ok: false; res: Response }> {
  const userId = c.get('userId') as string
  const projectId = c.req.param('pid')!
  const localRunId = c.req.param('runId')!
  if (!UX_SCORECARD_RUN_ID_RE.test(localRunId)) return { ok: false, res: jsonError(c, 'VALIDATION_ERROR', 'Bad run id.') }
  const access = await callerCanAccessProject(c, db, userId, projectId)
  if (!access.allowed) return { ok: false, res: jsonError(c, 'FORBIDDEN', 'Not a member of this project', 403) }
  if (deny && access.role === 'viewer') return { ok: false, res: jsonError(c, 'FORBIDDEN', deny, 403) }
  const { data, error } = await db.from('ux_runs').select(RUN_COLUMNS).eq('project_id', projectId).eq('local_run_id', localRunId).eq('kind', 'scorecard').maybeSingle()
  if (error) return { ok: false, res: dbError(c, error) }
  const run = data as RunRow | null
  const progress = run ? readUploadReview(run.current_progress) : null
  if (!run || !progress) return { ok: false, res: jsonError(c, 'NOT_FOUND', 'No folder review with that id in this app.', 404) }
  return { ok: true, run, progress, userId }
}

/** Where one review is, from the run as it is stored now. */
async function answer(c: Ctx, db: Db, run: RunRow, status: 200 | 202 = 200): Promise<Response> {
  try {
    const [n, left] = await Promise.all([
      countUploadReview(db, run.id),
      db.from('ux_surfaces').select('label, note').eq('run_id', run.id).is('score', null).like('note', `${UPLOAD_NOT_REVIEWED_NOTE}%`).order('surface_key', { ascending: true }).limit(UX_CAPTURES_MAX_RUN_PAGES),
    ])
    if (left.error) return dbError(c, left.error)
    const failures = ((left.data ?? []) as Array<{ label: string; note: string }>).map((r) => ({ label: r.label, why: r.note.slice(UPLOAD_NOT_REVIEWED_NOTE.length) }))
    return c.json(
      { ok: true, data: { status: run.status, phase: readUploadReview(run.current_progress)?.phase ?? 'ended', ...n, notReviewed: failures.length, failures: failures.slice(0, FAILURES_SHOWN), error: run.error ?? null } },
      status,
    )
  } catch (err) {
    slog.warn('review status unreadable', { run: run.local_run_id, err: errorForLog(err) })
    return jsonError(c, 'DB_ERROR', 'The review could not be read. Try again in a moment.', 503)
  }
}

async function start(c: Ctx, deps: UploadReviewDeps): Promise<Response> {
  const db = getServiceClient()
  const loaded = await loadRun(c, db, 'Viewers cannot run a review.')
  if (!loaded.ok) return loaded.res
  const { run, progress } = loaded
  // Started already (a second press, a retry after a lost answer): only make sure it is moving.
  if (run.status === 'running' && progress.phase === 'uploading') {
    let missing: string | null
    try {
      missing = await missingFromUpload(db, run)
    } catch (err) {
      slog.warn('upload not verified', { run: run.local_run_id, err: errorForLog(err) })
      return jsonError(c, 'UPSTREAM_ERROR', 'The stored pictures could not be checked. Try again in a moment.', 503)
    }
    if (missing) return jsonError(c, 'UPLOAD_INCOMPLETE', missing, 409)
    await claim(db, run.id, progress, { ...progress, phase: 'reviewing' }, null)
  }
  const now = await reread(db, run)
  const p = readUploadReview(now.current_progress)
  if (now.status === 'running' && p && p.phase !== 'uploading' && !uploadReviewLeased(p, new Date())) startLoop(db, now.id, deps)
  return answer(c, db, now, 202)
}

/**
 * What the upload still lacks, as one line, or null when every screen and its
 * picture is stored. The review reads pictures by address: one that is not
 * there would be reviewed blind. Read in pages with a fixed order, against the
 * number of screens the upload said it would send.
 */
async function missingFromUpload(db: Db, run: RunRow): Promise<string | null> {
  const paths: string[] = []
  let rows = 0
  let without = 0
  for (let from = 0; ; from += READ_PAGE) {
    const { data, error } = await db.from('ux_surfaces').select('surface_key, thumbs').eq('run_id', run.id).order('surface_key', { ascending: true }).range(from, from + READ_PAGE - 1)
    if (error) throw new Error(error.message)
    const page = (data ?? []) as Array<{ thumbs: unknown }>
    rows += page.length
    for (const r of page) {
      const names = uploadShotNames(r.thumbs).map((n) => scorecardShotPath(run.project_id, run.id, n)).filter((x): x is string => !!x)
      if (names.length) paths.push(...names)
      else without += 1
    }
    if (page.length < READ_PAGE) break
  }
  const planned = Number(run.counts?.pages)
  const expected = Number.isFinite(planned) && planned > 0 ? planned : rows
  if (!rows || rows < expected) return `${rows} of ${expected} screens arrived. Stop this check and upload the folder again.`
  for (let i = 0; i < paths.length; i += READ_PAGE) {
    const part = paths.slice(i, i + READ_PAGE)
    const { data, error } = await db.storage.from(UX_CAPTURES_BUCKET).createSignedUrls(part, PICTURE_CHECK_TTL_SEC)
    if (error) throw new Error(error.message)
    without += part.length - ((data ?? []) as Array<{ error?: string | null; signedUrl?: string | null }>).filter((s) => !s.error && !!s.signedUrl).length
  }
  return without ? `${without} of ${expected} pictures did not arrive. Stop this check and upload the folder again.` : null
}

async function stop(c: Ctx, deps: UploadReviewDeps): Promise<Response> {
  const db = getServiceClient()
  const loaded = await loadRun(c, db, 'Viewers cannot stop a review.')
  if (!loaded.ok) return loaded.res
  let run = loaded.run
  // The review takes its next step meanwhile and changes the token: read again and try once more.
  for (let i = 0; i < 5 && run.status === 'running'; i++) {
    const p = readUploadReview(run.current_progress)
    if (!p) break
    // Its result is being saved: that finishes in seconds, and a stop must not turn a finished check into a stopped one.
    if (p.phase === 'closing' && uploadReviewLeased(p, new Date())) break
    const took = await claim(db, run.id, p, { ...p, phase: 'closing', closeAs: 'stopped', closeTries: p.closeTries + 1 })
    if (took) {
      await close(db, run, took, deps.ownAs(loaded.userId))
      run = await reread(db, run)
      break
    }
    run = await reread(db, run)
  }
  return answer(c, db, run)
}

// ── The server's loop ───────────────────────────────────────────────────────

function startLoop(db: Db, runRowId: string, deps: UploadReviewDeps): boolean {
  const bg = deps.background()
  if (!bg) return false
  bg(driveUploadReview(db, runRowId, deps).catch((err) => slog.error('upload review loop failed', { run: runRowId, err: errorForLog(err) })))
  return true
}

/**
 * Step after step while one more fits in the edge time limit. Each step hands
 * the check back when it ends, so a worker that is shut down between two steps
 * costs one tick; one that dies inside a step costs the lease.
 */
export async function driveUploadReview(db: Db, runRowId: string, deps: UploadReviewDeps, startedMs = Date.now()): Promise<void> {
  while (canStartStep(startedMs, Date.now())) {
    const { data, error } = await db.from('ux_runs').select(RUN_COLUMNS).eq('id', runRowId).maybeSingle()
    if (error) throw new Error(error.message)
    if (!data || !(await stepUploadReview(db, data as RunRow, deps))) return
  }
}

/**
 * The tick's part for a folder nobody started: null leaves it (it may still be
 * arriving, or it cannot be read just now), 'started' hands it to the review,
 * 'ended' closes one that never fully arrived.
 */
async function settleUpload(db: Db, run: RunRow, p: UploadReviewProgress, now: Date): Promise<'started' | 'ended' | null> {
  if (!uploadReviewOverdue(run, now)) return null
  let missing: string | null
  try {
    missing = await missingFromUpload(db, run)
  } catch (err) {
    // Not known is not "not sent": look again on the next tick, for as long as a review may take.
    slog.warn('upload not verified by the tick', { run: run.local_run_id, err: errorForLog(err) })
    if (now.getTime() - Date.parse(run.started_at) <= UPLOAD_REVIEW_MAX_MS) return null
    return (await fail(db, run, p, 'The stored pictures could not be checked for 3 hours. Upload the folder again.')) ? 'ended' : null
  }
  if (!missing) return (await claim(db, run.id, p, { ...p, phase: 'reviewing' }, null)) ? 'started' : null
  const stale = uploadReviewStaleReason(run, p, now)
  return stale && (await fail(db, run, p, stale)) ? 'ended' : null
}

/** The minute tick's part: end what is stale, start a folder that arrived in full, and drive every review nobody holds. Its own query, so neither kind of check starves the other. */
export async function tickUploadReviews(db: Db, given: Partial<UploadReviewDeps>, now: Date): Promise<{ picked: number; stopped: number }> {
  const deps: UploadReviewDeps = { ...defaultDeps, ...given }
  const { data, error } = await db.from('ux_runs').select(RUN_COLUMNS).eq('kind', 'scorecard').eq('status', 'running').eq('current_progress->>kind', UPLOAD_REVIEW_KIND).order('updated_at', { ascending: true }).limit(TICK_READ)
  if (error) throw new Error(error.message)
  let picked = 0
  let stopped = 0
  const inline: string[] = []
  for (const run of (data ?? []) as RunRow[]) {
    const p = readUploadReview(run.current_progress)
    if (!p || uploadReviewLeased(p, now)) continue
    if (p.phase === 'uploading') {
      const settled = await settleUpload(db, run, p, now)
      if (settled === 'ended') stopped += 1
      if (settled !== 'started') continue
    } else {
      const stale = uploadReviewStaleReason(run, p, now)
      if (stale) {
        if (await fail(db, run, p, stale)) stopped += 1
        continue
      }
    }
    // One started here and not driven now is picked up by the next tick.
    if (picked >= TICK_RUNS) continue
    picked += 1
    if (!startLoop(db, run.id, deps)) inline.push(run.id)
  }
  // No background runtime (a self-hosted server): the tick drives them before it answers.
  await Promise.all(inline.map((id) => driveUploadReview(db, id, deps).catch((err) => slog.error('upload review loop failed', { run: id, err: errorForLog(err) }))))
  return { picked, stopped }
}

/**
 * Take the check: only while it still carries the token that was read, and
 * still runs. The database compares, so of two drivers one gets it. `leaseMs`
 * null hands it on with nobody holding it. Null when somebody else was first.
 */
async function claim(db: Db, runRowId: string, seen: UploadReviewProgress, next: UploadReviewProgress, leaseMs: number | null = UPLOAD_REVIEW_LEASE_MS): Promise<UploadReviewProgress | null> {
  const now = new Date()
  const taken: UploadReviewProgress = { ...next, token: crypto.randomUUID(), leaseUntil: leaseMs == null ? null : new Date(now.getTime() + leaseMs).toISOString() }
  return (await write(db, runRowId, seen.token, taken)) ? taken : null
}

async function write(db: Db, runRowId: string, token: string, next: UploadReviewProgress, extra: Record<string, unknown> = {}): Promise<boolean> {
  const { data, error } = await db
    .from('ux_runs')
    .update({ current_progress: next, updated_at: new Date().toISOString(), ...extra })
    .eq('id', runRowId)
    .eq('status', 'running')
    .eq('current_progress->>token', token)
    .select('id')
  if (error) throw new Error(error.message)
  return ((data ?? []) as unknown[]).length > 0
}

/** End the check with its reason and give its budget back. False when somebody else holds or ended it. */
async function fail(db: Db, run: RunRow, held: UploadReviewProgress, why: string): Promise<boolean> {
  const at = new Date().toISOString()
  const ended = await write(db, run.id, held.token, { ...held, phase: 'ended', token: crypto.randomUUID(), leaseUntil: null }, { status: 'failed', error: why.slice(0, 1000), finished_at: at })
  if (ended) await releaseRunBudget(db, run.id)
  return ended
}

/** One step. True when the check may have another one right away. */
async function stepUploadReview(db: Db, run: RunRow, deps: UploadReviewDeps): Promise<boolean> {
  const seen = readUploadReview(run.current_progress)
  if (run.status !== 'running' || !seen || seen.phase === 'uploading' || seen.phase === 'ended' || uploadReviewLeased(seen, new Date())) return false
  const held = await claim(db, run.id, seen, seen.phase === 'closing' ? { ...seen, closeTries: seen.closeTries + 1 } : seen)
  if (!held) return false
  if (!run.created_by) {
    await fail(db, run, held, 'The person who uploaded this folder is no longer a member. Upload it again.')
    return false
  }
  const own = deps.ownAs(run.created_by)
  try {
    if (held.phase === 'closing') {
      await close(db, run, held, own)
      return false
    }
    const waiting = await waitingScreens(db, run.id, held.single ? 1 : UPLOAD_REVIEW_BATCH)
    return waiting.length ? await reviewScreens(db, run, held, own, waiting) : await summarize(db, run, held, own)
  } catch (err) {
    // The database or storage could not be read: hand the check back. The next tick tries again, until it is stale.
    slog.error('upload review step failed', { run: run.local_run_id, err: errorForLog(err) })
    await write(db, run.id, held.token, { ...held, leaseUntil: null }).catch(() => false)
    return false
  }
}

interface WaitingScreen {
  surface_key: string
  label: string
  facts: unknown
  thumbs: unknown
  note: string | null
}

/** The next screens to review: the ones never tried first, then the ones that failed once. */
async function waitingScreens(db: Db, runRowId: string, limit: number): Promise<WaitingScreen[]> {
  const { data, error } = await db
    .from('ux_surfaces')
    .select('surface_key, label, facts, thumbs, note')
    .eq('run_id', runRowId)
    .is('score', null)
    .eq('status', 'pending')
    .order('note', { ascending: true, nullsFirst: true })
    .order('surface_key', { ascending: true })
    .limit(limit)
  if (error) throw new Error(error.message)
  return (data ?? []) as WaitingScreen[]
}

async function reviewScreens(db: Db, run: RunRow, held: UploadReviewProgress, own: OwnCall, screens: readonly WaitingScreen[]): Promise<boolean> {
  const { data: names, error } = await db.from('ux_surfaces').select('label').eq('run_id', run.id).order('surface_key', { ascending: true }).limit(UX_CAPTURES_MAX_RUN_PAGES)
  if (error) throw new Error(error.message)
  const labels = ((names ?? []) as Array<{ label: string }>).map((r) => r.label)
  /** Only a screen that still waits: a score saved meanwhile stays. */
  const waits = (key: string, fields: Record<string, unknown>) => db.from('ux_surfaces').update(fields).eq('run_id', run.id).eq('surface_key', key).is('score', null).eq('status', 'pending')
  const mark = async (key: string, fields: Record<string, unknown>) => {
    const { error: mErr } = await waits(key, fields)
    if (mErr) throw new Error(mErr.message)
  }
  /** After a call: only while the screen still shows this try. A late answer to try 1 would undo "Review 2 of 2 started." and allow a third. */
  const markTry = async (key: string, attempt: number, fields: Record<string, unknown>) => {
    const { error: mErr } = await waits(key, fields).eq('note', reviewStartedNote(attempt))
    if (mErr) throw new Error(mErr.message)
  }
  const seen: { stop: string | null; budget: boolean; moved: boolean } = { stop: null, budget: false, moved: false }
  const settled = await Promise.allSettled(
    screens.map(async (s) => {
      const tried = reviewTriesUsed(s.note)
      // Both tries went to a server that died in them: no third call.
      if (tried >= UPLOAD_REVIEW_TRIES) return mark(s.surface_key, { status: 'blocked', note: notReviewedNote('the review was interrupted twice.') })
      const attempt = tried + 1
      await mark(s.surface_key, { note: reviewStartedNote(attempt) })
      const shot = shotHashOf(s.thumbs)
      const r = await own(`/v1/admin/projects/${run.project_id}/ux-scorecard/${run.local_run_id}/score`, {
        facts: s.facts,
        shots: uploadShotNames(s.thumbs),
        app: held.app,
        other_pages: labels.filter((l) => l !== s.label),
        // The score is saved only while this step still holds the check.
        review_token: held.token,
        // An unchanged picture keeps its review of the last 30 days (ADR 0072).
        ...(shot ? { shot_hash: shot } : {}),
      })
      if (r.ok) return
      const why = (r.message ?? 'the review did not answer.').slice(0, 240)
      const what = reviewFailure(r.code)
      if (what === 'moved') seen.moved = true
      else if (what === 'run') seen.stop = why
      else if (what === 'budget') {
        seen.budget = true
        await markTry(s.surface_key, attempt, { note: s.note })
      } else if (what === 'screen' || attempt >= UPLOAD_REVIEW_TRIES) await markTry(s.surface_key, attempt, { status: 'blocked', note: notReviewedNote(why) })
      else await markTry(s.surface_key, attempt, { note: reviewRetryNote(attempt, why) })
    }),
  )
  // Stopped, or another driver has it: nothing here is this step's to write any more.
  if (seen.moved) return false
  if (seen.stop) {
    await fail(db, run, held, `The review stopped: ${seen.stop}`)
    return false
  }
  // Calls in flight each hold the summary's share for a moment, so the last screens the budget covers can be
  // refused. One at a time none is: a refusal then means the budget is spent.
  if (seen.budget && held.single) {
    const { scored } = await countUploadReview(db, run.id)
    const { error: bErr } = await db.from('ux_surfaces').update({ status: 'blocked', note: budgetNotScoredNote(scored) }).eq('run_id', run.id).is('score', null).eq('status', 'pending')
    if (bErr) throw new Error(bErr.message)
  }
  const broken = settled.find((r): r is PromiseRejectedResult => r.status === 'rejected')
  if (broken) throw broken.reason
  return write(db, run.id, held.token, { ...held, single: held.single || seen.budget, leaseUntil: null })
}

/** No screen waits any more: write the summary, then close the check. */
async function summarize(db: Db, run: RunRow, held: UploadReviewProgress, own: OwnCall): Promise<boolean> {
  let p = held
  if (!p.grouped && p.groupTries < UPLOAD_GROUP_TRIES) {
    p = { ...p, groupTries: p.groupTries + 1 }
    if (!(await write(db, run.id, held.token, p))) return false
    // This call moves the run's updated_at: the token is what still says whose check it is.
    const r = await own(`/v1/admin/projects/${run.project_id}/ux-scorecard/${run.local_run_id}/group`, {})
    p = { ...p, grouped: r.ok, groupError: r.ok ? null : (r.message ?? 'failed').slice(0, 300) }
    if (!r.ok && reviewFailure(r.code) === 'run') {
      await fail(db, run, p, `The review stopped: ${p.groupError}`)
      return false
    }
    if (!r.ok && p.groupTries < UPLOAD_GROUP_TRIES) return write(db, run.id, held.token, { ...p, leaseUntil: null })
  }
  // From here a stop waits: closing overwrites the run's status. A stop that came first took the token, so this is refused.
  const closing: UploadReviewProgress = { ...p, phase: 'closing', closeAs: 'done', closeTries: 1 }
  if (!(await write(db, run.id, held.token, closing))) return false
  await close(db, run, closing, own)
  return false
}

/** Close through the scorecard's own sync, from the rows the server holds: it counts the screens and gives back the unused budget. The findings the summary saved are kept. */
async function close(db: Db, run: RunRow, held: UploadReviewProgress, own: OwnCall): Promise<void> {
  if (held.closeTries > UPLOAD_CLOSE_TRIES) {
    await fail(db, run, held, 'The reviewed screens are saved, but the check could not be closed.')
    return
  }
  const { scored } = await countUploadReview(db, run.id)
  const why = held.closeAs === 'done' && !scored ? await nothingReviewed(db, run.id) : null
  const r = await own(
    `/v1/admin/projects/${run.project_id}/ux-scorecard/${run.local_run_id}`,
    {
      status: why ? 'failed' : held.closeAs,
      viewport: held.viewport,
      scored_by: 'server',
      started_at: run.started_at,
      finished_at: new Date().toISOString(),
      error: why ?? (held.closeAs === 'done' && held.groupError ? `The summary was not written: ${held.groupError}` : null),
      pages: [],
      fromSaved: true,
    },
    'PUT',
  )
  if (!r.ok) {
    slog.warn('upload review not closed; the tick tries again', { run: run.local_run_id, err: r.message == null ? null : errorForLog(r.message) })
    await write(db, run.id, held.token, { ...held, leaseUntil: null })
    return
  }
  const { error } = await db.from('ux_runs').update({ current_progress: { ...held, phase: 'ended', leaseUntil: null } }).eq('id', run.id).eq('current_progress->>token', held.token)
  if (error) slog.warn('upload review closed, its progress not cleared', { run: run.local_run_id, err: errorForLog(error) })
}

/** Why a check with no score at all has none, or null when every screen was left out for its own picture (it did not open, it looks like the launch screen). */
async function nothingReviewed(db: Db, runRowId: string): Promise<string | null> {
  const { data, error } = await db.from('ux_surfaces').select('status, note').eq('run_id', runRowId).is('score', null).order('surface_key', { ascending: true }).limit(UX_CAPTURES_MAX_RUN_PAGES)
  if (error) throw new Error(error.message)
  const rows = (data ?? []) as Array<{ status: string; note: string | null }>
  const left = rows.find((r) => r.note?.startsWith(UPLOAD_NOT_REVIEWED_NOTE))
  if (left) return `No screen was reviewed: ${left.note!.slice(UPLOAD_NOT_REVIEWED_NOTE.length)}`
  return rows.some(isBudgetLeftSurface) ? 'No screen was reviewed: the AI budget held for this check was spent.' : null
}

async function reread(db: Db, run: RunRow): Promise<RunRow> {
  const { data, error } = await db.from('ux_runs').select(RUN_COLUMNS).eq('id', run.id).maybeSingle()
  if (error) throw new Error(error.message)
  return (data as RunRow | null) ?? run
}
