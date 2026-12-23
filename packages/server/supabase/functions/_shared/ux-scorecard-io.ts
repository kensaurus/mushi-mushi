/**
 * FILE: packages/server/supabase/functions/_shared/ux-scorecard-io.ts
 * PURPOSE: The UX scorecard's wire shapes and rows (ADR 0067), with no I/O:
 *          what the CLI sends (a run and its pages), which rows they become
 *          (ux_runs kind 'scorecard', one ux_surfaces row per page), where a
 *          page's screenshots live, and the `ux_scorecard` report a root cause
 *          files. The rubric itself is in ux-scorecard.ts.
 *
 * Pure apart from zod: vitest imports it directly.
 */

import { z } from 'npm:zod@3'
import { boundedArray, boundedRecord } from './bounded-array.ts'
import { applyFacts, causeReportBody, rawScores, scorecardPageKey, topCauses, UX_DIMENSIONS, UX_LOOK_SIGNS, UX_SCORECARD_PROMPT_VERSION, type UxCause, type UxDimension, type UxIssue, type UxLookSign, type UxPageFacts, type UxPageScore } from './ux-scorecard.ts'
import { scorecardSurfaceKey } from './ux-surface-key.ts'
import { provenanceColumns, UxProvenanceFields } from './ux-provenance.ts'
import { scrubText } from './scrub-url.ts'
import { shotHashOf } from './missed-screen.ts'
import { readUploadReview, UPLOAD_SEND_STALL_MS } from './upload-review.ts'
import { findDuplicates, summarizeRun } from './ux-scorecard-stats.ts'

export const UX_SCORECARD_RUN_ID_RE = /^[0-9]{8}-[0-9]{6}-[a-z0-9]{4}$/
export const UX_SCORECARD_REPORTER = 'ux-scorecard'
/** Pages one run may hold. */
export const UX_SCORECARD_MAX_PAGES = 120
export const UX_SCORECARD_DEFAULT_VIEWPORT = '1440x900'
/** Open reports Mushi's scorecard may hold per app; past it a run refreshes, never adds. */
export const UX_SCORECARD_OPEN_CAP = 15
export const UX_SCORECARD_OPEN_STATUSES = ['new', 'queued', 'pending', 'submitted', 'classified', 'triaged', 'grouped', 'reopened', 'fixing', 'in_progress'] as const

const VIEWPORT_RE = /^([0-9]{3,4})x([0-9]{3,4})$/

/** Pure: "1440x900" as a viewport, or null. */
export function parseViewport(v: unknown): { width: number; height: number } | null {
  const m = typeof v === 'string' ? VIEWPORT_RE.exec(v.trim()) : null
  if (!m) return null
  const width = Number(m[1])
  const height = Number(m[2])
  return width >= 320 && width <= 3840 && height >= 320 && height <= 2400 ? { width, height } : null
}

export { scorecardSurfaceKey }

const SHOT_RE = /^[a-z0-9][a-z0-9-]{0,119}\/(?:early|settled)\.(?:png|jpg)$/

/** Pure: storage path of one page screenshot (`<surfaceKey>/<early|settled>.png`), or null for any other name. */
export function scorecardShotPath(projectId: string, runRowId: string, name: string): string | null {
  return SHOT_RE.test(name) ? `${projectId}/${runRowId}/scorecard/${name}` : null
}

/** Read URLs this function already minted, by storage path. */
export type ShotUrlMemo = Map<string, { url: string; expiresAt: number }>

/**
 * Read URLs for screenshot paths: a URL minted earlier is reused while it
 * still has `minLeftSec` to live, and only the rest are signed. A new URL has
 * a new token, so the browser downloads the PNG again; the Screens page did
 * that about 13 times a picture a day (storage egress, 2026-12-02). The memo
 * keeps at most `max` URLs, dropping the oldest. Callers check access to the
 * project before asking: the path names it.
 */
