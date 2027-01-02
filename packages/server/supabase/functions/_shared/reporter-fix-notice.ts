/**
 * FILE: packages/server/supabase/functions/_shared/reporter-fix-notice.ts
 * PURPOSE: A reporter hears about a fix when it is in the app, not when its
 *          PR merged (ADR 0131 N4: displays agree with reality). Neither
 *          notice says "fixed": only the reporter's "it works" (or another
 *          E4 route) confirms that (ADR 0139, D14). The type stays `fixed`.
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
 *      `fixed` ("A fix is now in the app — does it work for you?").
 *   3. An app that never reports a deploy never proves Live. A fix shipped
 *      7 days ago and still not seen live sends `fixed` worded for that
 *      ("A fix for your report was merged 7 days ago ...").
 *
 * A report from a phone app (phone-update.ts) goes by phone updates, not by the web deploy in
 * `live_at`: 2 needs an update for its platform that contains the merge, else 3 applies.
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
 *     or dismissed since means the news is stale. Except a `verified` that
 *     fix-verifier wrote from an acceptance check or a quiet signal
 *     (`resolution.kind` acceptance / signal, live-proof.ts) that the reporter
 *     has not confirmed: "fixed in the app, tap to confirm" is still news.
 *   - only people (close-notice.ts hearsOfFix). When an agent filed the report, the people who follow
 *     it are told and the agent is not.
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

import { hearsOfFix } from './close-notice.ts'
import { reportPhonePlatform, updatesAfter, type PhoneUpdate } from './phone-update.ts'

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

/**
 * Each reopening starts a new round of `merged`, `fixed`, `dismissed` and `reopened`: they carry the
 * report's reopened_at, so the ledger sends each once per round. A report never reopened keeps `base`.
 */
export function roundKey(base: string | null, reopenedAt: string | null | undefined): string | null {
  const at = ms(reopenedAt)
  return Number.isFinite(at) ? `${base ?? 'round'}:${at}` : base
}

/** A notice from before the last reopening belongs to an earlier round. False when either date is missing or unreadable. */
export function fromEarlierRound(createdAt: string | null | undefined, reopenedAt: string | null | undefined): boolean {
  return ms(createdAt) < ms(reopenedAt)
}

type FixNoticeReason = 'live' | 'unproven'

/** The reporter-facing words of the `fixed` notice, per reason. */
export function fixNoticeMessage(reason: FixNoticeReason): string {
  // The same words as the reporter's timeline entry for it (reporter-copy.ts fixed_live / fixed_unproven).
  return reason === 'live'
    ? 'A fix is now in the app — does it work for you?'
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
  /** `resolution.kind` tells an automatic `verified` (acceptance, signal) from a person's. */
  custom_metadata?: unknown
  /** Set once the reporter confirmed it themselves. */
  verified_at?: string | null
  /** The last reopening: only what was said after it counts for this round. */
  reopened_at?: string | null
  /** Says whether it came from a phone app. */
  environment?: unknown
  /** Who filed it (close-notice.ts hearsOfFix). */
  reporter_kind?: string | null
  source?: string | null
}

/**
 * `verified` by fix-verifier from an acceptance check or a quiet signal (live-proof.ts), and the
 * reporter has not confirmed it themselves (`verified_at`, stamped by their "it works"). To the
 * reporter such a report is still fixed and waiting for their answer: the widget must not read
 * "You confirmed the fix", and "Yes, it works" must still count (ADR 0139).
 */
export function awaitsReporterConfirmation(report: { status?: string | null; custom_metadata?: unknown; verified_at?: string | null }): boolean {
  if (report.status !== 'verified' || report.verified_at) return false
  const kind = (report.custom_metadata as { resolution?: { kind?: unknown } } | null | undefined)?.resolution?.kind
  return kind === 'acceptance' || kind === 'signal'
}

/** Statuses a reopened report passes through on its way to a new fix: the reporter's "Looking into it again". */
const BACK_FOR_REVIEW: ReadonlySet<string> = new Set(['classified', 'triaged', 'grouped'])

