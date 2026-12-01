/**
 * FILE: apps/admin/src/lib/uxScorecard.ts
 * PURPOSE: The UX scorecard's console side (ADR 0067): the shapes
 *          GET /v1/admin/projects/:pid/ux-scorecard returns and the small
 *          rules the view shows them with. The rubric itself lives in the
 *          server's _shared/ux-scorecard.ts.
 */

import type { CHIP_TONE } from './chipTone'

type BadgeTone = keyof typeof CHIP_TONE

export const UX_DIMENSIONS = ['clarity', 'hierarchy', 'consistency', 'states', 'truthfulness', 'copy', 'accessibility', 'performance'] as const
export type UxDimension = (typeof UX_DIMENSIONS)[number]

/** Short names for the eight rubric dimensions (the server's UX_RUBRIC labels). */
export const UX_DIMENSION_LABEL: Readonly<Record<UxDimension, string>> = {
  clarity: 'Clarity',
  hierarchy: 'Hierarchy',
  consistency: 'Consistency',
  states: 'States',
  truthfulness: 'Truthfulness',
  copy: 'Copy',
  accessibility: 'Accessibility',
  performance: 'Speed',
}

interface UxScorecardIssue {
  dimension: UxDimension
  severity: 'high' | 'medium' | 'low'
  title: string
  problem: string
  evidence: string
  fix: string
  cause: string
  confidence: number
  evidenceSeen: boolean
}

export interface UxScorecardRow {
  key: string
  label: string
  overall: number
  scores: Record<UxDimension, number>
  issues: UxScorecardIssue[]
  history: number[]
  delta: number | null
  /** High impact with evidence seen on the screen (the server's isSerious); absent on an older server. */
  serious?: number
  /** Every other problem on the screen. */
  other?: number
  /** The screen this one is the same as (same picture, or same text and controls): shown, not counted. */
  sameAs?: string | null
  /** Parts of the score not measured on this screen, left out of its score (speed with no settle time). */
  notCounted?: UxDimension[]
  /** Per-dimension scores (batch 4 server; `scores` carries them today). Read through screenDimensions. */
  dimensions?: Partial<Record<string, number>> | null
  /** The page did not finish loading: shown, never scored or counted. Read through isNotReady. */
  not_ready?: boolean | null
}

export interface UxScorecardCause {
  patternKey: string
  dimension: UxDimension
  severity: 'high' | 'medium' | 'low'
  kind: 'shared' | 'contradiction' | 'page'
  title: string
  problem: string
  fix: string
  pages: Array<{ key: string; label: string; issueTitle: string; evidence: string }>
  confidence: number
  evidenceSeen: boolean
  /**
   * Distinct screens it covers once duplicates are set aside (server orderCauses): a count
   * today, the list itself from the batch 4 server. Read through causeScreenList.
   */
  screens?: number | Array<string | { key: string; label?: string | null }>
  /** High impact with evidence seen. */
  serious?: boolean
}

/** Where a run's screens came from (ADR 0073): a browser, or a phone app's own screenshots. */
const UX_PLATFORMS = ['web', 'ios', 'android', 'flutter', 'react_native', 'capacitor', 'other'] as const
type UxPlatform = (typeof UX_PLATFORMS)[number]
type UxCaptureSource = 'playwright' | 'maestro' | 'adb' | 'simctl' | 'sdk' | 'other'

/** The server's capturesDetail labels, so the run line and its detail use the same words. */
const UX_PLATFORM_LABEL: Readonly<Record<UxPlatform, string>> = {
  web: 'Web',
  ios: 'iOS',
  android: 'Android',
  flutter: 'Flutter',
  react_native: 'React Native',
  capacitor: 'Capacitor',
  other: 'App',
}

export interface UxScorecardRun {
  local_run_id: string
  status: 'queued' | 'running' | 'done' | 'failed' | 'stopped'
  model: string | null
  /** Null for a native capture run: it has screens, not a start page. */
  start_url: string | null
  detail: string | null
  counts: { pages?: number; scored?: number; failed?: number; mean?: number | null; typical?: number | null; duplicates?: number; causes?: number; prompt?: string } | null
  started_at: string
  finished_at: string | null
  error: string | null
  /** Absent on rows from before native captures: those are web runs. */
  platform?: UxPlatform | null
  device?: string | null
  capture_source?: UxCaptureSource | null
  /** Screens the run actually saved (the GET counts them; counts.pages is the number sent). */
  saved?: number | null
  /** Which build the screens show (absent before 2026-11-30). */
  app_version?: string | null
  build_number?: string | null
  ota_id?: string | null
  commit_sha?: string | null
  env_url?: string | null
  captured_at?: string | null
  os_version?: string | null
  device_model?: string | null
  // ── Batch 4 server fields, all optional: read only through the adapter below ──
  /** A running check's progress. */
  progress?: { captured?: number | null; total?: number | null } | null
  /** Where the version came from: 'reports' when Mushi read it from the app's bug reports. */
  app_version_source?: string | null
  /** The full address a website check opened (host and path). */
  address?: string | null
  /** Pages Mushi knows on the site; the check took `saved` of them. */
  pages_known?: number | null
}

