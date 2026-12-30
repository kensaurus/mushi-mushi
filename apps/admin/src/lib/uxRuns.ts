/**
 * FILE: apps/admin/src/lib/uxRuns.ts
 * PURPOSE: Types and status vocabulary for the UX runs page (Plan 021):
 *          runs synced from `mushi ux run --sync`.
 */

import type { CHIP_TONE } from './chipTone'

export type UxSurfaceStatus =
  | 'pending'
  | 'baseline'
  | 'iterating'
  | 'accepted'
  | 'reverted'
  | 'skipped'
  | 'regressed'
  | 'blocked'
  /** Never synced: a screen its run left behind when it ended (`uxShownStatus`). */
  | 'unfinished'

export interface UxRunListItem {
  id: string
  local_run_id: string
  mode: 'local' | 'cloud'
  status: 'running' | 'done' | 'failed' | 'stopped'
  agent: string
  model: string | null
  judge_model: string | null
  branch: string | null
  counts: Partial<Record<UxSurfaceStatus, number>>
  started_at: string
  finished_at: string | null
  updated_at: string
  /** Live progress (absent on runs synced before it existed). */
  phase?: UxRunPhase | null
  phase_detail?: string | null
  current_surface?: string | null
  current_attempt?: number | null
  /** What the agent is doing now; refreshed every 30 s while an attempt runs. */
  current_progress?: UxRunLiveStep | null
  skill?: string | null
  base_ref?: string | null
  error?: string | null
  /** Draft PR the studio opened from the run's branch (absent until one exists). */
  pr_url?: string | null
  pr_number?: number | null
  pr_state?: 'merged' | null
  pr_merged_at?: string | null
}

/** GET …/ux-runs/:localRunId/pull-request: the run's PR as GitHub sees it now. */
export interface UxPullRequest {
  url: string
  number: number
  title: string
  state: 'draft' | 'open' | 'merged' | 'closed'
  mergeable: boolean | null
  mergeableState: string | null
  baseRef: string | null
  headRef: string | null
  checks: {
    required: string[]
    items: Array<{ name: string; status: string; conclusion: string | null; url: string | null; required: boolean }>
    passing: boolean
    pending: number
    failing: number
  }
  mergedAt: string | null
}

export type UxCheckResult = 'pass' | 'fail' | 'pending'

export interface UxRequiredCheck {
  name: string
  url: string | null
  result: UxCheckResult
}

const PASSING_CONCLUSIONS = new Set(['success', 'neutral', 'skipped'])

/**
 * Required checks only, one row per required name. A required check that has
 * not reported yet counts as pending; optional checks never block the merge.
 */
export function uxRequiredChecks(checks: UxPullRequest['checks']): UxRequiredCheck[] {
  const names = new Set([...checks.required, ...checks.items.filter((i) => i.required).map((i) => i.name)])
  return [...names].map((name) => {
    const item = checks.items.find((i) => i.name === name)
    if (!item || item.conclusion == null) return { name, url: item?.url ?? null, result: 'pending' }
    return { name, url: item.url, result: PASSING_CONCLUSIONS.has(item.conclusion) ? 'pass' : 'fail' }
  })
}

/** Why "Merge" is off for this PR, in words for the person; null when it can merge. */
export function uxMergeBlocker(pr: UxPullRequest): string | null {
  if (pr.state === 'merged') return 'Already merged.'
  if (pr.state === 'closed') return 'The PR was closed on GitHub. Reopen it there to merge.'
  const checks = uxRequiredChecks(pr.checks)
  const failing = checks.filter((c) => c.result === 'fail').map((c) => c.name)
  if (failing.length) return `Required check failing: ${failing.join(', ')}.`
  const pending = checks.filter((c) => c.result === 'pending').map((c) => c.name)
  if (pending.length) return `Waiting for required check${pending.length === 1 ? '' : 's'}: ${pending.join(', ')}.`
  if (pr.mergeable === false) {
    return pr.mergeableState === 'dirty'
      ? `It has merge conflicts with ${pr.baseRef ?? 'the default branch'}. Resolve them on GitHub.`
      : `GitHub says it cannot be merged yet${pr.mergeableState ? ` (${pr.mergeableState})` : ''}.`
  }
  return null
}

interface UxRunLiveStep {
  steps: number
  last_step: string | null
  files: string[]
  started_at: string
  timeout_ms: number | null
}

