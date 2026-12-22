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

/** What makes a public page look plain, in the console's words (the server's UX_LOOK_SIGNS labels). */
export const UX_LOOK_SIGN_LABEL = {
  no_picture: 'no picture',
  same_boxes: 'same box repeated',
  one_text_style: 'one text size',
  no_focus: 'nothing stands out',
  long_text: 'long text',
  empty_areas: 'large empty areas',
} as const

/** Whether a public page looks plain (ADR 0067): beside the score, never in it. */
interface UxScorecardLook {
  plain: boolean
  signs: Array<{ sign: keyof typeof UX_LOOK_SIGN_LABEL; where: string }>
  change: string
}

/** Signs named on the line; the rest are in the list under it. */
const LOOK_SIGNS_ON_LINE = 3

/** The look in one short line, or null when the page was not asked about or gave no usable answer. */
export function lookLine(look: UxScorecardLook | null | undefined): string | null {
  if (!look) return null
  if (!look.plain) return 'Does not look plain'
  return `Looks plain: ${look.signs.slice(0, LOOK_SIGNS_ON_LINE).map((s) => UX_LOOK_SIGN_LABEL[s.sign]).join(', ')}`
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
  /** The cause this issue belongs to; its severity is the cause's (batch 4). */
  causeKey?: string | null
  /** High impact with evidence seen, as the server decided for the cause. */
  serious?: boolean
  /** Its cause was marked "not a problem" (R5): shown, never counted. */
  dismissed?: boolean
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
  /** One line per part of the score: why it got that score. */
  why?: Partial<Record<UxDimension, string>> | null
  /** A screen moves "better" or "worse" only by this much (the server's SCORE_MARGIN). */
  margin?: number
  /** A phone screen whose words could not be read (the app never idles): reviewed from its picture alone. */
  noText?: boolean
  /** Public pages only: whether the page looks plain. */
  look?: UxScorecardLook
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
  /** Distinct screens that carry it, duplicates set aside (server consolidateCauses). */
  screens?: number
  /** Those screens, every one. Read through causeScreenList. */
  screenList?: Array<{ key: string; label: string }>
  /** High impact with evidence seen. */
  serious?: boolean
  /** Your verdict on this cause, kept across checks (R5); absent when not marked or on an older server. */
  mark?: UxCauseMark | null
}

/** Not a problem, and why (R5). "capture_fault": the picture was wrong, not the app. */
export const NOT_A_PROBLEM_REASONS = [
  { id: 'capture_fault', label: 'Capture fault: the picture was wrong, not the app' },
  { id: 'by_design', label: 'It is meant to be like this' },
  { id: 'wrong', label: 'The review misread the screen' },
  { id: 'already_fixed', label: 'Already fixed' },
  { id: 'other', label: 'Something else' },
] as const
export type NotAProblemReason = (typeof NOT_A_PROBLEM_REASONS)[number]['id']

/** A verdict on one cause, remembered for the same cause on later checks. */
interface UxCauseMark {
  verdict: 'confirmed' | 'not_a_problem' | 'bug'
  reason: NotAProblemReason | null
  note: string | null
  at: string
  /** The bug it was made into ("Make it a bug"). */
  reportId: string | null
  /** That bug's fix shipped: the PR that carried it and when (at null: marked fixed, no merge on record). */
  fixed?: { pr: number | null; url: string | null; at: string | null } | null
}

/** Marked findings, every check: confirmed (or made a bug) and not a problem. */
interface UxScorecardAccuracy {
  confirmed: number
  notAProblem: number
}

/** Marks needed before an accuracy figure means anything (R6). */
const ACCURACY_MIN_MARKS = 20

/** "85%" after 20 marks, else how many more are needed. */
export function accuracyLabel(a: UxScorecardAccuracy | null | undefined): { value: string; detail: string } {
  const marked = (a?.confirmed ?? 0) + (a?.notAProblem ?? 0)
  if (!a || marked < ACCURACY_MIN_MARKS) return { value: '—', detail: `Mark ${ACCURACY_MIN_MARKS} findings to see accuracy${marked ? ` (${marked} marked)` : ''}` }
  return { value: `${Math.round((a.confirmed / marked) * 100)}%`, detail: `${a.confirmed} of ${marked} marked findings were real` }
}

