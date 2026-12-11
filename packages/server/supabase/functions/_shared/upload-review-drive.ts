/**
 * FILE: packages/server/supabase/functions/_shared/upload-review-drive.ts
 * PURPOSE: Review a folder of uploaded screenshots on the server. The page
 *          that uploaded the pictures starts this and then only shows
 *          progress. Closing the tab does not stop the loop: the caller
 *          hands the promise to a background runtime, and a later tick
 *          resumes a review whose lease has ended.
 */

/** One loop stops starting new pages after this, so the tick can take the rest. */
export const UPLOAD_REVIEW_DRIVE_MS = 150_000
/** While this is in the future, a second driver leaves the review alone. */
export const UPLOAD_REVIEW_LEASE_MS = 180_000

export interface UploadReviewPage {
  key: string
  label: string
  facts: unknown
  shots: string[]
  scored: boolean
}

export interface UploadReviewProgressUpdate {
  scored: number
  total: number
  step: 'score' | 'group'
}

export interface UploadReviewHooks {
  load: () => Promise<UploadReviewPage[]>
  score: (page: UploadReviewPage, otherLabels: string[]) => Promise<{ ok: boolean }>
  group: () => Promise<{ ok: boolean; causes: unknown[]; message?: string }>
  close: (causes: unknown[], error: string | null) => Promise<boolean>
  save: (p: UploadReviewProgressUpdate) => Promise<void>
  now?: () => number
  budgetMs?: number
}

export interface UploadReviewResult {
  status: 'done' | 'paused'
  scored: number
  total: number
}

/** Score every waiting page, then group and close. Returns paused when the time budget runs out first. */
export async function reviewUploadedPages(h: UploadReviewHooks): Promise<UploadReviewResult> {
  const now = h.now ?? Date.now
  const budget = h.budgetMs ?? UPLOAD_REVIEW_DRIVE_MS
  const started = now()
  const pages = await h.load()
  const labels = pages.map((p) => p.label).filter(Boolean)
  const waiting = pages.filter((p) => !p.scored && p.facts && p.shots.length > 0)
  let scored = pages.length - waiting.length
  const total = pages.length
  let i = 0
  while (i < waiting.length) {
    if (now() - started >= budget) {
      await h.save({ scored, total, step: 'score' })
      return { status: 'paused', scored, total }
    }
    const batch = waiting.slice(i, i + 3)
    i += batch.length
    const results = await Promise.all(batch.map((p) => h.score(p, labels.filter((l) => l !== p.label))))
    scored += results.filter((r) => r.ok).length
    await h.save({ scored, total, step: 'score' })
  }
  await h.save({ scored, total, step: 'group' })
  const grouped = await h.group()
  const error = grouped.ok ? null : `Grouping did not finish: ${grouped.message ?? 'failed'}`.slice(0, 1000)
  const closed = await h.close(grouped.ok ? grouped.causes : [], error)
  return { status: closed ? 'done' : 'paused', scored, total }
}

/**
 * Start the review without the caller waiting. `background` is
 * EdgeRuntime.waitUntil. Without one, `inline` is the review itself.
 */
export function handoffUploadReview(
  h: UploadReviewHooks,
  background: ((p: Promise<unknown>) => void) | null,
): { inline: Promise<UploadReviewResult> | null } {
  const job = reviewUploadedPages(h)
  if (background) {
    background(job)
    return { inline: null }
  }
  return { inline: job }
}
