/**
 * FILE: packages/server/supabase/functions/_shared/diagnosis-limit.ts
 * PURPOSE: A report whose diagnosis waits because the team's plan limit or
 *          spend cap is used up: how the row says so, and the plain words.
 *
 * There is no status for it. `status` stays New, `processing_error` holds the
 * reason and `processing_attempts` is LIMIT_HELD_ATTEMPTS. That number is above
 * PARKED_ATTEMPTS (restricted-reports.ts), so pipeline recovery does not repeat
 * the paid first check and no stuck count includes the report. It is not equal
 * to it, so the daily sweep does not put the report back before there is room.
 * diagnosis-limit-release.ts starts the diagnosis once there is.
 *
 * Until 2027-01-01 classify-report wrote a status the database refuses and
 * never read the error, so the report looked like any other undiagnosed one.
 *
 * Pure: bug-state.ts and the permission-less Deno CI run import it.
 */

export const LIMIT_HELD_ATTEMPTS = 1001

const PREFIX = 'quota_exceeded:'

interface LimitRow {
  status?: string | null
  processing_error?: string | null
  stage2_analysis?: unknown
}

/** What goes in `processing_error`; the reason is the quota gate's own. */
export function limitMarker(reason: string | null | undefined): string {
  return `${PREFIX}${reason ?? 'OVER_INCLUDED_NO_OVERAGE'}`
}

/** True while the diagnosis waits for room. A report a person sorted or closed meanwhile waits for nothing. */
export function isHeldByLimit(row: LimitRow): boolean {
  const status = (row.status ?? '').toLowerCase()
  return (status === 'new' || status === 'queued') && row.stage2_analysis == null && Boolean(row.processing_error?.startsWith(PREFIX))
}

/** Why there is no diagnosis, and what happens next. Null when the text is no limit marker. */
export function limitLine(processingError: string | null | undefined): string | null {
  if (!processingError?.startsWith(PREFIX)) return null
  return processingError.includes('SPEND_CAP_REACHED')
    ? 'Your team reached its spend cap when this report came in, so it has no diagnosis yet. Mushi Mushi diagnoses it by itself if you raise the cap on Billing in that same period, or once your included diagnoses have room again.'
    : "This month's included diagnoses are used up, so this report has no diagnosis yet. Mushi Mushi diagnoses it by itself after an upgrade on Billing or when the count starts again, as far as your included diagnoses reach."
}
