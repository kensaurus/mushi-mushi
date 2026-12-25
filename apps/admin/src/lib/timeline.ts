/**
 * FILE: apps/admin/src/lib/timeline.ts
 * PURPOSE: Types and pure helpers for the app's iteration Timeline
 *          (Plan 025 P1/P8, ADR 0072): the rail of releases (or UX runs),
 *          each screen's pinned screenshots, and what each step cost.
 *
 * Data: GET /v1/admin/projects/:pid/timeline
 *       GET /v1/admin/projects/:pid/timeline/surfaces/:key
 */

import type { CHIP_TONE } from './chipTone'

type BadgeTone = keyof typeof CHIP_TONE

export interface TimelinePoint {
  id: string
  kind: 'release' | 'run' | 'unreleased'
  at: string
  label: string
  title: string | null
  status: string | null
  version: string | null
  runs: Array<{ id: string; local_run_id: string; kind: string; cost_usd: number | null }>
  cost_usd: number | null
  judged: number
  cached: number
  score: number | null
  improved_screens: number
  /** Bugs with a fix at this stop (server report-repair.ts hasFix, the month tile's rule); null: not read. */
  reports_closed: number | null
  reports: Array<{ id: string; title: string }>
  baselines: number
}

interface TimelineFrame {
  baseline_id: string
  point_id: string | null
  version: string
  viewport: string
  created_at: string
  score: number | null
  penalty: number | null
  cost_usd: number | null
  pinned: boolean
}

interface TimelineSurfaceSummary {
  key: string
  label: string
  path: string
  latest_score: number | null
  first_score: number | null
  frames: TimelineFrame[]
  thumb_url: string | null
}

interface TimelineMonth {
  since: string
  releases: number
  /** Bugs with a fix in 30 days (server report-repair.ts withFixInWindow, Judge's rule); null: not read. */
  reports_closed: number | null
  top_reports: Array<{ id: string; title: string }>
  /** Screens an improve run kept a change on (loop runs). */
  screens_improved: number
  /** Every screen whose score rose / fell 2+ points across a new version (review r8 #16); absent from an older server. */
  screens_up?: number
  screens_down?: number
  runs: number
  cost_usd: number | null
  judged: number
  cached: number
  /** Moves of 2 points or more between two different app versions only (a same-version move is the review's margin). */
  movers: Array<{ key: string; label: string; from: number; to: number; from_version?: string; to_version?: string }>
}

export interface TimelineData {
  rail: 'releases' | 'runs'
  points: TimelinePoint[]
  surfaces: TimelineSurfaceSummary[]
  month: TimelineMonth
  settings: { keep_releases: number; auto_pin?: boolean }
}

export interface SurfaceHistoryFrame {
  id: string
  surface_key: string
  path: string
  label: string
  viewport: string
  version: string
  release_id: string | null
  run_id: string | null
  score: number | null
  penalty: number | null
  cost_usd: number | null
  pinned: boolean
  created_at: string
  url: string | null
}

export interface SurfaceHistory {
  surface: { key: string; label: string; path: string | null }
  frames: SurfaceHistoryFrame[]
  scores: Array<{ at: string; run: string | null; score: number; cached: boolean; cost_usd: number | null }>
  changes: Array<{ at: string; run: string | null; shipped: boolean; what: string; commit_sha: string | null }>
}

/** "$0.42", "<$0.01", "$0" (all reused), or "–" when nothing was recorded. */
export function formatCost(usd: number | null | undefined): string {
  if (usd == null || !Number.isFinite(usd)) return '–'
  if (usd === 0) return '$0'
  if (usd < 0.01) return '<$0.01'
  return usd < 10 ? `$${usd.toFixed(2)}` : `$${Math.round(usd)}`
}

/** "3 scored · 9 reused" — what the model was asked versus what was reused. */
export function judgeLine(judged: number, cached: number): string | null {
  if (!judged && !cached) return null
  const parts: string[] = []
  if (judged) parts.push(`${judged} scored`)
  if (cached) parts.push(`${cached} reused`)
  return parts.join(' · ')
}

/** Share of verdicts that cost no model call, as a whole percent, or null. */
export function reuseShare(judged: number, cached: number): number | null {
  const n = judged + cached
  return n ? Math.round((cached / n) * 100) : null
}

/** The dot's tone on the rail: a release that shipped, a draft, an unreleased tail, a run. */
export function pointTone(p: Pick<TimelinePoint, 'kind' | 'status'>): BadgeTone {
  if (p.kind === 'unreleased') return 'info'
  if (p.kind === 'release') return p.status === 'published' ? 'ok' : 'neutral'
  return p.status === 'failed' ? 'danger' : 'brand'
}

