/**
 * FILE: ux-upload-review.test.ts
 * PURPOSE: A folder's review that nobody is left to finish must say so on
 *          Screens (P-UP1, live 2026-12-05: a 10-screen review stopped at 3
 *          and read "checking now" for good), so the person can finish or stop
 *          it. The server reviews what the console uploads; a terminal reviews
 *          its own. And what the review keeps between two steps (upload-review.ts).
 */

import { describe, expect, it } from 'vitest'
import { UPLOAD_REVIEW_STALL_MS, uploadReviewState } from '../../supabase/functions/_shared/ux-scorecard-io.ts'
import {
  newUploadReview,
  readUploadReview,
  reviewFailure,
  reviewRetryNote,
  reviewStartedNote,
  reviewTriesUsed,
  uploadReviewLeased,
  uploadReviewLine,
  UPLOAD_SEND_STALL_MS,
} from '../../supabase/functions/_shared/upload-review.ts'

const NOW = new Date('2026-12-05T05:00:00Z')
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString()
const run = (over: Partial<{ status: string; started_at: string; current_progress: unknown }> = {}) => ({ status: 'running', started_at: ago(20 * 60_000), current_progress: null, ...over })

describe('a folder review that lost its page', () => {
  it('is stalled when no page was reviewed for 3 minutes, and says how far it got', () => {
    const pages = [
      { score: 6, updated_at: ago(30 * 60_000) },
      { score: 5, updated_at: ago(29 * 60_000) },
      { score: 6, updated_at: ago(28 * 60_000) },
      ...Array.from({ length: 7 }, () => ({ score: null, updated_at: ago(31 * 60_000) })),
    ]
    expect(uploadReviewState(run(), pages, NOW)).toEqual({ scored: 3, total: 10, stalled: true, by: 'page', sending: false })
  })

  it('is not stalled while pages are still being reviewed, or just after the start', () => {
    expect(uploadReviewState(run(), [{ score: 6, updated_at: ago(40_000) }, { score: null, updated_at: ago(60_000) }], NOW)).toEqual({ scored: 1, total: 2, stalled: false, by: 'page', sending: false })
    expect(uploadReviewState(run({ started_at: ago(60_000) }), [{ score: null, updated_at: ago(60_000) }], NOW)?.stalled).toBe(false)
    expect(uploadReviewState(run({ started_at: ago(UPLOAD_REVIEW_STALL_MS + 1000) }), [{ score: null, updated_at: null }], NOW)?.stalled).toBe(true)
  })

  it('an unscored page saved recently does not count as progress (the upload wrote it, nobody reviewed it)', () => {
    expect(uploadReviewState(run(), [{ score: null, updated_at: ago(10_000) }], NOW)?.stalled).toBe(true)
  })

  it('says nothing about finished checks, or checks the server or a worker drives', () => {
    expect(uploadReviewState(run({ status: 'done' }), [], NOW)).toBeNull()
    expect(uploadReviewState(run({ current_progress: { kind: 'site_check' } }), [], NOW)).toBeNull()
    expect(uploadReviewState(run({ current_progress: { kind: 'worker_capture' } }), [], NOW)).toBeNull()
  })
})

describe('a folder the server reviews', () => {
  const fresh = newUploadReview({ app: 'Shop', viewport: '390x844', token: 't' })

  it('is never stalled once it has fully arrived: the server goes on with no page open', () => {
    const p = { ...fresh, phase: 'reviewing' as const }
    expect(uploadReviewState(run({ current_progress: p }), [{ score: 6, updated_at: ago(60 * 60_000) }, { score: null, updated_at: null }], NOW)).toEqual({ scored: 1, total: 2, stalled: false, by: 'server', sending: false })
  })

  it('is stalled when its page closed while the pictures were being sent', () => {
    const at = (ms: number) => uploadReviewState(run({ started_at: ago(ms), current_progress: fresh }), [{ score: null, updated_at: null }], NOW)
    expect(at(UPLOAD_SEND_STALL_MS - 1000)).toMatchObject({ stalled: false, sending: true, by: 'server' })
    expect(at(UPLOAD_SEND_STALL_MS + 1000)).toMatchObject({ stalled: true, sending: true, by: 'server' })
  })

  it('reads as the same running line as a website check: screens it is done with, then the summary', () => {
    const r = { local_run_id: 'x', status: 'running', started_at: ago(0) }
    expect(uploadReviewLine(r, { total: 25, scored: 5, waiting: 19 })).toMatchObject({ kind: 'upload', runId: 'x', total: 25, scored: 6, step: 'score' })
    expect(uploadReviewLine(r, { total: 25, scored: 24, waiting: 0 })).toMatchObject({ scored: 25, step: 'group' })
  })

  it('reads its progress back, and nothing else as one', () => {
    expect(readUploadReview(JSON.parse(JSON.stringify(fresh)))).toEqual(fresh)
    for (const other of [null, 'x', {}, { kind: 'site_check', token: 't', phase: 'reviewing' }, { kind: 'upload_review', phase: 'reviewing' }, { kind: 'upload_review', token: 't', phase: 'other' }]) expect(readUploadReview(other)).toBeNull()
  })

  it('compares the lease as a time, not as text: Postgres writes +00:00, JavaScript Z', () => {
    expect(uploadReviewLeased({ leaseUntil: '2026-12-05T05:00:01+00:00' }, NOW)).toBe(true)
    expect(uploadReviewLeased({ leaseUntil: '2026-12-05T14:00:01+09:00' }, NOW)).toBe(true)
    expect(uploadReviewLeased({ leaseUntil: '2026-12-05T13:59:59+09:00' }, NOW)).toBe(false)
    expect(uploadReviewLeased({ leaseUntil: null }, NOW)).toBe(false)
  })

  it('counts the tries a screen used from its own note, and tells a spent budget from a lost member or a bad screen', () => {
    expect(reviewTriesUsed(null)).toBe(0)
    expect(reviewTriesUsed(reviewStartedNote(1))).toBe(1)
    expect(reviewTriesUsed(reviewRetryNote(1, 'overloaded'))).toBe(1)
    expect(reviewTriesUsed(reviewStartedNote(2))).toBe(2)
    expect(['RUN_BUDGET_SPENT', 'FORBIDDEN', 'VALIDATION_ERROR', 'REVIEW_MOVED', 'LLM_UNAVAILABLE', undefined].map(reviewFailure)).toEqual(['budget', 'run', 'screen', 'moved', 'retry', 'retry'])
  })
})
