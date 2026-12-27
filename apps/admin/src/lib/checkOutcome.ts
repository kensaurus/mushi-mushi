/**
 * FILE: apps/admin/src/lib/checkOutcome.ts
 * PURPOSE: A check has three outcomes, never two (North Star G5, review 2026-12-14 M3): it passed,
 *          it failed, or it did not run, and a check that did not run says why. Out of credits or a
 *          refused key at an outside service (Firecrawl) means the check did not run, never failed.
 *
 *          The server decides the outcome (`_shared/check-outcome.ts` for the live-site watch;
 *          qa-story-runner's skip reasons for QA stories); this file only says it in words.
 */

type CheckState = 'passed' | 'failed' | 'did_not_run'

/** One check's outcome as the server sends it (site watch `last_run`). */
export interface CheckRun {
  state: CheckState
  /** Why it failed or did not run; null when it passed. */
  reason: string | null
  /** When the newest check that did run finished. */
  ranAt: string | null
}

export const CHECK_STATE_WORDS: Record<CheckState, string> = {
  passed: 'Passed',
  failed: 'Failed',
  did_not_run: 'Did not run',
}

/** "Last check did not run: The Firecrawl account is out of credits." Null when it passed. */
export function checkOutcomeLine(run: CheckRun, what = 'Last check'): string | null {
  if (run.state === 'passed') return null
  const verb = run.state === 'failed' ? 'failed' : 'did not run'
  const why = run.reason?.trim()
  return why ? `${what} ${verb}: ${why}` : `${what} ${verb}.`
}

/**
 * `qa_story_runs.error_message` of a run that did not run because of the outside service, never the
 * app: qa-story-runner records it as `skipped` (qa-story-runner/firecrawl-credits.ts).
 */
const QA_DID_NOT_RUN_REASON: Readonly<Record<string, string>> = {
  firecrawl_no_credits: 'The Firecrawl account is out of credits.',
  firecrawl_auth_rejected: 'Firecrawl rejected the key. Check it in Settings, AI keys.',
  firecrawl_key_missing: 'This app has no Firecrawl key.',
  browserbase_key_missing: 'This app has no Browserbase key.',
}

/** The browser service a QA run had no key for: adding the key in Settings is the whole fix. */
export function qaMissingKey(errorMessage: string | null | undefined): 'Firecrawl' | 'Browserbase' | null {
  return errorMessage === 'firecrawl_key_missing' ? 'Firecrawl' : errorMessage === 'browserbase_key_missing' ? 'Browserbase' : null
}

/** Why a skipped QA run did not run, when the outside service stopped it; null otherwise. */
export function qaDidNotRunReason(errorMessage: string | null | undefined): string | null {
  return errorMessage ? (QA_DID_NOT_RUN_REASON[errorMessage] ?? null) : null
}
