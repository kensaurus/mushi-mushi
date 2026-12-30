/**
 * FILE: apps/admin/src/lib/closeReasons.ts
 * PURPOSE: Why a report is closed — one list for the report page, the row ×
 *          and the bulk bar, so every close path offers the same reasons.
 *
 * The reporter sees matching copy ("We couldn't reproduce it. Reply if it
 * happens again."); spam and "Test or false alarm" close silently. Values are
 * `reports_closed_reason_check`. Missing info is not a close — use "Ask for
 * more info" in the Reporter view instead.
 *
 * "Test or false alarm" (`false_alarm`) is offered for every report since
 * 2026-12-04 (ADR 0104): a tester's own SDK report had no fitting reason and
 * was closed as "No reason" (pentest re-test). Before, it was only for a
 * report Mushi's own check filed.
 */

export interface CloseReason {
  value: string
  label: string
  /** Needs the other report named, or the report grouped under it (report page only). */
  needsGroup?: boolean
}

export const CLOSE_REASONS: readonly CloseReason[] = [
  { value: 'not_reproducible', label: "Couldn't reproduce it" },
  { value: 'wont_fix', label: "Won't fix" },
  { value: 'working_as_intended', label: 'Works as intended' },
  { value: 'duplicate', label: 'Same as another report', needsGroup: true },
  { value: 'spam', label: 'Spam (reporter is not told)' },
  { value: 'false_alarm', label: 'Test or false alarm (nobody is told)' },
]

/**
 * "Anything to add?" in the close picker: optional words kept as a team note
 * with the close (server: PATCH `closed_note`, bulk `note`; it saves them as
 * "Why it was closed: …"). The reporter never sees it.
 */
export const CLOSE_NOTE_MAX = 1000

/** The PATCH field for the note, or nothing when it is blank. */
export function closeNoteField(note: string): Record<string, string> {
  const text = note.trim()
  return text ? { closed_note: text } : {}
}

/**
 * "Same as which report?": the other report's id, from a pasted id or console
 * link (…/reports/<id>), or null. The server groups the closed report under it
 * (PATCH `duplicate_of`), so a report the dedup never grouped can still close
 * as a duplicate (triage 2026-12-05: the picker said "group it first" and
 * nothing in the console could group a report).
 */
export function duplicateOfId(text: string, selfId?: string): string | null {
  const m = text.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)
  const id = m ? m[0].toLowerCase() : null
  return id && id !== selfId?.toLowerCase() ? id : null
}

/**
 * "Sample data": for a sample report only (the new project's sample bug, "Send a
 * test report", the demo seed), which says "dismiss it when you're done" and had no
 * fitting reason (user-walk 2026-12-06). Silent. The server refuses it on any other
 * report (`closedReasonAllowed`), so lists and the bulk bar never offer it.
 */
const SAMPLE_DATA_REASON: CloseReason = { value: 'sample_data', label: 'Sample data (nobody is told)' }

/** The report page's reasons: a sample report gets "Sample data" first. */
export function closeReasonsFor(isSample: boolean): readonly CloseReason[] {
  return isSample ? [SAMPLE_DATA_REASON, ...CLOSE_REASONS] : CLOSE_REASONS
}

/** Reasons a list or bulk close can offer without looking at each report. */
export const QUICK_CLOSE_REASONS: readonly CloseReason[] = CLOSE_REASONS.filter((r) => !r.needsGroup)

/**
 * The message the reporter gets, word for word, for the confirm dialog
 * (server copy: `_shared/reporter-copy.ts` → `closedReason`).
 */
const REPORTER_SEES: Record<string, string> = {
  not_reproducible: "We couldn't reproduce it. Reply if it happens again.",
  wont_fix: 'We decided not to change this.',
  working_as_intended: 'This is expected behaviour.',
}

/**
 * Close reasons that also archive the report's open Sentry issues (until they
 * escalate). Mirrors ARCHIVE_ON_CLOSE in
 * packages/server/supabase/functions/_shared/sentry-resolve-back.ts.
 */