/** The series the sparkline draws: one value per point that has one, oldest first. */
export function seriesOf(points: readonly TimelinePoint[], pick: 'score' | 'cost'): number[] {
  return points.map((p) => (pick === 'score' ? p.score : p.cost_usd)).filter((v): v is number => v != null && Number.isFinite(v))
}

/** "+2", "−1", or null: a screen's score change from its first to its latest pinned shot. */
export function scoreDelta(first: number | null, latest: number | null): string | null {
  if (first == null || latest == null || first === latest) return null
  // One decimal: 8.3 - 7 is 1.3000000000000007 to a computer.
  const d = Math.round((latest - first) * 10) / 10
  if (d === 0) return null
  return d > 0 ? `+${d}` : `−${Math.abs(d)}`
}

/** The two frames the comparison opens on: the oldest and newest at one viewport. */
export function defaultPair<T extends { viewport: string; url: string | null }>(frames: readonly T[], viewport: string): { before: T | null; after: T | null } {
  const at = frames.filter((f) => f.viewport === viewport && f.url)
  if (!at.length) return { before: null, after: null }
  return { before: at.length > 1 ? at[0] : null, after: at[at.length - 1] }
}

/**
 * A version label to suggest for "Pin current screens". With releases: the
 * newest one (the rail is in version order) while it has no shots, else
 * empty so you name the next version. An older release without shots is
 * already out: glot.it's field said 1.2.3 under 1.3.0 (2026-11-27).
 * Without releases: today.
 */
export function suggestVersion(points: readonly TimelinePoint[], today: Date): string {
  const releases = points.filter((p) => p.kind === 'release' && p.version)
  if (!releases.length) return today.toISOString().slice(0, 10)
  const newest = releases[releases.length - 1]
  return newest.baselines === 0 ? newest.version! : ''
}

/** Keyboard step for the comparison handle: arrows move 2 %, with Shift 10 %, Home/End to the edges. */
export function sliderStep(key: string, shift: boolean, value: number): number | null {
  const step = shift ? 10 : 2
  if (key === 'ArrowLeft' || key === 'ArrowDown') return Math.max(0, value - step)
  if (key === 'ArrowRight' || key === 'ArrowUp') return Math.min(100, value + step)
  if (key === 'Home') return 0
  if (key === 'End') return 100
  if (key === 'PageDown') return Math.max(0, value - 25)
  if (key === 'PageUp') return Math.min(100, value + 25)
  return null
}

/**
 * The "Screens improved, 30 days" tile (review r8 #16). It counted only the screens an improve run
 * kept a change on (0), beside "Typical score 8/10 from 6/10" and a list of screens that rose 2
 * points after a new version. Now: screens whose score rose 2+ points across a new version this
 * month, the same rule as that list; an older server sends only the top five movers, so the count
 * is a floor there.
 */
export function screensImprovedTile(m: { screens_improved: number; runs: number; movers: ReadonlyArray<{ from: number; to: number }>; screens_up?: number; screens_down?: number }): { value: string; detail: string } {
  const exact = typeof m.screens_up === 'number'
  const up = exact ? m.screens_up! : m.movers.filter((x) => x.to > x.from).length
  const down = typeof m.screens_down === 'number' ? m.screens_down : m.movers.filter((x) => x.to < x.from).length
  const parts = [`${down} worse`, `${m.runs} check${m.runs === 1 ? '' : 's'}`]
  if (m.screens_improved > 0) parts.push(`${m.screens_improved} changed by an improve run`)
  return { value: exact || m.movers.length < 5 ? String(up) : `${up}+`, detail: parts.join(' · ') }
}

/** "from 6/10 on 21 Nov": the first score on the rail, with its date, so the span is said (review r8 #16). */
export function typicalScoreDetail(points: readonly Pick<TimelinePoint, 'score' | 'at'>[]): string {
  const scored = points.filter((p) => p.score != null && Number.isFinite(p.score))
  if (scored.length === 0) return 'no check has a score yet'
  if (scored.length === 1) return 'only one check has a score so far'
  const first = scored[0]!
  const t = Date.parse(first.at)
  const day = Number.isFinite(t) ? new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }) : null
  return `from ${first.score}/10${day ? ` on ${day}` : ''}`
}

/**
 * The UX checks' own model cost (review r8 #15: "AI cost, 30 days $2.66" beside AI spend's
 * "$11.53"). AI spend counts every model call, these included (llm_invocations stage
 * ux-scorecard), so this is a part of it, recorded with each check.
 */
export const SCREEN_CHECKS_COST = {
  label: "Screen checks' AI cost, 30 days",
  hint: 'Only what Screens checks spent on model calls, as recorded with each check. AI spend (Team, AI spend) counts every model call Mushi Mushi makes for this app, these included.',
} as const
