/**
 * FILE: packages/server/supabase/functions/qa-story-runner/firecrawl-credits.ts
 * PURPOSE: A Firecrawl account with no credits left is not a broken story.
 *
 * On 2026-12-13 the Firecrawl account ran out of credits. Every scheduled run of the 41 Firecrawl
 * stories then failed with `insufficient_credits`, counted as a failure and sent the owner a
 * notification each time, though nothing in the apps had broken. Such a run is now recorded as
 * skipped with this reason, leaves the story's status and failure count alone (no "failed", no
 * "recovered"), and the story does not call Firecrawl again for NO_CREDITS_PAUSE_MS.
 * Site Watch already says "skipped: the Firecrawl account is out of credits" the same way.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

/** `qa_story_runs.error_message` of a run skipped because the Firecrawl account has no credits. */
export const FIRECRAWL_NO_CREDITS = 'firecrawl_no_credits'

/** After a no-credits answer, a story waits this long before it calls Firecrawl again. */
export const NO_CREDITS_PAUSE_MS = 6 * 60 * 60 * 1000

/** The run summary for a no-credits skip: what happened and what brings the runs back. */
export const NO_CREDITS_SUMMARY =
  'Not run: the Firecrawl account has no credits left. Scheduled runs try again every 6 hours and resume once it has credits.'

/**
 * `qa_story_runs.error_message` of a run skipped because Firecrawl refused the key (HTTP 401): like
 * no credits, the outside service stopped the run, so nothing about the app was learned. It did
 * not run; it never failed (North Star G5, review 2026-12-14 M3). Unlike no credits there is no
 * pause: a key fixed in Settings is used on the next scheduled run.
 */
export const FIRECRAWL_AUTH_REJECTED = 'firecrawl_auth_rejected'

/** The run summary for a rejected-key skip. */
export const AUTH_REJECTED_SUMMARY =
  'Not run: Firecrawl rejected the key. Check it in Settings, AI keys; the next scheduled run uses the new key.'

/** Skip reasons that mean the outside service, not the app, stopped the run: the story's state is left as it was. */
export const DID_NOT_RUN_ERRORS: ReadonlySet<string> = new Set([FIRECRAWL_NO_CREDITS, FIRECRAWL_AUTH_REJECTED])

/** True when Firecrawl refused the key itself (HTTP 401). */
export function isAuthRejectedResponse(status: number): boolean {
  return status === 401
}

/** True when Firecrawl refused the request only because the account has no credits (HTTP 402 or its error code). */
export function isNoCreditsResponse(status: number, body: string): boolean {
  return status === 402 || /insufficient_credits/i.test(body)
}

/**
 * True when this story's newest finished run was a no-credits skip within the pause. A failed read
 * answers false, so the story runs (and finds out) rather than going quiet.
 */
export async function pausedForNoCredits(
  db: Pick<SupabaseClient, 'from'>,
  storyId: string,
  now: Date,
): Promise<boolean> {
  const { data, error } = await db
    .from('qa_story_runs')
    .select('status, error_message, created_at')
    .eq('story_id', storyId)
    .neq('status', 'running')
    .order('created_at', { ascending: false })
    .limit(1)
  if (error || !Array.isArray(data) || data.length === 0) return false
  const last = data[0] as { status?: string; error_message?: string | null; created_at?: string }
  if (last.status !== 'skipped' || last.error_message !== FIRECRAWL_NO_CREDITS) return false
  const at = Date.parse(last.created_at ?? '')
  return Number.isFinite(at) && now.getTime() - at < NO_CREDITS_PAUSE_MS
}
