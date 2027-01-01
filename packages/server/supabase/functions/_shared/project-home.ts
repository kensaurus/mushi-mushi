/**
 * FILE: packages/server/supabase/functions/_shared/project-home.ts
 * PURPOSE: The per-app Home (console /dashboard, "Today"): what the app's
 *          owner wants to know when they open it. Is the app up, erroring,
 *          slow? What is waiting and what is shipping? Which pages hurt?
 *          What needs me?
 *
 *          Pure: api/routes/project-home.ts does the reads, this file
 *          decides. Every section carries `status`: 'ok', 'not_connected'
 *          (with how to connect) or 'error' (a read failed). A failed read
 *          is never "not connected" and never "ok with 0".
 *
 * No Deno globals: vitest and the Deno CI test run (no permission flags)
 * import it directly.
 */

import type { PipelineStage } from './pipeline-view.ts'
import { reporterKindOf, type ReporterKindInput } from './reporter-kind.ts'
import { revokedKeyInUse } from './revoked-key.ts'
import { canonicalRoute } from './app-sessions.ts'
import { testsLiveCode } from './ci-live-code.ts'
import { rootCauses, type HealthCheck, type HealthFix, type HealthPart, type HealthSeverity } from './health-checks.ts'
import { JUDGE_AGREEMENT_BAR, JUDGE_AGREEMENT_DAYS, judgeAgreementNeedsYou } from './judge-agreement.ts'
import type { EndingProviderKey } from './provider-key-end.ts'
import { siteWatchRun } from './check-outcome.ts'
import type { FrontPageCheck } from './site-front-page.ts'

// ── Section envelope ────────────────────────────────────────────────────────

export type SectionStatus = 'ok' | 'not_connected' | 'error'

export interface ConnectHint {
  label: string
  to: string
}

export interface HomeSection<T> {
  status: SectionStatus
  data: T | null
  /** How to connect, when `not_connected`. */
  connect: ConnectHint | null
  /** What failed, when `error`. */
  error: string | null
}

export function okSection<T>(data: T): HomeSection<T> {
  return { status: 'ok', data, connect: null, error: null }
}

export function notConnected<T>(connect: ConnectHint, data: T | null = null): HomeSection<T> {
  return { status: 'not_connected', data, connect, error: null }
}

export function errorSection<T>(err: unknown): HomeSection<T> {
  const message = err instanceof Error ? err.message : String(err)
  return { status: 'error', data: null, connect: null, error: message.slice(0, 300) }
}

// ── Health strip ────────────────────────────────────────────────────────────

/** good / warn / bad are traffic lights; busy = running now; off = no signal. */
export type Light = 'good' | 'warn' | 'bad' | 'busy' | 'off'

/** `setup` shows only on apps with a finished fresh-eyes run (ADR 0053). */
export type HealthId = 'site' | 'errors' | 'sdk' | 'ci' | 'setup'

export interface HealthSignal {
  id: HealthId
  label: string
  status: SectionStatus
  light: Light
  /** Two to four words: "Up", "3 pages broken", "Failing". */
  headline: string
  /** One plain sentence, or null. */
  detail: string | null
  /** The moment the signal is about (last check, last heartbeat, CI run). */
  at: string | null
  /** Where the number came from. */
  href: string
  connect: ConnectHint | null
  /**
   * The site light only (J7): `suggest` offers "No live site" (every SDK check-in was local);
   * `none` means the owner said there is no live site, and offers to undo it.
   */
  liveSite?: 'suggest' | 'none'
  /** The ci light only: how many checks fail, the number `detail` starts with. */
  failing?: number
}

const HOUR = 3600_000
const DAY = 24 * HOUR

export const SITE_STALE_MS = 3 * DAY
/** A passing site check older than this reads "Up at last check", not "Up" (the watch runs daily by default). */
export const SITE_FRESH_MS = 2 * HOUR
/** An unfinished CI job that started longer ago than this is no longer read as running (the collector refreshes live jobs every 10 min). */
export const CI_RUNNING_STALE_MS = 2 * HOUR
/** Synthetic checks slower than this read "slow". */
export const SLOW_MS = 3000
export const SDK_QUIET_MS = DAY
export const SDK_SILENT_MS = 7 * DAY

export const SITE_WATCH_HREF = '/inventory?tab=discovery'
export const SITE_WATCH_CONNECT: ConnectHint = { label: 'Turn on the live-site watch', to: '/inventory?tab=discovery#site-watch' }

export function errorSignal(id: HealthId, label: string, href: string, err: unknown): HealthSignal {
  const message = err instanceof Error ? err.message : String(err)
  return { id, label, status: 'error', light: 'off', headline: 'Could not read', detail: message.slice(0, 200), at: null, href, connect: null }
}

export interface SiteInput {
  watch: {
    base_url: string
    status: string
    last_checked_at: string | null
    last_error: string | null
    /**
     * The last check's counts; `blocked`: pages whose crawl a bot wall stopped (site-watch processCheck).
     * `frontPage`: a plain request to the address, made when the watch could not run (site-front-page.ts).
     */
    last_summary?: { blocked?: number | null; frontPage?: FrontPageCheck | null } | null
  } | null
  /**
   * The edge canaries (ADR 0061), read only when there is no watch: an app with canaries and no
   * page watch is still checked (r8 walk #50: "Not watched" beside a report a canary filed).
   */
  canaries?: { count: number; failing: number; lastCheckedAt: string | null } | null
  /** Open pages the watch confirmed broken. */
  brokenPages: number
  /** Median synthetic check latency over the last 24 h; null when none ran. */
  medianLatencyMs: number | null
  now: Date
  /** The owner marked the app as having no live site (projects.no_live_site, J7). */
  noLiveSite?: boolean
  /** Every SDK check-in so far came from a local address: suggest the choice, never assume it. */
  looksLocal?: boolean
}

export function siteSignal(input: SiteInput): HealthSignal {
  const base = { id: 'site' as const, label: 'Site up', href: SITE_WATCH_HREF }
  const w = input.watch
  if (input.noLiveSite && !w) {
    return { ...base, status: 'ok', light: 'off', headline: 'Not applicable', detail: 'This app has no live site (your choice).', at: null, connect: null, liveSite: 'none' }
  }
  if (!w && input.looksLocal) {
    return { ...base, status: 'not_connected', light: 'off', headline: 'Not watched', detail: 'Looks like a local app. Mark it as having no live site?', at: null, connect: SITE_WATCH_CONNECT, liveSite: 'suggest' }
  }
  if (!w && input.canaries && input.canaries.count > 0) return edgeOnlySignal(input.canaries, input.now)
  if (!w) {
    return { ...base, status: 'not_connected', light: 'off', headline: 'Not watched', detail: 'Mushi Mushi is not checking your live site yet.', at: null, connect: SITE_WATCH_CONNECT }
  }
  const at = w.last_checked_at
  const speed = input.medianLatencyMs != null ? `Pages answer in about ${formatMs(input.medianLatencyMs)}.` : null
  if (w.status === 'paused') {
    return { ...base, status: 'ok', light: 'off', headline: 'Watch paused', detail: 'Turn the watch back on to check the site.', at, connect: SITE_WATCH_CONNECT }
  }
  if (input.brokenPages > 0) {
    return { ...base, status: 'ok', light: 'bad', headline: `${plural(input.brokenPages, 'page')} broken`, detail: `Checked ${hostOf(w.base_url)}; the broken pages are filed as reports.`, at, connect: null }
  }
  // Failed and did not run are two outcomes (G5, review 2026-12-14 M3): a check that never ran
  // because Firecrawl was out of credits, or refused the key, learned nothing about the site. It
  // reads "Did not run" with its reason and a neutral light, never "Last check failed".
  const run = siteWatchRun(w.last_error, at)
  if (run.state === 'did_not_run') {
    const front = w.last_summary?.frontPage
    if (front && input.now.getTime() - Date.parse(front.at) <= SITE_STALE_MS) return frontPageSignal(base, hostOf(w.base_url), front, run.reason, input.now)
    return { ...base, status: 'ok', light: 'off', headline: 'Last check did not run', detail: run.reason, at, connect: null }
  }
  if (run.state === 'failed') {
    return { ...base, status: 'ok', light: 'warn', headline: 'Last check failed', detail: run.reason, at, connect: null }
  }
  if (!at) {
    return { ...base, status: 'ok', light: 'busy', headline: 'First check soon', detail: `Watching ${hostOf(w.base_url)}.`, at: null, connect: null }
  }
  if (input.now.getTime() - Date.parse(at) > SITE_STALE_MS) {
    return { ...base, status: 'ok', light: 'warn', headline: 'Not checked lately', detail: 'The watch has not reported for over 3 days.', at, connect: null }
  }
  // A page the site's bot protection stopped was not checked: inconclusive, never a pass
  // (report 7ad68429; r8: the watch dropped those pages and read "Up").
  const blocked = Math.max(0, Number(w.last_summary?.blocked ?? 0) || 0)
  if (blocked > 0) {
    return {
      ...base,
      status: 'ok',
      light: 'warn',
      headline: `${plural(blocked, 'page')} not checked`,
      detail: `Bot protection on ${hostOf(w.base_url)} stopped the check on ${plural(blocked, 'page')}, so ${blocked === 1 ? 'it was' : 'they were'} not checked. No other page is broken.`,
      at,
      connect: null,
    }
  }
  if (input.medianLatencyMs != null && input.medianLatencyMs > SLOW_MS) {
    return { ...base, status: 'ok', light: 'warn', headline: 'Up, but slow', detail: speed, at, connect: null }
  }
  return upSignal(base, at, input.now, speed ?? `No broken pages on ${hostOf(w.base_url)}.`)
}

