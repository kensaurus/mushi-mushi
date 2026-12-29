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
import { consoleAutomationOf, type ConsoleSignals } from './fix-decisions.ts'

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
  // A drift report whose objects moved to the app that made them (security-check/run.ts).
  'moved_to_other_app',
  // A person accepted a security finding's risk, with a reason and a date to look again (F14).
  'accepted_risk',
])

/** Reasons that move or shelve a report, or say it is no real report: none says anything about its bug. */
const NOT_ABOUT_THE_BUG: ReadonlySet<string> = new Set(['duplicate', 'deferred_over_cap', 'expired_no_progress', 'moved_to_other_app', 'spam', 'sample_data'])

/** An issue shared with other reports is completed by a dismissal only when somebody decided about the bug itself. */
export function dismissalDecidesBug(closedReason: string | null | undefined): boolean {
  return !NOT_ABOUT_THE_BUG.has(closedReason ?? '')
}

/**
 * Reports whose risk a person may accept: dependency advisories (vuln-watch), the host CI's
 * dependency scan and the Security check's findings. An advisory with no patched version has
 * nothing to upgrade to; "Not a code bug" was the only way to close it, and it is a code risk
 * (owner's live walk 2026-12-09, F14).
 */
export const ACCEPTED_RISK_SOURCES: ReadonlySet<string> = new Set(['security_advisory', 'security_scan', 'security_check'])

/** The longest "look again in": a year, as the Security page's "Fix later". */
export const ACCEPTED_RISK_MAX_DAYS = 365

/**
 * `accepted_until` for an "Accept the risk" close: a YYYY-MM-DD day after today and at most a
 * year ahead. Mushi Mushi keeps it in `custom_metadata.accepted_risk`; nothing reopens the report
 * on that day yet (a vuln-watch run files a new report when a patched version appears).
 */
export function acceptedRiskUntil(value: unknown, now: Date): { ok: true; value: string } | { ok: false; message: string } {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) {
    return { ok: false, message: 'accepted_until is a day (YYYY-MM-DD)' }
  }
  const today = now.toISOString().slice(0, 10)
  const last = new Date(now.getTime() + ACCEPTED_RISK_MAX_DAYS * 86_400_000).toISOString().slice(0, 10)
  if (value <= today) return { ok: false, message: 'accepted_until must be after today' }
  if (value > last) return { ok: false, message: `accepted_until is at most ${ACCEPTED_RISK_MAX_DAYS} days ahead` }
  return { ok: true, value }
}

/**
 * The reports a person may close as "Sample data" (`custom_metadata.source`): the sample bug every new
 * project starts with, "Send a test report" and the marketing demo seed. Their banner says "dismiss it
 * when you're done" (user-walk 2026-12-06: no reason fitted). Mirrors the console's isSampleReport.
 */
export const SAMPLE_REPORT_METADATA_SOURCES: ReadonlySet<string> = new Set(['mushi_sample', 'admin_test_report', 'mushi-marketing-seed'])

/**
 * Closes that tell no reporter: spam, a check of ours that was wrong, and a
 * code-audit finding set aside over the app's open cap (ADR 0065).
 * `expired_no_progress` is not among them: from 2026-12-09 to 2026-12-30 it told
 * its reporter, and since then it never closes an end user's report (planExpiry).
 */
const SILENT_CLOSED_REASONS: ReadonlySet<string> = new Set(['spam', 'false_alarm', 'deferred_over_cap', 'sample_data', 'moved_to_other_app', 'accepted_risk'])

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
  if (reason === 'moved_to_other_app') return false
  // Only a security finding's risk can be accepted (an advisory, a dependency scan, a Security check).
  if (reason === 'accepted_risk') return typeof source === 'string' && ACCEPTED_RISK_SOURCES.has(source)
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
  // never a person's (fix-decisions.ts consoleAutomationOf). Proof (R4-2) is not asked for a close.
  if (signals && consoleAutomationOf(signals) !== null) return 'agent'
  return 'person'
}

/**
 * How the close picker's "Anything to add?" starts as a team note (PATCH
 * `closed_note`, bulk dismiss `note`), so the thread reads as the reason for
 * the close (live walk 2026-12-05). The reporter never sees it.
 */
export const CLOSED_NOTE_PREFIX = 'Why it was closed: '