/** A running mushi-ux checks in every 30 s; past this, say the run may have stopped. */
const UX_QUIET_AFTER_MS = 3 * 60_000

/** Whole minutes since a running run last checked in, or 0 while it is fresh (or not running). */
export function uxRunQuietMinutes(run: Pick<UxRunListItem, 'status' | 'updated_at'>, now: number): number {
  if (run.status !== 'running') return 0
  const gap = now - Date.parse(run.updated_at)
  return Number.isFinite(gap) && gap > UX_QUIET_AFTER_MS ? Math.floor(gap / 60_000) : 0
}

/** A run as a person should read it: "running" only while it still checks in. */
export type UxShownRun = UxRunListItem['status'] | 'quiet'
export function uxShownRun(run: Pick<UxRunListItem, 'status' | 'updated_at'>, now: number): UxShownRun {
  return uxRunQuietMinutes(run, now) > 0 ? 'quiet' : run.status
}

/** "10 min", "5 hours", "12 days". */
export function uxQuietWords(minutes: number): string {
  if (minutes < 120) return `${minutes} min`
  return minutes < 48 * 60 ? `${Math.floor(minutes / 60)} hours` : `${Math.floor(minutes / 1440)} days`
}

const NOT_OVER = new Set<UxSurfaceStatus>(['pending', 'baseline', 'iterating'])
/** Nobody works on a screen, and none waits for its turn, once the run is over. */
export function uxShownStatus(status: UxSurfaceStatus, run: UxShownRun): UxSurfaceStatus {
  return run !== 'running' && NOT_OVER.has(status) ? 'unfinished' : status
}
export function uxShownCounts(counts: UxRunListItem['counts'], run: UxShownRun): UxRunListItem['counts'] {
  const out: UxRunListItem['counts'] = {}
  for (const [status, n] of Object.entries(counts ?? {}) as Array<[UxSurfaceStatus, number]>) {
    const shown = uxShownStatus(status, run)
    out[shown] = (out[shown] ?? 0) + n
  }
  return out
}