/** A run's platform; a missing or unknown one is a browser run. */
function runPlatform(run: Pick<UxScorecardRun, 'platform'>): UxPlatform {
  return run.platform && (UX_PLATFORMS as readonly string[]).includes(run.platform) ? run.platform : 'web'
}

/** "Android", "iOS", "Web": the run's platform in words. */
export function runPlatformName(run: Pick<UxScorecardRun, 'platform'>): string {
  return UX_PLATFORM_LABEL[runPlatform(run)]
}

/** "Android · Pixel 8", "iOS · iPhone 16 simulator", "Web". */
export function runPlatformLabel(run: Pick<UxScorecardRun, 'platform' | 'device'>): string | null {
  const platform = runPlatform(run)
  const device = run.device?.trim()
  return device ? `${UX_PLATFORM_LABEL[platform]} · ${device}` : UX_PLATFORM_LABEL[platform]
}

/**
 * The run's detail without the platform and device, for a native run whose
 * badge already says them (the server writes "app · Android · Pixel 8 · viewport 390x844").
 */
export function runDetailWithoutPlatform(run: Pick<UxScorecardRun, 'platform' | 'device' | 'detail'>): string | null {
  if (!run.detail) return null
  const platform = runPlatform(run)
  if (platform === 'web') return run.detail
  const drop = new Set([UX_PLATFORM_LABEL[platform], run.device?.trim() ?? ''].filter(Boolean))
  const rest = run.detail
    .split(' · ')
    .filter((part) => !drop.has(part.trim()))
    .join(' · ')
  return rest || null
}

export interface UxScorecardData {
  run: UxScorecardRun | null
  runs: UxScorecardRun[]
  rows: UxScorecardRow[]
  unscored?: Array<{ key: string; label: string; status: string; note: string | null }>
  causes: UxScorecardCause[]
  reports: Array<{ id: string; title: string; status: string; severity: string | null; pattern_key: string | null; created_at: string }>
  viewport: string
  /** The rubric version of this run's scores; the trend only compares runs of the same version. */
  rubricVersion?: string | null
  /** The run's headline, duplicates set aside (server summarizeRun). */
  summary?: UxScorecardSummary
  /** This check against the latest earlier one of the same platform, viewport and rubric; null when there is none. */
  compare?: UxScorecardComparison | null
  /** Some screens could not be read under today's scoring rule and show their stored score. */
  oldRule?: boolean
}

interface UxScorecardSummary {
  screens: number
  duplicates: number
  typical: number | null
  bands: { needsWork: number; ok: number; good: number }
  serious: number
  other: number
  manyScreens: number
  contradictions: number
}

interface UxScorecardComparison {
  runId: string
  at: string
  compared: number
  better: Array<{ key: string; from: number; to: number }>
  worse: Array<{ key: string; from: number; to: number }>
  same: number
  /** 'noise' when both checks show the same app version (batch 4 server). */
  kind?: 'noise' | 'change' | string | null
}

/** A score's tone: red when the page misleads or blocks (1–4), amber for a real problem (5–6), green otherwise. */
export function scoreTone(score: number): BadgeTone {
  if (score <= 4) return 'danger'
  if (score <= 6) return 'warn'
  return 'ok'
}

/** "+2", "−1", or null for no change or no earlier run. */
export function deltaLabel(delta: number | null): string | null {
  if (delta == null || delta === 0) return null
  return delta > 0 ? `+${delta}` : `−${Math.abs(delta)}`
}

/** The causes worth reading first: across pages or contradictions, before one-page ones. */
export function crossCuttingCauses(causes: readonly UxScorecardCause[]): UxScorecardCause[] {
  return causes.filter((c) => c.kind !== 'page')
}

/** The open report a cause was filed as, by pattern key. */
export function reportForCause(cause: Pick<UxScorecardCause, 'patternKey'>, reports: UxScorecardData['reports']): UxScorecardData['reports'][number] | null {
  return reports.find((r) => r.pattern_key === cause.patternKey) ?? null
}

