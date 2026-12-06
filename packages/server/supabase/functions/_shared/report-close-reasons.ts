/**
 * FILE: packages/server/supabase/functions/_shared/report-close-reasons.ts
 * PURPOSE: Which close reasons a status change may store.
 *
 * A bulk dismiss used to leave `closed_reason` empty, so ten reports closed
 * as "couldn't reproduce" all told their reporters only "closed" (HHTP,
 * 2026-10-09). The reporter message and the console both follow the reason.
 *
 * `false_alarm` reads "Test or false alarm" in the console: a test report
 * someone sent to try the setup, or a check of Mushi's that was wrong. It
 * sends no notification (`silentClosedReason`). Until 2026-12-04 it was only
 * for a report Mushi's own check filed, so a tester's own SDK report could
 * only be closed as "No reason" (pentest re-test, 2026-12-04; ADR 0104).
 */
import { deciderFromConsoleSignals, type ConsoleSignals } from './fix-decisions.ts'

/** `reports_closed_reason_check` (20261002120000, plus false_alarm, deferred_over_cap and expired_no_progress). */
export const CLOSED_REASONS: ReadonlySet<string> = new Set([
  'duplicate',
  'not_reproducible',
  'wont_fix',
  'working_as_intended',
  'spam',
  'false_alarm',
  'deferred_over_cap',
  // Set aside after 30 days with no progress (stuck-causes.ts); Undo restores it.
  'expired_no_progress',
  // A sample report (the new project's sample bug, "Send a test report", the demo seed): done with.
  'sample_data',
  // A Security drift report whose objects now show on the app that made them (security-check/run.ts, flag drift_attribution_v2).
  'moved_to_other_app',
])

/**
 * The reports a person may close as "Sample data" (`custom_metadata.source`): the sample bug every new
 * project starts with, "Send a test report" and the marketing demo seed. Their banner says "dismiss it
 * when you're done" (user-walk 2026-12-06: no reason fitted). Mirrors the console's isSampleReport.
 */
export const SAMPLE_REPORT_METADATA_SOURCES: ReadonlySet<string> = new Set(['mushi_sample', 'admin_test_report', 'mushi-marketing-seed'])

/**
 * Closes that tell no reporter: spam, a check of ours that was wrong, and a
 * code-audit finding set aside over the app's open cap (ADR 0065).
 */
const SILENT_CLOSED_REASONS: ReadonlySet<string> = new Set(['spam', 'false_alarm', 'deferred_over_cap', 'expired_no_progress', 'sample_data', 'moved_to_other_app'])

export function silentClosedReason(reason: string | null | undefined): boolean {
  return typeof reason === 'string' && SILENT_CLOSED_REASONS.has(reason)
}

/**
 * Whether `reason` may be stored on a report from `source` by a person or a
 * key (the PATCH route). The two reasons Mushi sets itself are refused there.
 */
export function closedReasonAllowed(reason: string, source: string | null | undefined, metadataSource?: string | null): boolean {
  if (!CLOSED_REASONS.has(reason)) return false
  // Only a report marked as a sample (its custom_metadata.source) closes as sample data.
  if (reason === 'sample_data') return typeof metadataSource === 'string' && SAMPLE_REPORT_METADATA_SOURCES.has(metadataSource)
  // Only the backlog cap sets it, and only on a code-audit report (ADR 0065).
  if (reason === 'deferred_over_cap') return source === 'code_audit'
  // Only an expiry sets it (report-expiry.ts), with the old status kept for Undo.
  if (reason === 'expired_no_progress') return false
  // Only a Security scan sets it, when a drift report's objects move to the app that made them.
  if (reason === 'moved_to_other_app') return false
  return true
}

/**
 * Reasons a bulk close accepts (`reports_closed_reason_check`, minus
 * "duplicate": that needs each report grouped under its canonical report
 * first, which a bulk close cannot check row by row, and minus the two
 * reasons Mushi sets itself). "Test or false alarm" joined on 2026-12-04.
 */
export const BULK_CLOSED_REASONS: ReadonlySet<string> = new Set([
  'not_reproducible',
  'wont_fix',
  'working_as_intended',
  'spam',
  'false_alarm',
])

/**
 * What `closed_reason` becomes for a bulk change to `status`:
 * - a dismiss keeps the reason given (or none);
 * - any other status clears an old reason, as the single-report PATCH does;
 * - no status change leaves the column alone (`undefined`).
 */
export function bulkClosedReason(
  status: unknown,
  reason: unknown,
): { ok: true; value: string | null | undefined } | { ok: false; message: string } {
  if (typeof status !== 'string') return { ok: true, value: undefined }
  if (status !== 'dismissed') return { ok: true, value: null }
  if (reason === undefined || reason === null || reason === '') return { ok: true, value: undefined }
  if (typeof reason !== 'string' || !BULK_CLOSED_REASONS.has(reason)) {
    return { ok: false, message: `reason must be one of: ${[...BULK_CLOSED_REASONS].join(', ')}` }
  }
  return { ok: true, value: reason }
}

/**
 * How a dismiss happened (`reports.closed_via`, migration 20261202110000):
 * Progress counts "dismissed by a person, one at a time" apart from "cleared
 * in bulk" and "set aside" (re-check 2026-12-01 night, R7). The single-report
 * PATCH is a person unless its caller says `via: 'bulk'` (the What's stuck
 * buttons and the Fix progress group buttons close each report through it)
 * or `via: 'agent'` (MCP). Anything else is a person.
 */
export function closeVia(via: unknown, signals?: ConsoleSignals | null): 'person' | 'bulk' | 'agent' {
  if (via === 'bulk' || via === 'agent') return via
  // r9: a close from a console that declares automation, or from a headless or driver browser, is
  // never a person's (fix-decisions.ts deciderFromConsoleSignals).
  if (signals && deciderFromConsoleSignals(null, signals).kind !== 'person') return 'agent'
  return 'person'
}

/**
 * How the close picker's "Anything to add?" starts as a team note (PATCH
 * `closed_note`, bulk dismiss `note`), so the thread reads as the reason for
 * the close (live walk 2026-12-05). The reporter never sees it.
 */
export const CLOSED_NOTE_PREFIX = 'Why it was closed: '