export async function shotReadUrls(
  memo: ShotUrlMemo,
  paths: string[],
  sign: (paths: string[]) => Promise<Array<{ path: string | null; signedUrl: string | null }>>,
  opts: { now: number; ttlSec: number; minLeftSec: number; max: number },
): Promise<Map<string, string>> {
  const urls = new Map<string, string>()
  const toSign: string[] = []
  for (const path of paths) {
    const kept = memo.get(path)
    if (kept && kept.expiresAt - opts.now >= opts.minLeftSec * 1000) urls.set(path, kept.url)
    else toSign.push(path)
  }
  if (!toSign.length) return urls
  const expiresAt = opts.now + opts.ttlSec * 1000
  for (const s of await sign(toSign)) {
    if (!s.path || !s.signedUrl) continue
    urls.set(s.path, s.signedUrl)
    memo.delete(s.path)
    memo.set(s.path, { url: s.signedUrl, expiresAt })
  }
  for (const path of memo.keys()) {
    if (memo.size <= opts.max) break
    memo.delete(path)
  }
  return urls
}

const FactsLinks = boundedArray(z.object({ label: z.string().max(120), to: z.string().regex(/^[0-9a-f]{16}$/) }), 200)
/** A page's own words: scrubbed like a report's console lines, at the same length for every load of a pair. */
const FactsErrorTexts = boundedArray(z.string().max(200).transform((t) => scrubText(t).slice(0, 200)), 20)
/** What the page's address answered with, from 400 up (mushi-ux scorecard.ts). */
const FactsHttpStatus = z.number().int().min(400).max(599).optional()

/** The second load of a compared page (mushi-ux second-load.ts): what is compared, or why it is missing. */
const SecondLoad = z.union([
  z.object({ missing: z.enum(['failed', 'time']) }),
  z.object({
    title: z.string().max(300),
    headings: boundedArray(z.string().max(200), 3),
    text: z.string().max(300),
    controls: boundedArray(z.string().max(120), 120),
    links: FactsLinks.optional(),
    settleMs: z.number().int().min(0).max(600_000).nullable(),
    stillLoading: z.boolean().optional(),
    axe: z.object({ critical: z.number().int().min(0), serious: z.number().int().min(0), rules: boundedArray(z.string().max(80), 30) }).nullable(),
    overflowX: z.boolean(),
    consoleErrors: z.number().int().min(0).max(10_000),
    errorTexts: FactsErrorTexts.optional(),
    httpStatus: FactsHttpStatus,
  }),
])

const Facts = z.object({
  key: z.string().min(1).max(500),
  path: z.string().startsWith('/').max(500),
  label: z.string().max(300),
  title: z.string().max(300),
  breadcrumb: z.string().max(300).optional(),
  headings: boundedArray(z.string().max(200), 40),
  text: z.string().max(12_000),
  controls: boundedArray(z.string().max(120), 120),
  links: FactsLinks.optional(),
  earlyText: z.string().max(4000).optional(),
  settleMs: z.number().int().min(0).max(600_000).nullable(),
  stillLoading: z.boolean().optional(),
  axe: z.object({ critical: z.number().int().min(0), serious: z.number().int().min(0), rules: boundedArray(z.string().max(80), 30), targets: boundedArray(z.object({ rule: z.string().max(80), nodes: boundedArray(z.string().max(300), 5) }), 30).optional() }).nullable(),
  overflowX: z.boolean(),
  consoleErrors: z.number().int().min(0).max(10_000),
  errorTexts: FactsErrorTexts.optional(),
  httpStatus: FactsHttpStatus,
  cls: z.number().min(0).max(100),
  viewport: z.object({ width: z.number().int().min(200).max(4000), height: z.number().int().min(200).max(4000) }),
  // How the words look (console review 2026-12-18): shares of the visible text elements, measured in the page.
  look: z.object({ textNodes: z.number().int().min(0).max(1_000_000), smallText: z.number().min(0).max(1), red: z.number().min(0).max(1) }).optional(),
  // A phone screen whose words could not be read (the app never idles): judged from its picture alone.
  noText: z.literal('never_idle').optional(),
  // Opened with no account and not a sign-in page: the look question is asked (withPublicPage).
  publicPage: z.boolean().optional(),
  /** The link the capture opened (`cheezu://changelog`), when it is not the route. */
  link: z.string().max(300).optional(),
  second: SecondLoad.optional(),
  /** The commit the page was served from: for the base, the merge base the worker really used. */
  commit: z.string().regex(/^[0-9a-f]{40}$/).optional(),
})

