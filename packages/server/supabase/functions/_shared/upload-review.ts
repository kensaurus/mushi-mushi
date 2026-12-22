/**
 * FILE: packages/server/supabase/functions/_shared/upload-review.ts
 * PURPOSE: The review of a dropped folder of screenshots, run by the server
 *          (report 7e8b054a). It used to run in the console page that
 *          uploaded the folder, and stopped when that page closed.
 *
 *          What is kept, and where:
 *            - ux_runs.current_progress { kind: 'upload_review' }: written when
 *              the console opens the upload, so a terminal's own run or a
 *              website check is never taken for one. It is capped at 16 KB, so
 *              it holds the phase and the lease, never a line per screen.
 *            - ux_surfaces: the scores, and for a screen that failed its tries
 *              and its reason (`note`). Progress is counted from these rows.
 *
 *          Who may write: `token`. Every claim changes it, compared in the
 *          database, so two drivers never take the same step. `updated_at` is
 *          not used for this: the grouping moves it in the middle of a step.
 */

/** ux_runs.current_progress.kind of a folder the server reviews. */
export const UPLOAD_REVIEW_KIND = 'upload_review'
/** Screens one step reviews at the same time (one model call each). */
export const UPLOAD_REVIEW_BATCH = 3
/** Reviews one screen gets before it is left out with its reason. */
export const UPLOAD_REVIEW_TRIES = 2
/** Tries of the summary, and of closing the check. */
export const UPLOAD_GROUP_TRIES = 2
export const UPLOAD_CLOSE_TRIES = 3
/**
 * How long one step holds the check. One key can take 3 calls of 120 s and
 * the pauses between them, and the edge ends a worker after 400 s: a lease
 * that ran out there means a dead worker. A second key or provider, or a
 * server with no such limit, can take longer. Then the check may be taken
 * over, and the late score is refused by its token (REVIEW_MOVED).
 */
export const UPLOAD_REVIEW_LEASE_MS = 7 * 60_000
/**
 * A folder still being sent after this long has lost its page. The tick then
 * looks whether every picture arrived (a start that failed, a page closed
 * right after the last one): if so it starts the review.
 */
export const UPLOAD_SEND_STALL_MS = 15 * 60_000
/** The tick ends an upload that still lacks screens or pictures after this long, and gives its budget back. */
export const UPLOAD_SEND_MAX_MS = 60 * 60_000
/** The tick ends a review still running after this long, with its reason. */
export const UPLOAD_REVIEW_MAX_MS = 3 * 60 * 60_000

/** What a screen left out by the review says (ux_surfaces.note), before its reason. */
export const UPLOAD_NOT_REVIEWED_NOTE = 'Not reviewed: '

export type UploadReviewPhase = 'uploading' | 'reviewing' | 'closing' | 'ended'

export interface UploadReviewProgress {
  kind: typeof UPLOAD_REVIEW_KIND
  phase: UploadReviewPhase
  /** Who holds the check: a new one at every claim. */
  token: string
  /** ISO; null when nobody holds it. */
  leaseUntil: string | null
  /** The app's name, for the review's prompt. */
  app: string
  /** WIDTHxHEIGHT of the screens, kept for the close. */
  viewport: string
  /** The budget refused a screen while others were in flight: the next ones go one at a time. */
  single: boolean
  groupTries: number
  grouped: boolean
  groupError: string | null
  closeAs: 'done' | 'stopped'
  closeTries: number
}

const PHASES: ReadonlySet<string> = new Set(['uploading', 'reviewing', 'closing', 'ended'])

/** Pure: the progress a console upload opens with. */
export function newUploadReview(input: { app: string; viewport: string; token: string }): UploadReviewProgress {
  return { kind: UPLOAD_REVIEW_KIND, phase: 'uploading', token: input.token, leaseUntil: null, app: input.app.slice(0, 120), viewport: input.viewport, single: false, groupTries: 0, grouped: false, groupError: null, closeAs: 'done', closeTries: 0 }
}

/** Pure: current_progress read back as a folder review, or null when it is anything else. */
export function readUploadReview(raw: unknown): UploadReviewProgress | null {
  const p = (raw ?? null) as Partial<Record<keyof UploadReviewProgress, unknown>> | null
  if (!p || p.kind !== UPLOAD_REVIEW_KIND || typeof p.token !== 'string' || !p.token || !PHASES.has(String(p.phase))) return null
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0)
  return {
    kind: UPLOAD_REVIEW_KIND,
    phase: p.phase as UploadReviewPhase,
    token: p.token,
    leaseUntil: typeof p.leaseUntil === 'string' ? p.leaseUntil : null,
    app: typeof p.app === 'string' && p.app ? p.app : 'this app',
    viewport: typeof p.viewport === 'string' && /^\d{3,4}x\d{3,4}$/.test(p.viewport) ? p.viewport : '1440x900',
    single: p.single === true,
    groupTries: n(p.groupTries),
    grouped: p.grouped === true,
    groupError: typeof p.groupError === 'string' ? p.groupError : null,
    closeAs: p.closeAs === 'stopped' ? 'stopped' : 'done',
    closeTries: n(p.closeTries),
  }
}

