/**
 * FILE: packages/server/supabase/functions/_shared/close-notice.ts
 * PURPOSE: No end user's report closes in silence. Each close of an end user's report (status
 *          `dismissed`) either tells its reporter in one line, or records why it does not
 *          (owner's review 2026-12-09, P1-E: of 42 user reports closed without a fix, 20 told the
 *          reporter nothing; 17 of them were the 30-day expiry, which was silent by design).
 *
 * The rule (`decideCloseNotice`), for a report an end user wrote (`reporter_kind` end_user):
 *   - no reporter to reach (no reporter key)          → not told, reason `no_reporter`;
 *   - the app turned reporter updates off             → not told, reason `updates_off`;
 *   - a close reason that never tells (spam, a test or false alarm, sample data, an accepted
 *     risk, …: `silentClosedReason`)                  → not told, reason `silent_reason`;
 *   - a person chose "Don't tell them, because …"     → not told, reason `person`, with their words;
 *   - a person wrote the line                         → told, in their words (`wording: person`);
 *   - anything else (an API key, MCP, the CLI, Slack, a bulk close, a duplicate merge)
 *                                                     → told, the default line for the reason
 *     (`wording: default`; the widget shows it in the reporter's language).
 * The 30-day expiry never closes an end user's report (stuck-causes.ts planExpiry, 2026-12-30).
 * Any other reporter kind (the team, an agent, a machine) has nobody to tell: nothing is recorded.
 *
 * The decision is stored with the close, in the same update, as `custom_metadata.close_notice`
 * (CloseNoticeRecord), so a count of silent closes reads one field: `sent` false and `reason`.
 * `sent` true means a notice was written for the reporter: delivered, or held in the Outbox when
 * the app reviews reporter updates first (`held` then says so).
 *
 * Pure: no Deno or database imports.
 */

import { silentClosedReason } from './report-close-reasons.ts'
import { isReporterKind, reportedByPerson, reporterKindOf, type ReporterKindInput } from './reporter-kind.ts'

/** The longest reporter line a person may write (a notice, not a letter). */
export const CLOSE_LINE_MAX = 280
/** The longest "Don't tell them, because …". */
export const CLOSE_SILENT_WHY_MAX = 500

/** Who closed it. */
export type CloseBy = 'person' | 'bulk' | 'agent' | 'automatic'

/** Why a close told nobody. */
export type CloseSilentReason = 'no_reporter' | 'updates_off' | 'silent_reason' | 'person'

/** `custom_metadata.close_notice`. */
export type CloseNoticeRecord =
  | {
      sent: true
      /** `person`: the line below, word for word. `default`: the built-in line for the close reason. */
      wording: 'person' | 'default'
      /** The person's line; absent with the default wording. */
      line?: string
      /** The app reviews reporter updates first: the notice waits in the Outbox. */
      held?: boolean
      closed_reason: string | null
      by: CloseBy
      at: string
    }
  | {
      sent: false
      reason: CloseSilentReason
      /** The person's own words for `person`. */
      why?: string
      closed_reason: string | null
      by: CloseBy
      at: string
    }

/** What the caller asked for: a line, or not to tell, with why. Both absent is the default line. */
export interface CloseNoticeRequest {
  line?: string | null
  silentWhy?: string | null
}

/**
 * Read `reporter_line` and `reporter_silent_why` from a request body. One at most; each trimmed
 * and bounded. Absent or blank fields mean "use the default line".
 */
export function parseCloseNoticeRequest(body: unknown): { ok: true; value: CloseNoticeRequest } | { ok: false; message: string } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  const read = (key: string, max: number): { ok: true; value: string | null } | { ok: false; message: string } => {
    const v = b[key]
    if (v === undefined || v === null) return { ok: true, value: null }
    if (typeof v !== 'string') return { ok: false, message: `${key} must be text` }
    const t = v.replace(/\s+/g, ' ').trim()
    if (t.length > max) return { ok: false, message: `${key} is at most ${max} characters` }
    return { ok: true, value: t || null }
  }
  const line = read('reporter_line', CLOSE_LINE_MAX)
  if (!line.ok) return line
  const why = read('reporter_silent_why', CLOSE_SILENT_WHY_MAX)
  if (!why.ok) return why
  if (line.value && why.value) return { ok: false, message: 'Send reporter_line or reporter_silent_why, not both' }
  return { ok: true, value: { line: line.value, silentWhy: why.value } }
}