/** The cause was marked "not a problem": shown greyed, never counted. */
export function causeDismissed(c: Pick<UxScorecardCause, 'mark'>): boolean {
  return c.mark?.verdict === 'not_a_problem'
}

/**
 * The bug made from this cause shipped its fix after the check started
 * (owner 2026-12-04: 36 of 47 "Fix these first" items had shipped and still
 * read as open): listed apart as "Fixed since this check", never counted
 * until a new check confirms it. A fix that merged before the check, and is
 * still seen on it, stays open: it did not work.
 */
export function causeFixedSince(c: Pick<UxScorecardCause, 'mark'>, checkedAt: string | null | undefined): boolean {
  const f = c.mark?.verdict === 'bug' ? c.mark.fixed : null
  if (!f) return false
  if (!f.at || !checkedAt) return true
  return Date.parse(f.at) > Date.parse(checkedAt)
}

/** Counted in the check's numbers: not marked "not a problem" and not fixed since the check. */
export function causeCounted(c: Pick<UxScorecardCause, 'mark'>, checkedAt: string | null | undefined): boolean {
  return !causeDismissed(c) && !causeFixedSince(c, checkedAt)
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

/** Screens in each score band: needs work (4 or less), OK with problems (5–6), good (7 or more). */
export interface ScoreBands {
  needsWork: number
  ok: number
  good: number
}

/**
 * The one way Screens and Home say how a check's screens did: the spread over
 * the three bands, never one typical number (ADR 0133: a judgement is not
 * collapsed into one number; review P2-12, 2026-12-09). A numeric score stays
 * only on each screen's own tile. "0 need work · 14 OK with problems · 56 good".
 */
export function screensBandsLine(b: ScoreBands): string {
  return `${b.needsWork} need work · ${b.ok} OK with problems · ${b.good} good`
}

export interface UxScorecardRun {
  local_run_id: string
  status: 'queued' | 'running' | 'done' | 'failed' | 'stopped'
  model: string | null
  /** Null for a native capture run: it has screens, not a start page. */
  start_url: string | null
  detail: string | null
  counts: { pages?: number; scored?: number; failed?: number; mean?: number | null; typical?: number | null; duplicates?: number; causes?: number; prompt?: string; bands?: ScoreBands } | null
  started_at: string
  finished_at: string | null
  error: string | null
  /** Absent on rows from before native captures: those are web runs. */
  platform?: UxPlatform | null
  device?: string | null
  capture_source?: UxCaptureSource | null
  /** Screens the run actually saved (the GET counts them; counts.pages is the number sent). */
  saved?: number | null
  /** Under half the screens of a check of the same kind that week: listed as partial, never the headline (absent on an older server). */
  partial?: boolean
  /** Which build the screens show (absent before 2026-11-30). */
  app_version?: string | null
  build_number?: string | null
  ota_id?: string | null
  commit_sha?: string | null
  env_url?: string | null
  captured_at?: string | null
  os_version?: string | null
  device_model?: string | null
  /** A website check's own line (batch 4): null for uploads and phone captures. */
  siteCheck?: UxSiteCheckLine | null
  /** A phone capture's plan (R4): the screens it set out to take, of the screens the app is known to have (null before 2026-12-02). */
  appCapture?: { planned: number; known: number | null } | null
  /** A folder's review: `by` the server, or the page or terminal that sent it; `sending` while its pictures arrive; `stalled` once nobody is left to finish it (P-UP1). */
  upload?: { scored: number; total: number; stalled: boolean; by?: 'server' | 'page'; sending?: boolean } | null
}

/** The version a website check read: from the site itself, or from the app's bug reports. */
interface UxSiteCheckVersion {
  appVersion: string | null
  buildNumber: string | null
  from: 'site' | 'reports'
}

/** GET …/ux-scorecard runs[].siteCheck. */
interface UxSiteCheckLine {
  /** The full address checked. */
  address: string | null
  /** Pages the check took, of `known` pages Mushi found on the site. */
  checked: number
  known: number | null
  /** Pages that did not finish loading (shown, never scored). */
  notLoaded: number
  /** Addresses that showed the site's not-found page (shown, never scored); absent on an older server. */
  notFound?: number
  version: UxSiteCheckVersion | null
  /** "1.4.0 (812)", with "(from reports)" when read from bug reports. */
  versionLabel: string | null
  /** What the check covered: its words ("Your app, signed out", "Public pages"); absent before 2026-12-09. */
  scope?: 'app' | 'app+public' | 'public' | null
  scopeLabel?: string | null
  /** Pages folded into another because they look the same (shown, never scored). */
  lookAlike?: number
  /** Each page's tag, by page key. */
  pages?: Record<string, SitePageTag>
  /** Why the check did not run (Firecrawl out of credits, a refused key); null or absent when it ran. */
  didNotRun?: string | null
}

/** What a website check's tile says about its page (the server's siteCheckPageTags). */
export interface SitePageTag {
  kind: 'app' | 'public'
  /** Signed out, the page showed a sign-in or guest state. */
  guest?: boolean
  /** Where the address ended up, when it moved (path and query). */
  final?: string
  /** Pages this tile stands for, when more than one. */
  like?: number
  /** The page key this one is the same as. */
  same?: string
}

/** A check the server is running: GET …/ux-scorecard `checking`, GET …/ux-site-check `active`. */
export interface UxCheckingNow {
  /** 'upload': the review of a dropped folder. Absent for a website check. */
  kind?: 'upload'
  runId: string
  status?: string
  startedAt: string
  total: number
  captured: number
  scored: number
  failed?: Array<{ page: string; why: string; code?: 'not_loaded' }>
  notLoaded?: number
  step: 'probe' | 'capture' | 'score' | 'group' | 'done' | string
  address?: string | null
  known?: number | null
  version?: UxSiteCheckVersion | null
}

/** A run's platform; a missing or unknown one is a browser run. */
function runPlatform(run: Pick<UxScorecardRun, 'platform'>): UxPlatform {
  return run.platform && (UX_PLATFORMS as readonly string[]).includes(run.platform) ? run.platform : 'web'
}

/** "Android", "iOS", "Web": the run's platform in words. */
export function runPlatformName(run: Pick<UxScorecardRun, 'platform'>): string {
  return UX_PLATFORM_LABEL[runPlatform(run)]
}

/** Android's version for its API level (developer.android.com/tools/releases/platforms). */
const ANDROID_RELEASE: Readonly<Record<number, string>> = { 28: '9', 29: '10', 30: '11', 31: '12', 32: '12L', 33: '13', 34: '14', 35: '15', 36: '16', 37: '17' }

/**
 * The device in plain words. A worker capture before 2026-12-02 stored the
 * emulator's own name ("twm_qa_os36 (API 36)"; owner's re-check 2026-12-01:
 * even on a glot.it check): that reads "Android 16 emulator".
 */
export function plainDevice(device: string | null | undefined): string | null {
  const d = device?.trim()
  if (!d) return null
  const avd = /^[A-Za-z0-9._-]+\s*\(API (\d{2})\)$/.exec(d)
  if (avd) {
    const release = ANDROID_RELEASE[Number(avd[1])]
    return release ? `Android ${release} emulator` : 'Android emulator'
  }
  return d
}

/** "Android · Pixel 8", "iOS · iPhone 16 simulator", "Web". */
export function runPlatformLabel(run: Pick<UxScorecardRun, 'platform' | 'device'>): string | null {
  const platform = runPlatform(run)
  const device = plainDevice(run.device)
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
  /** Pages with no score; `notLoaded` = the page did not finish loading (batch 4). */
  /** budgetLeft: the check's AI budget ran out before this screen; "Score the rest" sends its facts and shots. */
  unscored?: Array<{ key: string; label: string; status: string; note: string | null; notLoaded?: boolean; notFound?: boolean; notChecked?: boolean; notReached?: boolean; looksLikeHome?: boolean; deepLink?: string | null; budgetLeft?: boolean; facts?: unknown; shots?: string[]; shotHash?: string | null }>
  /** Settled screenshots on a phone check that have no picture hash yet. Check again hashes a batch. */
  picturesLeft?: number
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
  /** A website check still running (batch 4): one line on Overview, never the overview itself. */
  checking?: UxCheckingNow | null
  /** The app's marked findings, every check (R6); absent on an older server. */
  accuracy?: UxScorecardAccuracy | null
  /**
   * Set when a signed-in check's test account had no apps, so every page was taken in its "no app"
   * state: the line that says so (review r4). Null or absent otherwise, or on an older server.
   */
  emptyAccount?: string | null
  /** Fixes of this app merged after the check started (owner 2026-12-04); absent on an older server. */
  fixesSince?: { count: number; latestAt: string | null } | null
  /** The check's address is where the app used to run: where its SDK reports from now. */
  moved?: UxAddressMoved | null
}

/** An address the app moved away from (its SDK went quiet there; `to` is live). */
interface UxAddressMoved {
  from: string
  to: string
  lastSeenFrom: string
  lastSeenTo: string
}

interface UxScorecardSummary {
  screens: number
  duplicates: number
  typical: number | null
  bands: { needsWork: number; ok: number; good: number }
  /** Serious causes (batch 4: causes, not problems per screen). */
  serious: number
  other: number
  manyScreens: number
  contradictions: number
  /** Screens whose picture was the home screen. Left out of `screens`. */
  notReached?: number
  /** Screens with the home screen's picture and no words to compare. Not scored until a person says so. */
  looksLikeHome?: number
}

interface UxScorecardComparison {
  runId: string
  at: string
  compared: number
  better: Array<{ key: string; from: number; to: number }>
  worse: Array<{ key: string; from: number; to: number }>
  same: number
  // Batch 4: a same build (or a build missing on either side) is the review's noise, never better or worse.
  margin?: number
  currentBuild?: string | null
  previousBuild?: string | null
  verdict?: 'changes' | 'noise'
  /** One plain line for the compare header. */
  summary?: string
}

/** A score's tone: red when the page misleads or blocks (1–4), amber for a real problem (5–6), green otherwise.
 * @internal Exported for tests. */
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

/**
 * A cause's title as a short headline and the rest (ADR 0078). The reviewer
 * writes "Scope banner ignores mixed content (Shared app-scope banner and route
 * scope metadata)": the headline is the plain sentence, and the technical name
 * in brackets (or after " — ") goes behind "Show more". A title with nothing to
 * split stays whole.
 */
export function splitCauseTitle(title: string): { short: string; detail: string | null } {
  const t = title.trim()
  const bracket = /^(.{12,}?)\s*\(([^()]{3,})\)\s*$/.exec(t)
  if (bracket) return { short: bracket[1]!.trim(), detail: bracket[2]!.trim() }
  const dash = /^(.{12,}?)\s+[—–]\s+(.{3,})$/.exec(t)
  if (dash) return { short: dash[1]!.trim(), detail: dash[2]!.trim() }
  return { short: t, detail: null }
}

/** "1 serious, 2 other", "2 other", or null for none: the one wording a screen's problems get everywhere. */
export function problemsLabel(n: { serious: number; other: number }): string | null {
  const parts = [n.serious ? `${n.serious} serious` : '', n.other ? `${n.other} other` : ''].filter(Boolean)
  return parts.length ? parts.join(', ') : null
}

/** @internal Exported for tests. One line for a check comparison: "3 better, 1 worse, the rest the same". */
export function comparisonLine(c: Pick<UxScorecardComparison, 'better' | 'worse' | 'same'>): string {
  const parts = [c.better.length ? `${c.better.length} better` : '', c.worse.length ? `${c.worse.length} worse` : ''].filter(Boolean)
  if (!parts.length) return 'all about the same'
  return c.same ? `${parts.join(', ')}, the rest the same` : parts.join(', ')
}

// ── Batch 4 adapter ─────────────────────────────────────────────────────────
// The fields the batch 4 server added (a running check, website-check lines,
// pages that did not finish loading, the screen list per cause, the compare
// verdict) are read here and nowhere else.

/** A screen moves "better" or "worse" only by this much (the server's SCORE_MARGIN / COMPARE_MIN_CHANGE). */
export const COMPARE_MIN_CHANGE = 2

/** A check that has not finished yet. */
export function runInProgress(run: Pick<UxScorecardRun, 'status'> | null | undefined): boolean {
  return run?.status === 'running' || run?.status === 'queued'
}

/**
 * Pure: a check's state word in the checks list: "did not run" for a website check Firecrawl
 * stopped (completion review 2026-12-14: never "failed", never a bare "stopped"), else its status.
 */
export function runStateWord(run: Pick<UxScorecardRun, 'status' | 'siteCheck'>): string {
  return run.siteCheck?.didNotRun ? 'did not run' : run.status
}

/** Stop a running website check: POST, answers the check's status with `status: 'stopped'`. */
export function cancelSiteCheckPath(projectId: string, runId: string, kind?: 'upload'): string {
  if (kind === 'upload') return `/v1/admin/projects/${projectId}/ux-upload-review/${encodeURIComponent(runId)}/stop`
  return `/v1/admin/projects/${projectId}/ux-site-check/${encodeURIComponent(runId)}/cancel`
}

/**
 * "Checking now: 6 of 25": pictures taken while it takes them, then pages
 * reviewed; "Checking now" before the pages are known.
 */
export function runningCheckLine(c: Pick<UxCheckingNow, 'total' | 'captured' | 'scored' | 'step'>): string {
  // The last minute groups the problems and closes the check (R12: "25 of 25" sat there saying nothing).
  if (c.step === 'group' || c.step === 'done') return 'Writing the summary…'
  if (!c.total) return 'Checking now'
  // 'probe' (the not-found page, before any picture) counts as taking pictures: 0 of N, never N of N.
  const done = c.step === 'capture' || c.step === 'probe' ? c.captured : c.step === 'score' ? c.scored : c.total
  return `Checking now: ${Math.min(done ?? 0, c.total)} of ${c.total}`
}

/** "example.com/shop": a web address without its scheme, query or trailing slash. */
function shortAddress(url: string | null | undefined): string | null {
  if (!url) return null
  try {
    const u = new URL(url)
    return `${u.host}${u.pathname.replace(/\/+$/, '')}`
  } catch {
    return null
  }
}

/** The address a check opened: the website check's full address, else its start page, else its environment. */
export function runAddress(run: Pick<UxScorecardRun, 'siteCheck' | 'start_url' | 'env_url'>): string | null {
  return shortAddress(run.siteCheck?.address) ?? shortAddress(run.start_url) ?? shortAddress(run.env_url)
}

/** A website check's version line ("1.4.0 (812) (from reports)"), or null. */
export function siteCheckVersionLabel(run: Pick<UxScorecardRun, 'siteCheck'>): string | null {
  return run.siteCheck?.versionLabel ?? null
}

/** The website check read its version from the app's bug reports, not the site. */
export function versionFromReports(run: Pick<UxScorecardRun, 'siteCheck'>): boolean {
  return run.siteCheck?.version?.from === 'reports'
}

/**
 * Coverage: "25 of 247 pages" for a website check (the pages Mushi found that
 * day: the site map plus the pages visitors opened in the last 7 days, so it
 * moves between two checks of one version, as 247 and 252 did on 1 Dec), "5
 * of 12 screens" for a phone capture (R4). Null when the check does not know.
 * `notChecked`: phone screens whose link showed another screen (ADR 0113),
 * said so the count reads true ("12 of 53 screens · 3 not checked").
 */
export function pagesKnownLine(run: Pick<UxScorecardRun, 'siteCheck'> & Partial<Pick<UxScorecardRun, 'appCapture' | 'saved'>>, notChecked = 0): string | null {
  const s = run.siteCheck
  // Addresses that showed the site's not-found page are said, so the count reads true (live re-score 2026-12-04).
  // Pages that look the same as another are said too; and what the check covered leads (glot.it 2026-12-09: SEO pages were called "your app").
  const notFound = s && (s.notFound ?? 0) > 0 ? ` · ${s.notFound} not found` : ''
  const alike = s && (s.lookAlike ?? 0) > 0 ? ` · ${s.lookAlike} look the same` : ''
  const scope = s?.scopeLabel ? `${s.scopeLabel}: ` : ''
  if (s && typeof s.known === 'number' && s.known > 0) return `${scope}${s.checked} of ${s.known} ${s.known === 1 ? 'page' : 'pages'}${notFound}${alike}`
  if (notFound || alike) return `${scope}${(notFound + alike).slice(3)}`
  const a = run.appCapture
  // A capture queued before the plan counted the app's screens says nothing, never "5 of 5".
  if (!a || !(a.planned > 0) || a.known == null) return null
  const taken = typeof run.saved === 'number' ? run.saved : a.planned
  // A capture that also opened the app's own routes can take more than Mushi knew of: never "12 of 1".
  const known = Math.max(a.known, a.planned, taken)
  return `${taken} of ${known} ${known === 1 ? 'screen' : 'screens'}${notChecked > 0 ? ` · ${notChecked} not checked` : ''}`
}

/** The page note a phone screen closes with when its capture did not check it (the server's UX_NOT_CHECKED_NOTE). */
const NOT_CHECKED_NOTE = 'Not checked: '

/**
 * The deep link a missed screen shows, or '' when it did not reach and the link was not stored.
 * Null when this page is not that case.
 */
export function notReachedLink(page: { notReached?: boolean; deepLink?: string | null; note?: string | null } | null | undefined): string | null {
  if (!page?.notReached) return null
  const link = page.deepLink?.trim()
  if (link) return link
  const note = page.note?.trim() ?? ''
  const prefix = "Didn't reach this screen: "
  if (note.startsWith(prefix)) return note.slice(prefix.length).trim()
  return ''
}

/** Why a phone screen was not checked, from its page note ("The app showed Launch screen instead. …"), or a plain fallback. */
export function notCheckedReason(note: string | null | undefined): string {
  const n = (note ?? '').trim()
  return n.startsWith(NOT_CHECKED_NOTE) && n.length > NOT_CHECKED_NOTE.length ? n.slice(NOT_CHECKED_NOTE.length) : 'The capture could not open this screen.'
}

/** Why a website check's page total can move between two checks of one version (the line's tooltip). */
export const PAGES_KNOWN_HINT = "Pages Mushi Mushi found that day: your app's own pages (from its code and the pages visitors opened in the last 7 days), plus your site map's public pages when the check took them. It changes as people open new pages."

type VersionedRun = Pick<UxScorecardRun, 'app_version' | 'build_number' | 'ota_id' | 'commit_sha'>

/** The run's build as one comparable value, or null when it recorded none (the server's runBuild). */
function versionKey(run: VersionedRun): string | null {
  const parts = [run.app_version, run.build_number, run.ota_id, run.commit_sha?.slice(0, 7)].map((p) => p?.trim() ?? '')
  return parts.some(Boolean) ? parts.join('|') : null
}

/** Both checks recorded their version and it is the same. Two checks with no version are not "the same". */
export function sameAppVersion(a: VersionedRun | null | undefined, b: VersionedRun | null | undefined): boolean {
  if (!a || !b) return false
  const ka = versionKey(a)
  return ka != null && ka === versionKey(b)
}

/**
 * The compare header after "Compared N screens with the check on …". The
 * server's verdict decides: 'noise' (the same build, or a build missing on
 * either side) never says better or worse, only its plain line; 'changes'
 * says what moved.
 */
export function compareSummary(c: Pick<UxScorecardComparison, 'better' | 'worse' | 'same' | 'verdict' | 'summary'>): { noise: boolean; text: string } {
  const text = (s: string) => s.replace(/\.\s*$/, '')
  if (c.verdict === 'noise') return { noise: true, text: text(c.summary || 'Same version: differences come from the review, not your app') }
  return { noise: false, text: c.summary ? text(c.summary) : comparisonLine(c) }
}

/** The page did not finish loading: shown, never scored or counted. */
export function isNotLoaded(page: { notLoaded?: boolean } | null | undefined): boolean {
  return page?.notLoaded === true
}

type ScreenDimension = { dimension: UxDimension; label: string; score: number | null; why: string | null }

/**
 * A screen's score per part of the rubric, in rubric order, with the
 * reviewer's one line on why. A part not measured on the screen says so
 * (score null) instead of showing a number.
 */
export function screenDimensions(row: Pick<UxScorecardRow, 'scores' | 'why' | 'notCounted'>): ScreenDimension[] {
  const source = (row.scores ?? {}) as Partial<Record<string, number>>
  const skipped = new Set<string>(row.notCounted ?? [])
  return UX_DIMENSIONS.flatMap((d): ScreenDimension[] => {
    const why = row.why?.[d]?.trim() || null
    if (skipped.has(d)) return [{ dimension: d, label: UX_DIMENSION_LABEL[d], score: null, why: null }]
    const v = source[d]
    return typeof v === 'number' && Number.isFinite(v) ? [{ dimension: d, label: UX_DIMENSION_LABEL[d], score: v, why }] : []
  })
}

/** High impact with evidence seen: the server's flag (a cause's, or an issue's own), else the same rule. */
export function causeIsSerious(c: { serious?: boolean; severity: 'high' | 'medium' | 'low'; evidenceSeen: boolean }): boolean {
  return typeof c.serious === 'boolean' ? c.serious : c.severity === 'high' && c.evidenceSeen
}

/**
 * Every distinct screen a cause was seen on: the server's screenList, else
 * the cause's pages with duplicates folded into the screen they copy.
 */
export function causeScreenList(c: Pick<UxScorecardCause, 'screenList' | 'pages'>, rows: ReadonlyArray<Pick<UxScorecardRow, 'key' | 'label' | 'sameAs'>> = []): Array<{ key: string; label: string }> {
  if (Array.isArray(c.screenList)) return c.screenList.map((s) => ({ key: s.key, label: s.label || s.key }))
  const labelOf = new Map(rows.map((r) => [r.key, r.label]))
  const sameAs = new Map(rows.filter((r) => r.sameAs).map((r) => [r.key, r.sameAs!]))
  const out = new Map<string, string>()
  for (const p of c.pages) {
    const key = sameAs.get(p.key) ?? p.key
    if (!out.has(key)) out.set(key, labelOf.get(key) ?? p.label ?? key)
  }
  return [...out].map(([key, label]) => ({ key, label }))
}

/**
 * Causes seen on two or more distinct screens, a contradiction too: the
 * server's manyScreens rule. The tile counts exactly the rows that say "Seen
 * on N screens" (owner's re-check 2026-12-01: it said 12 where 13 rows did).
 */
export function manyScreenCauses<T extends UxScorecardCause>(causes: readonly T[], rows: ReadonlyArray<Pick<UxScorecardRow, 'key' | 'label' | 'sameAs'>> = []): T[] {
  return causes.filter((c) => causeScreenList(c, rows).length >= 2)
}

/**
 * R9: this check has fewer screens than the last finished check of the same
 * platform: "5 screens (35 last time)". The newest check stays the headline
 * (it shows the newest build); this says how much of the app it covers.
 */
export function smallerThanLast(run: Pick<UxScorecardRun, 'local_run_id' | 'started_at' | 'platform' | 'saved'>, runs: readonly UxScorecardRun[]): { now: number; before: number } | null {
  const now = run.saved
  if (typeof now !== 'number') return null
  const platform = runPlatform(run)
  const prev = runs.find((r) => r.local_run_id !== run.local_run_id && r.started_at < run.started_at && r.status === 'done' && runPlatform(r) === platform && typeof r.saved === 'number' && r.saved > 0)
  return prev && prev.saved! > now ? { now, before: prev.saved! } : null
}

/**
 * A check newer than the one shown that was set aside as partial, for the
 * Overview line ("A newer check … took only 5 screens"). Only when the page
 * shows its default check, not one picked on purpose.
 */
export function newerPartialCheck(shown: Pick<UxScorecardRun, 'started_at'>, runs: readonly UxScorecardRun[]): UxScorecardRun | null {
  return runs.find((r) => r.partial === true && r.started_at > shown.started_at) ?? null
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
 * Two checks screen by screen, the older one first. Duplicates are left out
 * on either side (pages that did not finish loading have no score, so they
 * are not rows); a move smaller than the margin is "no change".
 */
export function compareTwoChecks(first: ReadonlyArray<UxScorecardRow>, second: ReadonlyArray<UxScorecardRow>): CheckPairRow[] {
  const usable = (rows: ReadonlyArray<UxScorecardRow>) => new Map(rows.filter((r) => !r.sameAs).map((r) => [r.key, r]))
  const a = usable(first)
  const b = usable(second)
  const margin = second.find((r) => typeof r.margin === 'number')?.margin ?? COMPARE_MIN_CHANGE
  const order: Record<CheckPairRow['move'], number> = { worse: 0, better: 1, 'no change': 2, new: 3, gone: 4 }
  return [...new Set([...a.keys(), ...b.keys()])]
    .map((key): CheckPairRow => {
      const x = a.get(key)
      const y = b.get(key)
      const label = y?.label ?? x?.label ?? key
      if (!x) return { key, label, first: null, second: y!.overall, move: 'new' }
      if (!y) return { key, label, first: x.overall, second: null, move: 'gone' }
      const d = y.overall - x.overall
      return { key, label, first: x.overall, second: y.overall, move: d >= margin ? 'better' : d <= -margin ? 'worse' : 'no change' }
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
 * The download button's words. It zips every picture, so its number can be larger than the
 * Screens count, which sets duplicates aside (scorecard 2026-12-02: "Screens 73" beside
 * "Download all 74"). The extra pictures are named, so both numbers read true.
 */
export function downloadAllLabel(
  shots: ReadonlyArray<{ url: string | null; row: { sameAs?: string | null } | null; notReached?: string | null; looksLikeHome?: boolean }>,
  counts?: { notReached?: number; looksLikeHome?: number },
): string {
  const withUrl = shots.filter((s) => s.url)
  if (withUrl.length === 0) return 'Download all'
  const duplicates = withUrl.filter((s) => s.row?.sameAs).length
  const missed = counts?.notReached ?? withUrl.filter((s) => s.notReached != null).length
  const alike = counts?.looksLikeHome ?? withUrl.filter((s) => s.looksLikeHome).length
  const unscored = withUrl.filter((s) => !s.row && s.notReached == null && !s.looksLikeHome).length
  const extra = [
    duplicates ? `${duplicates} ${duplicates === 1 ? 'duplicate' : 'duplicates'}` : null,
    unscored ? `${unscored} not scored` : null,
    alike ? `${alike} like the launch screen` : null,
    missed ? `${missed} didn't reach` : null,
  ].filter(Boolean)
  return extra.length ? `Download all ${withUrl.length} (with ${extra.join(', ')})` : `Download all ${withUrl.length}`
}