/**
 * The run's typical score: the server's median with duplicates set aside,
 * else the median of the rows that are not duplicates (the lower middle one
 * for an even count). A whole number, never a one-decimal mean.
 */
export function runTypical(data: Pick<UxScorecardData, 'rows' | 'summary'>): number | null {
  if (data.summary) return data.summary.typical
  const scores = data.rows.filter((r) => !r.sameAs).map((r) => r.overall).sort((a, b) => a - b)
  return scores.length ? scores[Math.floor((scores.length - 1) / 2)]! : null
}

/** A screen's problems as "N serious, M other": the server's counts, else high is not assumed serious. */
export function screenProblems(row: Pick<UxScorecardRow, 'issues' | 'serious' | 'other'>): { serious: number; other: number } {
  if (typeof row.serious === 'number' && typeof row.other === 'number') return { serious: row.serious, other: row.other }
  const serious = row.issues.filter((i) => i.severity === 'high' && i.evidenceSeen).length
  return { serious, other: row.issues.length - serious }
}

/** "1 serious, 2 other", "2 other", or null for none: the one wording a screen's problems get everywhere. */
export function problemsLabel(n: { serious: number; other: number }): string | null {
  const parts = [n.serious ? `${n.serious} serious` : '', n.other ? `${n.other} other` : ''].filter(Boolean)
  return parts.length ? parts.join(', ') : null
}

/** One line for a check comparison: "3 better, 1 worse, the rest the same". */
export function comparisonLine(c: Pick<UxScorecardComparison, 'better' | 'worse' | 'same'>): string {
  const parts = [c.better.length ? `${c.better.length} better` : '', c.worse.length ? `${c.worse.length} worse` : ''].filter(Boolean)
  if (!parts.length) return 'all about the same'
  return c.same ? `${parts.join(', ')}, the rest the same` : parts.join(', ')
}

// ── Batch 4 adapter ─────────────────────────────────────────────────────────
// Every field the batch 4 server adds (running checks, not-ready screens,
// per-dimension scores, the screen list per cause, same-version comparisons,
// where and which version a website check took) is read here and nowhere
// else, with today's behaviour as the fallback when it is absent.

/** A screen moves "better" or "worse" only by this much (the server's COMPARE_MIN_CHANGE, _shared/ux-scorecard-stats.ts). */
export const COMPARE_MIN_CHANGE = 2

/** A check that has not finished yet. */
export function runInProgress(run: Pick<UxScorecardRun, 'status'> | null | undefined): boolean {
  return run?.status === 'running' || run?.status === 'queued'
}

/** The newest finished check with screens: what Overview shows while a new one runs. */
export function latestFinishedRun<T extends Pick<UxScorecardRun, 'status' | 'saved' | 'counts'>>(runs: readonly T[]): T | null {
  return runs.find((r) => r.status === 'done' && (r.saved ?? r.counts?.pages ?? 0) > 0) ?? null
}

/** The site check's running job as GET …/ux-site-check reports it (progress from the batch 4 server). */
export interface ActiveSiteCheck {
  runId: string
  status: string
  progress?: { captured?: number | null; total?: number | null } | null
}

/** The server reports the running check's progress itself (batch 4); without it the console steps the check. */
export function hasServerProgress(active: Pick<ActiveSiteCheck, 'progress'> | null | undefined): boolean {
  return active?.progress != null
}

/** Stop a running website check (batch 4 server; the path is assumed until the server lane lands). */
export function cancelSiteCheckPath(projectId: string, runId: string): string {
  return `/v1/admin/projects/${projectId}/ux-site-check/${encodeURIComponent(runId)}/cancel`
}

/**
 * The check running now and how far it got: the server's progress, else
 * what the run saved so far of the pages it was sent. Null when none runs.
 */
export function runningCheck(runs: readonly UxScorecardRun[], active?: ActiveSiteCheck | null): { runId: string; captured: number | null; total: number | null } | null {
  const run = (active ? runs.find((r) => r.local_run_id === active.runId) : null) ?? (active ? null : runs.find((r) => runInProgress(r))) ?? null
  const runId = active?.runId ?? run?.local_run_id
  if (!runId) return null
  const p = active?.progress ?? run?.progress ?? null
  const num = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) ? n : null)
  return {
    runId,
    captured: num(p?.captured) ?? num(run?.saved),
    total: num(p?.total) ?? num(run?.counts?.pages),
  }
}