const Dim = z.enum(UX_DIMENSIONS)
const Sev = z.enum(['high', 'medium', 'low'])

const Issue = z.object({
  dimension: Dim,
  severity: Sev,
  title: z.string().max(200),
  problem: z.string().max(800),
  evidence: z.string().max(500),
  fix: z.string().max(800),
  cause: z.string().max(200),
  confidence: z.number().min(0).max(1),
  evidenceSeen: z.boolean(),
})

const LOOK_SIGN_IDS = Object.keys(UX_LOOK_SIGNS) as [UxLookSign, ...UxLookSign[]]
const Look = z.object({
  plain: z.boolean(),
  signs: boundedArray(z.object({ sign: z.enum(LOOK_SIGN_IDS), where: z.string().max(300) }), LOOK_SIGN_IDS.length),
  change: z.string().max(400),
  version: z.string().max(80),
})

const Score = z.object({
  key: z.string().max(500),
  page: z.string().max(300),
  scores: boundedRecord(Dim, z.number().int().min(1).max(10), UX_DIMENSIONS.length),
  why: boundedRecord(Dim, z.string().max(400), UX_DIMENSIONS.length).default({}),
  capped: boundedRecord(Dim, z.number().int().min(1).max(10), UX_DIMENSIONS.length).default({}),
  overall: z.number().int().min(1).max(10),
  issues: boundedArray(Issue, 5),
  claims: boundedArray(z.object({ subject: z.string().max(200), value: z.string().max(300) }), 12),
  promptVersion: z.string().max(80),
  /** The model that scored the page (kept through the run's final sync). */
  model: z.string().max(120).optional(),
  /** Whether a public page looks plain. A shape this server does not know is dropped, never the score with it. */
  look: Look.optional().catch(undefined),
})

const CausePage = z.object({ key: z.string().max(500), label: z.string().max(300), issueTitle: z.string().max(200), evidence: z.string().max(500) })

const Cause = z.object({
  patternKey: z.string().regex(/^ux:[a-z]+:[a-z0-9-]{1,120}$/),
  dimension: Dim,
  severity: Sev,
  kind: z.enum(['shared', 'contradiction', 'page']),
  title: z.string().max(300),
  problem: z.string().max(800),
  fix: z.string().max(800),
  pages: boundedArray(CausePage, UX_SCORECARD_MAX_PAGES, { min: 1 }),
  confidence: z.number().min(0).max(1),
  evidenceSeen: z.boolean(),
})

export const UxScorecardPage = z.object({
  facts: Facts,
  /** Scored on the caller's machine (a local transport); omit to score it on the server. */
  score: Score.nullable().optional(),
  /** Screenshot names already uploaded for this page. */
  shots: boundedArray(z.string().max(160), 2).default([]),
  /** Why this page could not be captured, when it could not. */
  error: z.string().max(500).optional(),
})
export type UxScorecardPage = z.infer<typeof UxScorecardPage>