/**
 * The watch could not run, but the address was asked with a plain request: say what that shows, and
 * that it is the front page only. The headline says so too, because a green light hides its detail.
 */
function frontPageSignal(base: Pick<HealthSignal, 'id' | 'label' | 'href'>, host: string, front: FrontPageCheck, whyNotRun: string | null, now: Date): HealthSignal {
  const rest = `Its other pages are not checked${whyNotRun ? `: ${whyNotRun}` : '.'}`
  const row = { ...base, status: 'ok' as const, at: front.at, connect: null }
  if (front.state === 'up') {
    const fresh = now.getTime() - Date.parse(front.at) <= SITE_FRESH_MS
    return { ...row, light: fresh ? 'good' : 'off', headline: fresh ? 'Front page is up' : 'Front page was up', detail: `${host} answers. ${rest}` }
  }
  if (front.state === 'refused') {
    return { ...row, light: 'off', headline: 'Front page not checked', detail: `${host} answered, but refused the check (${front.status}). ${rest}` }
  }
  return { ...row, light: 'bad', headline: 'Front page is down', detail: `${host} ${front.status === null ? 'did not answer' : `answered ${front.status}`}, two times in a row. ${rest}` }
}

/**
 * A pass is green only while it is current. Past SITE_FRESH_MS it reads "Up at last check" with a
 * neutral mark: report e25f588f and the r8 walk (#21) found a check from 23 hours ago drawn green
 * until it turned 3 days old.
 */
function upSignal(base: Pick<HealthSignal, 'id' | 'label' | 'href'>, at: string, now: Date, detail: string | null): HealthSignal {
  const fresh = now.getTime() - Date.parse(at) <= SITE_FRESH_MS
  return { ...base, status: 'ok', light: fresh ? 'good' : 'off', headline: fresh ? 'Up' : 'Up at last check', detail, at, connect: null }
}

/**
 * The enabled canaries as the site light reads them: how many, how many fail (two runs in a row, the
 * filing rule in edge-canary.ts), and the newest check. Null when there are none.
 */
export function edgeCanarySummary(rows: ReadonlyArray<{ fail_streak: number | null; last_checked_at: string | null }>): SiteInput['canaries'] {
  if (rows.length === 0) return null
  const checked = rows.map((r) => r.last_checked_at).filter((x): x is string => !!x).sort()
  return { count: rows.length, failing: rows.filter((r) => (r.fail_streak ?? 0) >= 2).length, lastCheckedAt: checked[checked.length - 1] ?? null }
}

/** The light for an app whose only checks are edge canaries: they answer for the site, not its pages. */
function edgeOnlySignal(c: NonNullable<SiteInput['canaries']>, now: Date): HealthSignal {
  const base = { id: 'site' as const, label: 'Site up', href: SITE_WATCH_HREF }
  // The page watch stays off: offer it, named for what it adds.
  const connect: ConnectHint = { label: 'Watch its pages too', to: SITE_WATCH_CONNECT.to }
  const pagesOff = 'Its pages are not watched.'
  const at = c.lastCheckedAt
  if (c.failing > 0) {
    return { ...base, status: 'ok', light: 'bad', headline: `${plural(c.failing, 'edge check')} failing`, detail: `${plural(c.failing, 'address', 'addresses')} answered what ${c.failing === 1 ? 'it' : 'they'} should not twice in a row; each is filed as a report. ${pagesOff}`, at, connect }
  }
  if (!at) return { ...base, status: 'ok', light: 'busy', headline: 'First check soon', detail: `${plural(c.count, 'edge check')} set up. ${pagesOff}`, at: null, connect }
  if (now.getTime() - Date.parse(at) > SITE_STALE_MS) {
    return { ...base, status: 'ok', light: 'warn', headline: 'Not checked lately', detail: `The edge checks have not run for over 3 days. ${pagesOff}`, at, connect }
  }
  return { ...upSignal(base, at, now, `${plural(c.count, 'edge check')} answered as expected. ${pagesOff}`), connect }
}

/**
 * Report counts use the report list's calendar days (UTC midnight,
 * `reportWindowStartIso`), so the number and the `?days=` list it opens agree.
 */
export interface ErrorsInput {
  today: number
  yesterday: number
  criticalToday: number
  /** False until the app has sent its first report or the SDK checked in. */
  everConnected: boolean
  latestAt: string | null
  sdkHref: string
  /**
   * Of today's reports, how many a person sent (not Sentry, an alarm, a setup
   * task or a check). Undefined from callers that do not count it.
   */
  fromUsersToday?: number
  /** The SDK has checked in at least once. */
  sdkSeen?: boolean
  /**
   * Days the app has existed (J8a). Under RISING_MIN_HISTORY_DAYS there is no baseline, so
   * nothing is "rising": a 5-hour-old app read "8 new, rising" against 0 last week.
   */
  historyDays?: number
}

/**
 * Where today's reports came from, when not all were from users (owner's
 * walkthrough, 2026-11-17: "1 new · Good" sat beside "Report button: Never
 * checked in", which read as a contradiction). Null when it adds nothing.
 */
function sourceNote(input: ErrorsInput): string | null {
  if (input.fromUsersToday == null || input.today === 0) return null
  const other = input.today - input.fromUsersToday
  if (other <= 0) return null
  const users =
    input.fromUsersToday > 0
      ? `${input.fromUsersToday} from users`
      : input.sdkSeen
        ? 'none from users'
        : 'no reports from users yet'
  return `${other} from Sentry, alarms or Mushi Mushi checks · ${users}.`
}

/** A week of history before today's count can be called rising (J8a, user-walk 2026-12-06). */
export const RISING_MIN_HISTORY_DAYS = 7

export function errorsSignal(input: ErrorsInput): HealthSignal {
  const base = { id: 'errors' as const, label: 'Errors today', href: '/reports?days=1' }
  if (!input.everConnected) {
    return { ...base, status: 'not_connected', light: 'off', headline: 'No reports yet', detail: 'Install the SDK so your users can report bugs.', at: null, connect: { label: 'Install the SDK', to: input.sdkHref } }
  }
  const note = sourceNote(input)
  const before = note ? `${note} ${input.yesterday} yesterday.` : `${input.yesterday} yesterday.`
  if (input.criticalToday > 0) {
    return { ...base, href: '/reports?days=1&severity=critical', status: 'ok', light: 'bad', headline: `${input.criticalToday} critical`, detail: `${plural(input.today, 'new report')} today; ${before}`, at: input.latestAt, connect: null }
  }
  const baseline = input.historyDays === undefined || input.historyDays >= RISING_MIN_HISTORY_DAYS
  if (baseline && input.today >= 5 && input.today >= 2 * input.yesterday) {
    return { ...base, status: 'ok', light: 'warn', headline: `${input.today} new, rising`, detail: `Up from ${input.yesterday} yesterday.`, at: input.latestAt, connect: null }
  }
  return { ...base, status: 'ok', light: 'good', headline: input.today === 0 ? 'None new' : `${input.today} new`, detail: before, at: input.latestAt, connect: null }
}

export interface SdkInput {
  sdkKeys: number
  lastSeenAt: string | null
  /** Last use of a revoked SDK key (UW-KEY), when the app still sends one. */
  revokedSeenAt?: string | null
  now: Date
  sdkHref: string
}