/** "Checking now: 6 of 25", or "Checking now" before the pages are known. */
export function runningCheckLine(r: { captured: number | null; total: number | null }): string {
  return r.total ? `Checking now: ${Math.min(r.captured ?? 0, r.total)} of ${r.total}` : 'Checking now'
}

/** "kensaur.us/glot-it": a web address without its scheme, query or trailing slash. */
export function shortAddress(url: string | null | undefined): string | null {
  if (!url) return null
  try {
    const u = new URL(url)
    return `${u.host}${u.pathname.replace(/\/+$/, '')}`
  } catch {
    return null
  }
}

/** The address a website check opened: the server's full address, else its start page, else its environment. */
export function runAddress(run: Pick<UxScorecardRun, 'address' | 'start_url' | 'env_url'>): string | null {
  return shortAddress(run.address) ?? shortAddress(run.start_url) ?? shortAddress(run.env_url)
}

/** True when the run's version came from its bug reports, not from the build itself. */
export function versionFromReports(run: Pick<UxScorecardRun, 'app_version' | 'app_version_source'>): boolean {
  return !!run.app_version && run.app_version_source === 'reports'
}

/** "25 of 44 pages" when the server knows how many the site has; null otherwise. */
export function pagesKnownLine(run: Pick<UxScorecardRun, 'pages_known' | 'saved' | 'counts'>): string | null {
  const known = run.pages_known
  if (typeof known !== 'number' || known <= 0) return null
  const took = run.saved ?? run.counts?.pages ?? 0
  return `${took} of ${known} ${known === 1 ? 'page' : 'pages'}`
}

type VersionedRun = Pick<UxScorecardRun, 'app_version' | 'build_number' | 'ota_id'>

/** The run's version and build as one comparable value, or null when it recorded none. */
function versionKey(run: VersionedRun): string | null {
  if (!run.app_version && !run.build_number) return null
  return [run.app_version ?? '', run.build_number ?? '', run.ota_id ?? ''].join('|')
}

/** Both checks recorded their version and it is the same. Two checks with no version are not "the same". */
export function sameAppVersion(a: VersionedRun | null | undefined, b: VersionedRun | null | undefined): boolean {
  if (!a || !b) return false
  const ka = versionKey(a)
  return ka != null && ka === versionKey(b)
}

export const SAME_VERSION_NOTE = 'Same version as the last check: differences come from the review, not your app'

/**
 * The compare line after "Compared N screens with the check on …": the
 * same-version note when the server calls the difference noise or both
 * checks show one version, else "3 better, 1 worse, the rest the same".
 */
export function compareSummary(c: Pick<UxScorecardComparison, 'better' | 'worse' | 'same' | 'kind'>, before: VersionedRun | null | undefined, after: VersionedRun | null | undefined): { noise: boolean; text: string } {
  if (c.kind === 'noise' || sameAppVersion(before, after)) return { noise: true, text: SAME_VERSION_NOTE }
  return { noise: false, text: comparisonLine(c) }
}

/** The screen did not finish loading: shown, never scored or counted. */
export function isNotReady(row: Pick<UxScorecardRow, 'not_ready'> | null | undefined): boolean {
  return row?.not_ready === true
}

type ScreenDimension = { dimension: UxDimension; label: string; score: number | null }

/**
 * A screen's score per part of the rubric, in rubric order: the server's
 * dimensions, else its scores. A part not measured on the screen says so
 * (score null) instead of showing a number.
 */
export function screenDimensions(row: Pick<UxScorecardRow, 'scores' | 'dimensions' | 'notCounted'>): ScreenDimension[] {
  const source = (row.dimensions ?? row.scores ?? {}) as Partial<Record<string, number>>
  const skipped = new Set<string>(row.notCounted ?? [])
  return UX_DIMENSIONS.flatMap((d): ScreenDimension[] => {
    if (skipped.has(d)) return [{ dimension: d, label: UX_DIMENSION_LABEL[d], score: null }]
    const v = source[d]
    return typeof v === 'number' && Number.isFinite(v) ? [{ dimension: d, label: UX_DIMENSION_LABEL[d], score: v }] : []
  })
}

/** High impact with evidence seen: the server's flag, else the same rule. */
export function causeIsSerious(c: Pick<UxScorecardCause, 'serious' | 'severity' | 'evidenceSeen'>): boolean {
  return typeof c.serious === 'boolean' ? c.serious : c.severity === 'high' && c.evidenceSeen
}

/**
 * The distinct screens a cause was seen on, each once: the server's list when
 * it sends one, else the cause's pages with duplicates folded into the screen
 * they copy (the server's causeScreens rule).
 */
