/**
 * FILE: apps/admin/src/lib/reportsListFilters.ts
 * PURPOSE: The /reports filter vocabulary in one place: what each chip,
 *          select and KPI tile sends, what it is called, and how its count is
 *          read, so a count always equals the list it opens (2026-10-04
 *          console audit, group B). Server twin:
 *          packages/server/supabase/functions/_shared/report-list-filters.ts.
 */

import { REPORT_SOURCE_FILTER_OPTIONS } from './reportSourceKind'
import { ORIGIN_FILTER_OPTIONS } from './reportOrigin'
import { CAME_BACK_WORD, DONE_STATUS_HINT, DONE_STATUS_WORDS } from './doneWords'

/** Stats shape from GET /v1/admin/stats that the quick-filter chips read. */
export interface ReportStatusStats {
  total?: number
  /** Reports still waiting on a decision — the `open` chip. */
  openCount?: number
  /** Stored statuses folded into the canonical buckets (pending/submitted → new). */
  byStatus?: Record<string, number>
  bySeverity?: Record<string, number>
  /** Open bugs by severity (server _shared/open-bugs.ts): the rows the Open chip lists. Absent from an older API. */
  bySeverityOpen?: Record<string, number>
}

/**
 * Chip counts from the list itself (GET /v1/admin/reports?facets=1): the same
 * filters as the rows, status and severity lifted, so a chip counts what its
 * click lists. `hiddenTest`: test, seed and sample reports the list left out
 * under the current status (it shows them only under "From: Test").
 */
export interface ReportListFacets extends ReportStatusStats {
  hiddenTest?: number
  /** Rows under the active status, by where they came from (server reportSourceKindOf). Absent from an older API. */
  bySourceKind?: Record<string, number>
}

/**
 * The true line under the Bugs title, from the list's own rows under the
 * active status: "0 from people · 2 from Sentry · 11 from checks and
 * backlog". Re-check 2026-12-01 night: the subtitle said "Bugs your users ran
 * into" over a list where 10 of 15 were backlog items and none came from a
 * person. Null before the counts load (or from an older API).
 * @internal Exported for tests.
 */
export function bugsSourceLine(bySourceKind: Record<string, number> | null | undefined): string | null {
  if (!bySourceKind) return null
  const n = (k: string) => bySourceKind[k] ?? 0
  // Said as where THESE bugs came from, and "reported by people" (not "affected"): read as covering every bug, or
  // as "no person was affected", it contradicted a card's "1 person" (Screens check 2026-12-05).
  const parts = [`${n('user')} reported by people`, `${n('sentry')} from Sentry`, `${n('check') + n('backlog')} from checks and backlog`]
  const other = n('alarm') + n('task')
  if (other > 0) parts.push(`${other} from alarms and setup tasks`)
  if (n('update') > 0) parts.push(`${n('update')} library ${n('update') === 1 ? 'update' : 'updates'}`)
  if (n('test') > 0) parts.push(`${n('test')} test`)
  const total = Object.values(bySourceKind).reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0)
  // Nothing listed: "Of the 0 bugs listed: 0 ... 0 ... 0" was all a new developer read above
  // "No open bugs" (live walk 2026-12-05). The subtitle's plain sentence stands in.
  if (total === 0) return null
  return `Of the ${total} ${total === 1 ? 'bug' : 'bugs'} listed: ${parts.join(' · ')}`
}

/**
 * The Bugs page's subtitle, never a claim that people ran into them. Where the bugs came from is
 * counted in the From filter (ReportsFilterBar), so the subtitle keeps only how the list is ranked.
 */
export function bugsPurpose(bySourceKind: Record<string, number> | null | undefined): string {
  const line = bugsSourceLine(bySourceKind)
  // Fix first ranks bugs people ran into before check findings, then by how the experience
  // broke and how many people it reached (lib/fixFirst.ts, ADR 0139 §5). "Worst first" alone
  // sent readers looking for the one High check finding at the top (scorecard 2026-12-02).
  const lead = "Fix first lists bugs people ran into before check findings, numbers that don't agree and lost money or data first. Open one to see the proof and fix it."
  return line ? lead : `Bugs in your app. ${lead}`
}