/** "4m 05s" / "45s". */
export function uxDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`
}

export type UxRunPhase = 'starting' | 'worktree' | 'install' | 'dev-server' | 'mapping' | 'working' | 'reviewing' | 'done' | 'failed'

export const UX_PHASE_LABEL: Record<UxRunPhase, string> = {
  starting: 'Starting',
  worktree: 'Creating worktree',
  install: 'Installing',
  'dev-server': 'Starting dev server',
  mapping: 'Mapping screens',
  working: 'Working',
  reviewing: 'Reviewing',
  done: 'Done',
  failed: 'Failed',
}

/** Screenshot slot keys: before-desktop, after-mobile, diff-desktop, … */
export type UxViewport = 'desktop' | 'mobile'

interface UxProbe {
  axe: Array<{ id: string; impact: string | null; help: string; count: number }>
  overflowX: boolean
  smallTargets: number
  consoleErrors: number
  cls: number
  /** Parts that overlap or run out of their box (absent on runs before 2026-12-30). */
  layout?: number
}

interface UxJudge {
  viewport: string
  model: string
  preferred: 'before' | 'after' | 'tie'
  confidence: 'low' | 'medium' | 'high'
  summary: string
  better?: Array<{ what: string; why: string }>
  worse?: Array<{ what: string; why: string }>
  error?: string
}

export interface UxSurfaceRow {
  id: string
  surface_key: string
  kind: 'page' | 'tab' | 'dialog' | 'menu'
  path: string
  label: string
  status: UxSurfaceStatus
  note: string | null
  penalty_before: number | null
  penalty_after: number | null
  probe_before: UxProbe | null
  probe_after: UxProbe | null
  judge: UxJudge[] | null
  report_id: string | null
  thumb_before_url: string | null
  thumb_after_url: string | null
  thumb_diff_url: string | null
  /** Signed URLs by slot (before-mobile, after-desktop, …). */
  thumb_urls?: Record<string, string>
  /** Small-steps mode: the screen's plan as a checklist (absent on runs without it). */
  plan?: UxPlanStep[] | null
}

export interface UxPlanStep {
  text: string
  status: 'pending' | 'done' | 'skipped' | 'failed'
  attempt?: number | null
}

export const UX_PLAN_STEP_META: Record<UxPlanStep['status'], { mark: string; label: string }> = {
  done: { mark: '✓', label: 'kept' },
  failed: { mark: '✗', label: 'rolled back' },
  skipped: { mark: '–', label: 'not needed' },
  pending: { mark: '○', label: 'to do' },
}

export const UX_RUN_STATUS_LABEL: Record<UxShownRun, string> = {
  running: 'Running',
  quiet: 'No news',
  done: 'Done',
  failed: 'Failed',
  stopped: 'Stopped',
}

/** Kept edits in a run: one per kept attempt, so a screen improved in 3 steps counts 3. */
export function uxKeptEdits(iterations: ReadonlyArray<Pick<UxIterationRow, 'outcome'>>): number {
  return iterations.filter((i) => i.outcome === 'accepted').length
}

/**
 * Pure: an attempt's synced steps for reading, consecutive repeats folded
 * ("[find] a search" ×4 becomes one "[find] 4 searches" line).
 */
export function foldSteps(steps: string): string[] {
  const out: Array<{ line: string; n: number }> = []
  for (const line of steps.split('\n').filter(Boolean)) {
    const last = out[out.length - 1]
    if (last && last.line === line) last.n++
    else out.push({ line, n: 1 })
  }
  return out.map(({ line, n }) => {
    if (n === 1) return line
    if (line === '[find] a search') return `[find] ${n} searches`
    if (line === '[run] a command') return `[run] ${n} commands`
    return `${line} (×${n})`
  })
}

export interface UxIterationRow {
  id: string
  surface_id: string
  n: number
  agent: string
  model: string | null
  duration_ms: number | null
  outcome: 'accepted' | 'rejected' | 'agent_failed' | 'capture_failed' | 'no_change'
  reason: string | null
  commit_sha: string | null
  pixel_diff?: Record<string, number>
  penalty_after?: number | null
  /** What the agent did, one step per line (absent on runs synced before it existed). */
  steps?: string | null
  /** Small-steps mode: the plan step this attempt made. */
  step?: string | null
  /** Signed URLs by slot (after-mobile, diff-desktop, …). */
  thumb_urls?: Record<string, string>
}

export interface UxRunDetail {
  run: UxRunListItem
  surfaces: UxSurfaceRow[]
  iterations: UxIterationRow[]
  /** The server could not get the pictures just now; not the same as a run without any. */
  pictures_unread?: boolean
}

type Tone = keyof typeof CHIP_TONE

export const UX_STATUS_META: Record<UxSurfaceStatus, { label: string; tone: Tone; hint: string }> = {
  accepted: { label: 'Improved', tone: 'ok', hint: 'An edit was kept: nothing measured got worse and the screen changed.' },
  reverted: { label: 'Rolled back', tone: 'danger', hint: 'Every attempt made a measured problem worse, so it was undone.' },
  regressed: { label: 'Moved by another fix', tone: 'warn', hint: 'A change kept on another screen (often a shared component or token) changed this one.' },
  blocked: { label: 'No result', tone: 'neutral', hint: 'The screen did not render for capture (check sign-in or the read allowlist), or the agent never finished an attempt. The screen note says which.' },
  skipped: { label: 'No change needed', tone: 'neutral', hint: 'The agent made no edit, or nothing visible changed.' },
  iterating: { label: 'Agent working', tone: 'info', hint: 'The agent is editing this screen now.' },
  baseline: { label: 'Measuring', tone: 'info', hint: 'Taking the before screenshots and measurements.' },
  pending: { label: 'Queued', tone: 'neutral', hint: 'Waiting for its turn.' },
  unfinished: { label: 'Not finished', tone: 'neutral', hint: 'The run ended before this screen was done. Resume the run to carry on with it.' },
}

/** Order for the burndown: what needs a human first. */
const UX_STATUS_ORDER: UxSurfaceStatus[] = [
  'regressed',
  'reverted',
  'blocked',
  'iterating',
  'baseline',
  'accepted',
  'skipped',
  'unfinished',
  'pending',
]

/** The screens of a run nobody opened yet: only how many ended in each state, the ones to look at first. */
export const statusesOf = (counts: UxRunListItem['counts']): UxSurfaceStatus[] => UX_STATUS_ORDER.flatMap((s) => Array.from({ length: counts?.[s] ?? 0 }, () => s))

/** What a run did, in one line: how many screens it improved, how many need a person, and how many it never got to. */
export function uxRunSentence(run: { status: UxShownRun; counts: UxRunListItem['counts'] }): string {
  const n = (s: UxSurfaceStatus) => run.counts?.[s] ?? 0
  const total = statusesOf(run.counts).length
  const running = run.status === 'running'
  if (total === 0) return running ? 'The run is starting.' : run.status === 'done' ? 'The run had no screen to work on.' : 'The run stopped before any screen.'
  const look = n('regressed') + n('reverted') + n('blocked')
  const improved = `${n('accepted')} of ${total} ${total === 1 ? 'screen' : 'screens'} improved${running ? ' so far' : ''}.`
  const left = n('unfinished')
  return [improved, look > 0 ? `${look} ${look === 1 ? 'needs' : 'need'} a look.` : null, left > 0 ? `${left} not finished.` : null].filter(Boolean).join(' ')
}

/** What needs a person first; then by page, the page itself before its tabs and dialogs, so a reload never shuffles the list. */
export function sortSurfaces(rows: readonly UxSurfaceRow[]): UxSurfaceRow[] {
  const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
  return [...rows].sort(
    (a, b) =>
      UX_STATUS_ORDER.indexOf(a.status) - UX_STATUS_ORDER.indexOf(b.status) ||
      byText(a.path, b.path) ||
      Number(a.kind !== 'page') - Number(b.kind !== 'page') ||
      byText(a.label, b.label) ||
      byText(a.surface_key, b.surface_key),
  )
}

/** Signed picture links live an hour; one this old is let go. */
const PICTURE_LINK_MS = 50 * 60_000
/** Pictures that never change under their name. `after-` and `diff-` did, before 2026-12-30. */
const LASTING_PICTURE = /\/(?:before|iter\d+-(?:after|diff))-(?:desktop|mobile)\.png$/
export type UxPictureLinks = Map<string, { url: string; at: number }>

/**
 * Every read signs the pictures again, and a new link is a new download: a run that checks in every 30 s
 * made the open screen load its pictures again each time. Keep the link of a picture already shown.
 */
export function keepPictureLinks(links: UxPictureLinks, detail: UxRunDetail, now: number): UxRunDetail {
  const keep = <T extends string | null>(url: T): T => {
    const file = url?.split('?')[0]
    if (!url || !file || !LASTING_PICTURE.test(file)) return url
    const seen = links.get(file)
    if (seen && now - seen.at < PICTURE_LINK_MS) return seen.url as T
    links.set(file, { url, at: now })
    return url
  }
  const all = (urls: Record<string, string> | undefined) => urls && Object.fromEntries(Object.entries(urls).map(([slot, url]) => [slot, keep(url)]))
  return {
    ...detail,
    surfaces: detail.surfaces.map((s) => ({ ...s, thumb_before_url: keep(s.thumb_before_url), thumb_after_url: keep(s.thumb_after_url), thumb_diff_url: keep(s.thumb_diff_url), thumb_urls: all(s.thumb_urls) })),
    iterations: detail.iterations.map((i) => ({ ...i, thumb_urls: all(i.thumb_urls) })),
  }
}

/** What was measured on a screen last. No measurement is not "no problem", and neither is a score without its reasons. */
export function uxMeasured(s: Pick<UxSurfaceRow, 'probe_before' | 'probe_after' | 'penalty_before' | 'penalty_after'>): { state: 'none' | 'clean' | 'problems' | 'unlisted'; lines: string[]; score: number | null } {
  const probe = s.probe_after ?? s.probe_before
  const score = s.probe_after ? s.penalty_after : s.penalty_before
  if (!probe) return { state: 'none', lines: [], score }
  const lines = problemLines(probe)
  return { state: lines.length ? 'problems' : (score ?? 0) > 0 ? 'unlisted' : 'clean', lines, score }
}

/** Problems still present on the current version of a screen, one line each. @internal Exported for uxRuns.test.ts. */
export function problemLines(p: UxProbe | null): string[] {
  if (!p) return []
  const lines = p.axe.map((v) => `${v.help} (${v.count})`)
  if (p.overflowX) lines.push('Scrolls sideways')
  if (p.layout) lines.push(`${p.layout} part(s) overlap or run out of their box`)
  if (p.smallTargets) lines.push(`${p.smallTargets} tap target(s) under 24 px`)
  if (p.consoleErrors) lines.push(`${p.consoleErrors} console error(s)`)
  // "CLS 0.23" so the screen shows it as a graded vital badge (components/reports/VitalText).
  if (p.cls > 0.1) lines.push(`Layout shift: CLS ${p.cls}`)
  return lines
}
