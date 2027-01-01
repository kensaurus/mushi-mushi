/**
 * FILE: apps/admin/src/lib/projectHome.ts
 * PURPOSE: The shape of GET /v1/admin/projects/:id/home (the per-app Home,
 *          server: api/routes/project-home.ts + _shared/project-home.ts),
 *          and small display helpers its sections share.
 */

import type { factAttrs } from './facts'
import type { ActivationStepsPayload } from './activationChecklist'
import type { FirstStepsPayload } from './firstStepsCopy'

type SectionStatus = 'ok' | 'not_connected' | 'error'

interface ConnectHint {
  label: string
  to: string
}

export interface HomeSection<T> {
  status: SectionStatus
  data: T | null
  connect: ConnectHint | null
  error: string | null
}

export type Light = 'good' | 'warn' | 'bad' | 'busy' | 'off'
type HealthId = 'site' | 'errors' | 'sdk' | 'ci' | 'setup'

export interface HealthSignal {
  id: HealthId
  label: string
  status: SectionStatus
  light: Light
  headline: string
  detail: string | null
  at: string | null
  href: string
  connect: ConnectHint | null
  /** Site light only (J7): `suggest` offers "No live site"; `none` means the owner chose it. */
  liveSite?: 'suggest' | 'none'
}

export type Platform = 'web' | 'ios' | 'android'

export interface HomeApp {
  name: string
  slug: string | null
  iconUrl: string | null
  liveUrl: string | null
  platforms: Platform[]
  version: { value: string; at: string } | null
  /** What is live: the newest production deploy that worked (server seen-version.ts liveDeployFrom). Absent from an older API. */
  live?: LiveDeploy | null
  /** The highest version a bug report carried: what the app reported, not what is deployed. Absent from an older API. */
  seenInApp?: SeenInApp | null
  sdkOrigin: string | null
  repoUrl: string | null
  thumbnail: { url: string; capturedAt: string | null; pageUrl: string | null } | null
  thumbnailState: {
    available: boolean
    canRefresh: boolean
    reason: string | null
    lastError: string | null
    lastAttemptAt: string | null
  }
}

export interface NeedsYouItem {
  id: string
  impact: number
  text: string
  /**
   * `external`: `to` is a full https address, opened in a new tab (the operator's stale-decisions
   * row links to GitHub, lib/delegatedDecisions.ts). Server rows are console routes.
   */
  action: ConnectHint & { external?: boolean }
  /** The number in `text` (the Fixes queue row), for "+3 since you last looked"; with `unit`, drawn in its own column. */
  count?: number
  /** What `count` counts ("fixes"), for a row the console words itself: the number is then not in `text`. */
  unit?: string
  /** When a key ends or ended (ISO); the row writes it in the reader's time zone. */
  endsAt?: string
  /** One short line under `text`: why it waits for a person. */
  detail?: string
  /** The row as one sentence when it is the first task (lib/homeFirst), where `text` and its number read badly as one sentence. */
  say?: { headline: string; facts?: string }
  /** What to do about each Cursor key, when automatic fixes are already stopped. */
  steps?: string[]
  /** The registered fact `text` says (lib/facts.ts), so the row carries its id for the parity test. */
  fact?: ReturnType<typeof factAttrs>
}

/**
 * One of the signed-in person's own gates from the server (review r7 S5; _shared/owner-gates.ts):
 * no authenticator app that counts yet. The console adds the others (lib/homeOwnerGates.ts).
 */
export interface OwnerGateItem {
  id: 'gate_authenticator'
  text: string
  action: ConnectHint
  /** gate_authenticator: not set up, or added and not counting yet. */
  state?: 'none' | 'waiting'
  /** gate_authenticator 'waiting': when Mushi Mushi emailed about it (ISO); null before any email. */
  alertedAt?: string | null
}

/** A Health check's fix (server `_shared/health-checks.ts` HealthFix). */
type HealthFix =
  | { kind: 'auto'; label: string; action: string }
  | { kind: 'one_click'; label: string; to: string; action?: string }
  | { kind: 'guided'; label: string; steps: string[]; to?: string }

/** One root cause in "Fix these first" (server `buildFixFirst`). */
export interface FixFirstItem {
  id: string
  key: string
  part: string
  severity: 'critical' | 'warn' | 'info'
  title: string
  detail: string
  /** How many items wait on it, when counted. */
  affects: number | null
  fix: HealthFix | null
}