/**
 * What the Open chip adds up to, and what it leaves out. Re-check 2026-12-01
 * night: "Classified 14 + Fixing 3 + Reopened 1 = 18, but Open shows 15".
 * Open is every bug still waiting on a decision; a bug being fixed waits on
 * its fix, so it is counted apart. Null when there is nothing to explain.
 */
function joinParts(xs: string[]): string {
  return xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`
}

export function openChipNote(facets: Pick<ReportListFacets, 'openCount' | 'byStatus' | 'bySourceKind'> | null | undefined, status = 'open', source = ''): string | null {
  if (!facets || facets.openCount == null) return null
  const by = facets.byStatus ?? {}
  const parts = (
    [
      ['New', (by.new ?? 0) + (by.queued ?? 0)],
      ['Sorted', by.classified ?? 0],
      [CAME_BACK_WORD, by.reopened ?? 0],
    ] as const
  ).filter(([, v]) => v > 0)
  const fixing = by.fixing ?? 0
  // The counts by source are of the rows under the active tab; with a source picked they say nothing about the others.
  const updates = status === 'open' && !source ? (facets.bySourceKind?.update ?? 0) : 0
  if (fixing === 0 && parts.length <= 1 && updates === 0) return null
  // Plain sentences, not an equation ("Open 53 = Classified 53. Fixing 3 is not in Open",
  // scorecard 2026-12-02). A single part restates the chip, so it is left out.
  const made = parts.length > 1 ? `Open ${facets.openCount}: ${joinParts(parts.map(([l, v]) => `${v} ${l.toLowerCase()}`))}.` : ''
  const apart = fixing > 0 ? `${fixing} ${fixing === 1 ? 'bug has' : 'bugs have'} a fix under way, so ${fixing === 1 ? 'it is' : 'they are'} under Fixing, not Open.` : ''
  const beside = updates > 0 ? `${updates} library ${updates === 1 ? 'update is' : 'updates are'} not counted: pick Library updates under From.` : ''
  return [made, apart, beside].filter(Boolean).join(' ')
}

/**
 * The counts the chips show: the list's own facets when the server sent them,
 * else /v1/admin/stats (every report, no filter but the app). Before
 * 2026-12-01 they were always the latter, so no chip followed "From".
 */
export function chipStats(facets: ReportListFacets | null | undefined, stats: ReportStatusStats | null): ReportStatusStats | null {
  return facets ?? stats
}

/** "3 test reports hidden", when the list left some out and "From: Test" is not on. */
export function hiddenTestNote(facets: ReportListFacets | null | undefined, source: string): string | null {
  const n = facets?.hiddenTest ?? 0
  if (n <= 0 || source === 'test') return null
  return `${n} test report${n === 1 ? '' : 's'} hidden`
}

/**
 * ADR 0075 §10: an app with no real report yet lists its test and sample
 * reports (the server sets `testFallback`), with this one line above them.
 * They count nowhere: every chip still reads the real-only facets.
 */
const SAMPLE_LIST_NOTE = 'This is a sample bug, so you can see what a diagnosis looks like.'

export function sampleListNote(testFallback: boolean | null | undefined, rows = 1): string | null {
  if (!testFallback) return null
  // "This is a sample bug" stood over seven rows, beside tabs that said 0 (walk of 2026-12-27).
  return rows === 1 ? SAMPLE_LIST_NOTE : 'These are test and sample bugs. The numbers above count only real ones.'
}

/**
 * Which rows the severity chips count, and the word that says so. Under the
 * Open chip (the list's default) they count open bugs, the rows a click
 * then lists and Home's open-bug bar counts; otherwise every status, said
 * as "Any status:". Before 2026-12-01 they always counted every status:
 * "High 145" over an Open list of 34 High bugs.
 */
export function severityChipScope(status: string, stats: Pick<ReportStatusStats, 'bySeverity' | 'bySeverityOpen'> | null): { label: string; counts: Record<string, number> } {
  if (status === 'open' && stats?.bySeverityOpen) return { label: 'Open:', counts: stats.bySeverityOpen }
  return { label: 'Any status:', counts: stats?.bySeverity ?? {} }
}

/**
 * Chip count for a status filter — the rows `GET /v1/admin/reports?status=`
 * lists. `status=new` lists new + queued (+ pending/submitted, which the stats
 * route already folds into `new`), so the New chip adds queued.
 */
export function statusChipCount(value: string, stats: ReportStatusStats): number {
  const byStatus = stats.byStatus ?? {}
  if (value === '') return stats.total ?? 0
  if (value === 'open') return stats.openCount ?? 0
  if (value === 'new') return (byStatus.new ?? 0) + (byStatus.queued ?? 0)
  return byStatus[value] ?? 0
}

/**
 * Status quick chips — the list's only status filter (the Status select was
 * dropped as a duplicate). `active` stays reachable from the severity tiles.
 */
export const STATUS_CHIPS: ReadonlyArray<{
  value: string
  label: string
  tone: 'default' | 'warn' | 'info' | 'brand' | 'ok'
  /** Hover text when the word cannot carry the rule (ADR 0139: Live is not Confirmed). */
  hint?: string
}> = [
  { value: '', label: 'All', tone: 'default' },
  // Everything still waiting on a decision — what the dashboard's Bug queue
  // previews and its "View backlog" link opens.
  // Counts are not warnings: amber "Open"/"New" and a violet "Classified"
  // (violet = selection) misstated plain buckets (R2 sweep 2026-11-18).
  { value: 'open', label: 'Open', tone: 'default' },
  { value: 'new', label: 'New', tone: 'default' },
  { value: 'classified', label: 'Sorted', tone: 'default' },
  { value: 'fixing', label: 'Fixing', tone: 'info' },
  // ADR 0139: "Live N / Confirmed M", never "Fixed": only a verified bug is proved to work.
  { value: 'fixed', label: DONE_STATUS_WORDS.fixed, tone: 'ok', hint: DONE_STATUS_HINT.fixed },
  { value: 'verified', label: DONE_STATUS_WORDS.verified, tone: 'ok', hint: DONE_STATUS_HINT.verified },
  { value: 'reopened', label: CAME_BACK_WORD, tone: 'warn' },
  { value: 'dismissed', label: 'Dismissed', tone: 'default' },
]

/**
 * Parts of Open that are a filter under More, not a tab. Reopened is a part too, but it keeps its tab: a
 * bug that came back is never hidden in a menu.
 */
export const OPEN_PARTS: readonly string[] = ['new', 'classified']

/**
 * Whether a status chip is worth showing. "Verified 0" / "Reopened 0" were
 * chips for empty buckets on every visit (R2 sweep 2026-11-18). All and Open
 * always show (Open is the default list), and so does the active chip, so a
 * filter in use can always be turned off. Before the counts load, show all.
 */
export function statusChipShown(value: string, active: boolean, stats: ReportStatusStats | null): boolean {
  if (value === '' || value === 'open' || active || !stats) return true
  return statusChipCount(value, stats) > 0
}

/**
 * The list opens on Open (still waiting on a decision): fixed and dismissed
 * bugs mixed in with the open ones by default (R2 sweep 2026-11-18). The URL
 * carries `status=all` for every bug; no `status` param is the default.
 * Internally '' still means "every status".
 */
export const DEFAULT_REPORT_STATUS = 'open'

export function resolveStatusParam(raw: string | null): string {
  if (raw === null || raw === '') return DEFAULT_REPORT_STATUS
  if (raw === 'all') return ''
  return raw
}

/** The URL value for a status filter: the default is no param, every status is `all`. */
export function statusParamValue(status: string): string | null {
  if (status === DEFAULT_REPORT_STATUS) return null
  if (status === '') return 'all'
  return status
}

/**
 * Severity quick chips — the list's only severity filter. Values are stored
 * severities (critical | high | medium | low); the second chip used to send
 * `major`, which no report has.
 */
export const SEVERITY_CHIPS: ReadonlyArray<{ value: string; label: string; tone: 'warn' | 'danger' | 'info' | 'default' }> = [
  { value: 'critical', label: 'Critical', tone: 'danger' },
  { value: 'high', label: 'High', tone: 'warn' },
  { value: 'medium', label: 'Medium', tone: 'info' },
  { value: 'low', label: 'Low', tone: 'default' },
]

const STATUS_FILTER_LABELS: Record<string, string> = {
  open: 'Open (needs a decision)',
  active: 'Not dismissed',
  unresolved: 'Still open',
  new: 'New',
  queued: 'Queued',
  classified: 'Sorted',
  fixing: 'Fixing',
  fixed: DONE_STATUS_WORDS.fixed,
  verified: DONE_STATUS_WORDS.verified,
  reopened: CAME_BACK_WORD,
  dismissed: 'Dismissed',
}

export function statusFilterLabel(value: string): string {
  return STATUS_FILTER_LABELS[value] ?? value
}

/**
 * Platform filter. The server matches the values SDKs really send
 * (React Native `ios`/`android`, browser `iPhone`/`Win32`/`MacIntel`, Sentry
 * `javascript`); "Web" also matches anything the web SDK stamped.
 */
export const PLATFORM_FILTER_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'ios', label: 'iOS' },
  { value: 'android', label: 'Android' },
  { value: 'web', label: 'Web' },
  { value: 'macos', label: 'macOS' },
  { value: 'windows', label: 'Windows' },
  { value: 'linux', label: 'Linux' },
]

/**
 * SDK filter. Only these two packages stamp reports: the React, Vue,
 * Svelte, Angular and Capacitor wrappers all report as the web SDK.
 */
export const SDK_FILTER_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: '@mushi-mushi/web', label: 'Web SDK (React, Vue, Capacitor…)' },
  { value: '@mushi-mushi/react-native', label: 'React Native' },
]

const SDK_FILTER_ALIASES: Record<string, string> = {
  // The one-package install (`mushi-mushi`) still reports as the web SDK.
  'mushi-mushi': '@mushi-mushi/web',
  '@mushi-mushi/react': '@mushi-mushi/web',
  '@mushi-mushi/vue': '@mushi-mushi/web',
  '@mushi-mushi/svelte': '@mushi-mushi/web',
  '@mushi-mushi/angular': '@mushi-mushi/web',
  '@mushi-mushi/capacitor': '@mushi-mushi/web',
}

/**
 * URL filter values the list can apply. Old saved views and bookmarks carry
 * SDK values the console no longer offers (React, Capacitor: both report as
 * the web SDK) or values that never existed; an unknown one is dropped
 * rather than sent, so a stale link still opens a list instead of an error.
 */
export function sanitizeListFilters(raw: { platform: string; sdkPackage: string; days: string; origin?: string; source?: string }): {
  platform: string
  sdkPackage: string
  days: string
  origin: string
  source: string
} {
  const platform = PLATFORM_FILTER_OPTIONS.some((o) => o.value === raw.platform) ? raw.platform : ''
  const sdk = SDK_FILTER_ALIASES[raw.sdkPackage] ?? raw.sdkPackage
  const sdkPackage = SDK_FILTER_OPTIONS.some((o) => o.value === sdk) ? sdk : ''
  const n = Number(raw.days)
  const days = raw.days && Number.isInteger(n) && n >= 1 && n <= 90 ? String(n) : ''
  const origin = ORIGIN_FILTER_OPTIONS.some((o) => o.value === raw.origin) ? raw.origin! : ''
  const source = REPORT_SOURCE_FILTER_OPTIONS.some((o) => o.value === raw.source) ? raw.source! : ''
  return { platform, sdkPackage, days, origin, source }
}

export function optionLabel(options: ReadonlyArray<{ value: string; label: string }>, value: string): string {
  return options.find((o) => o.value === value)?.label ?? value
}

/**
 * URL params a severity KPI tile sets: the tile counts non-dismissed reports
 * of that severity created in the last `windowDays` (severity-stats route),
 * so the list it opens applies exactly those three filters. `null` clears.
 */
export function kpiTileFilter(
  severity: string | null,
  windowDays: number,
  current: { status: string; days: string } = { status: '', days: '' },
): Record<'severity' | 'days' | 'status', string> {
  // The tile counts what is still open, so it opens that list.
  if (severity) return { severity, days: String(windowDays), status: 'unresolved' }
  // Clearing the tile removes only what the tile set; a status or window
  // the user picked afterwards stays.
  return {
    severity: '',
    status: current.status === 'unresolved' || current.status === 'active' ? '' : current.status,
    days: current.days === String(windowDays) ? '' : current.days,
  }
}

/** Default direction on a column's first click. Severity: worst first. */
export function defaultSortDir(field: string): 'asc' | 'desc' {
  return field === 'created_at' || field === 'severity' ? 'desc' : 'asc'
}

/**
 * Link to every report from this report's reporter, or null when it has
 * none (integration and Sentry imports). Identified users filter by the
 * durable end_users FK; anonymous reporters by the per-device token hash.
 * Every status (`status=all`): the default Open tab hid the reporter's bugs
 * being fixed or already fixed (live walk 2026-12-05).
 */
export function reporterReportsHref(report: {
  end_user_id?: string | null
  reporter_token_hash?: string | null
}): string | null {
  if (report.end_user_id) return `/reports?end_user=${encodeURIComponent(report.end_user_id)}&status=all`
  if (report.reporter_token_hash) return `/reports?reporter=${encodeURIComponent(report.reporter_token_hash)}&status=all`
  return null
}

/**
 * Link to every report filed against a component, on every status. Live walk
 * 2026-12-05: the link opened the default Open tab, which said "No reports
 * match" while the component had 2 reports under Fixing.
 */
export function componentReportsHref(component: string): string {
  return `/reports?component=${encodeURIComponent(component)}&status=all`
}

/**
 * An empty list under a status chip: how many rows the same filters match
 * on every status (`facets.total`), for "2 reports match under other
 * statuses" and a "Show all" button. Null on All, when none match, before the
 * counts load, and under a severity chip (the counts lift that filter too, so
 * they would not equal what All then lists).
 */
export function otherTabsMatch(
  status: string,
  severity: string,
  facets: Pick<ReportListFacets, 'total'> | null | undefined,
): { total: number; line: string } | null {
  const total = facets?.total ?? 0
  if (!status || severity || total <= 0) return null
  return { total, line: `${total} ${total === 1 ? 'report matches' : 'reports match'} under other statuses.` }
}

/**
 * Confirm copy for a bulk change that messages reporters (dismiss, or a
 * status of dismissed / fixed). Undo restores the status only: the notices
 * have already gone out, so the dialog says so before anything is sent.
 */
export function bulkConfirmCopy(
  pending: { action: 'set_status' | 'set_severity' | 'dismiss' | 'close_fixed'; value?: string },
  count: number,
): { title: string; body: string; confirmLabel: string } {
  const n = `${count} report${count === 1 ? '' : 's'}`
  // Undo restores the fields only: each body names what leaves Mushi and cannot come back
  // (the server's notUndone lines, report-bulk-undo.ts).
  const fixedEffects = 'Each reporter is told their bug is fixed, linked GitHub, Linear, Jira and Sentry issues are marked resolved, and a fix still running on one is stopped.'
  const fixedUndo = 'Undo puts the status back, but it cannot take those messages back, reopen those issues or restart the fixes.'
  // ADR 0104: one note for all of them, e.g. every report an agent says is already fixed.
  if (pending.action === 'close_fixed') {
    return {
      title: `Close ${n} as fixed?`,
      body: `${fixedEffects} Reports already closed are skipped. ${fixedUndo}`,
      confirmLabel: 'Close as fixed',
    }
  }
  if (pending.action === 'set_status' && pending.value === 'fixed') {
    return {
      title: `Mark ${n} fixed?`,
      body: `${fixedEffects} ${fixedUndo}`,
      confirmLabel: 'Mark fixed',
    }
  }
  if (pending.action === 'set_status' && pending.value === 'fixing') {
    return {
      title: `Mark ${n} as being fixed?`,
      body: 'Each reporter is told their bug was confirmed. Undo puts the status back, but it cannot take those messages back.',
      confirmLabel: 'Mark as being fixed',
    }
  }
  return {
    title: `Dismiss ${n}?`,
    body: 'Each reporter gets the message below, and a fix still running on one is stopped. Undo puts the status back, but it cannot take those messages back or restart the fixes.',
    confirmLabel: 'Dismiss',
  }
}
