/**
 * FILE: packages/server/supabase/functions/_shared/reporter-fix-notice.ts
 * PURPOSE: A reporter is told "fixed" when the fix is in the app, not when its
 *          PR merged (ADR 0131 N4: displays agree with reality).
 *
 * REGRESSION: until 8 Dec 2026 a merged fix told its reporter "The bug you
 * reported has been fixed! Tap to confirm it works for you." the moment the PR
 * merged (fix-merge.ts). The fix could be hours or days from production, so a
 * reporter who tapped through still saw the bug. Mushi already proved when a
 * fix is live (fix-live.ts, migration 20261202110000) but told nobody.
 *
 * Now:
 *   1. At merge or ship, the reporter hears `merged` ("We merged a fix for
 *      your report. We'll tell you once it's in the app."). Status `fixed`,
 *      `fixed_at`, the fixes_succeeded meter (`shipped_at`, ADR 0119), the
 *      24 h late-ship silence and the plugin events are unchanged.
 *   2. When fix-live records the fix live, fix-verifier's next tick sends
 *      `fixed` ("... is fixed in the app ...").
 *   3. An app that never reports a deploy never proves Live. A fix shipped
 *      7 days ago and still not seen live sends `fixed` worded for that
 *      ("A fix for your report was merged 7 days ago ...").
 *
 * Exactly one `fixed` per reporter: both paths use the dedupe key
 * `FIX_NOTICE_DEDUPE_KEY`. The unique indexes over (report, type, dedupe_key)
 * on reporter_notifications and (report, type, channel, dedupe_key) on
 * notification_deliveries make a second send a no-op, held review-mode rows
 * included (a null key would not be covered by the first index).
 *
 * Who is told (`planFixNotices`):
 *   - only a report whose reporter was sent `merged`: a reporter_notifications
 *     row in any status (sent, held, discarded), or a ledger row (a reporter
 *     with in-app updates off gets `in_app` skipped "in_app_off" and hears
 *     `fixed` by email / push). That carries over every rule the merge already applied: the
 *     24 h late-ship silence, ADR 0129's "merged, still open" findings, the
 *     reports merged before this change (they already heard the old `fixed`).
 *   - only while the report is still `fixed` / `resolved`: verified, reopened
 *     or dismissed since means the news is stale.
 *   - not when a release already told them (`fixed_release_id` set).
 *   - not when a `fixed` row already exists for the report (a person marked it
 *     fixed by hand after a reopen, say).
 *
 * Late silence for the live sighting: the live notice goes only while the
 * deploy that proved it live is at most 24 h old (LIVE_NOTICE_MAX_AGE_MS, the
 * same bound as fix-merge.ts's LATE_SHIP_UNMETERED_MS). A deploy found later (a
 * backfill, GitHub's compare down for days) is not announced on its own; the
 * 7-day notice then goes with the "in the app" wording, since it is true.
 * The 7-day notice is sent while the fix shipped 7 to 8 days ago; a sweep
 * that misses that whole day sends nothing rather than a stale message.
 *
 * Pure except `sweepReporterFixNotices`, which takes its reads and the send
 * as arguments: vitest imports this file directly.
 */

const HOUR = 3_600_000
const DAY = 24 * HOUR

/** A live sighting older than this is recorded but not announced. */
const LIVE_NOTICE_MAX_AGE_MS = 24 * HOUR
/** A shipped fix not seen live this long after ship is announced anyway, worded for that. */
const UNPROVEN_NOTICE_AFTER_MS = 7 * DAY
/** The window after UNPROVEN_NOTICE_AFTER_MS in which that notice may still go. */
const UNPROVEN_NOTICE_WINDOW_MS = DAY
/** The one key both `fixed` notices use, so a reporter gets one. */
export const FIX_NOTICE_DEDUPE_KEY = 'shipped'

type FixNoticeReason = 'live' | 'unproven'

/** The reporter-facing words of the `fixed` notice, per reason. */
export function fixNoticeMessage(reason: FixNoticeReason): string {
  return reason === 'live'
    ? 'The bug you reported is fixed in the app. Tap to confirm it works for you.'
    : 'A fix for your report was merged 7 days ago. Tap to tell us if it works for you.'
}

/** One shipped attempt, as the notice sweep reads it. */
export interface FixNoticeAttempt {
  id: string
  project_id: string
  report_id: string
  shipped_at: string | null
  live_at: string | null
}

