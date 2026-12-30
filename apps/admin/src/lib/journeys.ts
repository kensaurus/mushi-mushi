/**
 * FILE: apps/admin/src/lib/journeys.ts
 * PURPOSE: Types and wording for the Journey optimizer (/journeys, ADR 0058).
 *          The shapes mirror GET /v1/admin/projects/:id/journeys
 *          (packages/server/supabase/functions/api/routes/journeys.ts and
 *          _shared/journey-map.ts).
 */

import { consoleDate } from './format'

export type JourneyFindingKind =
  | 'broken'
  | 'dead_end'
  | 'high_exit'
  | 'loop'
  | 'reload'
  | 'duplicate_page'
  | 'route_variant'
  | 'duplicate_title'
  | 'orphan'
  | 'deep_page'
  | 'unvisited'

export type JourneySeverity = 'high' | 'medium' | 'low'

export interface JourneyFinding {
  id: string
  kind: JourneyFindingKind
  severity: JourneySeverity
  pages: string[]
  title: string
  detail: string
  suggestion: string
  prompt: string
}

export interface JourneyNode {
  path: string
  label: string
  visits: number
  entries: number
  exits: number
  exitRate: number | null
  inScan: boolean
  inbound: number | null
  outbound: number | null
  depth: number | null
  broken: boolean
  issues: JourneyFindingKind[]
}

interface JourneyEdge {
  from: string
  to: string
  moves: number
  linked: boolean
}

interface JourneyFlow {
  pages: string[]
  sessions: number
}

export interface JourneyMap {
  stats: {
    sessions: number
    pageViews: number
    pages: number
    avgPagesPerSession: number | null
    bounceRate: number | null
    sampled: boolean
    /** Page changes are not arriving (server pageChangeCheck): pages per visit and leave rates are not measured. */
    pageChangesMissing?: boolean
  }
  score: number
  rootPath: string
  nodes: JourneyNode[]
  edges: JourneyEdge[]
  flows: JourneyFlow[]
  findings: JourneyFinding[]
}

export interface JourneyScan {
  id: string
  status: 'running' | 'done' | 'failed'
  baseUrl: string
  pageCount: number
  error: string | null
  createdAt: string
  finishedAt: string | null
}

export interface JourneysData {
  days: number
  liveUrl: string | null
  scan: JourneyScan | null
  mapScan: JourneyScan | null
  /** On-demand visit recording window (SDK `trackSessions: 'on-demand'`); `until` null = off. */
  recording: { until: string | null; sampleRate: number }
  map: JourneyMap
  /** Every app session in the window (review r8 #13); null when unread: the map then has only visits that opened another page. */
  visits?: number | null
  /** Review r9 NEW 5: visits of 5 minutes or more, how many recorded one page; absent from an older server. */
  pageChanges?: {
    longVisits: number
    longOnePage: number
    missing: boolean
    /** They were missing and arrive again: the map counts the visits since then only. */
    countsFrom?: string | null
    /** Long visits since page changes are recorded again, while the map waits for ten. */
    newerVisits?: number
  }
}

export const JOURNEY_DAYS = ['7', '30', '90'] as const
export type JourneyDays = (typeof JOURNEY_DAYS)[number]

export const journeysPath = (projectId: string, days: JourneyDays) => `/v1/admin/projects/${projectId}/journeys?days=${days}`
export const journeyScanPath = (projectId: string) => `/v1/admin/projects/${projectId}/journeys/scan`
export const journeyRecordingPath = (projectId: string) => `/v1/admin/projects/${projectId}/journeys/recording`

export const RECORDING_HOURS = [
  { id: '1', label: '1 hour' },
  { id: '24', label: '1 day' },
  { id: '168', label: '1 week' },
] as const
export const RECORDING_SAMPLES = [
  { id: '0.1', label: '10%' },
  { id: '0.5', label: '50%' },
  { id: '1', label: 'Everyone' },
] as const