/**
 * The status a reporter sees: an automatic `verified` they have not confirmed reads `fixed`, and a
 * reopened report Mushi Mushi handed back for a new look (a new fix closed, or waiting for one)
 * still reads `reopened`, as the bug page's header says Came back (review r3 P1-1: the header said
 * Live, the reporter "Looking into it", the fix trail "folded into #1418").
 */
export function reporterFacingStatus<T extends string | null>(report: { status: T; custom_metadata?: unknown; verified_at?: string | null; reopened_at?: string | null }): T | 'fixed' | 'reopened' {
  if (awaitsReporterConfirmation(report)) return 'fixed'
  if (report.reopened_at && BACK_FOR_REVIEW.has(String(report.status ?? '').toLowerCase())) return 'reopened'
  return report.status
}

export interface FixNotice {
  projectId: string
  reportId: string
  reporterTokenHash: string
  reason: FixNoticeReason
  reopenedAt?: string | null
  /** No person filed the report: only its followers are told. */
  followersOnly?: boolean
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
  created_at?: string | null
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
  /** Every shipped attempt of the reopened reports, live or not. */
  newer?: ReadonlyArray<Pick<FixNoticeAttempt, 'report_id' | 'shipped_at'>>
  now: Date
}): FixNotice[] {
  const reports = new Map(input.reports.map((r) => [r.id, r]))
  const merged = new Set<string>()
  const fixed = new Set<string>()
  const owners = new Map(input.reports.map((r) => [r.id, r.reporter_token_hash]))
  const nobody = new Set(input.reports.filter((r) => !hearsOfFix(r)).map((r) => r.id))
  for (const row of input.prior) {
    if (fromEarlierRound(row.created_at, reports.get(row.report_id)?.reopened_at)) continue
    // An agent's own rows, from before only people were told, neither open nor close anything.
    const own = row.reporter_token_hash === owners.get(row.report_id)
    if (own && nobody.has(row.report_id)) continue
    if (row.notification_type === 'merged') merged.add(row.report_id)
    else if (
      row.notification_type === 'fixed' &&
      (own || nobody.has(row.report_id)) &&
      TOLD.has(row.status ?? '')
    ) fixed.add(row.report_id)
  }
  const byReport = new Map<string, FixNotice>()
  for (const a of input.attempts) {
    const reason = fixNoticeReason(a, input.now)
    if (!reason) continue
    const report = reports.get(a.report_id)
    if (!report || report.project_id !== a.project_id) continue
    // Reopened, and a newer fix shipped since: that one is the news, not this one.
    if (input.newer?.some((n) => n.report_id === a.report_id && ms(n.shipped_at) > ms(report.reopened_at) && ms(n.shipped_at) > ms(a.shipped_at))) continue
    if (report.status !== 'fixed' && report.status !== 'resolved' && !awaitsReporterConfirmation(report)) continue
    if (!report.reporter_token_hash) continue
    if (report.fixed_release_id) continue
    if (!merged.has(report.id) || fixed.has(report.id)) continue
    const prev = byReport.get(report.id)
    if (prev && prev.reason === 'live') continue
    byReport.set(report.id, { projectId: report.project_id, reportId: report.id, reporterTokenHash: report.reporter_token_hash, reason, ...(report.reopened_at ? { reopenedAt: report.reopened_at } : {}), ...(nobody.has(report.id) ? { followersOnly: true } : {}) })
  }
  return [...byReport.values()]
}