export function sdkSignal(input: SdkInput): HealthSignal {
  const base = { id: 'sdk' as const, label: 'SDK sending', href: input.sdkHref }
  const connect = { label: 'Set up the SDK', to: input.sdkHref }
  // UW-KEY: the app still sends a key that was revoked or replaced. Said before "Never checked
  // in" or "Quiet", which read as "add the report button" while the button was there all along.
  const revokedAt = revokedKeyInUse({ revokedSeenAt: input.revokedSeenAt, lastSeenAt: input.lastSeenAt, now: input.now.getTime() })
  if (revokedAt) {
    return { ...base, status: 'ok', light: 'bad', headline: 'A revoked key is still in use', detail: 'Your app still sends a key that was revoked or replaced, so its reports are refused. Put the new key in your app and deploy it.', at: revokedAt, connect }
  }
  if (input.sdkKeys === 0) {
    return { ...base, status: 'not_connected', light: 'off', headline: 'No SDK key', detail: 'Create an SDK key and add the widget to your app.', at: null, connect }
  }
  if (!input.lastSeenAt) {
    return { ...base, status: 'not_connected', light: 'off', headline: 'Never checked in', detail: 'Your app has not called Mushi Mushi with its SDK key yet.', at: null, connect }
  }
  const age = input.now.getTime() - Date.parse(input.lastSeenAt)
  if (age <= SDK_QUIET_MS) {
    return { ...base, status: 'ok', light: 'good', headline: 'Sending', detail: 'Your app checked in today.', at: input.lastSeenAt, connect: null }
  }
  if (age <= SDK_SILENT_MS) {
    return { ...base, status: 'ok', light: 'warn', headline: `Quiet for ${Math.floor(age / DAY)} d`, detail: 'No check-in today. Quiet traffic, or the SDK stopped loading.', at: input.lastSeenAt, connect: null }
  }
  return { ...base, status: 'ok', light: 'bad', headline: 'Silent', detail: 'No check-in for over a week. The SDK may be gone from your app.', at: input.lastSeenAt, connect }
}

export interface CiJobRow {
  run_id: number
  workflow_name?: string | null
  event?: string | null
  run_attempt: number
  job_name: string
  status: string
  conclusion: string | null
  infra: boolean
  gh_created_at: string
  completed_at: string | null
}

export interface CiInput {
  repo: string | null
  branch: string | null
  /** Jobs on the default branch, any order. */
  jobs: CiJobRow[]
  /** Without it, an unfinished job always reads "Running". */
  now?: Date
}

const CI_FAIL = new Set(['failure', 'timed_out', 'startup_failure', 'action_required'])

/**
 * "3 checks failed: A, B and C." The count and the names agree (ADR 0131 N4): every name up to
 * three, else the first two and how many more. yen-yen Home 2026-12-08 read "3 checks failed:
 * Filesystem CVE scan, Supabase security advisors (remote)." (two names, slice(0, 2)).
 */
export function ciFailedDetail(names: readonly string[]): string {
  const n = names.length
  const listed = n <= 3 ? names : [...names.slice(0, 2), `${n - 2} more`]
  const list = listed.length > 1 ? `${listed.slice(0, -1).join(', ')} and ${listed.at(-1)}` : (listed[0] ?? '')
  return `${plural(n, 'check')} failed: ${list}.`
}

/** The latest attempt of each job in the newest run (a re-run replaces it). */
function newestRun(rows: readonly CiJobRow[]): CiJobRow[] {
  const newest = Math.max(...rows.map((j) => j.run_id))
  const latest = new Map<string, CiJobRow>()
  for (const j of rows) {
    if (j.run_id !== newest) continue
    const prev = latest.get(j.job_name)
    if (!prev || j.run_attempt > prev.run_attempt) latest.set(j.job_name, j)
  }
  return [...latest.values()]
}

export function ciSignal(input: CiInput): HealthSignal {
  const base = { id: 'ci' as const, label: `CI on ${input.branch ?? 'main'}`, href: '/ci' }
  if (!input.repo) {
    return { ...base, status: 'not_connected', light: 'off', headline: 'No repo', detail: 'Connect your GitHub repo to see CI.', at: null, connect: { label: 'Connect GitHub', to: '/connect' } }
  }
  if (input.jobs.length === 0) {
    return { ...base, status: 'not_connected', light: 'off', headline: 'No runs seen', detail: `No CI run on ${input.branch ?? 'main'} in the last 30 days.`, at: null, connect: { label: 'Open CI', to: '/ci' } }
  }
  // GitHub's update bot runs on the branch too, and tests nothing of the app.
  const own = input.jobs.filter((j) => testsLiveCode(j))
  const jobs = newestRun(own.length > 0 ? own : input.jobs)
  const at = jobs.map((j) => j.completed_at ?? j.gh_created_at).sort().at(-1) ?? null
  const red = jobs.filter((j) => j.conclusion && CI_FAIL.has(j.conclusion))
  // A nightly scan that failed is not healed by the next push of another workflow: each one's newest run of the
  // week counts. Home read "Passing" while All apps said "2 code checks failing" (2027-01-01).
  const weekAgo = input.now ? input.now.getTime() - 7 * DAY : Infinity
  const others = own.filter((j) => j.workflow_name && j.workflow_name !== jobs[0]?.workflow_name && Date.parse(j.gh_created_at) >= weekAgo)
  for (const name of new Set(others.map((j) => j.workflow_name))) {
    red.push(...newestRun(others.filter((j) => j.workflow_name === name)).filter((j) => j.conclusion && CI_FAIL.has(j.conclusion) && !j.infra))
  }
  // ADR 0033: a lost runner or expired queue is not a code failure.
  const codeRed = red.filter((j) => !j.infra)
  if (codeRed.length > 0) {
    return { ...base, status: 'ok', light: 'bad', headline: 'Failing', detail: ciFailedDetail(codeRed.map((j) => j.job_name)), at, connect: null, failing: codeRed.length }
  }
  if (red.length > 0) {
    return { ...base, status: 'ok', light: 'warn', headline: 'Machine stopped', detail: 'The test machine stopped; the code was not tested.', at, connect: null }
  }
  const live = jobs.filter((j) => j.status !== 'completed')
  if (live.length > 0) {
    const startedMs = Math.min(...live.map((j) => Date.parse(j.gh_created_at)))
    const age = input.now ? input.now.getTime() - startedMs : 0
    if (age > CI_RUNNING_STALE_MS) {
      const ago = age < DAY ? `${Math.floor(age / HOUR)} h` : `${Math.floor(age / DAY)} d`
      return { ...base, status: 'ok', light: 'warn', headline: 'No result yet', detail: `The latest run started ${ago} ago and has not reported a result since.`, at, connect: null }
    }
    return { ...base, status: 'ok', light: 'busy', headline: 'Running', detail: `${plural(jobs.length, 'check')} on the latest commit.`, at, connect: null }
  }
  return { ...base, status: 'ok', light: 'good', headline: 'Passing', detail: `${plural(jobs.length, 'check')} green on the latest commit.`, at, connect: null }
}

export interface SetupInput {
  /** The latest finished fresh-eyes run that was not a dry run, or null. */
  run: { ttfv_seconds: number | null; steps: number | null; reached: number | null; stalled_at: { screen: string; reason: string } | null; finished_at: string | null; counts: { sessions?: number } | null } | null
}

/** First-time setup under this is a good light; over SETUP_SLOW_S, a bad one. */
export const SETUP_GOOD_S = 5 * 60
export const SETUP_SLOW_S = 15 * 60
export const FRESH_EYES_HREF = '/first-user-test'

/**
 * "First-time setup: 6 min, 11 steps", from the latest fresh-eyes run. Null
 * when the app has none, so apps that never ran one get no extra light.
 */
export function setupSignal(input: SetupInput): HealthSignal | null {
  const r = input.run
  if (!r) return null
  const base = { id: 'setup' as const, label: 'First-time setup', href: FRESH_EYES_HREF, status: 'ok' as const, at: r.finished_at, connect: null }
  const sessions = r.counts?.sessions ?? 0
  if (!r.reached || r.ttfv_seconds == null) {
    return { ...base, light: 'bad', headline: r.stalled_at ? `Stalls at ${r.stalled_at.screen}` : 'Goal not reached', detail: `None of ${plural(sessions, 'first-time visitor')} reached the goal in the last run.` }
  }
  const minutes = Math.max(1, Math.round(r.ttfv_seconds / 60))
  const light: Light = r.ttfv_seconds <= SETUP_GOOD_S ? 'good' : r.ttfv_seconds <= SETUP_SLOW_S ? 'warn' : 'bad'
  return { ...base, light, headline: `${minutes} min, ${plural(r.steps ?? 0, 'step')}`, detail: `${r.reached} of ${plural(sessions, 'first-time visitor')} reached the goal in the last run.` }
}

// ── Release ─────────────────────────────────────────────────────────────────

// The version helpers live in seen-version.ts (Releases reads them too); re-exported for callers and tests.
export { latestSeenVersion, liveDeployFrom, releaseVersion } from './seen-version.ts'