/** The live address with the tab opt-in for `trackSessions: 'on-demand'`. */
export function testLink(liveUrl: string | null): string | null {
  if (!liveUrl) return null
  try {
    const u = new URL(liveUrl)
    u.searchParams.set('mushi_journeys', '1')
    return u.toString()
  } catch {
    return null
  }
}

/** Short names for each kind of finding, used on chips and filters. */
export const KIND_LABEL: Record<JourneyFindingKind, string> = {
  broken: 'Broken page',
  dead_end: 'Dead end',
  high_exit: 'Visits end here',
  loop: 'Wrong door',
  reload: 'Reloaded',
  duplicate_page: 'Duplicate pages',
  route_variant: 'Same page, two addresses',
  duplicate_title: 'Same title',
  orphan: 'Nothing links here',
  deep_page: 'Too deep',
  unvisited: 'Never opened',
}

/** What each short name means, in a sentence: beside the map's cards and the chips, whose two words cannot say it. */
export const KIND_SENTENCE: Record<JourneyFindingKind, string> = {
  broken: 'The live-site watch found this page failing.',
  dead_end: 'Most visits end here, and the page links nowhere but the menu.',
  high_exit: 'Most visits that reach the page end on it.',
  loop: 'People open a page, come back within seconds and pick a different one.',
  reload: 'People open the same page again right away.',
  duplicate_page: 'Two or more pages share most of their text.',
  route_variant: 'One page answers at more than one address.',
  duplicate_title: 'Two or more pages have the same title, so nobody can tell them apart.',
  orphan: 'No page of the site links to it.',
  deep_page: 'It takes 4 or more clicks from the start page.',
  unvisited: 'The scan found it, and no visit opened it.',
}

/** Which source a kind needs, so the empty state can say what to turn on. */
export const KIND_SOURCE: Record<JourneyFindingKind, 'visits' | 'scan' | 'watch'> = {
  broken: 'watch',
  dead_end: 'visits',
  high_exit: 'visits',
  loop: 'visits',
  reload: 'visits',
  duplicate_page: 'scan',
  route_variant: 'scan',
  duplicate_title: 'scan',
  orphan: 'scan',
  deep_page: 'scan',
  unvisited: 'scan',
}

export const SEVERITY_LABEL: Record<JourneySeverity, string> = {
  high: 'Fix first',
  medium: 'Worth fixing',
  low: 'Tidy up',
}

const SEVERITY_ORDER: Record<JourneySeverity, number> = { high: 0, medium: 1, low: 2 }

/** The problem to start with: the first of the worst severity, in the server's order. */
export function worstFinding(findings: readonly JourneyFinding[]): JourneyFinding | null {
  return findings.reduce<JourneyFinding | null>((worst, f) => (worst && SEVERITY_ORDER[worst.severity] <= SEVERITY_ORDER[f.severity] ? worst : f), null)
}

/** The worst severity among a node's issues, for its colour on the map. */
export function nodeSeverity(node: JourneyNode, findings: JourneyFinding[]): JourneySeverity | null {
  let worst: JourneySeverity | null = null
  for (const f of findings) {
    if (!f.pages.includes(node.path)) continue
    if (f.severity === 'high') return 'high'
    if (f.severity === 'medium') worst = 'medium'
    else if (!worst) worst = 'low'
  }
  return worst
}

function scoreTone(score: number): 'ok' | 'warn' | 'danger' {
  if (score >= 80) return 'ok'
  if (score >= 50) return 'warn'
  return 'danger'
}

/**
 * The Journey score card. The score is 100 minus the problems found, so before
 * a site scan it read "100 · no problems found" beside "Not scanned yet"
 * (owner, 2026-11-18). It says "not scanned yet" until a scan exists.
 */
export function journeyScoreStat(
  score: number,
  findingCount: number,
  hasScan: boolean,
): { value: string; detail: string; tone: 'ok' | 'warn' | 'danger' | 'off' } {
  if (!hasScan) return { value: '—', detail: 'not scanned yet', tone: 'off' }
  return {
    value: String(score),
    detail: findingCount === 0 ? 'no problems found' : `${findingCount} to look at`,
    tone: scoreTone(score),
  }
}

