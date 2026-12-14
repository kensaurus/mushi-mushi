/**
 * FILE: packages/server/src/__tests__/qa-story-firecrawl-credits.test.ts
 * PURPOSE: A Firecrawl account with no credits is a skip that pauses the story (2026-12-13: every
 *          scheduled run of 41 stories notified the owner as a failure).
 */
import { describe, expect, it } from 'vitest'
import {
  DID_NOT_RUN_ERRORS,
  FIRECRAWL_AUTH_REJECTED,
  FIRECRAWL_NO_CREDITS,
  isAuthRejectedResponse,
  isNoCreditsResponse,
  NO_CREDITS_PAUSE_MS,
  pausedForNoCredits,
} from '../../supabase/functions/qa-story-runner/firecrawl-credits.ts'

/** A db whose qa_story_runs read answers `rows` (newest first) or `error`. */
function db(rows: Array<Record<string, unknown>>, error: unknown = null) {
  const chain = { select: () => chain, eq: () => chain, neq: () => chain, order: () => chain, limit: async () => ({ data: rows, error }) }
  return { from: () => chain } as never
}

const NOW = new Date('2026-12-13T09:00:00Z')
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString()

describe('isNoCreditsResponse', () => {
  it('is 402 or Firecrawl\'s insufficient_credits code, nothing else', () => {
    expect(isNoCreditsResponse(402, '')).toBe(true)
    expect(isNoCreditsResponse(400, '{"success":false,"code":"insufficient_credits"}')).toBe(true)
    expect(isNoCreditsResponse(404, '{"code":"ENDPOINT_REMOVED"}')).toBe(false)
    expect(isNoCreditsResponse(500, 'boom')).toBe(false)
  })
})

// Review 2026-12-14 M3 (T4): a refused key is the account, not the app: the run did not run.
describe('isAuthRejectedResponse', () => {
  it('is 401 only: a 403 can be one blocked page, and a 402 is no credits', () => {
    expect(isAuthRejectedResponse(401)).toBe(true)
    expect(isAuthRejectedResponse(403)).toBe(false)
    expect(isAuthRejectedResponse(402)).toBe(false)
    expect(isAuthRejectedResponse(500)).toBe(false)
  })

  it('is one of the skips that leave the story as it was', () => {
    expect(DID_NOT_RUN_ERRORS.has(FIRECRAWL_AUTH_REJECTED)).toBe(true)
    expect(DID_NOT_RUN_ERRORS.has(FIRECRAWL_NO_CREDITS)).toBe(true)
  })
})

describe('pausedForNoCredits', () => {
  it('pauses after a no-credits skip until the pause is over', async () => {
    const skip = (ms: number) => [{ status: 'skipped', error_message: FIRECRAWL_NO_CREDITS, created_at: ago(ms) }]
    expect(await pausedForNoCredits(db(skip(60_000)), 's1', NOW)).toBe(true)
    expect(await pausedForNoCredits(db(skip(NO_CREDITS_PAUSE_MS + 1)), 's1', NOW)).toBe(false)
  })

  it('does not pause after any other run, with no runs, or when the read fails', async () => {
    expect(await pausedForNoCredits(db([{ status: 'failed', error_message: null, created_at: ago(60_000) }]), 's1', NOW)).toBe(false)
    expect(await pausedForNoCredits(db([{ status: 'skipped', error_message: 'rate_limited', created_at: ago(60_000) }]), 's1', NOW)).toBe(false)
    expect(await pausedForNoCredits(db([]), 's1', NOW)).toBe(false)
    expect(await pausedForNoCredits(db([], { message: 'down' }), 's1', NOW)).toBe(false)
  })
})
