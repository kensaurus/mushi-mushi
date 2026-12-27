/**
 * FILE: packages/server/supabase/functions/_shared/check-outcome.ts
 * PURPOSE: A check has three outcomes, never two (North Star G5, review 2026-12-14 M3): it passed,
 *          it failed, or it did not run. A check that did not run says why. An outside service
 *          that is out of credits or refuses its key means the check did not run: nothing about
 *          the site was learned, so it is never shown as failed.
 *
 *          The live-site watch stores one sentence per watch (`site_watches.last_error`).
 *          site-watch-poll writes it from the sentences below, and every reader (Home's site light,
 *          the watch card) classifies it with `siteWatchRun`, so the writer and the readers cannot
 *          drift. Rows written before this file hold the same sentences.
 *
 * Pure: no Deno or database imports.
 */

export type CheckState = 'passed' | 'failed' | 'did_not_run'

export interface CheckRun {
  state: CheckState
  /** Why it failed or did not run, in a sentence; null when it passed. */
  reason: string | null
  /** When the newest check that did run finished; null when none has. */
  ranAt: string | null
}

/** `qa_story_runs.error_message` of a run skipped because the Firecrawl account has no credits. */
export const FIRECRAWL_NO_CREDITS = 'firecrawl_no_credits'

/**
 * `qa_story_runs.error_message` of a run skipped because Firecrawl refused the key (HTTP 401): the
 * outside service stopped the run, so nothing about the app was learned. It did not run.
 */
export const FIRECRAWL_AUTH_REJECTED = 'firecrawl_auth_rejected'

/**
 * `qa_story_runs.error_message` of a run skipped because the app has no key for the test's browser.
 * Nothing was opened, so nothing about the app was learned: it did not run (walk of 2026-12-27: six
 * tests read "Errored, 0 of 24 runs passed" on an app whose Firecrawl key was gone).
 */
export const FIRECRAWL_KEY_MISSING = 'firecrawl_key_missing'
export const BROWSERBASE_KEY_MISSING = 'browserbase_key_missing'

/**
 * QA skip reasons that mean the outside service, not the app, stopped the run (qa-story-runner
 * leaves the story's state as it was; the QA page says Did not run, with the reason).
 */
export const DID_NOT_RUN_ERRORS: ReadonlySet<string> = new Set([FIRECRAWL_NO_CREDITS, FIRECRAWL_AUTH_REJECTED, FIRECRAWL_KEY_MISSING, BROWSERBASE_KEY_MISSING])

/** The sentences site-watch-poll stores in `site_watches.last_error`. */
export const SITE_WATCH_SENTENCE = {
  noKey: 'No Firecrawl key for this app.',
  authRejected: 'Firecrawl rejected the key. Check it in Settings → AI keys.',
  noCredits: 'The Firecrawl account is out of credits.',
  skippedNoCredits: 'The last check was skipped: the Firecrawl account is out of credits.',
  rateLimited: 'Firecrawl was rate-limiting the key; the next hourly read retries.',
  unreadable: 'Mushi Mushi could not read the last check; the next hourly read retries.',
} as const

/**
 * Screens' website check (api/routes/ux-site-check.ts) stores this before its reason in
 * `ux_runs.error` when Firecrawl stopped it (no credits, a refused key): status 'stopped', never
 * 'failed' (completion review 2026-12-14, T4/M3). The prefix tells it from a person's cancel
 * (error null) and from any other stop.
 */
const SITE_CHECK_DID_NOT_RUN_PREFIX = 'Did not run: '

/**
 * The `ux_runs.error` to store when a website check's Firecrawl call threw `message`: a did-not-run
 * sentence for no credits or a refused key, null for anything else (a real failure).
 */
export function siteCheckDidNotRunError(message: string): string | null {
  if (message === 'FIRECRAWL_NO_CREDITS') return `${SITE_CHECK_DID_NOT_RUN_PREFIX}${SITE_WATCH_SENTENCE.noCredits}`
  if (message === 'FIRECRAWL_AUTH_FAILED') return `${SITE_CHECK_DID_NOT_RUN_PREFIX}${SITE_WATCH_SENTENCE.authRejected}`
  return null
}

/** Why a stored website check did not run ("The Firecrawl account is out of credits."), or null when it ran. */
export function siteCheckDidNotRunReason(error: string | null | undefined): string | null {
  return error?.startsWith(SITE_CHECK_DID_NOT_RUN_PREFIX) ? error.slice(SITE_CHECK_DID_NOT_RUN_PREFIX.length).trim() || null : null
}

/** Firecrawl ran the check and the check itself failed: the one stored sentence that means "failed". */
const FAILED_PREFIX = 'The last check failed: '
/** Said by the outcome word already ("Did not run"), so the reason drops it. */
const SKIPPED_PREFIX = 'The last check was skipped: '

const capitalised = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/** The sentence stored when Firecrawl ran the check and it failed. */
export function siteWatchFailedSentence(error: string | null | undefined): string {
  return `${FAILED_PREFIX}${error ?? 'no reason given'}`.slice(0, 300)
}

/**
 * The watch's last check as one of the three outcomes. Only a check Firecrawl ran and reported as
 * failed is `failed`; every other stored sentence (no key, a rejected key, no credits, a rate
 * limit, a check Mushi Mushi could not read, a monitor Firecrawl lost, a self-hosted Firecrawl
 * that has no monitors) means nothing was checked: `did_not_run`, with the sentence as its reason
 * (without "The last check was skipped:", which the outcome word already says).
 */
export function siteWatchRun(lastError: string | null | undefined, lastCheckedAt: string | null): CheckRun {
  const e = lastError?.trim()
  if (!e) return { state: 'passed', reason: null, ranAt: lastCheckedAt }
  if (e.startsWith(FAILED_PREFIX)) return { state: 'failed', reason: e.slice(FAILED_PREFIX.length) || null, ranAt: lastCheckedAt }
  return { state: 'did_not_run', reason: capitalised(e.startsWith(SKIPPED_PREFIX) ? e.slice(SKIPPED_PREFIX.length) : e), ranAt: lastCheckedAt }
}
