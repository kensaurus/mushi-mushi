/**
 * FILE: apps/admin/src/lib/diagnosisLimit.ts
 * PURPOSE: A report whose diagnosis waits because the plan limit or spend cap
 *          is reached, and the plain words for it. Same rule and words as the
 *          server's _shared/diagnosis-limit.ts (diagnosisLimit.test.ts compares).
 */

const PREFIX = 'quota_exceeded:'

interface LimitRow {
  status?: string | null
  processing_error?: string | null
  stage2_analysis?: unknown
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
