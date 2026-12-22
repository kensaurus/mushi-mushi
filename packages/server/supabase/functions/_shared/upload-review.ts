/**
 * FILE: packages/server/supabase/functions/_shared/upload-review.ts
 * PURPOSE: Pure rules of the server's review of a folder of screenshots
 *          (report 7e8b054a: the review ran in the console tab, 2 of 70
 *          after 3 minutes, and stopped when the tab closed or reloaded).
 *
 * The job lives in ux_runs.current_progress (`kind: 'upload_review'`), beside
 * the website check's (`site_check`) and a phone capture's
 * (`worker_capture`). api/routes/ux-upload-review.ts drives it: score the
 * waiting screens a few at a time, then group the causes and close the run.
 * A lease (compare-and-set on updated_at) keeps two drivers (the server's
 * loop, the minute tick, the console's progress call) off the same step.
 *
 * NOTES:
 * - `done` holds every screen the score route answered for (scored, or set
 *   aside as a picture of another screen). `failed` holds the screens that
 *   were never reviewed, with the reason, so the closed check says so.
 * - A failed score call is tried again on a later step, at most
 *   UPLOAD_REVIEW_MAX_TRIES times in all; a spent budget is never retried.
 * - `scored` is screens with a score. `handled` is those plus the ones
 *   recorded as not reviewed. The running line uses `handled` and says so
 *   when the two differ.
 */

/** Screens scored together in one step: each is one model call (≤120 s), so a step stays inside the lease. */
export const UPLOAD_REVIEW_BATCH = 4
/** Score calls one screen gets before it is recorded as not reviewed. */
export const UPLOAD_REVIEW_MAX_TRIES = 3
/** Why a screen with no stored picture is not reviewed. */
export const UPLOAD_REVIEW_NO_SHOT = 'No screenshot was stored for this screen.'

export interface UploadReviewProgress {
  kind: 'upload_review'
  /** The app's name as the upload gave it, for the review prompt. */
  app: string
  /** Screens the check held when its review started. */
  total: number
  done: string[]
  failed: Array<{ key: string; why: string }>
  /** Score calls each screen has had that did not answer. */
  tries: Record<string, number>
  grouped: boolean
  /**
   * A durable close request. It stays until the run result and budget release
   * are both confirmed, so a later tick can finish an interrupted close.
   */
  finalizing?: {
    status: 'done' | 'stopped'
    causes: unknown[]
    error: string | null
    /** Close requests the scorecard sync refused so far, and the last refusal. */
    attempts?: number
    closeError?: string | null
  }
  leaseUntil: string | null
}

/** One stored screen of the check, as the step reads it (without its facts). */
export interface UploadReviewPage {
  key: string
  label: string
  status: string
  score: number | null
  shots: string[]
}

/** Pure: a new job for a check whose screens are stored. Screens already reviewed count as done. */
export function newUploadReviewProgress(app: string, pages: readonly UploadReviewPage[]): UploadReviewProgress {
  return {
    kind: 'upload_review',
    app: app.trim().slice(0, 120) || 'this app',
    total: pages.length,
    done: pages.filter((p) => !isWaiting(p)).map((p) => p.key),
    failed: [],
    tries: {},
    grouped: false,
    leaseUntil: null,
  }
}

/** Pure: the job, or null when the progress is not an upload review. */
export function readUploadReviewProgress(raw: unknown): UploadReviewProgress | null {
  if (!raw || typeof raw !== 'object') return null
  const p = raw as Partial<UploadReviewProgress>
  if (p.kind !== 'upload_review' || !Array.isArray(p.done) || !Array.isArray(p.failed) || typeof p.total !== 'number') return null
  return {
    kind: 'upload_review',
    app: typeof p.app === 'string' && p.app ? p.app : 'this app',
    total: p.total,
    done: p.done.filter((k): k is string => typeof k === 'string'),
    failed: p.failed.filter((f): f is { key: string; why: string } => !!f && typeof f.key === 'string' && typeof f.why === 'string'),
    tries: p.tries && typeof p.tries === 'object' ? { ...p.tries } : {},
    grouped: p.grouped === true,
    ...(p.finalizing &&
    typeof p.finalizing === 'object' &&
    (p.finalizing.status === 'done' || p.finalizing.status === 'stopped') &&
    Array.isArray(p.finalizing.causes)
      ? {
          finalizing: {
            status: p.finalizing.status,
            causes: p.finalizing.causes,
            error: typeof p.finalizing.error === 'string' ? p.finalizing.error : null,
            attempts: typeof p.finalizing.attempts === 'number' ? p.finalizing.attempts : 0,
            closeError: typeof p.finalizing.closeError === 'string' ? p.finalizing.closeError : null,
          },
        }
      : {}),
    leaseUntil: typeof p.leaseUntil === 'string' ? p.leaseUntil : null,
  }
}