// ── Stations ────────────────────────────────────────────────────────────────

export type StationId = 'waiting' | 'fix' | 'ci' | 'train' | 'merged' | 'deployed'

export interface Station {
  id: StationId
  label: string
  count: number
  /** Of `count`, stuck (needs a person or is waiting too long). */
  stuck: number
  /** Of `count`, fix runs that failed: not stuck work (J8b). */
  failed: number
  /**
   * Stuck reverts listed at this station but counted at another (a held or open revert of a merged
   * fix). Apart from `stuck`, which is never more than the station's own number: "Merged, not
   * deployed yet 0 · all stuck" was one held revert (lead's walk, 2026-12-10).
   */
  reverts: number
}

/** The pipeline stages each station adds up, in the pipeline's own order. */
const STATION_STAGES: Array<{ id: StationId; label: string; stages: string[] }> = [
  // Bugs before a fix starts, and the ones whose earlier fixes stopped: their stuck items are
  // Progress's too, so the stations' stuck add up to its "Stuck" (re-check 2026-12-01 night:
  // Home 14 stuck, Progress 15).
  { id: 'waiting', label: 'Waiting for a fix', stages: ['reported', 'triaged'] },
  // Fix attempts before tests, not open PRs: "47 Fixes" sat beside "3 fix PRs open" (live walk 2026-12-01).
  { id: 'fix', label: 'Being written or reviewed', stages: ['pr', 'review'] },
  { id: 'ci', label: 'CI', stages: ['ci'] },
  { id: 'train', label: 'Waiting to merge', stages: ['train'] },
  // "Fixes …", so "1 Deployed" beside the week's 50 deploys needs no footnote (scorecard 2026-12-03).
  // A station is a stage, not a total: "0 Fixes merged" beside "batch #1300 with 1 fix merged" read as a
  // contradiction (Screens check 2026-12-05). It counts fixes merged and waiting for their deploy.
  { id: 'merged', label: 'Merged, not deployed yet', stages: ['merged'] },
  { id: 'deployed', label: 'Fixes deployed', stages: ['deployed'] },
]

/**
 * `noLiveSite`: the owner said the app has no live site (projects.no_live_site, J7). Nothing is ever
 * deployed, so "Merged, not deployed yet" would count every merged fix as waiting for a deploy that
 * never comes (F4). The deploy step is then not a step: one "Fixes merged" station, never stuck.
 */
export function buildStations(stages: Pick<PipelineStage, 'id' | 'count' | 'stuck' | 'failed' | 'stuckApart'>[], opts: { noLiveSite?: boolean } = {}): Station[] {
  const byId = new Map(stages.map((s) => [s.id as string, s]))
  const sum = (ids: string[], f: (s: Pick<PipelineStage, 'count' | 'stuck' | 'failed' | 'stuckApart'>) => number) => ids.reduce((n, id) => { const s = byId.get(id); return n + (s ? f(s) : 0) }, 0)
  const stations = STATION_STAGES.map((st) => {
    const reverts = sum(st.stages, (s) => s.stuckApart ?? 0)
    return {
      id: st.id,
      label: st.label,
      count: st.stages.reduce((n, id) => n + (byId.get(id)?.count ?? 0), 0),
      // One rule (ADR 0131 N4): a station's stuck are items it counts, never more than its number.
      stuck: sum(st.stages, (s) => Math.max(0, s.stuck - (s.stuckApart ?? 0))),
      failed: st.stages.reduce((n, id) => n + (byId.get(id)?.failed ?? 0), 0),
      reverts,
    }
  })
  if (!opts.noLiveSite) return stations
  const deployed = stations.find((s) => s.id === 'deployed')?.count ?? 0
  return stations
    .filter((s) => s.id !== 'deployed')
    .map((s) => (s.id === 'merged' ? { ...s, label: 'Fixes merged (no live site)', count: s.count + deployed, stuck: 0, failed: 0 } : s))
}

export interface TrainRowLite {
  state: string
  prNumber: number | null
  members: number
  createdAt: string
  repo: string
}

/** The train on the tracks now (building or testing), else the latest one. */
export function currentTrain(trains: TrainRowLite[]): (TrainRowLite & { active: boolean }) | null {
  const sorted = [...trains].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const active = sorted.find((t) => t.state === 'building' || t.state === 'testing')
  if (active) return { ...active, active: true }
  return sorted[0] ? { ...sorted[0], active: false } : null
}

export const SEVERITIES = ['critical', 'high', 'medium', 'low', 'unrated'] as const
export type SeverityKey = (typeof SEVERITIES)[number]

export interface WaitingBySeverity {
  counts: Record<SeverityKey, number>
  total: number
  /** Of `counts`, the library updates (open-bugs.ts isLibraryUpdate), which Home shows beside the bugs. */
  updates: Record<SeverityKey, number>
}

export function waitingBySeverity(counts: Partial<Record<SeverityKey, number>>, updates: Partial<Record<SeverityKey, number>> = {}): WaitingBySeverity {
  const all = (c: Partial<Record<SeverityKey, number>>) => Object.fromEntries(SEVERITIES.map((s) => [s, c[s] ?? 0])) as Record<SeverityKey, number>
  const full = all(counts)
  return { counts: full, total: SEVERITIES.reduce((n, s) => n + full[s], 0), updates: all(updates) }
}

// ── Needs you ───────────────────────────────────────────────────────────────

export interface NeedsYouItem {
  id: string
  /** Higher first. */
  impact: number
  text: string
  action: ConnectHint
  /** The number in `text`, for "+3 since you last looked" (only the Fixes queue row has one). */
  count?: number
  /** What to do about each Cursor key, when automatic fixes are already stopped. */
  steps?: string[]
  /** When a key ends or ended: the console writes it under `text`, in the reader's time zone. */
  endsAt?: string
}

export const NEEDS_YOU_MAX = 5

/** Pipeline groups that need a person, by how much they cost if ignored. */
const GROUP_IMPACT: Record<string, { impact: number; action: string }> = {
  review_no_key: { impact: 82, action: 'Add a Claude key' },
  hold: { impact: 80, action: 'Decide' },
  autofix_no_agent: { impact: 76, action: 'Set up agents' },
  agent_failed: { impact: 70, action: 'See why' },
  agent_failed_person: { impact: 68, action: 'Decide' },
  agent_failed_nothing: { impact: 45, action: 'Close' },
  agent_said_fixed: { impact: 45, action: 'Check and close' },
  intake_rejected: { impact: 66, action: 'See rejects' },
  fix_first: { impact: 60, action: 'Send back' },
  after_red_train: { impact: 56, action: 'Review' },
  not_queued: { impact: 55, action: 'Queue to merge' },
  not_deployed: { impact: 50, action: 'Check deploys' },
  not_confirmed_live: { impact: 50, action: 'Check deploys' },
}
const DEFAULT_GROUP = { impact: 40, action: 'Open' }

export interface NeedsYouInput {
  projectId: string
  health: HealthSignal[]
  criticalWaiting: number | null
  pipeline: PipelineStage[] | null
  /** `fresh`: behind only by releases of the last days (freshlyBehind), so nothing to chase yet. */
  sdk: { status: string; version: string | null; latest: string | null; fresh?: boolean } | null
  /** Local worker flags for this app, worst first (work-flags.ts); null when the read failed. */
  workers?: ReadonlyArray<{ id: string; severity: 'danger' | 'warn'; title: string; hostname?: string | null; endsAt?: string }> | null
  /** Saved provider keys within 7 days of their end date or past it, the earliest first (provider-key-end.ts); null when the read failed. */
  providerKeys?: ReadonlyArray<EndingProviderKey> | null
  /**
   * The root causes Home shows in "Fix these first" (buildFixFirst). A
   * pipeline group one of them explains (`rootCause`, tagRootCauses) is left
   * out here, so one cause shows once. Absent: every group shows as before.
   */
  fixFirst?: ReadonlyArray<Pick<FixFirstItem, 'id'>> | null
  /**
   * The Fixes queue's counts (fix-queue.ts). When present, fixes take ONE row,
   * "N bugs need you", with the queue's number, and the pipeline's stuck
   * groups are left to Fixes › Pipeline: they read 52 / 76 / 4 / 39 on
   * Home, Fixes and To-do (outside review §4.11, ADR 0075 batch 2).
   */
  fixQueue?: { needs_you: number } | null
  /**
   * Active lessons no owner or admin has approved yet (ADR 0089 §11); agents
   * read none of them. Counted only for owners and admins, who can approve.
   */
  lessonsWaiting?: number | null
  /** Pending, unexpired approval requests (ADR 0088) the caller may decide. */
  approvalsWaiting?: number | null
  /** A fixer still runs on request (J5): no "automatic fixes are stopped" row while one does. */
  /** The app has no live site (projects.no_live_site, J7): a merged fix is never waiting for a deploy (F4). */
  noLiveSite?: boolean
  fixerOnRequest?: boolean
  /** Repo clean-up requests (connector actions) waiting for an owner's or admin's OK. */
  cleanupWaiting?: number | null
  /** CI runner changes (connector actions) waiting for an owner's or admin's OK. */
  placementWaiting?: number | null
  /**
   * Open automatic safety stops (ADR 0092), oldest first. Always the first
   * row: nothing new starts until an owner or admin resets them.
   */
  safetyStops?: ReadonlyArray<{ id: string; scope: string; message: string }> | null
  /**
   * The grader's agreement with the diagnosis over the Judge page's 14 days (judge-agreement.ts):
   * under the 80% target with at least 10 grades, Needs you says so and links to the Judge page.
   * Null when the read failed.
   */
  judgeAgreement?: { graded: number; agreed: number } | null
}