/** The most common paths, most visits first, each with its share of all visits (0–1). */
export function rankedPaths(
  flows: ReadonlyArray<{ pages: string[]; sessions: number }>,
  totalSessions: number,
  limit = 8,
): Array<{ pages: string[]; sessions: number; share: number | null }> {
  return [...flows]
    .sort((a, b) => b.sessions - a.sessions)
    .slice(0, limit)
    .map((f) => ({ ...f, share: totalSessions > 0 ? Math.min(1, f.sessions / totalSessions) : null }))
}

/** The pages visits started on, most first, and what is left over: every counted visit is in here once. */
export function firstPages(map: JourneyMap, limit = 10): { pages: Array<{ path: string; visits: number; share: number }>; more: { pages: number; visits: number } } {
  const total = map.stats.sessions
  const all = map.nodes.filter((n) => n.entries > 0).sort((a, b) => b.entries - a.entries || a.path.localeCompare(b.path))
  const pages = all.slice(0, limit).map((n) => ({ path: n.path, visits: n.entries, share: total > 0 ? n.entries / total : 0 }))
  const shown = pages.reduce((sum, p) => sum + p.visits, 0)
  return { pages, more: { pages: Math.max(0, map.stats.pages - pages.length), visits: Math.max(0, total - shown) } }
}

export interface PageChangesNote {
  /** counted: from a day on; missing: not measured; few: too few long visits to tell. */
  kind: 'counted' | 'missing' | 'few'
  label: string
  sentence: string
  hint?: string
}

/** Long visits the server judges by (journey-map.ts MIN_LONG_VISITS). */
const LONG_VISITS_NEEDED = 10
const LONGER_VISIT = 'A longer visit lasted 5 minutes or more. Mushi Mushi judges by the newest 10, up to 90 days back.'

/**
 * Review r9 NEW 5 (2026-12-11): the console's Journeys read "Pages per visit 1.06 · Leave after one page
 * 98%" while 66 visits of about three hours each counted one page: the SDK was not sending page changes.
 * When the server says so, the page says that first and shows only what is measured (N4, ADR 0118).
 * Null when page changes are arriving (or an older server did not check).
 *
 * The cause was ours (found 2026-12-24): the server did not store a page opened by a full page load, and
 * those visits are not repaired. So it never says the app is at fault. Once ten newer long visits hold
 * their pages, the map and its numbers count from the first of them, and the page says that day.
 */
export function pageChangesNote(data: Pick<JourneysData, 'pageChanges' | 'map'>, visitsOff = false): PageChangesNote | null {
  const pc = data.pageChanges
  if (!pc) return null
  if (pc.missing && pc.countsFrom) {
    return {
      kind: 'counted',
      label: `Counted since ${consoleDate(pc.countsFrom)}`,
      sentence: 'Older visits recorded only their first page. Pages per visit, the map and the paths leave them out.',
    }
  }
  if (pc.missing && data.map.stats.pageChangesMissing) {
    const seen = `${pc.longOnePage} of the ${pc.longVisits} longer visits show only their first page.`
    return {
      kind: 'missing',
      label: 'Ways between pages: not measured yet',
      sentence: visitsOff
        ? seen
        : `${seen} Mushi Mushi may have missed pages opened by a full page load (new visits count them); an app with only one page looks like this too. Pages per visit and the map follow once ${LONG_VISITS_NEEDED} newer ones are in (${pc.newerVisits ?? 0} of ${LONG_VISITS_NEEDED}).`,
      hint: LONGER_VISIT,
    }
  }
  // Most of a few long visits hold one page: that can be a fault or chance, so the numbers stay with a warning.
  if (pc.longVisits > 0 && pc.longVisits < LONG_VISITS_NEEDED && pc.longOnePage / pc.longVisits >= 0.8) {
    return {
      kind: 'few',
      label: `Not enough longer visits yet to tell (${pc.longVisits} of ${LONG_VISITS_NEEDED})`,
      sentence: `${pc.longOnePage} of them ${pc.longOnePage === 1 ? 'shows' : 'show'} only the first page. Pages per visit may be too low.`,
      hint: LONGER_VISIT,
    }
  }
  return null
}

