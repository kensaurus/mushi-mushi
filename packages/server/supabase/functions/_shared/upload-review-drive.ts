/**
 * FILE: packages/server/supabase/functions/_shared/upload-review-drive.ts
 * PURPOSE: The server's loop over a folder review (report 7e8b054a: the
 *          review ran in the console tab and stopped when it closed). Each
 *          step takes the job's lease (compare-and-set on updated_at) before
 *          any score call, so two drivers never score the same screen, then
 *          scores the next screens or groups the causes and closes the run.
 *
 * DEPENDENCIES: the scorecard's own routes (score, group, the PUT sync), as
 *   the member who uploaded (`OwnCall`, given by api/routes/ux-site-check.ts),
 *   so the rubric, score cache and run budget are an upload's. The rules are
 *   in upload-review.ts; the HTTP route and the tick in
 *   api/routes/ux-upload-review.ts.
 *
 * NOTES:
 * - Every stored screen is read (in pages of 500; a run holds at most 200).
 * - A screen that never gets reviewed is recorded with its reason, on the
 *   job and on its row, and the closed check names how many.
 * - Each save hands the lease back: an edge worker shut down between steps
 *   costs one minute tick, never the lease.
 * - Cancel and the closing step compete for one update from `running`.
 *   Only the winner writes the terminal progress and releases the budget.
 * - A step copies scores already stored into `done` before it decides what
 *   is left, so a restart after a saved score is not a short count.
 * - The group route writes the run and moves `updated_at`. The driver
 *   re-reads that version before it saves the close request, and only if
 *   the lease it took is still on the row.
 * - A close claim filters `updated_at` in the query. PostgREST returns
 *   `+00:00`; the driver writes `Z`. The database treats those as one instant.
 */

import type { getServiceClient } from './db.ts'
import { log } from './logger.ts'
import { releaseRunBudget } from './llm-reservations.ts'
import { budgetNotScoredNote } from './ux-captures.ts'
import { uploadShotNames } from './ux-scorecard-io.ts'
import { shotHashOf } from './missed-screen.ts'
import { canStartStep, SITE_CHECK_LEASE_MS } from './ux-site-check.ts'
import {
  nextUploadReviewStep,
  readUploadReviewProgress,
  reconcileUploadReview,
  recordScoreFailure,
  uploadReviewCloseError,
  uploadReviewCloseDelayMs,
  uploadReviewLeased,
  UPLOAD_REVIEW_CLOSE_MAX_TRIES,
  UPLOAD_REVIEW_NO_SHOT,
  type UploadReviewPage,
  type UploadReviewProgress,
} from './upload-review.ts'

const dlog = log.child('upload-review-drive')
export type Db = ReturnType<typeof getServiceClient>

/** One call to a scorecard route as the member who uploaded. */
export type OwnCall = (path: string, body: unknown, method?: 'POST' | 'PUT') => Promise<{ ok: boolean; data?: unknown; message?: string; code?: string }>

export interface UploadReviewDeps {
  ownAs: (actorUserId: string) => OwnCall
  background: () => ((p: Promise<unknown>) => void) | null
  /** The hash of a page's stored picture (the score cache key), or null. */
  shotHash: (db: Db, projectId: string, runRowId: string, shots: readonly string[]) => Promise<string | null>
}

export const UPLOAD_REVIEW_RUN_COLUMNS = 'id, project_id, local_run_id, status, start_url, started_at, updated_at, created_by, current_progress, detail'
const PAGE_READ = 500

export interface RunRow {
  id: string
  project_id: string
  local_run_id: string
  status: string
  start_url: string | null
  started_at: string
  updated_at: string
  created_by: string | null
  current_progress: unknown
  detail: string | null
}

type StoredPage = UploadReviewPage & { hash: string | null }

/** A lease held from the close checkpoint through the terminal PUT, so the tick never sends a second one. */
function closeLease(): string {
  return new Date(Date.now() + SITE_CHECK_LEASE_MS).toISOString()
}

/** A compare-and-set version that always moves even when two writes share one millisecond. */
function versionAfter(previous: string): string {
  return new Date(Math.max(Date.now(), Date.parse(previous) + 1)).toISOString()
}

/** True when two timestamps name the same instant. `Z` and `+00:00` are the same claim. */
export function sameRunVersion(left: string | null | undefined, right: string | null | undefined): boolean {
  if (left == null || right == null) return left === right
  if (left === right) return true
  const a = Date.parse(left)
  const b = Date.parse(right)
  return Number.isFinite(a) && a === b
}