export const UxScorecardSnapshot = z.object({
  status: z.enum(['running', 'done', 'failed', 'stopped']),
  /**
   * The live app the pages were captured on. Omitted by a run POST /v1/ux/captures
   * opened (a native app has no URL, ADR 0073): its start_url and its line
   * (platform, device) stay as that route wrote them.
   */
  start_url: z.string().url().max(500).optional(),
  viewport: z.string().regex(VIEWPORT_RE),
  /** Who scored the pages: 'server' (the platform route), or the local transport and its model. */
  scored_by: z.string().max(120),
  cli_version: z.string().max(40).optional(),
  started_at: z.string().datetime({ offset: true }),
  finished_at: z.string().datetime({ offset: true }).nullable().optional(),
  error: z.string().max(1000).nullable().optional(),
  pages: boundedArray(UxScorecardPage, UX_SCORECARD_MAX_PAGES),
  /**
   * Close a check sent in parts from the pages the server already holds (up
   * to 200): its counts come from them, and a page left unscored reads "Not
   * reviewed.". `pages` is then empty (re-score 2026-12-04).
   */
  fromSaved: z.boolean().optional(),
  /**
   * Closing in parts: the screens the capture did not reach, with the link it recorded. Kept
   * apart from `pages`, so `fromSaved` still means "no pages sent". Optional: older CLIs omit it.
   */
  notReached: boundedArray(z.object({ key: z.string().min(1).max(500), deepLink: z.string().max(300).nullable().optional() }), UX_SCORECARD_MAX_PAGES).optional(),
  /** Which build the pages show (ux-provenance.ts); a field left out keeps what the run has. */
  ...UxProvenanceFields,
  /** Any number; the run keeps the top UX_SCORECARD_LIMITS.causes (parseCauses), never refuses a long list. */
  causes: boundedArray(z.unknown(), 5000).optional(),
}).transform(({ causes, ...rest }) => ({
  ...rest,
  causes: causes === undefined ? undefined : parseCauses(causes),
  /** How many causes were sent, before the stored list was cut to its top ones. */
  causesSent: causes?.length ?? 0,
}))
export type UxScorecardSnapshot = z.infer<typeof UxScorecardSnapshot>

export const UxScorecardFacts = Facts

/** A page people sign in or sign up on: a form, not a page that presents something. */
const SIGN_IN_PATH_RE = /(?:^|\/)(?:log-?in|sign-?in|sign-?up|register|auth)(?:\/|$|\?)/i

/**
 * Pure: a page's facts with `publicPage` as the server decides it: true only
 * for a web page opened with no account that is not a sign-in page. The run
 * says so (a worker's check with no account, a website check, which never
 * signs in), or the CLI did when it opened the page without a profile. A run
 * that signed in is never public, whatever was sent, and one that does not
 * say is not guessed. A fix's branch capture is compared page by page, so its
 * prompt stays as it was.
 */
export function withPublicPage(facts: UxPageFacts, run: { platform?: string | null; hasAccount?: boolean | null; siteCheck?: boolean; branchCapture?: boolean }): UxPageFacts {
  const { publicPage: sent, ...rest } = facts
  const web = !run.platform || run.platform === 'web'
  const signedOut = run.hasAccount === false || (run.hasAccount == null && (run.siteCheck === true || sent === true))
  return web && signedOut && !run.branchCapture && !SIGN_IN_PATH_RE.test(facts.path) ? { ...rest, publicPage: true } : rest
}

/**
 * Pure: the causes in a stored or sent blob, the way every route reads them:
 * well-formed entries only, then the top UX_SCORECARD_LIMITS.causes
 * (topCauses). Not an array reads as none. A run stored before this guard
 * (235 causes, 2026-11-21) reads as its top 60 instead of failing to parse.
 */
export function parseCauses(raw: unknown): UxCause[] {
  if (!Array.isArray(raw)) return []
  const ok: UxCause[] = []
  for (const c of raw.slice(0, 5000)) {
    const r = Cause.safeParse(c)
    if (r.success) ok.push(r.data as UxCause)
  }
  return topCauses(ok)
}

/**
 * Pure: page rows that send no screenshot names keep the ones the run already
 * has. A server-scored run uploads each page's shots while it scores, so its
 * final sync must never wipe them (thumbs were nulled on the first real run).
 */