/** The report fields the notice decision reads. @internal Exported for unit tests. */
export interface FixNoticeReport {
  id: string
  project_id: string
  status: string | null
  reporter_token_hash: string | null
  fixed_release_id: string | null
}

export interface FixNotice {
  projectId: string
  reportId: string
  reporterTokenHash: string
  reason: FixNoticeReason
}

/**
 * A `merged` / `fixed` already written for a candidate report: a
 * reporter_notifications row (sent, held, discarded) or a notification_deliveries
 * row (any channel). The ledger counts because a reporter with in-app updates
 * off has no reporter_notifications row, only `in_app` skipped "in_app_off".
 * @internal Exported for unit tests.
 */
export interface PriorNoticeRow {
  report_id: string
  notification_type: string
  /** Whose row it is: only the owner's `fixed` stops the owner's notice (a follower's copy may land first). */
  reporter_token_hash?: string | null
  /**
   * Only a row that reached the reporter (or an operator's decision on it)
   * counts as told: sent, held, discarded, or deferred to the digest. Pending,
   * failed and skipped are retried (a skipped "in_app_off" row is no delivery;
   * a retry of a terminal skip is a no-op in the ledger).
   */
  status?: string | null
}

const TOLD: ReadonlySet<string> = new Set(['sent', 'held', 'discarded', 'deferred'])

function ms(iso: string | null | undefined): number {
  const t = iso ? Date.parse(iso) : NaN
  return Number.isFinite(t) ? t : NaN
}

/**
 * Why an attempt may be announced now, or null.
 *   - live, within 24 h of the deploy that proved it: 'live';
 *   - 7 to 8 days after ship: 'live' when it was proven live meanwhile (a
 *     sighting found too late to announce on its own, say GitHub's compare was
 *     down for days), else 'unproven'. So a reporter told `merged` always hears
 *     `fixed` once, at the latest 8 days on.
 * @internal Exported for unit tests.
 */
export function fixNoticeReason(attempt: Pick<FixNoticeAttempt, 'shipped_at' | 'live_at'>, now: Date): FixNoticeReason | null {
  const nowMs = now.getTime()
  const live = ms(attempt.live_at)
  const isLive = Number.isFinite(live)
  if (isLive) {
    const liveAge = nowMs - live
    if (liveAge >= 0 && liveAge <= LIVE_NOTICE_MAX_AGE_MS) return 'live'
  }
  const shipped = ms(attempt.shipped_at)
  if (!Number.isFinite(shipped)) return null
  const age = nowMs - shipped
  if (age < UNPROVEN_NOTICE_AFTER_MS || age > UNPROVEN_NOTICE_AFTER_MS + UNPROVEN_NOTICE_WINDOW_MS) return null
  return isLive ? 'live' : 'unproven'
}

/**
 * The `fixed` notices to send now: one per report at most, after the gates in
 * the file header. Deterministic: reports are returned in attempt order.
 * @internal Exported for unit tests.
 */
export function planFixNotices(input: {
  attempts: readonly FixNoticeAttempt[]
  reports: readonly FixNoticeReport[]
  prior: readonly PriorNoticeRow[]
  now: Date
}): FixNotice[] {
  const reports = new Map(input.reports.map((r) => [r.id, r]))
  const merged = new Set<string>()
  const fixed = new Set<string>()
  const owners = new Map(input.reports.map((r) => [r.id, r.reporter_token_hash]))
  for (const row of input.prior) {
    if (row.notification_type === 'merged') merged.add(row.report_id)
    else if (
      row.notification_type === 'fixed' &&
      row.reporter_token_hash === owners.get(row.report_id) &&
      TOLD.has(row.status ?? '')
    ) fixed.add(row.report_id)
  }
  const byReport = new Map<string, FixNotice>()
  for (const a of input.attempts) {
    const reason = fixNoticeReason(a, input.now)
    if (!reason) continue
    const report = reports.get(a.report_id)
    if (!report || report.project_id !== a.project_id) continue
    if (report.status !== 'fixed' && report.status !== 'resolved') continue
    if (!report.reporter_token_hash) continue
    if (report.fixed_release_id) continue
    if (!merged.has(report.id) || fixed.has(report.id)) continue
    const prev = byReport.get(report.id)
    if (prev && prev.reason === 'live') continue
    byReport.set(report.id, { projectId: report.project_id, reportId: report.id, reporterTokenHash: report.reporter_token_hash, reason })
  }
  return [...byReport.values()]
}