/** The report fields the rule reads. */
export interface CloseNoticeReport extends ReporterKindInput {
  /** Whether a reporter can be reached (reporterIsAddressable on reporter_token_hash). */
  addressable: boolean
}

/** Who wrote a `reports` row, as the rule reads it. */
export function reporterInputOf(row: { reporter_kind?: string | null; source?: string | null; custom_metadata?: unknown }): ReporterKindInput {
  const meta = (row.custom_metadata && typeof row.custom_metadata === 'object' ? row.custom_metadata : {}) as Record<string, unknown>
  const str = (v: unknown) => (typeof v === 'string' ? v : null)
  return { reporter_kind: row.reporter_kind ?? null, source: row.source ?? null, metadata_source: str(meta.source), filed_via: str(meta.filed_via) }
}

/** True for a report an end user of the app wrote: the reporter a close must answer. */
export function isEndUserReport(report: ReporterKindInput): boolean {
  return (isReporterKind(report.reporter_kind) ? report.reporter_kind : reporterKindOf(report)) === 'end_user'
}

/**
 * Whether whoever filed this report hears that its fix was merged and is asked if it works. Everybody
 * who wrote one does: a user of the app, a paid tester, a member of the team. An agent's finding or an
 * automatic capture has nobody to answer: until 2027-01-02 most of these questions went to agents, and
 * the few answers looked like nobody cared. Not known who filed it: told, never silence by mistake.
 */
export function hearsOfFix(row: Parameters<typeof reporterInputOf>[0]): boolean {
  return (!isReporterKind(row.reporter_kind) && !row.source) || reportedByPerson(reporterInputOf(row))
}

/**
 * Tell the reporter, or record why not; null for a report no end user wrote. Only for a close to
 * `dismissed`; a close as fixed tells the reporter through the fix notices (report-status-notify.ts).
 * `held` is filled by the caller once it knows the app's review mode.
 */
export function decideCloseNotice(input: {
  report: CloseNoticeReport
  closedReason: string | null
  request?: CloseNoticeRequest
  /** project_settings.reporter_notifications_enabled (true unless set false). */
  updatesOn: boolean
  /** project_settings.reporter_updates_mode is review: a sent notice is held. */
  reviewMode?: boolean
  by: CloseBy
  now: Date
}): CloseNoticeRecord | null {
  if (!isEndUserReport(input.report)) return null
  const base = { closed_reason: input.closedReason, by: input.by, at: input.now.toISOString() }
  if (!input.report.addressable) return { sent: false, reason: 'no_reporter', ...base }
  if (!input.updatesOn) return { sent: false, reason: 'updates_off', ...base }
  if (silentClosedReason(input.closedReason)) return { sent: false, reason: 'silent_reason', ...base }
  const why = input.request?.silentWhy?.trim()
  if (why) return { sent: false, reason: 'person', why, ...base }
  const line = input.request?.line?.trim()
  // A duplicate's notice is fixed: it names the report the reporter now follows.
  const own = line && input.closedReason !== 'duplicate' ? line : null
  return {
    sent: true,
    wording: own ? 'person' : 'default',
    ...(own ? { line: own } : {}),
    ...(input.reviewMode ? { held: true } : {}),
    ...base,
  }
}

/** The person's line to send verbatim, or null for the default wording / no notice. */
export function closeNoticeLine(record: CloseNoticeRecord | null | undefined): string | null {
  return record && record.sent && record.wording === 'person' && record.line ? record.line : null
}

/** False when the record says the reporter is not told (the notifier then sends nothing). */
export function closeNoticeTells(record: CloseNoticeRecord | null | undefined): boolean {
  return !record || record.sent
}

/** `custom_metadata` with the record in it; other keys untouched. */
export function withCloseNotice(meta: unknown, record: CloseNoticeRecord | null): Record<string, unknown> | undefined {
  if (!record) return undefined
  const base = meta && typeof meta === 'object' && !Array.isArray(meta) ? (meta as Record<string, unknown>) : {}
  return { ...base, close_notice: record }
}