export function keepThumbs(rows: ReadonlyArray<Record<string, unknown>>, have: ReadonlyArray<{ surface_key: string; thumbs: unknown }>): Array<Record<string, unknown>> {
  const by = new Map(have.filter((h) => h.thumbs != null).map((h) => [h.surface_key, h.thumbs]))
  return rows.map((r) => {
    const prev = by.get(String(r.surface_key))
    if (r.thumbs == null && prev != null) return { ...r, thumbs: prev }
    const shot = shotHashOf(prev)
    if (shot && r.thumbs && typeof r.thumbs === 'object' && !shotHashOf(r.thumbs)) return { ...r, thumbs: { ...(r.thumbs as Record<string, unknown>), shot } }
    return r
  })
}

/**
 * Pure: the ux_runs row of a scorecard run. `counts.causes` is the true number
 * of causes the run found: the most of what this sync sent and what the
 * group route counted (`causesFound`, kept in `counts.causes_found`), while
 * the stored list keeps only the top ones. `counts.typical` is the median
 * page score with duplicate screens set aside.
 */
export function scorecardRunRow(s: UxScorecardSnapshot, ctx: { projectId: string; localRunId: string; userId: string; now: Date; causesFound?: number | null }): Record<string, unknown> {
  const scored = s.pages.filter((p) => p.score)
  const mean = scored.length ? scored.reduce((n, p) => n + (p.score?.overall ?? 0), 0) / scored.length : null
  const sameAs = findDuplicates(scored.map((p) => ({ key: scorecardPageKey(p.facts.key), facts: p.facts })))
  const summary = summarizeRun(scored.map((p) => ({ key: scorecardPageKey(p.facts.key), overall: p.score!.overall, issues: p.score!.issues })), [], sameAs)
  const found = Math.max(s.causesSent, s.causes?.length ?? 0, ctx.causesFound ?? 0)
  return {
    project_id: ctx.projectId,
    local_run_id: ctx.localRunId,
    created_by: ctx.userId,
    kind: 'scorecard',
    mode: 'local',
    agent: UX_SCORECARD_REPORTER,
    model: s.scored_by.slice(0, 120),
    status: s.status,
    ...(s.start_url !== undefined ? { start_url: s.start_url, detail: `viewport ${s.viewport}` } : {}),
    cli_version: s.cli_version ?? null,
    counts: {
      pages: s.pages.length,
      scored: scored.length,
      failed: s.pages.filter((p) => p.error).length,
      mean: mean == null ? null : Math.round(mean * 10) / 10,
      typical: summary.typical,
      // Screens per band: how a check did, said as a spread, never one number (ADR 0133; Home reads it from the lite read).
      bands: summary.bands,
      duplicates: summary.duplicates,
      causes: found,
      ...(ctx.causesFound != null ? { causes_found: ctx.causesFound } : {}),
      prompt: UX_SCORECARD_PROMPT_VERSION,
    },
    ...(s.causes ? { findings: s.causes } : {}),
    error: s.error ?? null,
    ...provenanceColumns(s),
    started_at: s.started_at,
    finished_at: s.finished_at ?? null,
    updated_at: ctx.now.toISOString(),
  }
}

/**
 * Pure: the check Screens opens by default: the newest run that saved
 * screens. A refused or empty upload is never "the latest check" (live
 * 2026-11-30: a failed run with 0 screens hid every earlier one). A check
 * still running (or queued) is never the default either: the overview keeps
 * the last finished check while a new one runs (live walk 2026-12-01: a
 * running website check replaced the overview with 6 half-taken screens).
 * A completed check comes before one that was stopped part way (a cancelled
 * website check keeps the screens it took, but is not "the last check").
 * With no finished run that saved any, the newest finished run, so its error
 * can be shown; with only running runs, the newest one.
 */
