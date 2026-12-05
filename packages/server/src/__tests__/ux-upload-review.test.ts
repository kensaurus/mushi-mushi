/**
 * FILE: ux-upload-review.test.ts
 * PURPOSE: A folder's review runs in the console page that uploaded it. When
 *          that page closes part way, Screens must say so (P-UP1, live
 *          2026-12-05: a 10-screen review stopped at 3 and read "checking now"
 *          for good), so the person can finish or stop it.
 */

import { describe, expect, it } from 'vitest'
import { UPLOAD_REVIEW_STALL_MS, uploadReviewState } from '../../supabase/functions/_shared/ux-scorecard-io.ts'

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
    expect(uploadReviewState(run(), pages, NOW)).toEqual({ scored: 3, total: 10, stalled: true })
  })

  it('is not stalled while pages are still being reviewed, or just after the start', () => {
    expect(uploadReviewState(run(), [{ score: 6, updated_at: ago(40_000) }, { score: null, updated_at: ago(60_000) }], NOW)).toEqual({ scored: 1, total: 2, stalled: false })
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