/** One sentence for approval requests waiting (ADR 0088). */
export function approvalsWaitingSentence(n: number): string {
  return `${plural(n, 'request')} from an agent or script ${n === 1 ? 'waits' : 'wait'} for your OK.`
}

/** One sentence for rules (lessons) waiting, the same on Home and their page. */
export function lessonsWaitingSentence(n: number): string {
  return `${plural(n, 'new rule')} for your agent ${n === 1 ? 'waits' : 'wait'} for your OK.`
}

/**
 * Stuck pipeline groups that are not one bug's status (a missing key, a pause, a
 * repo to clean, no agent, rejected intake, a red base branch, a local worker, no deploy seen).
 * With the Fixes queue's count they still show on Home: the queue counts
 * bugs, and these block every bug at once.
 */
const SYSTEM_GROUPS: ReadonlySet<string> = new Set(['review_no_key', 'review_paused', 'review_no_agent', 'autofix_no_agent', 'intake_rejected', 'local_infra', 'base_red', 'not_deployed', 'not_confirmed_live'])

/**
 * Worker problems take one Needs you row, the worst, and it counts the rest: two rows of one
 * machine's troubles pushed the bugs that need you down the list (scorecard 2026-12-02).
 */
const WORKER_ITEMS_MAX = 1

/** Worker problems that hold work up right now: a run keeping an agent space, lanes waiting for one. */
const WORKER_HOLDS_WORK: ReadonlySet<string> = new Set(['run_stuck', 'lanes_waiting'])

/**
 * Where a worker row ranks. One that holds work up outranks a held PR (the PRs wait on it). Any
 * other (an offline machine, an account check) ranks under the bugs that need a person and a red
 * CI: Home put its one primary button on "<host> is offline" above 47 bugs that needed a decision
 * (scorecard 2026-12-03). The flag id starts with its kind (work-flags.ts).
 */
function workerImpact(f: { id: string; severity: 'danger' | 'warn' }): number {
  if (f.severity !== 'danger') return 58
  return WORKER_HOLDS_WORK.has(f.id.split(':')[0]) ? 85 : 70
}

/** The row of a key near its end or past it, the same for a machine's key and an app's: one sentence, and the moment for the console to write. */
function keyEndRow(whose: string, ended: boolean, endsAt: string | undefined): Pick<NeedsYouItem, 'impact' | 'text' | 'endsAt'> {
  return { impact: ended ? 70 : 66, text: `${whose} ${ended ? 'has ended' : 'ends soon'}.`, ...(endsAt ? { endsAt } : {}) }
}

/** "A", "A and B", "A, B and C". */
function listOf(names: readonly string[]): string {
  return names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
}