export function defaultScorecardRun<T extends { id: string; status: string; platform?: unknown; started_at?: unknown }>(runs: readonly T[], saved: ReadonlyMap<string, number | null>): T | null {
  // A partial check (far fewer screens than a check of the same kind that week) never headlines (re-score 2026-12-04).
  const partial = partialRunIds(runs, saved)
  const finished = runs.filter((r) => !isRunningStatus(r.status) && !partial.has(r.id))
  const has = (r: T) => (saved.get(r.id) ?? 0) > 0
  const withScreens = finished.find((r) => r.status === 'done' && has(r)) ?? finished.find((r) => r.status !== 'failed' && has(r)) ?? finished.find(has)
  return withScreens ?? finished[0] ?? runs[0] ?? null
}

/** Two checks this close together are of one moment of the app; a much smaller one is partial. */
export const PARTIAL_WINDOW_MS = 7 * 86_400_000
/** A check with fewer than this share of the screens of a fuller one of the same kind is partial. */
export const PARTIAL_SHARE = 0.5

/**
 * Pure: the finished checks that are partial: one with screens whose count is
 * under half that of a finished check of the same platform within 7 days of
 * it (live re-score 2026-12-04: an automatic 5-screen phone capture became the
 * headline over a 37-screen one, and Overview said "typical 7" from 5 screens).
 * It stays listed as "partial (N screens)" and can be opened; it never
 * headlines. A run with no platform or start time is never compared.
 */
export function partialRunIds<T extends { id: string; status: string; platform?: unknown; started_at?: unknown }>(runs: readonly T[], saved: ReadonlyMap<string, number | null>): Set<string> {
  const done = runs
    .filter((r) => r.status === 'done' && (saved.get(r.id) ?? 0) > 0 && typeof r.platform === 'string' && typeof r.started_at === 'string' && Number.isFinite(Date.parse(r.started_at)))
    .map((r) => ({ id: r.id, platform: r.platform as string, at: Date.parse(r.started_at as string), n: saved.get(r.id) ?? 0 }))
  const out = new Set<string>()
  for (const r of done) {
    if (done.some((o) => o.id !== r.id && o.platform === r.platform && Math.abs(o.at - r.at) <= PARTIAL_WINDOW_MS && r.n < o.n * PARTIAL_SHARE)) out.add(r.id)
  }
  return out
}

/**
 * Pure: the pages a check closed "from saved" counts, from its stored rows: a
 * scored row as scored, any other as not reviewed.
 */
export function savedRowsAsPages(rows: ReadonlyArray<{ facts: unknown; scorecard: unknown; score: number | null }>): UxScorecardPage[] {
  const out: UxScorecardPage[] = []
  for (const r of rows) {
    const facts = UxScorecardFacts.safeParse(r.facts)
    if (!facts.success) continue
    const score = r.score != null ? Score.safeParse(r.scorecard) : null
    out.push(score?.success ? { facts: facts.data, score: score.data, shots: [] } : { facts: facts.data, shots: [], error: 'Not reviewed.' })
  }
  return out
}

/** Pure: a run that has not finished yet. */
export function isRunningStatus(status: string): boolean {
  return status === 'running' || status === 'queued'
}

/** A folder's review with no page reviewed for this long has lost the page that drove it. */
export const UPLOAD_REVIEW_STALL_MS = 3 * 60_000

/** Pure: the screenshot names an uploaded page row holds (`thumbs.scorecard`), at most 2. */
export function uploadShotNames(thumbs: unknown): string[] {
  const list = (thumbs as { scorecard?: unknown } | null)?.scorecard
  return Array.isArray(list) ? list.filter((n): n is string => typeof n === 'string').slice(0, 2) : []
}

/**
 * Pure: how far the review of a folder of screenshots got. `by` says who
 * reviews it: the server (ux-upload-review.ts), which goes on when the page
 * closes, or the page or terminal that sent it (a check opened before
 * 2026-12-22, or `mushi-ux upload`). `stalled`: nobody is left to finish it:
 * no screen was reviewed for a while, or its folder never fully arrived.
 * Null for anything else: a finished check, a website check, a phone capture.
 */