export function causeScreenList(c: Pick<UxScorecardCause, 'screens' | 'pages'>, rows: ReadonlyArray<Pick<UxScorecardRow, 'key' | 'label' | 'sameAs'>> = []): Array<{ key: string; label: string }> {
  const labelOf = new Map(rows.map((r) => [r.key, r.label]))
  for (const p of c.pages) if (!labelOf.has(p.key)) labelOf.set(p.key, p.label)
  const out = new Map<string, string>()
  if (Array.isArray(c.screens)) {
    for (const s of c.screens) {
      const key = typeof s === 'string' ? s : s?.key
      if (!key || out.has(key)) continue
      out.set(key, (typeof s === 'object' && s?.label) || labelOf.get(key) || key)
    }
  } else {
    const sameAs = new Map(rows.filter((r) => r.sameAs).map((r) => [r.key, r.sameAs!]))
    for (const p of c.pages) {
      const key = sameAs.get(p.key) ?? p.key
      if (!out.has(key)) out.set(key, labelOf.get(key) ?? p.label ?? key)
    }
  }
  return [...out].map(([key, label]) => ({ key, label }))
}

/** Causes seen on two or more distinct screens (contradictions are counted on their own): the server's manyScreens rule. */
export function manyScreenCauses<T extends UxScorecardCause>(causes: readonly T[], rows: ReadonlyArray<Pick<UxScorecardRow, 'key' | 'label' | 'sameAs'>> = []): T[] {
  return causes.filter((c) => c.kind !== 'contradiction' && causeScreenList(c, rows).length >= 2)
}

/** One screen in a side-by-side comparison of two checks. */
export interface CheckPairRow {
  key: string
  label: string
  first: number | null
  second: number | null
  move: 'better' | 'worse' | 'no change' | 'new' | 'gone'
}

/**
 * Two checks screen by screen, the older one first. Duplicates and screens
 * that did not finish loading are left out on either side; a move smaller
 * than COMPARE_MIN_CHANGE is "no change" (the review's own wobble).
 */
export function compareTwoChecks(first: ReadonlyArray<UxScorecardRow>, second: ReadonlyArray<UxScorecardRow>): CheckPairRow[] {
  const usable = (rows: ReadonlyArray<UxScorecardRow>) => new Map(rows.filter((r) => !r.sameAs && !isNotReady(r)).map((r) => [r.key, r]))
  const a = usable(first)
  const b = usable(second)
  const order: Record<CheckPairRow['move'], number> = { worse: 0, better: 1, 'no change': 2, new: 3, gone: 4 }
  return [...new Set([...a.keys(), ...b.keys()])]
    .map((key): CheckPairRow => {
      const x = a.get(key)
      const y = b.get(key)
      const label = y?.label ?? x?.label ?? key
      if (!x) return { key, label, first: null, second: y!.overall, move: 'new' }
      if (!y) return { key, label, first: x.overall, second: null, move: 'gone' }
      const d = y.overall - x.overall
      return { key, label, first: x.overall, second: y.overall, move: d >= COMPARE_MIN_CHANGE ? 'better' : d <= -COMPARE_MIN_CHANGE ? 'worse' : 'no change' }
    })
    .sort((p, q) => order[p.move] - order[q.move] || p.label.localeCompare(q.label))
}

/** The move column's words: "+3", "−2", "no change", "new screen", "not in the second check". */
export function moveLabel(r: Pick<CheckPairRow, 'move' | 'first' | 'second'>): string {
  if (r.move === 'new') return 'new screen'
  if (r.move === 'gone') return 'not in the second check'
  if (r.move === 'no change') return 'no change'
  return deltaLabel((r.second ?? 0) - (r.first ?? 0)) ?? 'no change'
}

/** One date format across Screens: "1 Dec", or "1 Dec 09:53" with the time. */
export function screensDate(iso: string | null | undefined, opts: { time?: boolean; timeZone?: string } = {}): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const day = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: opts.timeZone })
  if (!opts.time) return day
  return `${day} ${d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: opts.timeZone })}`
}

/**
 * Whether a Timeline "screens that moved" entry compares two app versions:
 * the server's mark, or null when it did not say (then the move may be the
 * review's own wobble, so the page does not present it as a change).
 */
export function moverAcrossVersions(mover: object): boolean | null {
  const m = mover as { across_versions?: unknown; acrossVersions?: unknown }
  const v = m.across_versions ?? m.acrossVersions
  return typeof v === 'boolean' ? v : null
}