export interface FixNoticeDeps {
  now: Date
  /** Shipped attempts whose live_at is at or after `sinceIso` (combined children included: they carry the lead's live_at). */
  readLiveAttempts: (sinceIso: string) => Promise<FixNoticeAttempt[]>
  /** Attempts shipped between `fromIso` and `toIso`, live or not (the 7-day notice), of these projects when given. */
  readShippedAttempts: (fromIso: string, toIso: string, projectIds?: string[]) => Promise<FixNoticeAttempt[]>
  /** Phone updates since `sinceIso`, oldest first. */
  readPhoneUpdates: (sinceIso: string) => Promise<PhoneUpdate[]>
  /** When the first of these updates that contains the fix went out; null while none is proven. */
  firstUpdateWithFix: (attempt: FixNoticeAttempt, updates: PhoneUpdate[]) => Promise<string | null>
  readReports: (reportIds: string[]) => Promise<FixNoticeReport[]>
  readShippedOf: (reportIds: string[]) => Promise<Array<Pick<FixNoticeAttempt, 'report_id' | 'shipped_at'>>>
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
  const windowStart = new Date(nowMs - UNPROVEN_NOTICE_AFTER_MS - UNPROVEN_NOTICE_WINDOW_MS).toISOString()
  const [live, weekOld, updates] = await Promise.all([
    deps.readLiveAttempts(new Date(nowMs - LIVE_NOTICE_MAX_AGE_MS).toISOString()),
    deps.readShippedAttempts(windowStart, new Date(nowMs - UNPROVEN_NOTICE_AFTER_MS).toISOString()),
    deps.readPhoneUpdates(windowStart),
  ])
  // A phone update can follow the web deploy by days: the fixes of an app that has a new one are read again.
  const updated = [...new Set(updates.filter((u) => ms(u.at) >= nowMs - LIVE_NOTICE_MAX_AGE_MS).map((u) => u.projectId))]
  const inUpdate = updated.length ? await deps.readShippedAttempts(windowStart, deps.now.toISOString(), updated) : []
  const attempts = [...new Map([...live, ...weekOld, ...inUpdate].map((a) => [a.id, a])).values()]
  summary.candidates = attempts.length
  if (attempts.length === 0) return summary
  const reportIds = [...new Set(attempts.map((a) => a.report_id))]
  const [reports, prior] = await Promise.all([deps.readReports(reportIds), deps.readPriorNotices(reportIds)])
  const reopened = reports.filter((r) => r.reopened_at).map((r) => r.id)
  const newer = reopened.length ? await deps.readShippedOf(reopened) : []
  // For a phone report "live" is its phone update. Taken from the newest one first, so GitHub is
  // asked only about fixes that would be announced.
  const phones = new Map(reports.map((r) => [r.id, reportPhonePlatform(r.environment)]))
  const updatesFor = (a: FixNoticeAttempt) => updatesAfter(updates, a.project_id, phones.get(a.report_id)!, a.shipped_at)
  const guess = attempts.map((a) => (phones.get(a.report_id) ? { ...a, live_at: updatesFor(a).at(-1)?.at ?? null } : a))
  const due = new Set(planFixNotices({ attempts: guess, reports, prior, newer, now: deps.now }).map((n) => n.reportId))
  const known = await Promise.all(
    guess.map(async (a) => (a.live_at && phones.get(a.report_id) && due.has(a.report_id) ? { ...a, live_at: await deps.firstUpdateWithFix(a, updatesFor(a)).catch(() => null) } : a)),
  )
  for (const notice of planFixNotices({ attempts: known, reports, prior, newer, now: deps.now })) {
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
 *   null        no shipped attempt and nobody marked it fixed (a release did): the widget keeps its
 *               old wording. A person who closes it as fixed is asked to check the app first, so
 *               theirs reads 'live', never "coming in the next update" for good (2026-12-30).
 */
export type FixRollout = 'live' | 'checking' | 'unproven'

export function fixRollout(
  attempts: ReadonlyArray<Pick<FixNoticeAttempt, 'shipped_at' | 'live_at'>>,
  now: Date,
  /** A report from a phone app: `live_at` is the web deploy, so only a "now in the app" notice sent since the fix shipped says it is there. */
  phone?: { toldInAppAt: string | null } | null,
  byPerson = false,
): FixRollout | null {
  const newest = newestShipped(attempts)
  if (!newest) return byPerson ? 'live' : null
  if (phone ? ms(phone.toldInAppAt) >= ms(newest.shipped_at) : Number.isFinite(ms(newest.live_at))) return 'live'
  return now.getTime() - ms(newest.shipped_at) < UNPROVEN_NOTICE_AFTER_MS ? 'checking' : 'unproven'
}

/**
 * `fixRollout`'s `phone` for a report: null for a website, else when its reporter was last told the
 * fix is in the app. The rows are that reporter's sent notices.
 */
export function phoneRollout(environment: unknown, sent: ReadonlyArray<{ notification_type: string; payload?: unknown; created_at: string }>): { toldInAppAt: string | null } | null {
  if (!reportPhonePlatform(environment)) return null
  const told = sent.filter((n) => n.notification_type === 'fixed' && (n.payload as { fixReason?: unknown } | null)?.fixReason === 'live').map((n) => n.created_at)
  return { toldInAppAt: told.sort().at(-1) ?? null }
}

/** A person marked it fixed: their `fixed` notice names no reason ('live' and 'unproven' are worked out here). */
export function markedFixed(sent: ReadonlyArray<{ notification_type: string; payload?: unknown }>): boolean {
  return sent.some((n) => n.notification_type === 'fixed' && !(n.payload as { fixReason?: unknown } | null)?.fixReason)
}

/** The attempt with the latest `shipped_at`, or null when none shipped. */
function newestShipped<T extends Pick<FixNoticeAttempt, 'shipped_at'>>(attempts: ReadonlyArray<T>): T | null {
  let newest: T | null = null
  let newestShip = NaN
  for (const a of attempts) {
    const s = ms(a.shipped_at)
    if (Number.isFinite(s) && !(s <= newestShip)) {
      newestShip = s
      newest = a
    }
  }
  return newest
}

/** The PR fields `reporterFixUrl` reads from a shipped attempt. */
export interface FixLinkAttempt {
  shipped_at: string | null
  pr_url: string | null
  pr_state: string | null
  merged_at: string | null
  merged_via_pr_url: string | null
}

/** A plain GitHub pull request page: no query, no fragment, nothing else. Captures owner and repo. */
const GITHUB_PR_URL_RE = /^https:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100})\/pull\/\d{1,9}$/
/** A connected repo URL (project_repos.repo_url, project_settings.github_repo_url); same shape as github.ts. */
const GITHUB_REPO_URL_RE = /^https?:\/\/(?:www\.)?github\.com\/([^/\s]+)\/([^/\s#?]+?)(?:\.git)?\/?$/i

/**
 * `owner/repo` (lower case) for each GitHub repo URL; the rest are skipped.
 * The allow-list `reporterFixUrl` checks a PR against.
 */
export function githubRepoKeys(urls: ReadonlyArray<string | null | undefined>): Set<string> {
  const out = new Set<string>()
  for (const url of urls) {
    const m = url ? GITHUB_REPO_URL_RE.exec(url.trim()) : null
    if (m) out.add(`${m[1]}/${m[2]}`.toLowerCase())
  }
  return out
}

/**
 * The link to the change that fixed a report, for the reporter's My reports
 * (plan A2, §I.5). The newest shipped attempt decides, as in `fixRollout`:
 *   - its own PR, when that PR merged;
 *   - else the PR it shipped through (`merged_via_pr_url`): the fix's own PR
 *     was closed because a batch or release PR carried the change;
 *   - else null (fixed by hand, a URL that is not a GitHub PR page, or a PR in
 *     a repo that is not one of the project's: `repos`, from githubRepoKeys).
 * Only a URL matching GITHUB_PR_URL_RE is returned, never an id, branch or
 * commit. Whether the host repo is public is not known here: on a private repo
 * the reporter sees GitHub's sign-in or 404 page.
 */
export function reporterFixUrl(attempts: ReadonlyArray<FixLinkAttempt>, repos: ReadonlySet<string>): string | null {
  const newest = newestShipped(attempts)
  if (!newest) return null
  const ownMerged = Boolean(newest.merged_at) || newest.pr_state === 'merged'
  const candidates = ownMerged ? [newest.pr_url, newest.merged_via_pr_url] : [newest.merged_via_pr_url]
  for (const url of candidates) {
    const m = typeof url === 'string' ? GITHUB_PR_URL_RE.exec(url) : null
    if (m && repos.has(`${m[1]}/${m[2]}`.toLowerCase())) return url
  }
  return null
}