export function uploadReviewState(
  run: { status: string; started_at: string; current_progress?: unknown },
  pages: ReadonlyArray<{ score: number | null; updated_at: string | null }>,
  now: Date,
): { scored: number; total: number; stalled: boolean; by: 'server' | 'page'; sending: boolean } | null {
  if (!isRunningStatus(run.status)) return null
  const scored = pages.filter((p) => p.score != null).length
  const started = Date.parse(run.started_at) || 0
  if (run.current_progress != null) {
    const p = readUploadReview(run.current_progress)
    if (!p) return null
    const sending = p.phase === 'uploading'
    return { scored, total: pages.length, stalled: sending && now.getTime() - started > UPLOAD_SEND_STALL_MS, by: 'server', sending }
  }
  const last = Math.max(started, ...pages.map((p) => (p.score != null && p.updated_at ? Date.parse(p.updated_at) || 0 : 0)))
  return { scored, total: pages.length, stalled: now.getTime() - last > UPLOAD_REVIEW_STALL_MS, by: 'page', sending: false }
}

/** Pure: the ux_surfaces row of one page. */
export function scorecardSurfaceRow(p: UxScorecardPage, ctx: { projectId: string; runRowId: string; now: Date }): Record<string, unknown> {
  const key = scorecardPageKey(p.facts.key)
  return {
    run_id: ctx.runRowId,
    project_id: ctx.projectId,
    surface_key: scorecardSurfaceKey(key),
    kind: 'page',
    path: key.slice(0, 500),
    label: (p.facts.label || key).slice(0, 300),
    status: p.error ? 'blocked' : p.score ? 'baseline' : 'pending',
    note: p.error ? p.error.slice(0, 1000) : null,
    facts: p.facts,
    ...(p.score ? { score: p.score.overall, scorecard: p.score } : {}),
    thumbs: p.shots.length ? { scorecard: p.shots } : null,
    updated_at: ctx.now.toISOString(),
  }
}

/** Pure: the `reports` row one root cause files (source 'ux_scorecard'). */
export function scorecardReportRow(
  c: UxCause,
  ctx: { reportId: string; projectId: string; actorId: string; localRunId: string; baseUrl: string; pageScores: Readonly<Record<string, number>>; now: Date },
): Record<string, unknown> {
  const body = causeReportBody(c, { baseUrl: ctx.baseUrl, runId: ctx.localRunId, pageScores: ctx.pageScores })
  const at = ctx.now.toISOString()
  return {
    id: ctx.reportId,
    project_id: ctx.projectId,
    title: body.title,
    description: body.description,
    category: 'visual',
    user_category: 'visual',
    severity: body.severity,
    component: body.component,
    environment: { platform: 'ux_scorecard' },
    custom_metadata: { source: 'ux_scorecard', run: ctx.localRunId, dimension: c.dimension, kind: c.kind, confidence: c.confidence, prompt: UX_SCORECARD_PROMPT_VERSION },
    pattern_key: c.patternKey,
    affected_screens: affectedScreens(c, ctx.pageScores, at),
    status: 'new',
    source: 'ux_scorecard',
    reporter_token_hash: UX_SCORECARD_REPORTER,
    reporter_user_id: ctx.actorId,
    synced_at: at,
    created_at: at,
  }
}

/** Pure: reports.affected_screens for a cause (ADR 0065's shape, with the page score). */
export function affectedScreens(c: UxCause, pageScores: Readonly<Record<string, number>>, at: string): Array<Record<string, unknown>> {
  return c.pages.slice(0, 50).map((p) => ({ screen: p.label, file: p.key, title: p.issueTitle, evidence: p.evidence.slice(0, 300), score: pageScores[p.key] ?? null, at }))
}

/** The web CLI's settle wait: before 2026-11-30 a page still changing at it was stored as null. */
export const LEGACY_SETTLE_WAIT_MS = 15_000
/** The first rubric under which a null settle time means "not measured". */
export const SETTLE_NULL_MEANS_UNMEASURED_FROM = 'ux-scorecard-2026-11-30.1'