type StationId = 'waiting' | 'fix' | 'ci' | 'train' | 'merged' | 'deployed'

interface Station {
  id: StationId
  label: string
  count: number
  stuck: number
  /** Of `count`, fix runs that failed (J8b), shown apart as "N failed". Absent from an older API. */
  failed?: number
  /** Stuck reverts listed here but counted at another station ("1 revert stuck"). Absent from an older API. */
  reverts?: number
}

export const SEVERITIES = ['critical', 'high', 'medium', 'low', 'unrated'] as const
export type SeverityKey = (typeof SEVERITIES)[number]

export interface HomeRelease {
  stations: Station[]
  train: { state: string; prNumber: number | null; members: number; createdAt: string; repo: string; active: boolean } | null
  lastDeploy: { at: string; version: string | null; ok: boolean } | null
  /**
   * The newest version seen, by a deploy check or a bug report's release tag
   * (server latestSeenVersion); the app card's chip reads the same. Absent from an older API.
   */
  lastSeen?: { version: string; at: string; seenIn: 'deploy' | 'report' } | null
  /** What is live, as the app card and the Releases timeline say it. Absent from an older API. */
  live?: LiveDeploy | null
  /** The highest version a bug report carried, labelled as such. Absent from an older API. */
  seenInApp?: SeenInApp | null
  /** Every open report; `updates` says how many of them are library updates (absent from an older API). openBugsOf takes them apart. */
  waiting: { counts: Record<SeverityKey, number>; total: number; updates?: Record<SeverityKey, number> } | null
  waitingError: string | null
  /** Bugs with the status "fixing", the same count as the Bugs page's Fixing tab. Absent from an older API, null when it could not be counted. */
  fixing?: number | null
}

/** The Bugs page on the library updates alone: Open leaves them out. */
export const UPDATES_HREF = '/reports?status=open&source=update'

/** "8 library updates", or null when there is none. */
export function updatesText(n: number | undefined): string | null {
  return n ? `${n} library ${n === 1 ? 'update' : 'updates'}` : null
}

/** The open bugs without the library updates, and those updates counted: the two numbers All apps shows for an app. */
export function openBugsOf(waiting: HomeRelease['waiting'] | undefined): { counts: Record<SeverityKey, number>; total: number; updates: number } | null {
  if (!waiting) return null
  const updates = SEVERITIES.reduce((n, s) => n + (waiting.updates?.[s] ?? 0), 0)
  const counts = Object.fromEntries(SEVERITIES.map((s) => [s, waiting.counts[s] - (waiting.updates?.[s] ?? 0)])) as Record<SeverityKey, number>
  return { counts, total: waiting.total - updates, updates }
}

export interface SitemapNode {
  path: string
  label: string
  depth: number
  views: number
  bugs: number
  broken: boolean
}

export interface HomeSitemap {
  pages: SitemapNode[]
  totalPages: number
  sampled: boolean
}

export interface WeekRow {
  id: 'reports' | 'critical' | 'merged' | 'sessions'
  label: string
  thisWeek: number
  lastWeek: number
  moreIsBetter: boolean
  href: string
  /**
   * Daily counts over both weeks, oldest first (14 UTC days, the last is
   * today so far). Absent on an older server or when the server could not
   * read every row behind it; the row then shows no chart.
   */
  daily?: number[]
  /**
   * Bug reports only: the same days split by who filed them (console review 2026-12-18 G2): the app's
   * people, the team, and audits with agents and machines. They add up to `daily`. Absent on an older
   * server or when not every row was read.
   */
  dailyParts?: Record<'people' | 'team' | 'audits', number[]>
}

export interface ActivityLine {
  id: string
  text: string
  to: string
}

export type SdkFreshness = 'up-to-date' | 'outdated' | 'deprecated' | 'unknown'

export interface HomeAccess {
  projectId: string
  createdAt: string
  repo: { url: string; branch: string | null } | null
  members: { total: number; people: Array<{ name: string | null; avatarUrl: string | null; role: string }> }
  sdk: { package: string | null; version: string | null; latest: string | null; status: SdkFreshness }
  keys: Array<{ label: string; kind: 'sdk' | 'mcp' | 'other'; lastUsedAt: string | null; createdAt: string }>
  keysTotal: number
  keysReadable: boolean
}