/** At most NEEDS_YOU_MAX items, highest impact first; each one sentence and one button. */
export function buildNeedsYou(input: NeedsYouInput): NeedsYouItem[] {
  const items: NeedsYouItem[] = []
  const pipelineHref = `/pipeline?project=${encodeURIComponent(input.projectId)}`
  const sig = (id: HealthId) => input.health.find((h) => h.id === id && h.status === 'ok')

  const stops = input.safetyStops ?? []
  if (stops.length) {
    const more = stops.length > 1 ? ` (${plural(stops.length - 1, 'more stop')})` : ''
    items.push({
      id: 'safety_stop',
      impact: 110,
      count: stops.length,
      text: `Safety stop: ${stops[0].message}${more}`,
      action: { label: 'Review', to: `/health?view=safety&project=${encodeURIComponent(input.projectId)}` },
    })
  }
  const site = sig('site')
  if (site?.light === 'bad') items.push({ id: 'site_broken', impact: 100, text: `Your live site has ${site.headline}.`, action: { label: 'See pages', to: site.href } })
  if (input.criticalWaiting && input.criticalWaiting > 0) {
    items.push({ id: 'critical_waiting', impact: 90, text: `${plural(input.criticalWaiting, 'critical bug')} ${input.criticalWaiting === 1 ? 'is' : 'are'} open.`, action: { label: input.criticalWaiting === 1 ? 'Open the bug' : 'Open the bugs', to: '/reports?status=open&severity=critical' } })
  }
  const ci = sig('ci')
  // The failing checks are named once, on Home's Health row (ciSignal detail). This line said the
  // same "3 checks failed: …" sentence a second time (ADR 0131 N4, comprehension guard ADR 0118).
  // First of all, as on All apps (ADR 0176): while the main branch fails, no fix can be trusted. The highest impact
  // also keeps it in the list when NEEDS_YOU_MAX cuts it.
  if (ci?.light === 'bad') {
    const n = ci.failing ?? 1
    items.push({ id: 'ci_red', impact: 120, count: n, text: `${plural(n, 'code check')} ${n === 1 ? 'fails' : 'fail'} on your main branch.`, action: { label: 'See what failed', to: '/ci' } })
  }
  const sdk = input.health.find((h) => h.id === 'sdk')
  if (sdk && (sdk.light === 'bad' || sdk.status === 'not_connected')) {
    // Never set up is a step to take, not a fault to fix.
    const neverSent = sdk.status === 'not_connected'
    items.push({ id: 'sdk_silent', impact: 65, text: neverSent ? 'Your app is not sending to Mushi Mushi yet, so users cannot report bugs.' : 'Your app stopped checking in over a week ago.', action: { label: neverSent ? 'Set up the SDK' : 'Fix it', to: sdk.href } })
  }
  if (input.fixQueue) {
    const n = input.fixQueue.needs_you
    if (n > 0) {
      items.push({
        id: 'fixes_need_you',
        impact: 75,
        count: n,
        // A count and its link (text walls round 2, owner 2026-12-15); Fixes says which kind each is.
        text: `${plural(n, 'bug')} ${n === 1 ? 'needs' : 'need'} you`,
        action: { label: 'Open Fixes', to: `/fixes?project=${encodeURIComponent(input.projectId)}` },
      })
    }
  }
  // Same groups, labels and counts the /pipeline page shows. With the queue's
  // count, only the groups that are not one bug's status (SYSTEM_GROUPS).
  const shown = new Set((input.fixFirst ?? []).map((f) => f.id))
  for (const stage of input.pipeline ?? []) {
    for (const g of stage.groups) {
      // A failed fix run needs a person too (J8b: its own tone, not stuck work).
      if ((g.tone !== 'stuck' && g.tone !== 'failed') || g.count === 0) continue
      if ((g.id === 'not_deployed' || g.id === 'not_confirmed_live') && input.noLiveSite) continue
      if (input.fixQueue && !SYSTEM_GROUPS.has(g.id)) continue
      const meta = GROUP_IMPACT[g.id] ?? DEFAULT_GROUP
      // A live outage names each key and its repair. The pipeline group link
      // only said a fix might not start, and listed every possible key problem.
      // J5: with a fixer on request nothing is stopped; Health keeps the quiet line.
      if (g.id === 'autofix_no_agent' && input.fixerOnRequest) continue
      if (g.id === 'autofix_no_agent') {
        const mine = g.items.find((i) => i.projectId === input.projectId)
        if (mine?.repairs && mine.repairs.length > 0 && mine.lastError) {
          items.push({
            id: `pipeline_${g.id}`,
            impact: meta.impact,
            text: mine.lastError,
            steps: [...mine.repairs],
            action: { label: 'Fix keys', to: '/credits#cursor-fix-bugs' },
          })
          continue
        }
      }
      if (g.rootCause && shown.has(g.rootCause.checkId)) continue
      items.push({ id: `pipeline_${g.id}`, impact: meta.impact, text: `${g.label}.`, action: { label: meta.action, to: `${pipelineHref}&group=${encodeURIComponent(g.id)}` } })
    }
  }
  // A local worker that stopped doing useful work (ADR 0048 amendment 2026-10-28): never hidden.
  // The row shown is the one that costs most; the list comes worst first, and sort keeps that order on a tie.
  const workersHref = `/pipeline?tab=workers&project=${encodeURIComponent(input.projectId)}`
  // A worker key near its end has a row of its own: only a person can make the next one, and a louder worker problem hid it.
  const keyEnding = (input.workers ?? []).find((f) => f.id.startsWith('key_ending:'))
  if (keyEnding) {
    const ended = keyEnding.severity === 'danger'
    items.push({ id: `worker_${keyEnding.id}`, ...keyEndRow(`The worker key of ${keyEnding.hostname ?? 'a machine'}`, ended, keyEnding.endsAt), action: { label: 'Open Workers', to: workersHref } })
  }
  const [providerKey, ...moreKeys] = input.providerKeys ?? []
  if (providerKey) {
    const whose = providerKey.shared ? `The ${providerKey.provider} key your apps share` : `The ${providerKey.provider} key of ${listOf(providerKey.apps)}`
    const row = keyEndRow(whose, providerKey.ended, providerKey.endsAt)
    items.push({
      id: `provider_key_ending:${providerKey.id}`,
      ...row,
      text: moreKeys.length ? `${row.text} (${plural(moreKeys.length, 'more key')} on AI keys)` : row.text,
      action: { label: 'Open AI keys', to: `/settings?tab=byok&project=${encodeURIComponent(input.projectId)}` },
    })
  }
  const workers = (input.workers ?? []).filter((f) => !f.id.startsWith('key_ending:')).sort((a, b) => workerImpact(b) - workerImpact(a))
  for (const [i, f] of workers.slice(0, WORKER_ITEMS_MAX).entries()) {
    const more = i === WORKER_ITEMS_MAX - 1 && workers.length > WORKER_ITEMS_MAX ? ` (${plural(workers.length - WORKER_ITEMS_MAX, 'more worker problem')} on Workers)` : ''
    items.push({ id: `worker_${f.id}`, impact: workerImpact(f), text: `Local worker: ${f.title}.${more}`, action: { label: 'Open Workers', to: workersHref } })
  }
  if (input.approvalsWaiting && input.approvalsWaiting > 0) {
    // Above lessons: an agent or a script is stopped until a person answers (ADR 0088).
    items.push({
      id: 'approvals_waiting',
      impact: 72,
      count: input.approvalsWaiting,
      text: approvalsWaitingSentence(input.approvalsWaiting),
      action: { label: 'Review requests', to: `/approvals?project=${encodeURIComponent(input.projectId)}` },
    })
  }
  if (input.cleanupWaiting && input.cleanupWaiting > 0) {
    items.push({
      id: 'cleanup_waiting',
      impact: 66,
      count: input.cleanupWaiting,
      text: `${plural(input.cleanupWaiting, 'repo clean-up')} ${input.cleanupWaiting === 1 ? 'waits' : 'wait'} for your OK.`,
      action: { label: 'Review clean-ups', to: `/fixes?view=prs&project=${encodeURIComponent(input.projectId)}` },
    })
  }
  if (input.placementWaiting && input.placementWaiting > 0) {
    items.push({
      id: 'placement_waiting',
      impact: 64,
      count: input.placementWaiting,
      text: `${plural(input.placementWaiting, 'CI runner change')} ${input.placementWaiting === 1 ? 'waits' : 'wait'} for your OK.`,
      action: { label: 'Review changes', to: `/ci?project=${encodeURIComponent(input.projectId)}` },
    })
  }
  if (input.lessonsWaiting && input.lessonsWaiting > 0) {
    items.push({
      id: 'lessons_waiting',
      impact: 60,
      count: input.lessonsWaiting,
      text: lessonsWaitingSentence(input.lessonsWaiting),
      action: { label: 'Read the rules', to: `/lessons?tab=lessons&project=${encodeURIComponent(input.projectId)}` },
    })
  }
  const judge = input.judgeAgreement
  if (judge && judgeAgreementNeedsYou(judge)) {
    // Promise N7: a diagnosis the grader disagrees with is one to check before its fix merges.
    items.push({
      id: 'judge_agreement',
      impact: 62,
      text: `The grader agreed with ${judge.agreed} of ${plural(judge.graded, 'diagnosis', 'diagnoses')} in the last ${JUDGE_AGREEMENT_DAYS} days. The target is ${Math.round(JUDGE_AGREEMENT_BAR * 100)}%.`,
      action: { label: 'Open Judge', to: `/judge?project=${encodeURIComponent(input.projectId)}` },
    })
  }
  if (input.sdk && ((input.sdk.status === 'outdated' && !input.sdk.fresh) || input.sdk.status === 'deprecated')) {
    const range = input.sdk.version && input.sdk.latest ? ` from ${input.sdk.version} to ${input.sdk.latest}` : ''
    items.push({ id: 'sdk_upgrade', impact: input.sdk.status === 'deprecated' ? 45 : 30, text: `Update the Mushi Mushi SDK${range}.`, action: { label: 'Update', to: '/connect' } })
  }
  return items.sort((a, b) => b.impact - a.impact).slice(0, NEEDS_YOU_MAX)
}

// ── Fix these first (Health checks, plan-simplicity-2026-10 Phase 1) ────────

export interface FixFirstItem {
  /** The check id (`review_followup_key`, `github_access`, …). */
  id: string
  /** The check's row key (`github_access:owner/repo` for one repo). */
  key: string
  part: HealthPart
  severity: HealthSeverity
  title: string
  detail: string
  /** "<N> are waiting on this", when counted. */
  affects: number | null
  fix: HealthFix | null
}

/**
 * The live outage row already names each key and its repair. Drop the same
 * cause from Fix these first so Home does not say it twice.
 */
export function withoutLiveAutofixCause(fixFirst: FixFirstItem[], needsYou: NeedsYouItem[]): FixFirstItem[] {
  const live = needsYou.some((n) => n.id === 'pipeline_autofix_no_agent' && (n.steps?.length ?? 0) > 0)
  return live ? fixFirst.filter((f) => f.id !== 'autofix_agent_key') : fixFirst
}

/** At most three root causes, worst and most waited-on first (health-checks.ts rootCauses). */
export function buildFixFirst(checks: HealthCheck[]): FixFirstItem[] {
  return rootCauses(checks).map((c) => ({ id: c.id, key: c.key, part: c.part, severity: c.severity, title: c.title, detail: c.detail, affects: c.affects, fix: c.fix }))
}

// ── Sitemap ─────────────────────────────────────────────────────────────────

export interface SitemapNode {
  path: string
  /** The last segment, or "Home" for "/". */
  label: string
  depth: number
  views: number
  bugs: number
  broken: boolean
}

export interface SitemapView {
  pages: SitemapNode[]
  /** Distinct pages seen before the cut. */
  totalPages: number
  /** True when the page-view sample hit its row cap. */
  sampled: boolean
}

export const SITEMAP_MAX = 12
const ID_SEGMENT = /^(?:\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16,}|[A-Za-z0-9_-]{24,})$/i
/**
 * A kebab-case slug of words ("director-housing-rent-guide") is a page, not an
 * id, however long: treating 24+ characters as an id merged distinct docs
 * pages into one "/docs/:id" (Journey optimizer on Solo Boss Cloud,
 * 2026-11-13). Ids and hashes carry digits or no dashes.
 */
const WORD_SLUG = /^[a-z]+(?:-[a-z]+)+$/