/** The server's own loop: step after step while one more fits in the edge time limit; out of time, the tick goes on. */
export async function driveUploadReview(db: Db, runRowId: string, deps: UploadReviewDeps, startedMs = Date.now()): Promise<void> {
  let owned: string | null = null
  while (canStartStep(startedMs, Date.now())) {
    const { data } = await db.from('ux_runs').select(UPLOAD_REVIEW_RUN_COLUMNS).eq('id', runRowId).maybeSingle()
    const run = data as RunRow | null
    if (!run || run.status !== 'running') return
    const r = await stepUploadReview(db, run, deps, owned)
    if (r.outcome !== 'stepped' || r.status !== 'running' || !r.updatedAt) return
    owned = r.updatedAt
  }
}

export type StepResult = { outcome: 'stepped' | 'held' | 'idle'; status: string; progress: UploadReviewProgress; updatedAt: string | null }

/** One step: take the lease, then score the next screens, or group and close. Each save hands the lease back. */
export async function stepUploadReview(db: Db, run: RunRow, deps: UploadReviewDeps, ownedUpdatedAt: string | null = null): Promise<StepResult> {
  const progress = readUploadReviewProgress(run.current_progress)!
  const now = new Date()
  if (run.status !== 'running') return { outcome: 'idle', status: run.status, progress, updatedAt: null }
  if (!run.created_by) {
    await failRun(db, run, progress, 'The person who uploaded these screens is no longer a member. Upload them again.')
    return { outcome: 'idle', status: 'failed', progress, updatedAt: null }
  }
  if (uploadReviewLeased(progress, now) && !sameRunVersion(run.updated_at, ownedUpdatedAt)) return { outcome: 'held', status: 'running', progress, updatedAt: null }
  const claimAt = versionAfter(run.updated_at)
  const leaseUntil = new Date(now.getTime() + SITE_CHECK_LEASE_MS).toISOString()
  const { data: took, error: leaseErr } = await db.from('ux_runs').update({ current_progress: { ...progress, leaseUntil }, updated_at: claimAt }).eq('id', run.id).eq('updated_at', run.updated_at).eq('status', 'running').select('id')
  if (leaseErr) throw new Error(leaseErr.message)
  if (!took || !(took as unknown[]).length) return { outcome: 'held', status: 'running', progress, updatedAt: null }

  const own = deps.ownAs(run.created_by)
  const next: UploadReviewProgress = { ...progress, done: [...progress.done], failed: [...progress.failed], tries: { ...progress.tries }, leaseUntil: null }
  let claimVersion = claimAt
  const save = async (extra: Record<string, unknown> = {}): Promise<string | null> => {
    const at = versionAfter(claimVersion)
    const { data } = await db.from('ux_runs').update({ current_progress: next, updated_at: at, ...extra }).eq('id', run.id).eq('updated_at', claimVersion).eq('status', 'running').select('id')
    if (data && (data as unknown[]).length) {
      claimVersion = at
      return at
    }
    return null
  }
  try {
    if (next.finalizing) {
      return await finishUploadReviewFinalization(db, run, own, next, claimAt)
    }
    const pages = await readPages(db, run.id)
    reconcileUploadReview(next, pages)
    const step = nextUploadReviewStep(next, pages)
    if (step.step === 'score') {
      await scoreScreens(db, run, own, deps, next, step.pages, pages)
      const at = await save()
      return { outcome: at ? 'stepped' : 'held', status: 'running', progress: next, updatedAt: at }
    }
    if (step.step === 'group') {
      const grouped = await own(`/v1/admin/projects/${run.project_id}/ux-scorecard/${run.local_run_id}/group`, {})
      // The group route writes findings and moves updated_at. Keep this claim only while
      // the lease taken above is still on the row and nobody has saved a close request.
      const adopted = await adoptClaimAfterGroup(db, run.id, leaseUntil)
      if (!adopted) {
        const { data: now } = await db.from('ux_runs').select('status, current_progress').eq('id', run.id).maybeSingle()
        const latest = readUploadReviewProgress((now as { current_progress?: unknown } | null)?.current_progress) ?? progress
        return { outcome: 'held', status: (now as { status?: string } | null)?.status ?? 'stopped', progress: latest, updatedAt: null }
      }
      claimVersion = adopted
      const causes = grouped.ok ? (((grouped.data as { causes?: unknown[] } | null)?.causes ?? []) as unknown[]) : []
      next.grouped = true
      const error = uploadReviewCloseError(next, grouped.ok ? null : (grouped.message ?? 'failed'))
      next.finalizing = { status: 'done', causes, error }
      // Persist the close request before making it, under a lease that lasts through the PUT.
      // A tick retries it after the lease if this worker exits before the result and the
      // budget release are both confirmed.
      next.leaseUntil = closeLease()
      const checkpointAt = await save()
      if (!checkpointAt) {
        const { data: now } = await db.from('ux_runs').select('status').eq('id', run.id).maybeSingle()
        return { outcome: 'held', status: (now as { status?: string } | null)?.status ?? 'stopped', progress, updatedAt: null }
      }
      return await finishUploadReviewFinalization(db, run, own, next, checkpointAt)
    }
    const at = await save()
    return { outcome: 'idle', status: 'running', progress: next, updatedAt: at }
  } catch (err) {
    const msg = `The review stopped: ${String(err instanceof Error ? err.message : err).slice(0, 300)}`
    dlog.error('upload review step failed', { projectId: run.project_id, run: run.local_run_id, err: msg })
    if (next.finalizing) {
      const at = versionAfter(claimVersion)
      const { data } = await db.from('ux_runs').update({ current_progress: { ...next, leaseUntil: null }, updated_at: at }).eq('id', run.id).eq('updated_at', claimVersion).eq('status', 'running').select('id')
      return { outcome: data && (data as unknown[]).length ? 'idle' : 'held', status: 'running', progress: next, updatedAt: null }
    }
    const at = await save({ status: 'failed', error: msg, finished_at: new Date().toISOString() })
    if (at) await releaseRunBudget(db, run.id)
    return { outcome: 'idle', status: 'failed', progress: next, updatedAt: null }
  }
}