export function percent(n: number | null): string {
  if (n == null) return '—'
  // 2 of 1,492 is not 0%.
  return n > 0 && n < 0.005 ? '<1%' : `${Math.round(n * 100)}%`
}

/** Every finding as one paste for a coding agent, worst first. */
export function allFindingsPrompt(findings: JourneyFinding[], appUrl: string | null): string {
  const head = `Improve the user journeys of this app${appUrl ? ` (${appUrl})` : ''}. Mushi Mushi's journey check found ${findings.length} ${findings.length === 1 ? 'problem' : 'problems'}. Fix them in order, one small change each, and keep the existing design.`
  const items = findings.map((f, i) => `${i + 1}. ${f.title}\n   Pages: ${f.pages.join(', ')}\n   ${f.detail}\n   Change: ${f.suggestion}`)
  return [head, '', ...items, '', 'For each one, find the route or page component in this repo, make the change, and tell me what you changed and how to check it.'].join('\n')
}

/**
 * What the Journey optimizer knows about the app's SDK from /v1/admin/setup
 * (the `sdk_installed` step and its last check-in). The empty state said
 * "Install the Mushi Mushi SDK" to an app whose SDK was installed and
 * sending, and the address field sat empty though the SDK's origin was known
 * (round-2 review).
 */
export interface JourneySdkState {
  installed: boolean
  /** The http(s) origin the SDK last checked in from, never a localhost or app-scheme one. */
  origin: string | null
}

interface SetupStepLike {
  id: string
  complete: boolean
  diagnostic?: { last_sdk_seen_at: string | null; last_sdk_origin: string | null } | null
}

export function journeySdkState(steps: readonly SetupStepLike[] | null | undefined): JourneySdkState {
  const step = steps?.find((s) => s.id === 'sdk_installed')
  const installed = Boolean(step?.complete || step?.diagnostic?.last_sdk_seen_at)
  return { installed, origin: publicOrigin(step?.diagnostic?.last_sdk_origin ?? null) }
}

function publicOrigin(origin: string | null): string | null {
  if (!origin) return null
  try {
    const u = new URL(origin)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
    if (/^(localhost|127\.|0\.0\.0\.0|\[::1\])/.test(u.hostname) || u.hostname.endsWith('.local')) return null
    return u.origin
  } catch {
    return null
  }
}

export interface JourneyStartStep {
  id: 'visits' | 'scan'
  done: boolean
  title: string
  /** What to do, while it is not done. */
  how: string | null
}

/** The two ways to get a map, for the empty state, true to what is already done: real visits first, the optional scan second. */
export function journeyStartSteps(input: { hasScan: boolean; hasVisits: boolean; sdkInstalled: boolean }): JourneyStartStep[] {
  return [
    input.hasVisits
      ? { id: 'visits', done: true, title: 'Visits are arriving', how: null }
      : input.sdkInstalled
        ? { id: 'visits', done: false, title: 'Turn on session tracking', how: "Your SDK is installed but sends no visits. Set trackSessions: true, the default. If it is 'on-demand', start a window under Record visits on demand." }
        : { id: 'visits', done: false, title: 'Install the Mushi Mushi SDK', how: 'With session tracking on (trackSessions: true, the default), it shows where real people go.' },
    input.hasScan
      ? { id: 'scan', done: true, title: 'Your site is scanned', how: null }
      : { id: 'scan', done: false, title: 'Optional: scan your site', how: 'Maps pages nobody has visited yet. Only the scan needs a key: your own Firecrawl key, in Settings, AI keys.' },
  ]
}

