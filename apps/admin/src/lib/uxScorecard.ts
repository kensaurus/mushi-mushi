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
  /** Distinct screens it covers once duplicates are set aside (server orderCauses). */
  screens?: number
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