/**
 * Persist a close request against the exact checkpoint the caller read.
 * A changed checkpoint loses the comparison and must be reread before retry.
 */
export async function checkpointUploadReviewFinalization(
  db: Db,
  runId: string,
  expectedUpdatedAt: string,
  progress: UploadReviewProgress,
  finalizing: NonNullable<UploadReviewProgress['finalizing']>,
): Promise<{ updatedAt: string; progress: UploadReviewProgress } | null> {
  const at = versionAfter(expectedUpdatedAt)
  const next: UploadReviewProgress = {
    ...progress,
    done: [...progress.done],
    failed: [...progress.failed],
    tries: { ...progress.tries },
    finalizing,
    leaseUntil: closeLease(),
  }
  const { data, error: err } = await db
    .from('ux_runs')
    .update({ current_progress: next, updated_at: at })
    .eq('id', runId)
    .eq('updated_at', expectedUpdatedAt)
    .eq('status', 'running')
    .select('id')
  if (err) throw new Error(err.message)
  return data && (data as unknown[]).length ? { updatedAt: at, progress: next } : null
}

/**
 * After the group route moves `updated_at`, take that version as the claim
 * only while this step's lease is still on the row and no close request is saved.
 */
async function adoptClaimAfterGroup(db: Db, runId: string, leaseUntil: string): Promise<string | null> {
  const { data, error } = await db.from('ux_runs').select('status, updated_at, current_progress').eq('id', runId).maybeSingle()
  if (error) throw new Error(error.message)
  const row = data as { status?: string; updated_at?: string; current_progress?: unknown } | null
  if (!row || row.status !== 'running' || !row.updated_at) return null
  const progress = readUploadReviewProgress(row.current_progress)
  if (!progress || progress.finalizing || !sameRunVersion(progress.leaseUntil, leaseUntil)) return null
  return row.updated_at
}

/** True when this caller still holds the close claim: same version, still running, close request still saved. */
export async function holdsUploadReviewCloseClaim(db: Db, runId: string, expectedUpdatedAt: string): Promise<boolean> {
  // Filter updated_at in the query. PostgREST returns timestamptz as +00:00; the claim was written as Z.
  const { data, error } = await db.from('ux_runs').select('status, current_progress').eq('id', runId).eq('updated_at', expectedUpdatedAt).eq('status', 'running').maybeSingle()
  if (error) throw new Error(error.message)
  const row = data as { status?: string; current_progress?: unknown } | null
  if (!row) return false
  return !!readUploadReviewProgress(row.current_progress)?.finalizing
}