export interface FixNoticeDeps {
  now: Date
  /** Shipped attempts whose live_at is at or after `sinceIso` (combined children included: they carry the lead's live_at). */
  readLiveAttempts: (sinceIso: string) => Promise<FixNoticeAttempt[]>
  /** Attempts shipped between `fromIso` and `toIso`, live or not (the 7-day notice). */
  readShippedAttempts: (fromIso: string, toIso: string) => Promise<FixNoticeAttempt[]>
  readReports: (reportIds: string[]) => Promise<FixNoticeReport[]>
  /** `merged` / `fixed` rows for these reports from reporter_notifications and notification_deliveries, any status. */
  readPriorNotices: (reportIds: string[]) => Promise<PriorNoticeRow[]>
  /** Send `fixed` to the reporter and the report's followers (deduped on FIX_NOTICE_DEDUPE_KEY). */
  send: (notice: FixNotice) => Promise<void>
}

export interface FixNoticeSummary {
  candidates: number
  sent: number
  live: number
  unproven: number
  failed: number
}

/**
 * One tick. Reads the attempts that may be announced, applies the gates and
 * sends. A failed send is retried next tick (the windows above are a day
 * long); a send that already happened is a no-op through the dedupe key.
 */
export async function sweepReporterFixNotices(deps: FixNoticeDeps): Promise<FixNoticeSummary> {
  const summary: FixNoticeSummary = { candidates: 0, sent: 0, live: 0, unproven: 0, failed: 0 }
  const nowMs = deps.now.getTime()
  const [live, weekOld] = await Promise.all([
    deps.readLiveAttempts(new Date(nowMs - LIVE_NOTICE_MAX_AGE_MS).toISOString()),
    deps.readShippedAttempts(
      new Date(nowMs - UNPROVEN_NOTICE_AFTER_MS - UNPROVEN_NOTICE_WINDOW_MS).toISOString(),
      new Date(nowMs - UNPROVEN_NOTICE_AFTER_MS).toISOString(),
    ),
  ])
  const attempts = [...live, ...weekOld]
  summary.candidates = attempts.length
  if (attempts.length === 0) return summary
  const reportIds = [...new Set(attempts.map((a) => a.report_id))]
  const [reports, prior] = await Promise.all([deps.readReports(reportIds), deps.readPriorNotices(reportIds)])
  for (const notice of planFixNotices({ attempts, reports, prior, now: deps.now })) {
    try {
      await deps.send(notice)
      summary.sent++
      if (notice.reason === 'live') summary.live++
      else summary.unproven++
    } catch {
      summary.failed++
    }
  }
  return summary
}

// ── The widget's "Fix merged · checking it's live" (GET /v1/reporter/reports) ──

/**
 * Where a fixed report's fix is, for the reporter's list. The newest shipped
 * attempt decides: a report fixed, reopened and fixed again by a new merge is
 * "checking" until the new fix is live, whatever the old one did.
 *   'live'      seen in a production deploy;
 *   'checking'  shipped less than 7 days ago, not seen live yet;
 *   'unproven'  shipped 7 or more days ago, never seen live (the 7-day notice
 *               went: the widget shows plain "Fixed" and asks);
 *   null        no shipped attempt (fixed by hand or by a release): the widget
 *               keeps its old wording.
 */
export type FixRollout = 'live' | 'checking' | 'unproven'

export function fixRollout(
  attempts: ReadonlyArray<Pick<FixNoticeAttempt, 'shipped_at' | 'live_at'>>,
  now: Date,
): FixRollout | null {
  let newest: Pick<FixNoticeAttempt, 'shipped_at' | 'live_at'> | null = null
  let newestShip = NaN
  for (const a of attempts) {
    const s = ms(a.shipped_at)
    if (Number.isFinite(s) && !(s <= newestShip)) {
      newestShip = s
      newest = a
    }
  }
  if (!newest) return null
  if (Number.isFinite(ms(newest.live_at))) return 'live'
  return now.getTime() - newestShip < UNPROVEN_NOTICE_AFTER_MS ? 'checking' : 'unproven'
}