export interface ProjectHome {
  generatedAt: string
  projectId: string
  app: HomeSection<HomeApp>
  health: HomeSection<HealthSignal[]>
  /** Root causes first, at most three (older servers send none). */
  fixFirst?: HomeSection<FixFirstItem[]>
  needsYou: HomeSection<NeedsYouItem[]>
  /**
   * The caller's own gates, shown first (review r7 S5). Null for someone who cannot act (a viewer);
   * absent from older servers. A gate whose read failed is left out and named in `partial`
   * ('factors').
   */
  ownerGates?: OwnerGateItem[] | null
  release: HomeSection<HomeRelease>
  sitemap: HomeSection<HomeSitemap>
  week: HomeSection<WeekRow[]>
  activity: HomeSection<ActivityLine[]>
  access: HomeSection<HomeAccess>
  /** "Count visits" is off for this app: no session row and no page views. Absent on an older server. */
  visitsOff?: boolean
  /** Reads Needs you could not use; the list may be incomplete. */
  partial: string[]
  /** The account's A1-A3 first steps (ADR 0075 §10); null or absent when not read. */
  activation?: ActivationStepsPayload | null
  /** ADR 0128: the operators' feature `starting_point` is on for this app. Absent on older servers. */
  startingPoint?: boolean
  /** ADR 0128: the starting point's steps, sent for `?goal=` while the flag is on; else null. */
  firstSteps?: FirstStepsPayload | null
}


export const LIGHT_WORD: Record<Light, string> = {
  good: 'Good',
  warn: 'Check',
  bad: 'Problem',
  busy: 'Running',
  off: 'No signal',
}

/** Severity names on Home; colours come from the console's one severity palette (lib/severityTraffic). */
export const SEVERITY_LABEL: Record<SeverityKey, string> = {
  critical: 'Critical',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
  unrated: 'Not rated yet',
}

/** Initials for an avatar with no picture. */
export function initialsOf(name: string | null): string {
  if (!name) return '?'
  const parts = name.trim().split(/[\s._-]+/).filter(Boolean)
  return ((parts[0]?.[0] ?? '') + (parts[1]?.[0] ?? '')).toUpperCase() || '?'
}

/** The newest production deploy that worked: its commit, and its version when it recorded one (never a sha). */
export interface LiveDeploy {
  at: string
  commit: string | null
  version: string | null
  source: string
}

/** A version a bug report carried (app_version or its Sentry release). */
export interface SeenInApp {
  version: string
  at: string
  seenIn: 'deploy' | 'report'
}

/**
 * What is live, in words: "Version 1.4.0" when the deploy recorded a version, else "Commit 13856c5".
 * Home said "Version 0.1.787" (a bug report five days old) while commit 13856c5 was live (lead's walk,
 * 2026-12-10): a deploy is named by what it deployed, never by a version a user's app reported.
 */
export function liveDeployLabel(live: Pick<LiveDeploy, 'commit' | 'version'>): string {
  if (live.version) return appVersionLabel(live.version)
  return live.commit ? `Commit ${live.commit.slice(0, 7)}` : 'A deploy'
}

/**
 * An app version as words: "Version 36", "Version 1.117.0". A bare "36" beside the platform chips
 * read as an unexplained count (ADR 0131, live walk 2026-12-08, finding 7). A leading "v" is dropped
 * so it does not read "Version v1.2".
 */
export function appVersionLabel(value: string): string {
  return `Version ${value.trim().replace(/^v(?=\d)/i, '')}`
}

/**
 * The site as people say it: host plus path ("kensaur.us/mushi-mushi"). A bare
 * host named the company homepage for an app that lives under a path.
 */
export function siteLabel(url: string | null): string | null {
  if (!url) return null
  try {
    const u = new URL(url)
    const path = u.pathname.replace(/\/+$/, '')
    return path ? `${u.host}${path}` : u.host
  } catch {
    return url
  }
}

/** "+3", "−2" or "same" for a week row. More reports are not bad by themselves: only critical bugs get amber. */
export function weekDelta(row: Pick<WeekRow, 'id' | 'thisWeek' | 'lastWeek' | 'moreIsBetter'>): { text: string; tone: 'ok' | 'warn' | 'neutral' } {
  const d = row.thisWeek - row.lastWeek
  if (d === 0) return { text: 'same', tone: 'neutral' }
  const better = d > 0 === row.moreIsBetter
  return { text: `${d > 0 ? '+' : '−'}${Math.abs(d)}`, tone: row.id === 'reports' ? 'neutral' : better ? 'ok' : row.id === 'critical' ? 'warn' : 'neutral' }
}