/** Close a durable finalization request, then release its budget and clear the marker. */
export async function finishUploadReviewFinalization(
  db: Db,
  run: RunRow,
  own: OwnCall,
  progress: UploadReviewProgress,
  expectedUpdatedAt: string,
): Promise<StepResult> {
  const finalizing = progress.finalizing!
  if (!(await holdsUploadReviewCloseClaim(db, run.id, expectedUpdatedAt))) {
    const { data: now } = await db.from('ux_runs').select('status, current_progress').eq('id', run.id).maybeSingle()
    const latest = readUploadReviewProgress((now as { current_progress?: unknown } | null)?.current_progress) ?? progress
    return { outcome: 'held', status: (now as { status?: string } | null)?.status ?? run.status, progress: latest, updatedAt: null }
  }
  const closed = await closeRun(run, own, finalizing.status, finalizing.causes, finalizing.error).catch((err: unknown) => ({ ok: false, data: undefined, message: String(err instanceof Error ? err.message : err) }))
  if (!closed.ok) {
    const refused = await recordCloseRefusal(db, run.id, expectedUpdatedAt, progress, closed.message ?? 'failed')
    return { outcome: 'idle', status: refused.status, progress: refused.progress, updatedAt: null }
  }
  const budgetReleased =
    !!closed.data &&
    typeof closed.data === 'object' &&
    (closed.data as { budgetReleased?: unknown }).budgetReleased === true
  await completeUploadReviewFinalization(db, run.id, finalizing.status, progress, budgetReleased)
  return {
    outcome: 'stepped',
    status: finalizing.status,
    progress,
    updatedAt: new Date().toISOString(),
  }
}

/**
 * The sync refused the close: record why and wait before the next try (the
 * lease is the delay). After UPLOAD_REVIEW_CLOSE_MAX_TRIES the check fails with
 * the reason and gives its budget back, so it never reads as still running.
 */
export async function recordCloseRefusal(db: Db, runId: string, expectedUpdatedAt: string, progress: UploadReviewProgress, message: string): Promise<{ status: string; progress: UploadReviewProgress }> {
  const finalizing = progress.finalizing!
  const attempts = (finalizing.attempts ?? 0) + 1
  const closeError = message.slice(0, 300)
  const at = versionAfter(expectedUpdatedAt)
  if (attempts >= UPLOAD_REVIEW_CLOSE_MAX_TRIES) {
    // Keep the close request until the budget is released, so a later tick can still give it back.
    const failed = { ...progress, leaseUntil: null, finalizing: { ...finalizing, attempts, closeError } }
    const { data } = await db
      .from('ux_runs')
      .update({ status: 'failed', error: `The check could not be closed: ${closeError}`.slice(0, 1000), finished_at: at, updated_at: at, current_progress: failed })
      .eq('id', runId)
      .eq('updated_at', expectedUpdatedAt)
      .eq('status', 'running')
      .select('id')
    if (!data || !(data as unknown[]).length) return { status: 'running', progress }
    await completeUploadReviewFinalization(db, runId, 'failed', failed)
    return { status: 'failed', progress: failed }
  }
  const waiting = { ...progress, finalizing: { ...finalizing, attempts, closeError }, leaseUntil: new Date(Date.now() + uploadReviewCloseDelayMs(attempts)).toISOString() }
  await db.from('ux_runs').update({ current_progress: waiting, updated_at: at }).eq('id', runId).eq('updated_at', expectedUpdatedAt).eq('status', 'running')
  dlog.warn('upload review close refused; trying again later', { run: runId, attempts, err: closeError })
  return { status: 'running', progress: waiting }
}

/** Idempotent cleanup for a run whose result was saved before its worker exited. */
export async function completeUploadReviewFinalization(
  db: Db,
  runId: string,
  status: string,
  progress: UploadReviewProgress,
  budgetAlreadyReleased = false,
): Promise<boolean> {
  if (!budgetAlreadyReleased && (await releaseRunBudget(db, runId)) === null) return false
  const clean = { ...progress, leaseUntil: null } as UploadReviewProgress
  delete clean.finalizing
  const { data, error } = await db
    .from('ux_runs')
    .update({ current_progress: clean })
    .eq('id', runId)
    .eq('status', status)
    .select('id')
  if (error) throw new Error(error.message)
  return !!(data && (data as unknown[]).length)
}