/** A URL or route as a page path: no origin, query or hash; ids become `:id`. */
export function normalizeRoute(raw: string | null | undefined): string | null {
  if (!raw) return null
  let path = raw.trim()
  if (!path) return null
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(path)) {
    try {
      path = new URL(path).pathname
    } catch {
      return null
    }
  }
  path = path.split(/[?#]/)[0] ?? ''
  if (!path.startsWith('/')) path = `/${path}`
  const segments = path.split('/').filter(Boolean).map((s) => (ID_SEGMENT.test(s) && !WORD_SLUG.test(s) ? ':id' : s))
  const out = `/${segments.join('/')}`
  return out.length > 120 ? out.slice(0, 120) : out
}

/**
 * The page a URL shows, hash routers included: `https://app/#/accounts?x=1` is
 * `/#/accounts`, the name the web SDK's inventory gives it (deriveRoute). `#/`
 * is the router's home, so it stays on the URL's own path, and `#section` is an
 * anchor. Home's page list only: the journey map reads scanned links, which
 * carry no hash, so a hash page there would look like one nothing links to.
 */
function sitemapPath(raw: string): string | null {
  const at = raw.indexOf('#/')
  if (at >= 0 && at === raw.indexOf('#')) {
    const inner = normalizeRoute(raw.slice(at + 1))
    if (inner && inner !== '/') return `/#${inner}`
  }
  // One page, one path: the console's old base path folds into its page (review r8 #30, ADR 0091).
  const path = normalizeRoute(raw)
  return path ? canonicalRoute(path) : null
}

export interface SitemapInput {
  /** Routes from page views (one entry per view). */
  views: string[]
  viewsCapped: boolean
  /** URLs of the open bugs (one entry per bug; _shared/open-bugs.ts). */
  bugUrls: string[]
  /** URLs of open broken pages. */
  brokenUrls: string[]
  /** Where the app is served; report URLs elsewhere are left out (belongsToApp). */
  addresses?: AppAddress[]
}

/** Where an app is served: a host (no `www.`, port kept unless default) and a base path ('' = the whole host). */
export interface AppAddress {
  host: string
  basePath: string
}

function addressOf(raw: string): AppAddress | null {
  try {
    const u = new URL(raw.trim())
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
    const host = u.hostname.toLowerCase().replace(/^www\./, '') + (u.port ? `:${u.port}` : '')
    // Only the first segment scopes: a base like /app/login still covers /app.
    // A locale (/en, /ja-JP) is a language, not the app's place on the host.
    const first = u.pathname.split('/').find(Boolean) ?? ''
    return { host, basePath: !first || LOCALE_SEGMENT.test(first) ? '' : `/${first}` }
  } catch {
    return null
  }
}

const LOCALE_SEGMENT = /^[a-z]{2}(?:[-_][a-z]{2,4})?$/i

/** The app's addresses from every place it is known: site watch, site audit, crawler, SDK key origins. */
export function appAddresses(urls: Array<string | null | undefined>): AppAddress[] {
  const out = new Map<string, AppAddress>()
  for (const raw of urls) {
    const a = raw ? addressOf(raw) : null
    if (a) out.set(`${a.host}${a.basePath}`, a)
  }
  return [...out.values()]
}

/** Schemes that are never one of the app's pages. */
const FOREIGN_SCHEMES = new Set(['about:', 'data:', 'blob:', 'javascript:', 'chrome-extension:', 'moz-extension:', 'safari-web-extension:', 'view-source:'])

/**
 * Whether a report or broken-page URL is one of this app's own pages. A
 * report imported from Sentry, GitHub or a code audit can carry a URL on
 * another site (github.com/…/blob/…); it must not show up as an app page.
 * Kept: paths without an origin, app schemes (capacitor:, ionic:, file:,
 * tauri:…), local development hosts, and hosts the app is served from, under
 * that address's base path when it has one (several apps can share a host:
 * kensaur.us/glot-it, kensaur.us/mushi-mushi). With no known address
 * everything is kept, as before.
 */
export function belongsToApp(raw: string, addresses: AppAddress[]): boolean {
  const text = raw.trim()
  if (!/^[a-z][a-z0-9+.-]*:/i.test(text)) return true
  let u: URL
  try {
    u = new URL(text)
  } catch {
    return false
  }
  if (FOREIGN_SCHEMES.has(u.protocol)) return false
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return true
  if (isLocalOrigin(u.origin) || addresses.length === 0) return true
  let path: string
  let host: string
  try {
    host = u.hostname.toLowerCase().replace(/^www\./, '') + (u.port ? `:${u.port}` : '')
    path = u.pathname.replace(/\/+$/, '')
  } catch {
    return false
  }
  // The app's host or one of its subdomains (an apex watch covers app.example.com).
  const same = addresses.filter((a) => a.host === host || host.endsWith(`.${a.host}`))
  // SDK origins carry no path; a watched or audited address with a base path
  // says which part of a shared host is this app.
  const scoped = same.filter((a) => a.basePath)
  const pool = scoped.length > 0 ? scoped : same
  return pool.some((a) => !a.basePath || path === a.basePath || path.startsWith(`${a.basePath}/`))
}

export function buildSitemap(input: SitemapInput): SitemapView {
  const stats = new Map<string, { views: number; bugs: number; broken: boolean }>()
  const bump = (raw: string, key: 'views' | 'bugs' | 'broken') => {
    const path = sitemapPath(raw)
    if (!path) return
    const s = stats.get(path) ?? { views: 0, bugs: 0, broken: false }
    if (key === 'broken') s.broken = true
    else s[key] += 1
    stats.set(path, s)
  }
  for (const v of input.views) bump(v, 'views')
  const own = (u: string) => belongsToApp(u, input.addresses ?? [])
  for (const u of input.bugUrls) if (own(u)) bump(u, 'bugs')
  for (const u of input.brokenUrls) if (own(u)) bump(u, 'broken')

  const score = (s: { views: number; bugs: number; broken: boolean }) => s.views + s.bugs * 5 + (s.broken ? 50 : 0)
  const top = [...stats.entries()].sort((a, b) => score(b[1]) - score(a[1]) || a[0].localeCompare(b[0])).slice(0, SITEMAP_MAX)
  const chosen = new Map(top)
  // Every chosen page sits under its first segment, so the tree has two levels.
  const sections = new Map<string, string[]>()
  for (const path of chosen.keys()) {
    if (path === '/') continue
    // A hash page (/#/accounts) has no "/#" page above it.
    const head = path.startsWith('/#/') ? `/#/${path.split('/')[2]}` : `/${path.split('/')[1]}`
    sections.set(head, [...(sections.get(head) ?? []), path])
  }
  const zero = { views: 0, bugs: 0, broken: false }
  const node = (path: string, depth: number): SitemapNode => {
    const s = chosen.get(path) ?? stats.get(path) ?? zero
    return { path, label: path === '/' ? 'Home' : path.split('/').filter(Boolean).at(-1) ?? path, depth, views: s.views, bugs: s.bugs, broken: s.broken }
  }
  const pages: SitemapNode[] = [node('/', 0)]
  const ordered = [...sections.entries()].sort((a, b) => {
    const total = (paths: string[]) => paths.reduce((n, p) => n + score(chosen.get(p) ?? zero), 0)
    return total(b[1]) - total(a[1]) || a[0].localeCompare(b[0])
  })
  for (const [head, paths] of ordered) {
    pages.push(node(head, 1))
    for (const p of paths.filter((x) => x !== head).sort()) pages.push(node(p, 2))
  }
  return { pages: stats.size === 0 ? [] : pages, totalPages: stats.size, sampled: input.viewsCapped }
}

// ── This week vs last ───────────────────────────────────────────────────────

/** The fixes list filtered to merged attempts (apps/admin lib/statCardLinks.ts). */
export const FIXES_MERGED_HREF = '/fixes?tab=attempts&status=merged'

export interface WeekRow {
  id: 'reports' | 'critical' | 'merged' | 'sessions'
  label: string
  thisWeek: number
  lastWeek: number
  /** For this row, is more better? Drives the arrow's colour. */
  moreIsBetter: boolean
  href: string
  /**
   * Daily counts over both weeks, oldest first (WEEK_SERIES_DAYS UTC days
   * from last week's first midnight; the last entry is today so far). Absent
   * when the rows behind it could not all be read: no sparkline beats a
   * wrong shape. Added 2026-11-18 for Home's per-row sparkline.
   */
  daily?: number[]
  /**
   * The same days split by who filed them (reports only; console review 2026-12-18 G2: one 60-report
   * audit day flattened every other day). people + team + audits = daily, day by day. Absent when the
   * rows could not all be read.
   */
  dailyParts?: Record<ReportOrigin, number[]>
}

/** Days in a week row's series: last week and this week. */
const WEEK_SERIES_DAYS = 14

/**
 * Count timestamps per UTC day from `start` (a UTC midnight), oldest first.
 * Anything before `start` or past the last day is ignored; so is a bad date.
 */
export function dailyCounts(timestamps: ReadonlyArray<string | null | undefined>, start: string, days: number = WEEK_SERIES_DAYS): number[] {
  const out = new Array<number>(days).fill(0)
  const t0 = Date.parse(start)
  if (!Number.isFinite(t0)) return out
  for (const ts of timestamps) {
    if (!ts) continue
    const t = Date.parse(ts)
    if (!Number.isFinite(t) || t < t0) continue
    const i = Math.floor((t - t0) / DAY)
    if (i < days) out[i] += 1
  }
  return out
}

/**
 * Who filed a report, in three groups for the week's chart: the app's people (end users, paid testers),
 * the team, and audits and agents with the machines (reporter-kind.ts). An AI agent's own account is an
 * agent's whatever its stored kind says: the database cannot read MUSHI_AGENT_USER_IDS, so its console
 * filings are stored as the team's (reporter-kind.ts rule 6).
 */
export type ReportOrigin = 'people' | 'team' | 'audits'
export const REPORT_ORIGINS: readonly ReportOrigin[] = ['people', 'team', 'audits']

export function reportOrigin(row: ReporterKindInput & { filed_by?: string | null }, agentIds: ReadonlySet<string>): ReportOrigin {
  if (row.filed_by && agentIds.has(row.filed_by)) return 'audits'
  const kind = reporterKindOf(row)
  return kind === 'end_user' || kind === 'tester' ? 'people' : kind === 'operator' ? 'team' : 'audits'
}

/** dailyCounts per origin; the three add up to dailyCounts of every row. */
export function dailyOriginCounts(rows: ReadonlyArray<{ at: string | null | undefined; origin: ReportOrigin }>, start: string, days: number = WEEK_SERIES_DAYS): Record<ReportOrigin, number[]> {
  const out = {} as Record<ReportOrigin, number[]>
  for (const o of REPORT_ORIGINS) out[o] = dailyCounts(rows.filter((r) => r.origin === o).map((r) => r.at), start, days)
  return out
}

export function buildWeek(c: {
  reports: [number, number]
  critical: [number, number]
  merged: [number, number]
  sessions: [number, number] | null
  /** Per-row daily series (dailyCounts); a row left out or null gets none. */
  daily?: Partial<Record<WeekRow['id'], number[] | null>>
  /** The reports' days by origin (dailyOriginCounts); null when not read. */
  reportParts?: Record<ReportOrigin, number[]> | null
}): WeekRow[] {
  const series = (id: WeekRow['id']) => {
    const d = c.daily?.[id]
    return d && d.length > 0 ? { daily: d } : {}
  }
  const rows: WeekRow[] = [
    { id: 'reports', label: 'Bug reports', thisWeek: c.reports[0], lastWeek: c.reports[1], moreIsBetter: false, href: '/reports?days=7', ...series('reports'), ...(c.reportParts && series('reports').daily ? { dailyParts: c.reportParts } : {}) },
    { id: 'critical', label: 'Critical bugs', thisWeek: c.critical[0], lastWeek: c.critical[1], moreIsBetter: false, href: '/reports?days=7&severity=critical', ...series('critical') },
    { id: 'merged', label: 'Fixes merged', thisWeek: c.merged[0], lastWeek: c.merged[1], moreIsBetter: true, href: FIXES_MERGED_HREF, ...series('merged') },
  ]
  // Sessions the SDK started, not page views (Home's page list) or visits that sent page views (Journey optimizer).
  if (c.sessions) rows.push({ id: 'sessions', label: 'App sessions', thisWeek: c.sessions[0], lastWeek: c.sessions[1], moreIsBetter: true, href: '/portfolio?view=users', ...series('sessions') })
  return rows
}

// ── Recent activity, grouped ────────────────────────────────────────────────

export interface ActivityLine {
  id: string
  text: string
  to: string
}

export function buildActivity(c: {
  reportsToday: number
  reportsWeek: number
  mergedToday: number
  mergedWeek: number
  prsOpenedWeek: number
  /**
   * New versions the deploy checks saw live this week. Not the checks: a row of
   * deploy_observations is one check, so "52 deploys seen" counted 52 checks of
   * 32 versions, and an app whose checks see no version read "13 deploys".
   */
  versionsWeek: number
  lastDeploy: { at: string; version: string | null } | null
}): ActivityLine[] {
  const lines: ActivityLine[] = []
  if (c.mergedToday > 0) lines.push({ id: 'merged_today', text: `${plural(c.mergedToday, 'fix', 'fixes')} merged today`, to: FIXES_MERGED_HREF })
  else if (c.mergedWeek > 0) lines.push({ id: 'merged_week', text: `${plural(c.mergedWeek, 'fix', 'fixes')} merged this week`, to: FIXES_MERGED_HREF })
  if (c.prsOpenedWeek > 0) lines.push({ id: 'prs_week', text: `${plural(c.prsOpenedWeek, 'fix PR')} opened this week`, to: '/fixes?tab=attempts' })
  if (c.reportsToday > 0) lines.push({ id: 'reports_today', text: `${plural(c.reportsToday, 'bug report')} came in today`, to: '/reports?days=1' })
  else if (c.reportsWeek > 0) lines.push({ id: 'reports_week', text: `${plural(c.reportsWeek, 'bug report')} came in this week`, to: '/reports?days=7' })
  if (c.versionsWeek > 0) {
    const v = c.lastDeploy?.version ? `, latest ${c.lastDeploy.version}` : ''
    lines.push({ id: 'deploys_week', text: `${plural(c.versionsWeek, 'new version')} went live this week${v}`, to: '/releases' })
  }
  return lines
}

// ── App info ────────────────────────────────────────────────────────────────

export type Platform = 'web' | 'ios' | 'android'

/** Platforms from the live URL, the store icon source and SDK user agents / origins. */
export function detectPlatforms(input: { liveUrl: string | null; iconSource: string | null; agents: Array<string | null>; origins: Array<string | null> }): Platform[] {
  const out = new Set<Platform>()
  if (input.liveUrl) out.add('web')
  if (input.iconSource === 'app_store') out.add('ios')
  if (input.iconSource === 'google_play') out.add('android')
  for (const o of input.origins) if (o && /^https?:\/\//i.test(o) && !isLocalOrigin(o)) out.add('web')
  for (const a of input.agents) {
    if (!a) continue
    if (/CFNetwork|iPhone|iPad|iOS/i.test(a)) out.add('ios')
    if (/okhttp|Android/i.test(a)) out.add('android')
  }
  return (['web', 'ios', 'android'] as const).filter((p) => out.has(p))
}

export function isLocalOrigin(origin: string): boolean {
  try {
    const h = new URL(origin).hostname
    return h === 'localhost' || h === '127.0.0.1' || h.endsWith('.local') || h === '0.0.0.0'
  } catch {
    return true
  }
}

/**
 * The app's live address, the one definition (r8 walk #22: Connect said "No live site address is
 * known" while Home linked kensaur.us ↗; Home, Connect's site-policy check, Journeys and the
 * thumbnail each picked their own). Order: the watched site, the audited site, the address saved in
 * Settings (crawler_base_url), an address the app declares (its recipe's deploy targets, the last
 * story-map crawl), then the public origin its SDK reported from. Read it with `readLiveUrl`
 * (live-url.ts) unless the caller already holds these rows.
 */
export function pickLiveUrl(c: {
  watch: string | null
  audit: string | null
  crawler?: string | null
  declared?: ReadonlyArray<string | null | undefined>
  origins: Array<string | null>
}): string | null {
  const set = [c.watch, c.audit, c.crawler ?? null, ...(c.declared ?? [])].find((u): u is string => !!u && /^https?:\/\//i.test(u))
  if (set) return set
  const origin = c.origins.find((o) => !!o && /^https:\/\//i.test(o) && !isLocalOrigin(o))
  return origin ?? null
}

// ── Thumbnail ───────────────────────────────────────────────────────────────

export const THUMBNAIL_STALE_MS = 7 * DAY
/** Refresh: one capture per app per 10 minutes. */
export const THUMBNAIL_MANUAL_GAP_MS = 10 * 60_000
/** Capture on view: at most one try a day. */
export const THUMBNAIL_AUTO_GAP_MS = DAY

/** Whether opening Home should capture a fresh thumbnail in the background. */
export function shouldAutoCapture(c: {
  watchActive: boolean
  ownKey: boolean
  pageUrl: string | null
  capturedAt: string | null
  lastAttemptAt: string | null
  now: Date
}): boolean {
  if (!c.watchActive || !c.ownKey || !c.pageUrl) return false
  const t = c.now.getTime()
  if (c.lastAttemptAt && t - Date.parse(c.lastAttemptAt) < THUMBNAIL_AUTO_GAP_MS) return false
  return !c.capturedAt || t - Date.parse(c.capturedAt) > THUMBNAIL_STALE_MS
}

// ── Access ──────────────────────────────────────────────────────────────────

export type KeyKind = 'sdk' | 'mcp' | 'other'

export function keyKind(scopes: readonly string[] | null | undefined): KeyKind {
  const s = scopes ?? []
  if (s.some((x) => x.startsWith('mcp:'))) return 'mcp'
  if (s.includes('report:write')) return 'sdk'
  return 'other'
}

// ── Helpers ─────────────────────────────────────────────────────────────────

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`
}

function formatMs(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`
}

function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null
  const s = [...values].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}