/**
 * Pure: the settle time to read a stored page with. A web page scored under
 * a rubric older than 2026-11-30.1 stored null for "still changing at the
 * 15 s wait"; read under today's rule, null would mean "not measured" and
 * drop its speed cap, so it reads as the 15 s wait. From 2026-11-30.1 on,
 * null means "not measured" (a website check never measures it), for every
 * later version too: comparing with the current version only would read
 * every website check as 15 s the day the version is bumped. A phone screen's
 * null stays "not measured". Versions compare as strings
 * ("ux-scorecard-YYYY-MM-DD.N").
 */
export function settleForRescore(settleMs: number | null | undefined, ctx: { platform?: string | null; promptVersion?: string | null }): number | null {
  if (typeof settleMs === 'number') return settleMs
  const web = !ctx.platform || ctx.platform === 'web'
  const legacy = !ctx.promptVersion || ctx.promptVersion < SETTLE_NULL_MEANS_UNMEASURED_FROM
  return web && legacy ? LEGACY_SETTLE_WAIT_MS : null
}

/**
 * Pure: an earlier page's overall score under today's rules, from the slim
 * history read (its per-dimension scores, its findings, and the facts the
 * caps and the counted dimensions need). Null when the row lacks the scores:
 * the caller keeps the stored score. A finding without a known dimension and
 * severity cannot anchor (anchoredDimensions).
 */
export function storedOverall(
  h: { scores?: unknown; capped?: unknown; settleMs?: unknown; axe?: unknown; overflowX?: unknown; controls?: unknown; headings?: unknown; version?: unknown; issues?: unknown },
  ctx: { platform?: string | null } = {},
): number | null {
  if (!h.scores || typeof h.scores !== 'object') return null
  const facts = {
    settleMs: settleForRescore(typeof h.settleMs === 'number' ? h.settleMs : null, { platform: ctx.platform, promptVersion: typeof h.version === 'string' ? h.version : null }),
    axe: h.axe && typeof h.axe === 'object' ? (h.axe as UxPageFacts['axe']) : null,
    overflowX: h.overflowX === true,
    controls: Array.isArray(h.controls) ? (h.controls as string[]) : [],
    headings: Array.isArray(h.headings) ? (h.headings as string[]) : [],
  } as UxPageFacts
  const raw = rawScores({ scores: h.scores as UxPageScore['scores'], capped: (h.capped ?? {}) as UxPageScore['capped'] })
  if (UX_DIMENSIONS.some((d) => !Number.isFinite(raw[d]))) return null
  const issues = (Array.isArray(h.issues) ? (h.issues as unknown[]) : []).flatMap((x): Array<Pick<UxIssue, 'dimension' | 'severity' | 'evidenceSeen'>> => {
    const i = x && typeof x === 'object' ? (x as Record<string, unknown>) : {}
    const dimension = (UX_DIMENSIONS as readonly unknown[]).includes(i.dimension) ? (i.dimension as UxDimension) : null
    const severity = i.severity === 'high' || i.severity === 'medium' || i.severity === 'low' ? i.severity : null
    return dimension && severity ? [{ dimension, severity, evidenceSeen: i.evidenceSeen === true }] : []
  })
  return applyFacts(raw, facts, issues).overall
}

/** Pure: a row read back from ux_surfaces as the rubric's ScoredPage, or null when unscored. */
export function scoredPageFromRow(row: { path: string; label: string; scorecard: unknown; facts: unknown }): { key: string; label: string; score: UxPageScore; facts?: UxPageFacts } | null {
  const s = Score.safeParse(row.scorecard)
  if (!s.success) return null
  const f = Facts.safeParse(row.facts)
  return { key: row.path, label: row.label, score: s.data as UxPageScore, ...(f.success ? { facts: f.data as UxPageFacts } : {}) }
}