/** Score one batch through the scorecard's own route. A spent budget sets every waiting screen aside for "Score the rest". */
async function scoreScreens(db: Db, run: RunRow, own: OwnCall, deps: UploadReviewDeps, next: UploadReviewProgress, batch: StoredPage[], all: StoredPage[]): Promise<void> {
  const { data, error } = await db.from('ux_surfaces').select('path, facts').eq('run_id', run.id).in('path', batch.map((p) => p.key))
  if (error) throw new Error(error.message)
  const facts = new Map(((data ?? []) as Array<{ path: string; facts: unknown }>).map((r) => [r.path, r.facts]))
  const labels = all.map((p) => p.label)
  let spent: string | null = null
  const setAside = async (key: string, why: string, note: string) => {
    next.failed.push({ key, why: why.slice(0, 300) })
    await db.from('ux_surfaces').update({ status: 'blocked', note }).eq('run_id', run.id).eq('path', key).is('score', null)
  }
  await Promise.all(
    batch.map(async (p) => {
      const f = facts.get(p.key)
      if (!f || !p.shots.length) return setAside(p.key, UPLOAD_REVIEW_NO_SHOT, `Not reviewed: ${UPLOAD_REVIEW_NO_SHOT}`)
      const hash = p.hash ?? (await deps.shotHash(db, run.project_id, run.id, p.shots))
      const r = await own(`/v1/admin/projects/${run.project_id}/ux-scorecard/${run.local_run_id}/score`, { facts: f, shots: p.shots, app: next.app, other_pages: labels.filter((l) => l !== p.label), ...(hash ? { shot_hash: hash } : {}) })
      if (r.ok) next.done.push(p.key)
      else if (r.code === 'RUN_BUDGET_SPENT') spent = r.message ?? 'The AI budget held for this check ran out.'
      else {
        recordScoreFailure(next, p.key, r.message ?? 'Not reviewed.')
        if (next.failed.some((x) => x.key === p.key)) await db.from('ux_surfaces').update({ status: 'blocked', note: `Not reviewed: ${(r.message ?? 'the review did not answer').slice(0, 300)}` }).eq('run_id', run.id).eq('path', p.key).is('score', null)
      }
    }),
  )
  if (!spent) return
  const handled = new Set([...next.done, ...next.failed.map((x) => x.key)])
  const note = budgetNotScoredNote(next.done.length)
  for (const p of all) if (p.status === 'pending' && p.score == null && !handled.has(p.key)) await setAside(p.key, spent, note)
}

/** Close through the scorecard's own sync, from the pages the server holds: it counts the run and gives back the unused budget. */
export async function closeRun(run: RunRow, own: OwnCall, status: 'done' | 'stopped', causes: unknown[], error: string | null) {
  const viewport = /viewport (\d+x\d+)/.exec(run.detail ?? '')?.[1] ?? '1440x900'
  return own(`/v1/admin/projects/${run.project_id}/ux-scorecard/${run.local_run_id}`, { status, viewport, scored_by: 'server', started_at: run.started_at, finished_at: new Date().toISOString(), error, pages: [], fromSaved: true, causes }, 'PUT')
}

export async function failRun(db: Db, run: RunRow, p: UploadReviewProgress, why: string): Promise<void> {
  const at = new Date().toISOString()
  // A close request saved after this read owns the result: do not overwrite it with a timeout.
  let q = db.from('ux_runs').update({ status: 'failed', error: why, finished_at: at, updated_at: at, current_progress: { ...p, leaseUntil: null } }).eq('id', run.id).eq('status', 'running')
  if (!p.finalizing) q = q.is('current_progress->finalizing', null)
  const { data } = await q.select('id')
  if (!data || !(data as unknown[]).length) return
  await releaseRunBudget(db, run.id)
}

/** Every stored screen of the run, in a stable order (a run holds at most 200; read in pages all the same). */
export async function readPages(db: Db, runRowId: string): Promise<StoredPage[]> {
  const out: StoredPage[] = []
  for (let from = 0; ; from += PAGE_READ) {
    const { data, error } = await db.from('ux_surfaces').select('path, label, status, score, thumbs').eq('run_id', runRowId).order('path', { ascending: true }).range(from, from + PAGE_READ - 1)
    if (error) throw new Error(error.message)
    const rows = (data ?? []) as Array<{ path: string; label: string | null; status: string; score: number | null; thumbs: unknown }>
    for (const r of rows) out.push({ key: r.path, label: r.label ?? r.path, status: r.status, score: r.score, shots: uploadShotNames(r.thumbs), hash: shotHashOf(r.thumbs) })
    if (rows.length < PAGE_READ) return out
  }
}