/** Close requests the sync may refuse before the check fails with the reason. */
export const UPLOAD_REVIEW_CLOSE_MAX_TRIES = 5

/** Pure: how long a refused close waits before the next try: 1, 2, 4, 8 minutes. */
export function uploadReviewCloseDelayMs(attempts: number): number {
  return 60_000 * 2 ** Math.max(0, Math.min(attempts - 1, 3))
}

/** Pure: a screen the upload stored and nobody has reviewed. */
function isWaiting(p: UploadReviewPage): boolean {
  return p.status === 'pending' && p.score == null
}

/** Pure: another driver holds the job. */
export function uploadReviewLeased(p: UploadReviewProgress, now: Date): boolean {
  return !!p.leaseUntil && Date.parse(p.leaseUntil) > now.getTime()
}

export type UploadReviewStep<T extends UploadReviewPage = UploadReviewPage> = { step: 'score'; pages: T[] } | { step: 'group' } | { step: 'done' }

/**
 * Pure: a screen whose score was saved after the last checkpoint is still a
 * result. A restarted step would otherwise skip it (it is no longer pending)
 * and leave it out of `done`, so the closed check's count is short of the rows.
 */
export function reconcileUploadReview(p: UploadReviewProgress, pages: readonly UploadReviewPage[]): void {
  const handled = new Set([...p.done, ...p.failed.map((f) => f.key)])
  for (const page of pages) {
    if (page.score != null && !handled.has(page.key)) {
      p.done.push(page.key)
      handled.add(page.key)
    }
  }
}

/** Pure: the next step: the next waiting screens, in the order stored, else the grouping, else nothing. */
export function nextUploadReviewStep<T extends UploadReviewPage>(p: UploadReviewProgress, pages: readonly T[]): UploadReviewStep<T> {
  if (p.grouped) return { step: 'done' }
  const handled = new Set([...p.done, ...p.failed.map((f) => f.key)])
  const waiting = pages.filter((x) => isWaiting(x) && !handled.has(x.key))
  return waiting.length ? { step: 'score', pages: waiting.slice(0, UPLOAD_REVIEW_BATCH) } : { step: 'group' }
}

/** Pure: a score call that did not answer: tried again later, or recorded as not reviewed after the last try. */
export function recordScoreFailure(p: UploadReviewProgress, key: string, why: string, final = false): void {
  const tries = (p.tries[key] ?? 0) + 1
  p.tries[key] = tries
  if (final || tries >= UPLOAD_REVIEW_MAX_TRIES) p.failed.push({ key, why: why.slice(0, 300) })
}

/** What Screens' "Checking now: N of M" line reads (the website check's shape, ux-site-check.ts siteCheckStatus). */
export interface UploadReviewStatus {
  total: number
  captured: number
  /** Screens with a score. */
  scored: number
  /** Screens finished: a score, or recorded as not reviewed. The running line counts these. */
  handled: number
  failed: Array<{ page: string; why: string }>
  notLoaded: number
  step: 'score' | 'group' | 'done'
  address: null
  known: number
  version: null
  /** Why the last close request was refused, while the check is still retrying. */
  closeError: string | null
}

/** Pure: how far the review got. `scored` is screens with a score. `handled` also counts the ones recorded as not reviewed. */
export function uploadReviewStatus(p: UploadReviewProgress): UploadReviewStatus {
  const handled = Math.min(p.total, p.done.length + p.failed.length)
  const scored = Math.min(p.total, p.done.length)
  return {
    total: p.total,
    captured: p.total,
    scored,
    handled,
    failed: p.failed.map((f) => ({ page: f.key, why: f.why })),
    notLoaded: 0,
    step: p.grouped ? 'done' : handled >= p.total ? 'group' : 'score',
    address: null,
    known: p.total,
    version: null,
    closeError: p.finalizing?.closeError ?? null,
  }
}

/** Pure: the closed check's error: the grouping that did not finish, and the screens never reviewed. */
export function uploadReviewCloseError(p: UploadReviewProgress, groupError: string | null): string | null {
  const parts: string[] = []
  if (groupError) parts.push(`Grouping did not finish: ${groupError}`)
  if (p.failed.length) {
    const n = p.failed.length
    parts.push(`${n} of ${p.total} ${p.total === 1 ? 'screen was' : 'screens were'} not reviewed: ${p.failed[0]!.why}`)
  }
  return parts.length ? parts.join(' ').slice(0, 1000) : null
}