/** Pure: somebody holds the check right now. The times are compared as times: Postgres writes +00:00, JavaScript Z. */
export function uploadReviewLeased(p: Pick<UploadReviewProgress, 'leaseUntil'>, now: Date): boolean {
  const until = p.leaseUntil ? Date.parse(p.leaseUntil) : NaN
  return Number.isFinite(until) && until > now.getTime()
}

/** Pure: a folder sent long enough ago that the tick looks whether all of it arrived. */
export function uploadReviewOverdue(run: { started_at: string }, now: Date): boolean {
  const started = Date.parse(run.started_at)
  return Number.isFinite(started) && now.getTime() - started > UPLOAD_SEND_STALL_MS
}

/** Pure: why the tick ends this check, or null while it may go on. For an upload: once the tick saw that it is not complete. */
export function uploadReviewStaleReason(run: { started_at: string }, p: Pick<UploadReviewProgress, 'phase'>, now: Date): string | null {
  const started = Date.parse(run.started_at)
  if (!Number.isFinite(started)) return null
  const age = now.getTime() - started
  if (p.phase === 'uploading') return age > UPLOAD_SEND_MAX_MS ? 'The folder was not fully sent: its page was closed. Upload the folder again.' : null
  return age > UPLOAD_REVIEW_MAX_MS ? 'The review ran for more than 3 hours and was stopped. Upload the folder again.' : null
}

const TRY_NOTE = /^Review (\d+) of \d+ /

/** Pure: the note of a screen whose review starts. Written before the call, so a server that dies in it still used the try. */
export function reviewStartedNote(attempt: number): string {
  return `Review ${attempt} of ${UPLOAD_REVIEW_TRIES} started.`
}

/** Pure: the note of a screen that waits for its next try, with why the last one failed. */
export function reviewRetryNote(attempt: number, why: string): string {
  return `Review ${attempt} of ${UPLOAD_REVIEW_TRIES} did not finish: ${why}`.slice(0, 300)
}

/** Pure: how many tries a waiting screen has used. */
export function reviewTriesUsed(note: string | null | undefined): number {
  const m = TRY_NOTE.exec(note ?? '')
  return m ? Number(m[1]) : 0
}

/** Pure: a screen the review left out, with its reason. */
export function notReviewedNote(why: string): string {
  return `${UPLOAD_NOT_REVIEWED_NOTE}${why}`.slice(0, 300)
}

/** What a failed call to the scorecard's routes means for the check. */
export type ReviewFailure = 'budget' | 'run' | 'screen' | 'moved' | 'retry'

/** Pure: the run's budget is spent, the person may no longer review, this screen cannot be read, the check was stopped or taken over, or try again later. */
export function reviewFailure(code: string | null | undefined): ReviewFailure {
  if (code === 'RUN_BUDGET_SPENT') return 'budget'
  if (code === 'FORBIDDEN' || code === 'UNAUTHORIZED' || code === 'NOT_FOUND') return 'run'
  if (code === 'VALIDATION_ERROR') return 'screen'
  if (code === 'REVIEW_MOVED') return 'moved'
  return 'retry'
}

/** How far a folder's review got, counted from its saved rows. */
export interface UploadReviewCounts {
  total: number
  /** Screens with a saved score. */
  scored: number
  /** Screens still waiting for a review. */
  waiting: number
}

type CountQuery = PromiseLike<{ count?: number | null; error: { message: string } | null }>
type CountTable = { eq: (k: string, v: unknown) => CountTable; is: (k: string, v: null) => CountTable; not: (k: string, op: string, v: null) => CountTable } & CountQuery

/** Count a folder's screens in the database. Throws when it cannot be read: a guess would close the check early. */
export async function countUploadReview(db: { from: (table: string) => unknown }, runRowId: string): Promise<UploadReviewCounts> {
  const rows = () => (db.from('ux_surfaces') as { select: (cols: string, opts: { count: 'exact'; head: true }) => CountTable }).select('id', { count: 'exact', head: true }).eq('run_id', runRowId)
  const [all, scored, waiting] = await Promise.all([rows(), rows().not('score', 'is', null), rows().is('score', null).eq('status', 'pending')])
  const bad = all.error ?? scored.error ?? waiting.error
  if (bad) throw new Error(`The screens could not be counted: ${bad.message}`)
  return { total: all.count ?? 0, scored: scored.count ?? 0, waiting: waiting.count ?? 0 }
}

/** Pure: the running line of a folder's review ("Checking now: 6 of 25"), as a website check's. `scored` counts screens the review is done with. */
export function uploadReviewLine(run: { local_run_id: string; status: string; started_at: string }, n: UploadReviewCounts): Record<string, unknown> {
  return { kind: 'upload', runId: run.local_run_id, status: run.status, startedAt: run.started_at, total: n.total, captured: n.total, scored: n.total - n.waiting, step: n.waiting ? 'score' : 'group' }
}