const ARCHIVES_IN_SENTRY = new Set(['working_as_intended', 'wont_fix', 'false_alarm'])

/**
 * What closing does to the linked Sentry issue, for a report imported from
 * Sentry. "Couldn't reproduce" leaves the issue open on purpose (the error
 * may still be happening), which surprised owners who expected Sentry to
 * clear; saying so lets them pick "Works as intended" for noise.
 */
export function closeReasonSentryNotice(reason: string): string {
  return ARCHIVES_IN_SENTRY.has(reason)
    ? 'Sentry: the linked issue is archived until it gets worse.'
    : 'Sentry: the linked issue stays open. To archive it there too, pick "Works as intended", "Won\'t fix" or "Test or false alarm".'
}

/**
 * Reasons whose close tells nobody (server `silentClosedReason`) and "Same as another report",
 * whose notice is fixed ("we'll update you there"): no line to write for these.
 */
const NO_LINE_REASONS: ReadonlySet<string> = new Set(['spam', 'false_alarm', 'sample_data', 'accepted_risk', 'duplicate'])

/** Whether the close dialog asks what the reporter reads (close-notice.ts on the server). */
export function closeTakesReporterLine(reason: string): boolean {
  return !NO_LINE_REASONS.has(reason)
}

/**
 * The line the reporter reads by default for a reason, word for word what the widget shows in
 * English. A line left as it is goes out in the reporter's own language; an edited one, as written.
 */
export function defaultReporterLine(reason: string): string {
  return REPORTER_SEES[reason] ?? 'Closed.'
}

/** The longest reporter line (server CLOSE_LINE_MAX) and "Don't tell them, because …" (CLOSE_SILENT_WHY_MAX). */
export const REPORTER_LINE_MAX = 280
export const REPORTER_SILENT_WHY_MAX = 500

/**
 * What a person decided the reporter hears when closing without a fix (owner's review 2026-12-09,
 * P1-E: no end user's report closes in silence). Tell them one line, or say why not.
 */
export interface ReporterNoticeChoice {
  tell: boolean
  /** The line, prefilled with `defaultReporterLine` and editable. */
  line: string
  /** "Don't tell them, because …": required when `tell` is false. */
  why: string
}

export function reporterNoticeChoice(reason: string): ReporterNoticeChoice {
  return { tell: true, line: defaultReporterLine(reason), why: '' }
}

/** Ready to close: a line to send, or a reason not to. */
export function reporterNoticeReady(choice: ReporterNoticeChoice, reason: string): boolean {
  if (!closeTakesReporterLine(reason)) return true
  return choice.tell ? choice.line.trim().length > 0 : choice.why.trim().length > 0
}

/**
 * The PATCH / bulk fields: `reporter_line` only when the person changed the default (the default
 * goes out translated), `reporter_silent_why` when they chose not to tell.
 */
export function reporterNoticeFields(choice: ReporterNoticeChoice, reason: string): Record<string, string> {
  if (!closeTakesReporterLine(reason)) return {}
  if (!choice.tell) return { reporter_silent_why: choice.why.trim() }
  const line = choice.line.replace(/\s+/g, ' ').trim()
  return line && line !== defaultReporterLine(reason) ? { reporter_line: line } : {}
}

/** What closing tells the reporter(s), for the confirm dialog. */
export function closeReasonNotice(reason: string, count = 1): string {
  if (reason === 'spam') return count === 1 ? 'Closed as spam: the reporter is not told.' : 'Closed as spam: reporters are not told.'
  if (reason === 'sample_data') return 'Closed as sample data: nobody is told.'
  if (reason === 'false_alarm') return count === 1 ? 'Closed as a test or false alarm: nobody is told.' : 'Closed as tests or false alarms: nobody is told.'
  const who = count === 1 ? 'The reporter sees' : 'Each reporter sees'
  return `${who} “${REPORTER_SEES[reason] ?? 'Closed.'}”`
}
