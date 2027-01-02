/**
 * FILE: packages/server/supabase/functions/api/routes/ux-scorecard.ts
 * PURPOSE: The UX scorecard (ADR 0067), served by `api-ext` (deploy size
 *          limit; `api` forwards these paths).
 *
 *   PUT  /v1/admin/projects/:pid/ux-scorecard/:runId            — CLI: upsert a run and its pages (ux_runs kind scorecard)
 *   POST /v1/admin/projects/:pid/ux-scorecard/:runId/uploads    — CLI: signed upload URLs for page screenshots
 *   POST /v1/admin/projects/:pid/ux-scorecard/:runId/score      — CLI: score one page through the `ux-scorecard` route
 *   POST /v1/admin/projects/:pid/ux-scorecard/:runId/group      — CLI: group the run's issues into root causes (one model call)
 *   POST /v1/admin/projects/:pid/ux-scorecard/:runId/file       — CLI: file the top root causes as `ux_scorecard` reports
 *   POST /v1/admin/projects/:pid/ux-scorecard/:runId/pictures  — console: hash a small batch of stored screenshots that have no picture hash yet
 *   GET  /v1/admin/projects/:pid/ux-scorecard[?run=<id>]        — console: pages worst first with their trend, the causes, the runs
 *        Also: each bug made from a finding carries `mark.fixed` ({ pr, url, at }) once its fix merged;
 *        `fixesSince` ({ count, latestAt }) counts fixes merged after the check started; `moved`
 *        ({ from, to, lastSeenFrom, lastSeenTo }) when the check's address is where the app used to run.
 *   PATCH /v1/admin/projects/:pid/ux-scorecard  { viewport }     — console: the viewport this app is scored at ("1440x900")
 *   PUT    /v1/admin/projects/:pid/ux-scorecard-marks             — console: Confirm or Not a problem on a cause, kept across checks (R5)
 *   DELETE /v1/admin/projects/:pid/ux-scorecard-marks { patternKey } — console: take a verdict back
 *
 * The CLI authenticates with an mcp:write key; the console with its JWT. A
 * local worker's key (worker:run, ADR 0079) reaches PUT, uploads, score and
 * group only for the capture its own machine holds an active claim on; it
 * never files reports.
 * Every route checks the caller can access the project; writes go through
 * the service client (members only have SELECT on ux_runs and ux_surfaces).
 *
 * Model calls: the app's own Claude or OpenAI key first, then the platform
 * route `ux-scorecard` (tier standard) on kenji (withAnthropicOrOpenAi). One
 * request is one model call, so a run of 60 pages never meets the edge
 * function's wall clock.
 */

import type { Context, Hono, MiddlewareHandler } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { limitBody } from '../../_shared/body-limit.ts'
import { adminOrApiKey, jwtAuth } from '../../_shared/auth.ts'
import { log } from '../../_shared/logger.ts'
import { errorForLog } from '../../_shared/log-error.ts'
import { logAudit } from '../../_shared/audit.ts'
import { checkIngestQuota } from '../../_shared/quota.ts'
import { queueReportClassification } from '../../_shared/report-classification.ts'
import { FILE_REPORT_RATE_SCOPE, FILED_REPORTS_PER_HOUR } from '../../_shared/report-file-rate.ts'
import { UX_CAPTURES_BUCKET } from '../../_shared/ux-runs.ts'
import { toPublicSupabaseUrl } from '../../_shared/public-url.ts'
import { withAnthropicOrOpenAi } from '../../_shared/llm-failover.ts'
import { extractLlmUsage, withLlmUsage, type LlmTokenUsage } from '../../_shared/llm-usage.ts'
import { extractCacheUsage } from '../../_shared/telemetry.ts'
import { priceLlmCall } from '../../_shared/llm-cost.ts'
import { addPageCost, reuseScore, runCostFromSurfaces, scoreCacheCutoff, scoreCacheKey, type RunCostRow } from '../../_shared/ux-score-cache.ts'
import { captureMatch, classifyMisses, comparesPictures, deepLinkOf, isHomeScreen, type MissedScreen, missNote, normalizeShot, notReachedNote, shotHashOf, type ShotPage, shotPageFromRow, thumbsWithShot } from '../../_shared/missed-screen.ts'
import { dHashPng, PHONE_BAR_SHARE } from '../../_shared/png-dhash.ts'
import { claudeGenerateText } from '../../_shared/claude-messages.ts'
import { ANTHROPIC_SONNET_LATEST, OPENAI_TERRA } from '../../_shared/models.ts'
import {
  groupCauses,
  topCauses,
  groupingPrompt,
  mergeGrouping,
  pageSystemPrompt,
  pageUserPrompt,
  parsePageAnswer,
  planFiling,
  countedDimensions,
  rescorePage,
  scorecardPageKey,
  scorecardRows,
  UX_DIMENSIONS,
  UX_SCORECARD_LIMITS,
  UX_SCORECARD_PROMPT_VERSION,
  type ScoredPage,
  type UxCause,
  type UxIssue,
  type UxPageFacts,
} from '../../_shared/ux-scorecard.ts'
import {
  affectedScreens,
  parseViewport,
  scorecardReportRow,
  scorecardRunRow,
  scorecardShotPath,
  scorecardSurfaceKey,
  scorecardSurfaceRow,
  scoredPageFromRow,
  UX_SCORECARD_DEFAULT_VIEWPORT,
  UX_SCORECARD_OPEN_CAP,
  UX_SCORECARD_OPEN_STATUSES,
  UX_SCORECARD_RUN_ID_RE,
  defaultScorecardRun,
  partialRunIds,
  savedRowsAsPages,
  isRunningStatus,
  uploadReviewState,
  uploadShotNames,
  keepThumbs,
  parseCauses,
  settleForRescore,
  shotReadUrls,
  type ShotUrlMemo,
  storedOverall,
  UxScorecardFacts,
  UxScorecardSnapshot,
  withPublicPage,
} from '../../_shared/ux-scorecard-io.ts'
import {
  compareCandidates,
  compareChecks,
  consolidateCauses,
  findDuplicates,
  isSerious,
  issueCauseIndex,
  issueCounts,
  runBuild,
  runModel,
  SCORE_MARGIN,
  summarizeRun,
  type CheckComparison,
} from '../../_shared/ux-scorecard-stats.ts'
import { isBudgetLeftSurface, UX_CAPTURES_MAX_RUN_PAGES, UX_NOT_CHECKED_NOTE } from '../../_shared/ux-captures.ts'
import { readSiteCheckProgress, SITE_CHECK_NOT_FOUND_NOTE, SITE_CHECK_NOT_LOADED_NOTE, siteCheckPageTags, siteCheckScopeLabel, siteCheckStatus, siteCheckVersionLabel } from '../../_shared/ux-site-check.ts'
import { siteCheckDidNotRunReason } from '../../_shared/check-outcome.ts'
import { countUploadReview, readUploadReview, uploadReviewLine } from '../../_shared/upload-review.ts'
import { chargeRunBudget, refundRunBudget, releaseRunBudget, SCORECARD_BUDGET_SPENT_MESSAGE, UX_GROUP_CALL_RESERVE_USD, UX_SCORE_CALL_RESERVE_USD } from '../../_shared/llm-reservations.ts'
import { UX_RUN_PROVENANCE_COLUMNS } from '../../_shared/ux-provenance.ts'
import { workerCaptureRun } from '../../_shared/screens-capture-io.ts'
import { isMushiOwnUiCause, isMushiOwnUiIssue } from '../../_shared/mushi-capture-guard.ts'
import { readWorkerCaptureProgress } from '../../_shared/screens-capture-queue.ts'
import { CauseMarkBody, chosenFiling, loadCauseMarks, loadShippedFixes, markAccuracy, markForCause, markView, reuseKeys, saveCauseMark } from '../../_shared/ux-cause-marks.ts'
import { loadSdkSeen, movedSiteOrigin } from '../../_shared/site-address.ts'
import { checkedWithEmptyAccount, EMPTY_ACCOUNT_LINE } from '../../_shared/ux-empty-account.ts'
import { callerCanAccessProject, dbError, jsonError } from '../shared.ts'
import { NO_UPKEEP_FIXES } from '../../_shared/upkeep-link.ts'
import { readRows } from '../../_shared/paged-read.ts'

const slog = log.child('ux-scorecard')
const READ_URL_TTL_SEC = 3600
/** A Screens read URL is reused while it has 20 minutes left (time to view, then zip). */
const SHOT_URL_MIN_LEFT_SEC = 1200
const SHOT_URL_MEMO_MAX = 2000
/** Screens read URLs minted by this worker, kept across requests while it lives. */
const shotUrlMemo: ShotUrlMemo = new Map()
const FEATURE = 'ux-scorecard'
/** Defaults when the app's own key answers; a platform call uses the route's model. */
const SCORECARD_MODEL = ANTHROPIC_SONNET_LATEST
const SCORECARD_FALLBACK = OPENAI_TERRA
const LLM_TIMEOUT_MS = 120_000
const MAX_OUTPUT_TOKENS = 4000
/** Scored runs whose page scores make the trend. */
const TREND_RUNS = 12
/** Pages read when totalling a run's cost (a run holds at most 120). */
const RUN_COST_PAGES_READ = 200

type Db = ReturnType<typeof getServiceClient>
type Ctx = Context<{ Variables: Variables }>

async function runRow(db: Db, projectId: string, localRunId: string) {
  return db.from('ux_runs').select('id, kind, status, start_url, platform, has_account, findings, counts, current_progress').eq('project_id', projectId).eq('local_run_id', localRunId).maybeSingle()
}

/** Access for a write: a member who is not a viewer, on a well-formed run id. */
async function writeAccess(c: Ctx, db: Db): Promise<{ projectId: string; localRunId: string; userId: string } | Response> {
  const userId = c.get('userId') as string
  const projectId = c.req.param('pid')!
  const localRunId = c.req.param('runId')!
  if (!UX_SCORECARD_RUN_ID_RE.test(localRunId)) return jsonError(c, 'VALIDATION_ERROR', 'Bad run id.')
  const access = await callerCanAccessProject(c, db, userId, projectId)
  if (!access.allowed) return jsonError(c, 'FORBIDDEN', 'Not a member of this project', 403)
  if (access.role === 'viewer') return jsonError(c, 'FORBIDDEN', 'Viewers cannot run the UX scorecard.', 403)
  // A worker key: only the capture its own machine claimed (ADR 0079).
  const worker = await workerCaptureRun(c, db, projectId, localRunId)
  if (worker.worker && 'denied' in worker) return jsonError(c, 'NO_WORK_CLAIM', worker.denied.message, worker.denied.status)
  return { projectId, localRunId, userId }
}

/** The scorecard run a write names, or a response saying why there is none. */
type ScorecardRunRow = { id: string; start_url: string | null; platform?: string | null; has_account?: boolean | null; findings: unknown; counts: Record<string, unknown> | null; current_progress?: unknown }

/** A fix's branch capture (ADR 0112): its scores feed the quality gate only; it files no report and is no Screens check. */
function isBranchCapture(run: ScorecardRunRow): boolean {
  return ((run.current_progress ?? null) as { kind?: unknown } | null)?.kind === 'branch_capture'
}

async function scorecardRun(c: Ctx, db: Db, projectId: string, localRunId: string): Promise<ScorecardRunRow | Response> {
  const { data, error } = await runRow(db, projectId, localRunId)
  if (error) return dbError(c, error)
  if (!data || (data as { kind: string }).kind !== 'scorecard') return jsonError(c, 'NOT_FOUND', 'Sync the scorecard run (PUT) first.', 404)
  return data as ScorecardRunRow
}

/**
 * Scored pages read under today's rules (rescorePage): stored rows are never
 * rewritten. An old web page's null settle time reads as the 15 s wait it
 * meant then (settleForRescore), never as "not measured". `notCounted`
 * names a page's findings that no longer drag its score (a cause marked
 * "not a problem").
 */
function rescored(pages: readonly ScoredPage[], platform: string | null | undefined, notCounted?: (key: string, issue: UxIssue) => boolean): Array<ScoredPage & { rescored: boolean }> {
  return pages.map((p) => {
    const facts = p.facts ? { ...p.facts, settleMs: settleForRescore(p.facts.settleMs, { platform, promptVersion: p.score.promptVersion }) } : undefined
    const r = rescorePage(p.score, facts, notCounted ? (i) => notCounted(p.key, i) : undefined)
    return { ...p, score: r.score, rescored: r.rescored }
  })
}

/** Pattern keys of the app's open scorecard reports. */
async function openPatternKeys(db: Db, projectId: string): Promise<{ keys: Map<string, string> } | { error: { message: string } }> {
  const { data, error } = await db
    .from('reports')
    .select('id, pattern_key')
    .eq('project_id', projectId)
    .eq('source', 'ux_scorecard')
    .is('parent_report_id', null)
    .in('status', [...UX_SCORECARD_OPEN_STATUSES])
    .not('pattern_key', 'is', null)
    .limit(500)
  if (error) return { error }
  return { keys: new Map(((data ?? []) as Array<{ id: string; pattern_key: string }>).map((r) => [r.pattern_key, r.id])) }
}

/** The run's scored pages, as the rubric reads them. */
async function scoredPages(db: Db, runRowId: string): Promise<{ pages: ScoredPage[] } | { error: { message: string } }> {
  const { data, error } = await db.from('ux_surfaces').select('path, label, scorecard, facts').eq('run_id', runRowId).not('score', 'is', null).order('path').limit(200)
  if (error) return { error }
  const pages = ((data ?? []) as Array<{ path: string; label: string; scorecard: unknown; facts: unknown }>).map(scoredPageFromRow).filter((p): p is ScoredPage => !!p)
  return { pages: withoutMushiUi(pages) }
}

/**
 * A page's findings without the ones about Mushi's own report sheet (R1,
 * owner's re-check 2026-12-01): a sheet the capture caught open is never the
 * app's problem. Applied wherever scored pages are read, so pictures taken
 * before the capture hid the sheet stop reporting it too.
 */
function withoutMushiUi<T extends ScoredPage>(pages: readonly T[]): T[] {
  return pages.map((p) => (p.score.issues.some(isMushiOwnUiIssue) ? { ...p, score: { ...p.score, issues: p.score.issues.filter((i) => !isMushiOwnUiIssue(i)) } } : p))
}

/** What `priceLlmCall` needs to know about a finished call. */
type CallTokens = LlmTokenUsage & { cacheReadTokens: number | null; cacheWriteTokens: number | null }

/** Pure: a finished call's tokens and the prompt cache's share of them, as its `llm_invocations` row reads them. */
function callTokens(result: { experimental_providerMetadata?: unknown; providerMetadata?: unknown }): CallTokens {
  const cache = extractCacheUsage(result.experimental_providerMetadata ?? result.providerMetadata, result)
  return { ...extractLlmUsage(result), cacheReadTokens: cache.cacheReadInputTokens, cacheWriteTokens: cache.cacheCreationInputTokens }
}

/**
 * ADR 0072: the run's cost is the sum of its pages', recomputed after each
 * page so parallel scoring settles on the full total. Best effort: a failed
 * write keeps the previous total and is logged.
 */
async function refreshRunCost(db: Db, runRowId: string): Promise<void> {
  const { data, error } = await db.from('ux_surfaces').select('cost_usd, judge_cached, score').eq('run_id', runRowId).limit(RUN_COST_PAGES_READ)
  if (error) {
    slog.warn('run cost unreadable', { runRowId, err: errorForLog(error) })
    return
  }
  const { cost_usd, cost } = runCostFromSurfaces((data ?? []) as RunCostRow[])
  const { error: upErr } = await db.from('ux_runs').update({ cost_usd, cost }).eq('id', runRowId)
  if (upErr) slog.warn('run cost not saved', { runRowId, err: errorForLog(upErr) })
}

/** How many stored screenshots one "Check again" hashes. The page calls it once. */
const PICTURE_HASH_BATCH = 8
/**
 * CPU a batch may spend hashing (Deno, measured 2026-12-07: about 230 ms for a 1080×2400
 * screenshot). The route stops after this much and says how many are left; Screens calls again.
 */
const PICTURE_HASH_BUDGET_MS = 900

async function bytesOf(data: unknown): Promise<Uint8Array | null> {
  if (!data) return null
  if (data instanceof Uint8Array) return data
  if (typeof (data as { arrayBuffer?: unknown }).arrayBuffer === 'function') return new Uint8Array(await (data as Blob).arrayBuffer())
  return null
}

/** A settled screenshot with no stored picture hash yet, and not one the hash already failed on. */
function needsPictureHash(thumbs: unknown): boolean {
  const failed = !!thumbs && typeof thumbs === 'object' && (thumbs as { shotFailed?: unknown }).shotFailed === true
  return !failed && !shotHashOf(thumbs) && uploadShotNames(thumbs).some((n) => n.endsWith('/settled.png'))
}

/** The picture hash of a stored settled screenshot, or null when storage has none. */
async function storedPictureHash(db: Db, projectId: string, runId: string, thumbs: unknown, platform: string | null | undefined): Promise<string | null> {
  const storage = (db as { storage?: { from: (bucket: string) => { download: (path: string) => Promise<{ data: unknown; error: unknown }> } } }).storage
  if (!storage) return null
  const name = uploadShotNames(thumbs).find((n) => n.endsWith('/settled.png'))
  const path = name ? scorecardShotPath(projectId, runId, name) : null
  if (!path) return null
  try {
    const { data, error } = await storage.from(UX_CAPTURES_BUCKET).download(path)
    if (error || !data) return null
    const bytes = await bytesOf(data)
    // As the upload hashes it: a web page has no system bars to leave out.
    return bytes ? await dHashPng(bytes, platform === 'web' ? 0 : PHONE_BAR_SHARE) : null
  } catch (err) {
    slog.warn('stored picture unreadable', { path: path.slice(0, 160), err: errorForLog(err) })
    return null
  }
}

/**
 * The page asked for is a miss: confirmed (home's picture and words), or the picture alone while
 * the page has no score yet. Home is compared with its words (Mushi's review of #1415).
 * `anyway` (a person's Score it anyway) lets a picture-only match through, never a confirmed miss.
 */
async function screenMissed(db: Db, projectId: string, run: { id: string; platform?: string | null }, self: ShotPage, anyway: boolean): Promise<MissedScreen | null> {
  const runId = run.id
  const { data, error } = await db.from('ux_surfaces').select('path, label, capture_hash, thumbs, facts, score').eq('run_id', runId).limit(200)
  if (error) {
    slog.warn('picture compare unreadable; scoring this screen', { runId, err: errorForLog(error) })
    return null
  }
  const rows = (data ?? []) as Array<{ path: string; label: string | null; capture_hash: string | null; thumbs: unknown; facts: unknown; score: number | null }>
  const home = rows.find((r) => r.path !== self.key && isHomeScreen(r.path, r.label ?? ''))
  if (!home || isHomeScreen(self.key, self.label)) return null
  const homeHash = shotHashOf(home.thumbs) ?? (await storedPictureHash(db, projectId, runId, home.thumbs, run.platform))
  if (!homeHash || !self.shotHash) return null
  const match = captureMatch(self, { ...shotPageFromRow(home), shotHash: homeHash })
  const scored = rows.find((r) => r.path === self.key)?.score != null
  if (!match || (match === 'picture' && (scored || anyway))) return null
  return { key: self.key, shown: home.label ?? home.path, deepLink: self.deepLink ?? null, confirmed: match === 'confirmed' }
}

/**
 * Mark the screens that show home's picture, now that this picture is stored. A confirmed miss
 * loses the score it was given; a possible one only marks a screen with no score. Each
 * write is conditional on the row being as read, so a score saved meanwhile (a retry) stays.
 */
async function settleMissedScreens(db: Db, runId: string): Promise<void> {
  const { data, error } = await db.from('ux_surfaces').select('path, label, capture_hash, thumbs, facts, score, note, updated_at').eq('run_id', runId).limit(200)
  if (error || !data) return
  const rows = data as Array<{ path: string; label: string | null; capture_hash: string | null; thumbs: unknown; facts: unknown; score: number | null; note: string | null; updated_at: string }>
  const missed = classifyMisses(rows)
  for (const row of rows) {
    const m = missed.get(row.path)
    if (!m) continue
    const note = missNote(m)
    if (row.score == null && row.note === note) continue
    // The row as read: a write since then (a retry's new score) makes this update match nothing.
    const seen = row.updated_at
    const { error: upErr } = await db.from('ux_surfaces').update({ score: null, scorecard: null, status: 'blocked', note, updated_at: new Date().toISOString() }).eq('run_id', runId).eq('path', row.path).eq('updated_at', seen)
    if (upErr) slog.warn('missed screen not cleared', { runId, path: row.path, err: errorForLog(upErr) })
  }
}

/**
 * `auth` replaces the routes' own check (an mcp key or the console JWT). Only
 * the website check passes one, on a private app that is never served
 * (ux-site-check.ts): its server loop scores as the member who started the
 * check, with no browser session.
 */
/** Where a check looked: a website check's address, else the address the capture recorded. */
function checkAddress(r: Record<string, unknown>): string | null {
  const p = readSiteCheckProgress(r.current_progress)
  return [p?.address, r.env_url, r.start_url].find((v): v is string => typeof v === 'string' && /^https?:\/\//i.test(v)) ?? null
}

export function registerUxScorecardRoutes(app: Hono<{ Variables: Variables }>, opts: { auth?: MiddlewareHandler } = {}): void {
  const adminOrApiKeyWrite = () => opts.auth ?? adminOrApiKey({ scope: 'mcp:write' })
  // A worker's capture (ADR 0079) syncs, uploads and scores its own run; writeAccess checks its claim.
  const adminOrWorker = () => opts.auth ?? adminOrApiKey({ scope: ['mcp:write', 'worker:run'] })
  const adminOrApiKeyRead = () => opts.auth ?? adminOrApiKey({ scope: 'mcp:read' })
  /** A member who is not a viewer, marking a finding of this app. */
  const markAccess = async (c: Ctx): Promise<{ db: Db; projectId: string; userId: string } | Response> => {
    const userId = c.get('userId') as string
    const projectId = c.req.param('pid')!
    const db = getServiceClient()
    const access = await callerCanAccessProject(c, db, userId, projectId)
    if (!access.allowed) return jsonError(c, 'FORBIDDEN', 'Not a member of this project', 403)
    if (access.role === 'viewer') return jsonError(c, 'FORBIDDEN', 'Viewers cannot mark findings.', 403)
    return { db, projectId, userId }
  }
  // ── CLI: upsert a run and its pages ───────────────────────────────────────
  app.put('/v1/admin/projects/:pid/ux-scorecard/:runId', adminOrWorker(), limitBody('ci'), async (c) => {
    const db = getServiceClient()
    const a = await writeAccess(c, db)
    if (a instanceof Response) return a
    const parsed = UxScorecardSnapshot.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return jsonError(c, 'VALIDATION_ERROR', parsed.error.issues.slice(0, 3).map((i) => `${i.path.join('.')}: ${i.message}`).join('; '))
    const { data: prior, error: priorErr } = await runRow(db, a.projectId, a.localRunId)
    if (priorErr) return dbError(c, priorErr)
    if (prior && (prior as { kind: string }).kind !== 'scorecard') return jsonError(c, 'CONFLICT', 'That run id belongs to another kind of UX run.', 409)
    const now = new Date()
    // A check sent in parts closes from the pages the server already holds (re-score 2026-12-04).
    // `pages` sent with it take the normal path, as before #1415 (Mushi's review: none dropped).
    const fromSaved = parsed.data.fromSaved === true && !!prior && !parsed.data.pages.length
    if (fromSaved) {
      const priorId = (prior as { id: string }).id
      // A part-upload names the screens that did not reach their link, apart from the pages. Store
      // that before the leftover pending pages are closed as "Not reviewed." A score stays.
      for (const m of parsed.data.notReached ?? []) {
        const { error: mErr } = await db.from('ux_surfaces').update({ status: 'blocked', note: notReachedNote(m.deepLink ?? null) }).eq('run_id', priorId).eq('path', scorecardPageKey(m.key)).is('score', null)
        if (mErr) return dbError(c, mErr)
      }
      const { data: rows, error: rErr } = await db.from('ux_surfaces').select('facts, scorecard, score').eq('run_id', priorId).limit(UX_CAPTURES_MAX_RUN_PAGES)
      if (rErr) return dbError(c, rErr)
      parsed.data.pages = savedRowsAsPages((rows ?? []) as Array<{ facts: unknown; scorecard: unknown; score: number | null }>)
      // Pages never scored say so, and are not offered to the next review as waiting.
      const { error: nErr } = await db.from('ux_surfaces').update({ status: 'blocked', note: 'Not reviewed.' }).eq('run_id', priorId).is('score', null).eq('status', 'pending')
      if (nErr) return dbError(c, nErr)
    }
    // The group route counted every cause before the stored list was cut; a later sync keeps that count.
    const found = Number((prior as { counts?: { causes_found?: unknown } | null } | null)?.counts?.causes_found)
    const { data: saved, error } = await db
      .from('ux_runs')
      .upsert(scorecardRunRow(parsed.data, { projectId: a.projectId, localRunId: a.localRunId, userId: a.userId, now, causesFound: Number.isFinite(found) ? found : null }), { onConflict: 'project_id,local_run_id' })
      .select('id')
      .single()
    if (error) return dbError(c, error)
    const runRowId = (saved as { id: string }).id
    // Closed from saved pages: the rows are already the server's; only the run row changes.
    if (parsed.data.pages.length && !fromSaved) {
      // A page the server already scored keeps its score when the CLI resends it
      // unscored. Scored and unscored rows go in two upserts, so every row of a
      // batch names the same columns (a bulk upsert nulls a column a row leaves out).
      const { data: have, error: haveErr } = await db.from('ux_surfaces').select('surface_key, score, thumbs').eq('run_id', runRowId)
      if (haveErr) return dbError(c, haveErr)
      const haveRows = (have ?? []) as Array<{ surface_key: string; score: number | null; thumbs: unknown }>
      // A page synced without screenshot names keeps the ones it was scored with.
      const rows = keepThumbs(parsed.data.pages.map((p) => scorecardSurfaceRow(p, { projectId: a.projectId, runRowId, now })), haveRows)
      const scored = new Set(haveRows.filter((r) => r.score != null).map((r) => r.surface_key))
      const withScore = rows.filter((r) => r.score !== undefined)
      const without = rows.filter((r) => r.score === undefined && !scored.has(String(r.surface_key)))
      for (const batch of [withScore, without]) {
        if (!batch.length) continue
        const { error: sErr } = await db.from('ux_surfaces').upsert(batch, { onConflict: 'run_id,surface_key' })
        if (sErr) return dbError(c, sErr)
      }
    }
    // A run that ended gives back the scoring budget it reserved and did not use (ADR 0073).
    if (parsed.data.status !== 'running') {
      const freed = await releaseRunBudget(db, runRowId)
      if (freed === null) slog.warn('scorecard reservation not released', { projectId: a.projectId, run: a.localRunId })
    }
    return c.json({ ok: true, data: { id: runRowId } })
  })

  // ── CLI: screenshot upload URLs ───────────────────────────────────────────
  app.post('/v1/admin/projects/:pid/ux-scorecard/:runId/uploads', adminOrWorker(), async (c) => {
    const db = getServiceClient()
    const a = await writeAccess(c, db)
    if (a instanceof Response) return a
    const body = (await c.req.json().catch(() => null)) as { names?: unknown } | null
    const names = Array.isArray(body?.names) ? body!.names.filter((n): n is string => typeof n === 'string') : []
    if (!names.length || names.length > 60) return jsonError(c, 'VALIDATION_ERROR', 'Send { names: ["<surface-key>/settled.png", …] } (1 to 60).')
    const run = await scorecardRun(c, db, a.projectId, a.localRunId)
    if (run instanceof Response) return run
    const uploads: Array<{ name: string; signedUrl: string }> = []
    for (const name of names) {
      const path = scorecardShotPath(a.projectId, run.id, name)
      if (!path) return jsonError(c, 'VALIDATION_ERROR', `Bad screenshot name "${name.slice(0, 80)}"`)
      const { data, error } = await db.storage.from(UX_CAPTURES_BUCKET).createSignedUploadUrl(path, { upsert: true })
      if (error || !data) return jsonError(c, 'UPSTREAM_ERROR', 'Could not mint an upload URL. Retry in a moment.', 502)
      uploads.push({ name, signedUrl: toPublicSupabaseUrl(data.signedUrl) })
    }
    return c.json({ ok: true, data: { uploads } })
  })

  // ── CLI: score one page (one model call) ──────────────────────────────────
  app.post('/v1/admin/projects/:pid/ux-scorecard/:runId/score', adminOrWorker(), async (c) => {
    const db = getServiceClient()
    const a = await writeAccess(c, db)
    if (a instanceof Response) return a
    const body = (await c.req.json().catch(() => null)) as { facts?: unknown; shots?: unknown; app?: unknown; about?: unknown; other_pages?: unknown; shot_hash?: unknown; rescore?: unknown; confirm?: unknown; anyway?: unknown; review_token?: unknown } | null
    const parsedFacts = UxScorecardFacts.safeParse(body?.facts)
    if (!parsedFacts.success) return jsonError(c, 'VALIDATION_ERROR', parsedFacts.error.issues.slice(0, 3).map((i) => `facts.${i.path.join('.')}: ${i.message}`).join('; '))
    const run = await scorecardRun(c, db, a.projectId, a.localRunId)
    if (run instanceof Response) return run
    // A public page is asked one more question, whether it looks plain; a signed-in page's prompt and cache key never change.
    const facts = withPublicPage(parsedFacts.data as UxPageFacts, { platform: run.platform, hasAccount: run.has_account, siteCheck: !!readSiteCheckProgress(run.current_progress), branchCapture: isBranchCapture(run) })
    const shotNames = (Array.isArray(body?.shots) ? body!.shots : []).filter((n): n is string => typeof n === 'string').slice(0, 2)
    const pageKey = scorecardPageKey(facts.key)
    // ADR 0112: a second look at a branch-capture page that fell past the hold line. Never the cache
    // (that would repeat the first verdict), and it fills score_confirm, keeping the first score.
    const confirm = body?.confirm === true && isBranchCapture(run)
    if (body?.confirm === true && !confirm) return jsonError(c, 'VALIDATION_ERROR', 'confirm is only for a fix branch capture.')
    // The server's folder review names the step that asks (ux-upload-review.ts): its score is saved only while that
    // step holds the check. Without a token (the CLI, "Score the rest" on a finished check) nothing is compared.
    const reviewToken = body?.review_token
    if (reviewToken !== undefined && (typeof reviewToken !== 'string' || !reviewToken)) return jsonError(c, 'VALIDATION_ERROR', 'review_token must be a string.')
    /** Read just before a save: the refusal to answer with, or null when the save may go on. */
    const reviewMoved = async (): Promise<Response | null> => {
      if (reviewToken === undefined) return null
      const { data, error } = await db.from('ux_runs').select('status, current_progress').eq('id', run.id).maybeSingle()
      if (error) return dbError(c, error)
      const now = data as { status: string; current_progress: unknown } | null
      if (now?.status === 'running' && readUploadReview(now.current_progress)?.token === reviewToken) return null
      return jsonError(c, 'REVIEW_MOVED', 'The check was stopped or taken over, so this score was not saved.', 409)
    }
    const pageRow = (fields: Record<string, unknown>) => ({
      run_id: run.id,
      project_id: a.projectId,
      surface_key: scorecardSurfaceKey(pageKey),
      kind: 'page',
      path: pageKey.slice(0, 500),
      label: (facts.label || pageKey).slice(0, 300),
      status: 'baseline',
      // A page scored after "Score the rest" no longer says its budget ran out.
      note: null,
      facts,
      thumbs: thumbsWithShot(shotNames, normalizeShot(body?.shot_hash)),
      updated_at: new Date().toISOString(),
      ...fields,
    })
    // A picture that is already another screen in this check is not scored as this page.
    if (!confirm && comparesPictures(run)) {
      const missed = await screenMissed(db, a.projectId, run, { key: pageKey, label: (facts.label || pageKey).slice(0, 300), shotHash: normalizeShot(body?.shot_hash), deepLink: deepLinkOf(facts, pageKey), text: facts.text, controls: facts.controls }, body?.anyway === true)
      if (missed) {
        const moved = await reviewMoved()
        if (moved) return moved
        const { error } = await db.from('ux_surfaces').upsert(pageRow({ score: null, scorecard: null, capture_hash: null, judge_cached: false, cost_usd: 0, status: 'blocked', note: missNote(missed) }), { onConflict: 'run_id,surface_key' })
        if (error) return dbError(c, error)
        await settleMissedScreens(db, run.id)
        return c.json({ ok: true, data: { score: null, ...(missed.confirmed ? { notReached: true, deepLink: missed.deepLink } : { looksLikeHome: true }), model: null, cached: false, cost_usd: 0 } })
      }
    }
    // ADR 0072 (P8): this app scored the same capture in the last 30 days: reuse it, no model call.
    const captureHash = await scoreCacheKey(facts, body?.shot_hash)
    if (captureHash && body?.rescore !== true && !confirm) {
      const { data: hit, error: hitErr } = await db
        .from('ux_surfaces')
        .select('scorecard')
        .eq('project_id', a.projectId)
        .eq('capture_hash', captureHash)
        .not('score', 'is', null)
        .gte('updated_at', scoreCacheCutoff(new Date()))
        .order('updated_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      if (hitErr) slog.warn('score cache unreadable; scoring with the model', { projectId: a.projectId, err: errorForLog(hitErr) })
      const reused = hit ? reuseScore((hit as { scorecard: unknown }).scorecard, facts) : null
      if (reused) {
        const moved = await reviewMoved()
        if (moved) return moved
        const { error } = await db
          .from('ux_surfaces')
          .upsert(pageRow({ score: reused.overall, scorecard: reused, capture_hash: captureHash, judge_cached: true, cost_usd: 0 }), { onConflict: 'run_id,surface_key' })
        if (error) return dbError(c, error)
        await refreshRunCost(db, run.id)
        if (comparesPictures(run)) await settleMissedScreens(db, run.id)
        return c.json({ ok: true, data: { score: reused, model: null, cached: true, cost_usd: 0 } })
      }
    }
    // A cached verdict costs nothing, so the run's reservation is charged only for a model call.
    // The grouping runs after the last page: a page is scored only while the grouping's share is still
    // held, so a capture that took more screens than its budget covers still groups (the 2026-12-11/12
    // explore runs scored 24 of 64 screens, then /group was refused and the check found no causes).
    const charged = await chargeRunBudget(db, run.id, UX_SCORE_CALL_RESERVE_USD + UX_GROUP_CALL_RESERVE_USD)
    if (charged === 'spent') return jsonError(c, 'RUN_BUDGET_SPENT', SCORECARD_BUDGET_SPENT_MESSAGE, 402)
    if (charged === 'unavailable') return jsonError(c, 'RUN_BUDGET_UNAVAILABLE', 'The run’s AI budget could not be read, so the page was not scored. Retry in a minute.', 503)
    if (charged === 'charged') await refundRunBudget(db, run.id, UX_GROUP_CALL_RESERVE_USD)
    const paths = shotNames.map((n) => scorecardShotPath(a.projectId, run.id, n)).filter((p): p is string => !!p)
    const images: string[] = []
    if (paths.length) {
      const { data: signed, error: signErr } = await db.storage.from(UX_CAPTURES_BUCKET).createSignedUrls(paths, READ_URL_TTL_SEC)
      if (signErr) {
        await refundRunBudget(db, run.id, UX_SCORE_CALL_RESERVE_USD)
        return jsonError(c, 'UPSTREAM_ERROR', 'Could not read the page screenshots. Upload them, then retry.', 502)
      }
      for (const s of signed ?? []) if (s.signedUrl) images.push(toPublicSupabaseUrl(s.signedUrl))
    }
    const system = pageSystemPrompt(facts)
    const user = pageUserPrompt(facts, {
      app: typeof body?.app === 'string' ? body.app.slice(0, 120) : 'this app',
      about: typeof body?.about === 'string' ? body.about.slice(0, 300) : undefined,
      otherPages: Array.isArray(body?.other_pages) ? body!.other_pages.filter((x): x is string => typeof x === 'string').map((x) => x.slice(0, 80)).slice(0, 80) : [],
    })
    const content = [{ type: 'text' as const, text: user }, ...images.map((image) => ({ type: 'image' as const, image }))]
    const usage = (model: string, keySource: 'byok' | 'env') => ({ functionName: 'api', stage: FEATURE, projectId: a.projectId, model, keySource, promptVersion: UX_SCORECARD_PROMPT_VERSION })
    let text: string
    let usedModel: string
    let tokens: CallTokens
    try {
      const routed = await withAnthropicOrOpenAi(
        db,
        a.projectId,
        (key) =>
          withLlmUsage(db, usage(key.model ?? SCORECARD_MODEL, key.source), () =>
            claudeGenerateText({ apiKey: key.key, model: key.model ?? SCORECARD_MODEL, system, messages: [{ role: 'user', content } as never], maxTokens: MAX_OUTPUT_TOKENS, timeoutMs: LLM_TIMEOUT_MS }),
          ).then((r) => ({ text: r.text, usage: callTokens(r) })),
        async (key) => {
          const [{ openAiProvider }, { generateText }] = await Promise.all([import('../../_shared/openai-compat.ts'), import('../../_shared/ai-sdk.ts')])
          const openai = openAiProvider({ apiKey: key.key, ...(key.baseUrl ? { baseURL: key.baseUrl } : {}) })
          return withLlmUsage(db, usage(key.model ?? SCORECARD_FALLBACK, key.source), () =>
            generateText({ model: openai(key.model ?? SCORECARD_FALLBACK), system, messages: [{ role: 'user', content }] as never, maxTokens: MAX_OUTPUT_TOKENS }),
          ).then((r) => ({ text: r.text, usage: callTokens(r) }))
        },
        { feature: FEATURE, tier: 'standard' },
      )
      text = routed.result.text
      tokens = routed.result.usage
      usedModel = routed.model ?? (routed.usedProvider === 'openai' ? SCORECARD_FALLBACK : SCORECARD_MODEL)
    } catch (err) {
      slog.warn('page not scored', { projectId: a.projectId, run: a.localRunId, page: facts.key, err: errorForLog(err) })
      // A failed call gives its charge back, so the retry does not eat the grouping's budget.
      await refundRunBudget(db, run.id, UX_SCORE_CALL_RESERVE_USD)
      return jsonError(c, 'LLM_UNAVAILABLE', 'The page could not be scored right now. Retry in a minute.', 503)
    }
    const parsed = parsePageAnswer(text, facts)
    if (!parsed.ok) {
      await refundRunBudget(db, run.id, UX_SCORE_CALL_RESERVE_USD)
      return jsonError(c, 'LLM_BAD_ANSWER', parsed.error, 502)
    }
    // The model is kept with the page, so two checks are compared only when one model scored both.
    parsed.value.model = usedModel.slice(0, 120)
    const priced = await priceLlmCall({ model: usedModel, ...tokens })
    if (confirm) {
      // The second look is paid too: it is added to what the page cost so far.
      const { data: first, error: fErr } = await db
        .from('ux_surfaces')
        .select('cost_usd')
        .eq('run_id', run.id)
        .eq('surface_key', scorecardSurfaceKey(pageKey))
        .not('score', 'is', null)
        .maybeSingle()
      if (fErr) return dbError(c, fErr)
      const { data: kept, error: cErr } = await db
        .from('ux_surfaces')
        .update({ score_confirm: parsed.value.overall, cost_usd: addPageCost((first as { cost_usd: number | string | null } | null)?.cost_usd, priced.costUsd), updated_at: new Date().toISOString() })
        .eq('run_id', run.id)
        .eq('surface_key', scorecardSurfaceKey(pageKey))
        .not('score', 'is', null)
        .select('id')
      if (cErr) return dbError(c, cErr)
      if (!kept || (kept as unknown[]).length === 0) return jsonError(c, 'NOT_FOUND', 'Score the page once before its second look.', 404)
      await refreshRunCost(db, run.id)
      return c.json({ ok: true, data: { score: parsed.value, model: usedModel, cached: false, cost_usd: priced.costUsd, confirm: true } })
    }
    const moved = await reviewMoved()
    if (moved) return moved
    const { error } = await db
      .from('ux_surfaces')
      .upsert(pageRow({ score: parsed.value.overall, scorecard: parsed.value, capture_hash: captureHash, judge_cached: false, cost_usd: priced.costUsd }), { onConflict: 'run_id,surface_key' })
    if (error) return dbError(c, error)
    await refreshRunCost(db, run.id)
    if (comparesPictures(run)) await settleMissedScreens(db, run.id)
    return c.json({ ok: true, data: { score: parsed.value, model: usedModel, cached: false, cost_usd: priced.costUsd } })
  })

  // ── CLI: group the run's issues into root causes ──────────────────────────
  app.post('/v1/admin/projects/:pid/ux-scorecard/:runId/group', adminOrWorker(), async (c) => {
    const db = getServiceClient()
    const a = await writeAccess(c, db)
    if (a instanceof Response) return a
    const run = await scorecardRun(c, db, a.projectId, a.localRunId)
    if (run instanceof Response) return run
    if (isBranchCapture(run)) return c.json({ ok: true, data: { causes: [], skipped: 'A fix branch capture is compared by the quality gate and files no report.' } })
    const [read, open, marks] = await Promise.all([scoredPages(db, run.id), openPatternKeys(db, a.projectId), loadCauseMarks(db, a.projectId)])
    if ('error' in read) return dbError(c, read.error)
    if ('error' in open) return dbError(c, open.error)
    // A cause you marked keeps its key on this check, so your verdict still covers it (R5).
    const prior = reuseKeys([...open.keys.keys()], marks.values())
    const base = groupCauses(read.pages, prior)
    let causes: UxCause[] = base
    let modelUsed: string | null = null
    // A run whose budget is spent still groups, by code (shared causes and evidence matches need no
    // model): a refusal here closed checks with no causes, so nothing could be filed from them.
    const charged = read.pages.length >= 2 ? await chargeRunBudget(db, run.id, UX_GROUP_CALL_RESERVE_USD) : 'none'
    if (charged === 'unavailable') return jsonError(c, 'RUN_BUDGET_UNAVAILABLE', 'The run’s AI budget could not be read, so the causes were not grouped. Retry in a minute.', 503)
    if (charged === 'spent') slog.info('run budget spent; grouping by code only', { projectId: a.projectId, run: a.localRunId })
    if (read.pages.length >= 2 && charged !== 'spent') {
      const prompt = groupingPrompt(read.pages, prior)
      const usage = (model: string, keySource: 'byok' | 'env') => ({ functionName: 'api', stage: `${FEATURE}-group`, projectId: a.projectId, model, keySource, promptVersion: UX_SCORECARD_PROMPT_VERSION })
      try {
        const routed = await withAnthropicOrOpenAi(
          db,
          a.projectId,
          (key) =>
            withLlmUsage(db, usage(key.model ?? SCORECARD_MODEL, key.source), () =>
              claudeGenerateText({ apiKey: key.key, model: key.model ?? SCORECARD_MODEL, system: prompt.system, prompt: prompt.user, maxTokens: MAX_OUTPUT_TOKENS * 2, timeoutMs: LLM_TIMEOUT_MS }),
            ).then((r) => r.text),
          async (key) => {
            const [{ openAiProvider }, { generateText }] = await Promise.all([import('../../_shared/openai-compat.ts'), import('../../_shared/ai-sdk.ts')])
            const openai = openAiProvider({ apiKey: key.key, ...(key.baseUrl ? { baseURL: key.baseUrl } : {}) })
            return withLlmUsage(db, usage(key.model ?? SCORECARD_FALLBACK, key.source), () =>
              generateText({ model: openai(key.model ?? SCORECARD_FALLBACK), system: prompt.system, prompt: prompt.user, maxTokens: MAX_OUTPUT_TOKENS * 2 }),
            ).then((r) => r.text)
          },
          { feature: FEATURE, tier: 'standard' },
        )
        causes = mergeGrouping(read.pages, base, routed.result, prior)
        modelUsed = routed.model ?? null
      } catch (err) {
        // The code's grouping still stands: shared causes and evidence matches need no model.
        await refundRunBudget(db, run.id, UX_GROUP_CALL_RESERVE_USD)
        slog.warn('cross-page pass failed; keeping the code grouping', { projectId: a.projectId, run: a.localRunId, err: errorForLog(err) })
      }
    }
    // The run keeps its top causes, cross-page first (topCauses); the rest stay in the CLI's scorecard.json.
    // The true total is kept in the counts (causes_found), so the stored list's cap is never read as the total.
    const found = causes.length
    causes = topCauses(causes)
    const counts = { ...(run.counts ?? {}), causes: found, causes_found: found }
    const { error } = await db.from('ux_runs').update({ findings: causes, counts, updated_at: new Date().toISOString() }).eq('id', run.id)
    if (error) return dbError(c, error)
    return c.json({ ok: true, data: { causes, found, grouped_by: modelUsed ? 'model' : 'code', model: modelUsed } })
  })

  // ── CLI: file the top root causes ─────────────────────────────────────────
  // A worker files its own capture's causes, as the server's site check does (writeAccess binds a worker
  // key to the run its machine claimed): signed-in checks used to close with findings nobody filed.
  app.post('/v1/admin/projects/:pid/ux-scorecard/:runId/file', adminOrWorker(), async (c) => {
    const db = getServiceClient()
    const a = await writeAccess(c, db)
    if (a instanceof Response) return a
    const body = (await c.req.json().catch(() => null)) as { causes?: unknown; dry_run?: unknown; cap?: unknown; chosen?: unknown } | null
    const run = await scorecardRun(c, db, a.projectId, a.localRunId)
    if (run instanceof Response) return run
    if (isBranchCapture(run)) return c.json({ ok: true, data: { filed: [], skipped: 'A fix branch capture is compared by the quality gate and files no report.' } })
    // The causes the CLI grouped (a local transport), else the ones the group route stored.
    // Any number is read; the top UX_SCORECARD_LIMITS.causes are planned (parseCauses), never a 400 for a long list.
    if (body?.causes !== undefined && !Array.isArray(body.causes)) return jsonError(c, 'VALIDATION_ERROR', 'causes: send a list of scorecard causes.')
    const causes = parseCauses(body?.causes ?? run.findings ?? [])
    const [open, read] = await Promise.all([openPatternKeys(db, a.projectId), scoredPages(db, run.id)])
    if ('error' in open) return dbError(c, open.error)
    if ('error' in read) return dbError(c, read.error)
    const room = Math.max(0, UX_SCORECARD_OPEN_CAP - open.keys.size)
    const asked = Number(body?.cap)
    const cap = Math.min(UX_SCORECARD_LIMITS.filePerRun, room, Number.isFinite(asked) && asked >= 0 ? asked : UX_SCORECARD_LIMITS.filePerRun)
    // "Make it a bug" on Screens (R5): a person chose this one cause, so it is filed whatever its confidence.
    const chosen = body?.chosen === true && causes.length === 1 && c.get('authMethod') !== 'apiKey'
    const plan = chosen ? chosenFiling(causes[0]!, new Set(open.keys.keys())) : planFiling(causes, [...open.keys.keys()], cap)
    const pageScores = Object.fromEntries(read.pages.map((p) => [p.key, p.score.overall]))
    const baseUrl = run.start_url ?? ''
    const result = {
      filed: [] as Array<{ reportId: string; patternKey: string; title: string }>,
      updated: [] as Array<{ reportId: string; patternKey: string }>,
      skipped: plan.overCap.map((c2) => ({ patternKey: c2.patternKey, reason: room < UX_SCORECARD_LIMITS.filePerRun ? `the app holds ${open.keys.size} open scorecard reports (cap ${UX_SCORECARD_OPEN_CAP})` : `a run files at most ${UX_SCORECARD_LIMITS.filePerRun}` })),
      dryRun: body?.dry_run === true,
    }
    if (result.dryRun) {
      return c.json({ ok: true, data: { ...result, wouldFile: plan.file.map((x) => ({ patternKey: x.patternKey, title: x.title, pages: x.pages.length })), wouldUpdate: plan.update.map((x) => x.patternKey) } })
    }
    const now = new Date()
    // A cause already open: its pages are refreshed, nothing new is filed (ADR 0065).
    for (const cause of plan.update) {
      const reportId = open.keys.get(cause.patternKey)!
      const { error } = await db.from('reports').update({ affected_screens: affectedScreens(cause, pageScores, now.toISOString()), updated_at: now.toISOString() }).eq('id', reportId)
      if (error) slog.warn('open scorecard report not refreshed', { reportId, err: errorForLog(error) })
      else result.updated.push({ reportId, patternKey: cause.patternKey })
    }
    for (const cause of plan.file) {
      const { error: rateErr } = await db.rpc('scoped_rate_limit_claim', { p_user_id: a.projectId, p_scope: FILE_REPORT_RATE_SCOPE, p_max_per_window: FILED_REPORTS_PER_HOUR, p_window: '1 hour' })
      if (rateErr) {
        result.skipped.push({ patternKey: cause.patternKey, reason: (rateErr.message ?? '').includes('rate_limit_exceeded') ? `the app had ${FILED_REPORTS_PER_HOUR} reports filed in the last hour` : 'the rate limit could not be read' })
        continue
      }
      const quota = await checkIngestQuota(db, a.projectId)
      if (!quota.allowed) {
        result.skipped.push({ patternKey: cause.patternKey, reason: 'the plan quota of reports this month is used up' })
        break
      }
      const reportId = crypto.randomUUID()
      const { error } = await db
        .from('reports')
        .insert(scorecardReportRow(cause, { reportId, projectId: a.projectId, actorId: a.userId, localRunId: a.localRunId, baseUrl, pageScores, now }))
      if (error) {
        // The unique index lost a race to another run: that run's report holds the cause.
        if ((error as { code?: string }).code === '23505') result.skipped.push({ patternKey: cause.patternKey, reason: 'another run filed it just now' })
        else return dbError(c, error)
        continue
      }
      await queueReportClassification(db, reportId, a.projectId)
      await db.from('usage_events').insert({ project_id: a.projectId, event_name: 'reports_ingested', quantity: 1, metadata: { report_id: reportId, source: 'ux_scorecard' } }).then(({ error: uErr }) => {
        if (uErr) slog.warn('usage event insert failed', { reportId, err: errorForLog(uErr) })
      })
      await logAudit(db, a.projectId, a.userId, 'report.created', 'report', reportId, { source: 'ux_scorecard', run: a.localRunId, pattern_key: cause.patternKey }, { actorType: c.get('authMethod') === 'apiKey' ? 'api_key' : 'user' })
      result.filed.push({ reportId, patternKey: cause.patternKey, title: cause.title })
    }
    // The cause a person made a bug keeps that verdict on later checks.
    if (chosen) {
      const made = result.filed[0] ?? result.updated[0]
      const cause = causes[0]!
      if (made) {
        const saved = await saveCauseMark(db, { projectId: a.projectId, patternKey: cause.patternKey, dimension: cause.dimension, title: cause.title, verdict: 'bug', reportId: made.reportId, run: a.localRunId, userId: a.userId, now })
        if (saved.error) slog.warn('bug verdict not kept', { projectId: a.projectId, err: errorForLog(saved.error) })
      }
    }
    return c.json({ ok: true, data: result })
  })

  // ── Console: the viewport this app is scored at ───────────────────────────
  app.patch('/v1/admin/projects/:pid/ux-scorecard', adminOrApiKeyWrite(), async (c) => {
    const userId = c.get('userId') as string
    const projectId = c.req.param('pid')!
    const db = getServiceClient()
    const access = await callerCanAccessProject(c, db, userId, projectId)
    if (!access.allowed) return jsonError(c, 'FORBIDDEN', 'Not a member of this project', 403)
    if (access.role === 'viewer') return jsonError(c, 'FORBIDDEN', 'Viewers cannot change settings.', 403)
    const body = (await c.req.json().catch(() => null)) as { viewport?: unknown } | null
    const vp = parseViewport(body?.viewport)
    if (!vp) return jsonError(c, 'VALIDATION_ERROR', 'Send { viewport: "1440x900" } (width 320–3840, height 320–2400).')
    const viewport = `${vp.width}x${vp.height}`
    const { data: saved, error } = await db.from('project_settings').update({ ux_scorecard_viewport: viewport }).eq('project_id', projectId).select('project_id')
    if (error) return dbError(c, error)
    if (!saved || (saved as unknown[]).length === 0) return jsonError(c, 'NOT_FOUND', 'This app has no settings row yet. Open its settings once, then retry.', 404)
    await logAudit(db, projectId, userId, 'ux_scorecard.viewport_set', 'project', projectId, { viewport }, { actorType: c.get('authMethod') === 'apiKey' ? 'api_key' : 'user' })
    return c.json({ ok: true, data: { viewport } })
  })

  // ── Console: your verdict on a cause (R5) ─────────────────────────────────
  // A verdict is a person's: the console session only (an API key cannot mark findings).
  app.put('/v1/admin/projects/:pid/ux-scorecard-marks', opts.auth ?? jwtAuth, async (c) => {
    const a = await markAccess(c)
    if (a instanceof Response) return a
    const parsed = CauseMarkBody.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return jsonError(c, 'VALIDATION_ERROR', parsed.error.issues.slice(0, 3).map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '))
    const b = parsed.data
    const now = new Date()
    const { error } = await saveCauseMark(a.db, { projectId: a.projectId, patternKey: b.patternKey, dimension: b.dimension, title: b.title, verdict: b.verdict, reason: b.reason ?? null, note: b.note ?? null, run: b.run ?? null, screen: b.screen ?? null, userId: a.userId, now })
    if (error) return dbError(c, error)
    await logAudit(a.db, a.projectId, a.userId, 'ux_scorecard.cause_marked', 'project', a.projectId, { pattern_key: b.patternKey, verdict: b.verdict, reason: b.reason ?? null }, { actorType: 'user' })
    return c.json({ ok: true, data: { patternKey: b.patternKey, mark: { verdict: b.verdict, reason: b.reason ?? null, note: b.note?.trim() || null, at: now.toISOString(), reportId: null } } })
  })

  app.delete('/v1/admin/projects/:pid/ux-scorecard-marks', opts.auth ?? jwtAuth, async (c) => {
    const a = await markAccess(c)
    if (a instanceof Response) return a
    const body = (await c.req.json().catch(() => null)) as { patternKey?: unknown } | null
    const key = typeof body?.patternKey === 'string' ? body.patternKey.trim() : ''
    if (!/^ux:[a-z]+:/.test(key) || key.length > 400) return jsonError(c, 'VALIDATION_ERROR', 'Send { patternKey: "ux:<dimension>:<slug>" }.')
    const { error } = await a.db.from('ux_cause_marks').delete().eq('project_id', a.projectId).eq('pattern_key', key)
    if (error) return dbError(c, error)
    await logAudit(a.db, a.projectId, a.userId, 'ux_scorecard.cause_unmarked', 'project', a.projectId, { pattern_key: key }, { actorType: 'user' })
    return c.json({ ok: true, data: { patternKey: key, mark: null } })
  })

  // ── Console: the scorecard ────────────────────────────────────────────────
  /** Fixes of this app that merged after `since`: how many, and the newest. Best effort: null when unreadable. */
  async function fixesMergedSince(db: ReturnType<typeof getServiceClient>, projectId: string, since: string): Promise<{ count: number; latestAt: string | null } | null> {
    const { data, count, error } = await db
      .from('fix_attempts')
      .select('merged_at:shipped_at', { count: 'exact' })
      .eq('project_id', projectId)
      .or(NO_UPKEEP_FIXES)
      .gt('shipped_at', since)
      .order('shipped_at', { ascending: false })
      .limit(1)
    if (error) return null
    return { count: count ?? 0, latestAt: ((data ?? []) as Array<{ merged_at: string | null }>)[0]?.merged_at ?? null }
  }

  // Older phone checks stored the screenshot and no picture hash. One press hashes a small batch.
  // The Screens page calls it until none is left; a console session only. The GET only reads hashes already stored.
  app.post('/v1/admin/projects/:pid/ux-scorecard/:runId/pictures', opts.auth ?? jwtAuth, async (c) => {
    const db = getServiceClient()
    const a = await writeAccess(c, db)
    if (a instanceof Response) return a
    const run = await scorecardRun(c, db, a.projectId, a.localRunId)
    if (run instanceof Response) return run
    if (!comparesPictures(run)) return c.json({ ok: true, data: { hashed: 0, remaining: 0 } })
    const { data, error } = await db.from('ux_surfaces').select('path, thumbs, updated_at').eq('run_id', run.id).order('path').limit(200)
    if (error) return dbError(c, error)
    const missing = ((data ?? []) as Array<{ path: string; thumbs: unknown; updated_at: string }>).filter((r) => needsPictureHash(r.thumbs))
    const started = Date.now()
    let done = 0
    let hashed = 0
    for (const r of missing.slice(0, PICTURE_HASH_BATCH)) {
      if (done > 0 && Date.now() - started > PICTURE_HASH_BUDGET_MS) break
      // The row as read, before the download: an upload meanwhile changes it, and the write below then matches nothing.
      const seen = r.updated_at
      const names = r.thumbs
      const hash = await storedPictureHash(db, a.projectId, run.id, names, run.platform)
      done++
      // A picture the hash cannot read is marked, so it is not offered again.
      const base = names && typeof names === 'object' ? (names as Record<string, unknown>) : {}
      const thumbs = hash ? { ...base, shot: hash } : { ...base, shotFailed: true }
      // Only if the row is as read: a capture uploaded meanwhile keeps its own screenshots (Mushi's review).
      const { data: upd, error: upErr } = await db.from('ux_surfaces').update({ thumbs }).eq('run_id', run.id).eq('path', r.path).eq('updated_at', seen).select('path')
      if (upErr) slog.warn('picture hash not saved', { runId: run.id, path: r.path, err: errorForLog(upErr) })
      else if (hash && (upd ?? []).length) hashed++
    }
    return c.json({ ok: true, data: { hashed, remaining: Math.max(0, missing.length - done) } })
  })

  app.get('/v1/admin/projects/:pid/ux-scorecard', adminOrApiKeyRead(), async (c) => {
    const userId = c.get('userId') as string
    const projectId = c.req.param('pid')!
    const db = getServiceClient()
    const access = await callerCanAccessProject(c, db, userId, projectId)
    if (!access.allowed) return jsonError(c, 'FORBIDDEN', 'Not a member of this project', 403)
    const { data: runs, error } = await db
      .from('ux_runs')
      .select(`id, local_run_id, status, model, start_url, detail, counts, findings, started_at, finished_at, error, platform, device, capture_source, current_progress, has_account, ${UX_RUN_PROVENANCE_COLUMNS}`)
      .eq('project_id', projectId)
      .eq('kind', 'scorecard')
      // A fix's branch capture (ADR 0112) is no Screens check: never the headline, a partial or a trend point.
      .or('current_progress->>kind.is.null,current_progress->>kind.neq.branch_capture')
      .order('started_at', { ascending: false })
      .limit(TREND_RUNS)
    if (error) return dbError(c, error)
    const list = (runs ?? []) as Array<{ id: string; local_run_id: string; status: string; started_at: string; findings: unknown; [k: string]: unknown }>
    const { data: settings } = await db.from('project_settings').select('ux_scorecard_viewport').eq('project_id', projectId).maybeSingle()
    const viewport = (settings as { ux_scorecard_viewport?: string } | null)?.ux_scorecard_viewport ?? UX_SCORECARD_DEFAULT_VIEWPORT
    // Screens each run actually saved (counts.pages is the number sent: a refused upload said "24 screens").
    // One head count a run: a single select over 12 runs can pass PostgREST's 1,000-row cap.
    const savedCounts = await Promise.all(list.map((r) => db.from('ux_surfaces').select('id', { count: 'exact', head: true }).eq('run_id', r.id)))
    const saved = new Map(list.map((r, i) => [r.id, savedCounts[i]?.error ? null : (savedCounts[i]?.count ?? null)]))
    // A folder's review: how far it got, and whether nobody is left to finish it (P-UP1, 2026-12-05).
    const uploading = list.filter((r) => isRunningStatus(r.status) && (r.current_progress == null || !!readUploadReview(r.current_progress)))
    const uploadPages = await Promise.all(uploading.map((r) => db.from('ux_surfaces').select('score, updated_at').eq('run_id', r.id).limit(UX_CAPTURES_MAX_RUN_PAGES)))
    const now = new Date()
    const upload = new Map(uploading.map((r, i) => [r.id, uploadPages[i]?.error ? null : uploadReviewState(r, (uploadPages[i]?.data ?? []) as Array<{ score: number | null; updated_at: string | null }>, now)]))
    const chosenId = c.req.query('run')
    const run = (chosenId ? list.find((r) => r.local_run_id === chosenId) : defaultScorecardRun(list, saved)) ?? null
    // Checks with far fewer screens than one of the same kind that week: listed as partial, never the headline.
    const partial = partialRunIds(list, saved)
    // A website check's own line: the full address, "checked N of M known pages", the version and where it was read.
    const strip = (r: (typeof list)[number]) => {
      const { id: _id, findings: _f, current_progress: progress, ...rest } = r
      const p = readSiteCheckProgress(progress)
      const siteCheck = p
        ? {
            address: p.address ?? ((r.start_url as string | null | undefined) ?? null),
            checked: p.pages.length,
            known: p.known,
            notLoaded: p.failed.filter((f) => f.code === 'not_loaded').length,
            // Addresses that showed the site's not-found page: shown, never scored (live re-score 2026-12-04).
            notFound: p.failed.filter((f) => f.code === 'not_found').length,
            version: p.version,
            versionLabel: siteCheckVersionLabel(p.version),
            // What the check covered ("Your app, signed out"), and each page's tag: where it came from, a redirect, a guest state, look-alikes.
            scope: p.scope,
            scopeLabel: siteCheckScopeLabel(p.scope),
            lookAlike: p.failed.filter((f) => f.code === 'look_alike').length,
            pages: siteCheckPageTags(p),
            // Firecrawl stopped it (no credits, a refused key): why it did not run, never a failure (check-outcome.ts).
            didNotRun: siteCheckDidNotRunReason(r.error as string | null | undefined),
          }
        : null
      // A phone capture's coverage (R4): the screens it planned, of the screens the app is known to have.
      const w = p ? null : readWorkerCaptureProgress(progress)
      const appCapture = w ? { planned: w.pages.length, known: w.known } : null
      return { ...rest, saved: saved.get(r.id) ?? null, siteCheck, appCapture, partial: partial.has(r.id), upload: upload.get(r.id) ?? null }
    }
    // A website check still running is one line ("Checking now: 6 of 25 · Cancel"), never the overview.
    const runningCheck = list.find((r) => isRunningStatus(r.status) && !!readSiteCheckProgress(r.current_progress))
    const runningProgress = runningCheck ? readSiteCheckProgress(runningCheck.current_progress) : null
    // A dropped folder the server reviews reads the same way, once it has fully arrived (ux-upload-review.ts).
    const folder = runningCheck ? undefined : list.find((r) => isRunningStatus(r.status) && ['reviewing', 'closing'].includes(readUploadReview(r.current_progress)?.phase ?? ''))
    const folderCounts = folder ? await countUploadReview(db, folder.id).catch(() => null) : null
    const checking =
      runningCheck && runningProgress
        ? { runId: runningCheck.local_run_id, startedAt: runningCheck.started_at, ...siteCheckStatus(runningProgress) }
        : folder && folderCounts
          ? uploadReviewLine(folder, folderCounts)
          : null
    if (!run) return c.json({ ok: true, data: { run: null, runs: [], rows: [], causes: [], reports: [], viewport, checking } })
    // ?lite=1 (Home's one line): the headline check only, from its stored counts. The full read (pages, the
    // trend, causes, marks) took 2.4 s and was the last thing Home waited on (Screens check 2026-12-05).
    if (c.req.query('lite') === '1') return c.json({ ok: true, data: { run: strip(run), runs: [], rows: [], causes: [], reports: [], viewport, checking } })
    const older = list.filter((r) => r.started_at < run.started_at).map((r) => r.id)
    const [pagesRes, histRes, reportsRes] = await Promise.all([
      db.from('ux_surfaces').select('path, label, score, scorecard, facts, status, note, thumbs, capture_hash').eq('run_id', run.id).order('path').limit(200),
      older.length
        ? readRows('ux_surfaces', (count) => db
            .from('ux_surfaces')
            .select('run_id, path, score, updated_at, version:scorecard->>promptVersion, scores:scorecard->scores, capped:scorecard->capped, issues:scorecard->issues, settleMs:facts->settleMs, axe:facts->axe, overflowX:facts->overflowX, controls:facts->controls, headings:facts->headings', { count })
            .in('run_id', older)
            .not('score', 'is', null))
        : Promise.resolve({ data: [], error: null }),
      db.from('reports').select('id, title, status, severity, pattern_key, created_at').eq('project_id', projectId).eq('source', 'ux_scorecard').order('created_at', { ascending: false }).limit(50),
    ])
    if (pagesRes.error) return dbError(c, pagesRes.error)
    if (histRes.error) return dbError(c, histRes.error)
    if (reportsRes.error) return dbError(c, reportsRes.error)
    const pageRows = (pagesRes.data ?? []) as Array<{ path: string; label: string; scorecard: unknown; facts: unknown; status: string; note: string | null; score: number | null; thumbs?: unknown; capture_hash?: string | null }>
    const phoneCheck = comparesPictures({ start_url: typeof run.start_url === 'string' ? run.start_url : null, platform: typeof run.platform === 'string' ? run.platform : null, current_progress: run.current_progress })
    // Hashes already stored only. A screen with none stays as it was saved. "Check again" fills them.
    const missedByKey = phoneCheck ? classifyMisses(pageRows) : new Map<string, MissedScreen>()
    const picturesLeft = phoneCheck ? pageRows.filter((r) => needsPictureHash(r.thumbs)).length : 0
    // A folder's review that lost its page: its waiting pages carry what "Finish the review" sends (P-UP1).
    const finishable = isRunningStatus(run.status) && run.current_progress == null
    // Every number is derived again from the stored per-dimension scores under today's rules (ADR 0067 corrections).
    // Findings about Mushi's own sheet go first, so a capture fault never drags a page (anchoredDimensions).
    const pagesRead = withoutMushiUi(pageRows.map(scoredPageFromRow).filter((p): p is ScoredPage => !!p)).filter((p) => !missedByKey.has(p.key))
    // Without your marks: what the trend and the comparison with an earlier check read, so a mark never reads as "better".
    const unmarked = rescored(pagesRead, run.platform as string | null | undefined)
    let scored = unmarked
    const startedAt = new Map(list.map((r) => [r.id, r.started_at]))
    const platformOf = new Map(list.map((r) => [r.id, (r.platform as string | null | undefined) ?? null]))
    // A trend compares scores of one rubric version only (docs/ux-scorecard-rubric.md); older versions are left out.
    const version = scored[0]?.score.promptVersion ?? null
    const history = ((histRes.data ?? []) as Array<{ run_id: string; path: string; score: number; version: string | null } & Record<string, unknown>>)
      .filter((h) => !version || h.version === version)
      // Read like this check: findings about Mushi's own sheet never drag an earlier score either.
      .map((h) => ({ ...h, issues: Array.isArray(h.issues) ? (h.issues as Array<Parameters<typeof isMushiOwnUiIssue>[0]>).filter((i) => !i || typeof i !== 'object' || !isMushiOwnUiIssue(i)) : h.issues }))
      .map((h) => ({ key: h.path, overall: storedOverall(h, { platform: platformOf.get(h.run_id) }) ?? h.score, at: startedAt.get(h.run_id) ?? '' }))
    // Duplicate screens (same picture, or same text and controls) are set aside before any number.
    const sameAs = findDuplicates(scored.map((p) => ({ key: p.key, facts: p.facts })))
    // Read whatever the run stored (a blob over the limit reads as its top causes). One severity per cause,
    // counted only on the screens that carry it, every screen listed; serious first, then by rank.
    const marks = await loadCauseMarks(db, projectId)
    // A bug made from a finding whose fix shipped says so ("Fixed in PR #N"), instead of staying red (owner 2026-12-04).
    const bugIds = [...marks.values()].filter((m) => m.verdict === 'bug' && m.reportId).map((m) => m.reportId!)
    const [shipped, fixesSince, sdkSeen] = await Promise.all([
      loadShippedFixes(db, projectId, bugIds),
      fixesMergedSince(db, projectId, run.started_at),
      loadSdkSeen(db, projectId),
    ])
    // Each cause carries your verdict (R5); one you marked "not a problem" is shown greyed and never counted.
    const causes = consolidateCauses(
      parseCauses(run.findings).filter((c) => !isMushiOwnUiCause(c)),
      scored.map((p) => ({ key: p.key, label: p.label, issues: p.score.issues, facts: p.facts })),
      sameAs,
    ).map((cause) => ({ ...cause, mark: markView(markForCause(cause, marks), shipped) }))
    const dismissed = new Set(causes.filter((cause) => cause.mark?.verdict === 'not_a_problem').map((cause) => cause.patternKey))
    const countedCauses = causes.filter((cause) => !dismissed.has(cause.patternKey))
    const byIssue = issueCauseIndex(causes)
    // A finding whose cause you marked "not a problem" stays on its page but no longer drags its score (2026-12-02).
    if (dismissed.size) {
      scored = rescored(pagesRead, run.platform as string | null | undefined, (key, issue) => {
        const cause = byIssue.get(`${key}|${issue.title}`)
        return !!cause && dismissed.has(cause.causeKey)
      })
    }
    const unmarkedOverall = new Map(unmarked.map((p) => [p.key, p.score.overall]))
    const rows = scorecardRows(scored, history).map((r) => {
      const page = scored.find((p) => p.key === r.key)
      // The trend's step is the review's, without your marks (the earlier checks are read without them too).
      const lastBefore = r.history.length ? r.history[r.history.length - 1]! : null
      const delta = lastBefore == null ? null : (unmarkedOverall.get(r.key) ?? r.overall) - lastBefore
      const facts = page?.facts
      const counted = facts ? countedDimensions(facts) : [...UX_DIMENSIONS]
      // Each issue reads with its cause's one severity and says which cause it is.
      const issues = r.issues.map((i) => {
        const cause = byIssue.get(`${r.key}|${i.title}`)
        return cause ? { ...i, severity: cause.severity, causeKey: cause.causeKey, serious: cause.serious, ...(dismissed.has(cause.causeKey) ? { dismissed: true } : {}) } : { ...i, causeKey: null, serious: isSerious(i) }
      })
      return {
        ...r,
        delta,
        issues,
        // Per-dimension scores (r.scores) with the model's one-line reason for each.
        why: page?.score.why ?? {},
        // A score can move this much between two reviews of the same build.
        margin: SCORE_MARGIN,
        // A finding marked "not a problem" is shown, never counted.
        ...issueCounts(issues.filter((i) => !(i as { dismissed?: boolean }).dismissed)),
        sameAs: sameAs.get(r.key) ?? null,
        notCounted: UX_DIMENSIONS.filter((d) => !counted.includes(d)),
        // A phone screen whose words could not be read (the app never idles): reviewed from its picture alone.
        ...(facts?.noText === 'never_idle' ? { noText: true } : {}),
      }
    })
    // A page that never finished loading is shown as such, never scored; so is a phone screen its link did not reach (ADR 0113).
    const unscored = pageRows
      .filter((p) => !scored.some((s) => s.key === p.path))
      .map((p) => {
        const miss = missedByKey.get(p.path)
        const note = miss ? missNote(miss) : p.note
        const looksLikeHome = !!miss && !miss.confirmed
        return {
          key: p.path,
          label: p.label,
          status: miss ? 'blocked' : p.status,
          note,
          notLoaded: !miss && (p.note ?? '').startsWith(SITE_CHECK_NOT_LOADED_NOTE),
          notFound: !miss && (p.note ?? '').startsWith(SITE_CHECK_NOT_FOUND_NOTE),
          notChecked: !miss && (p.note ?? '').startsWith(UX_NOT_CHECKED_NOTE),
          notReached: miss?.confirmed === true,
          // Home's picture, no words to compare: "Score it anyway" sends what the upload would have.
          looksLikeHome,
          deepLink: miss?.deepLink ?? null,
          // The check's budget ran out before this screen: "Score the rest" sends what the upload would have.
          budgetLeft: !miss && isBudgetLeftSurface(p),
          ...(looksLikeHome || (!miss && ((finishable && p.status === 'pending') || isBudgetLeftSurface(p))) ? { facts: p.facts, shots: uploadShotNames(p.thumbs), shotHash: shotHashOf(p.thumbs) } : {}),
        }
      })
    const confirmedMisses = [...missedByKey.values()].filter((m) => m.confirmed).length
    const summary = { ...summarizeRun(scored.map((p) => ({ key: p.key, overall: p.score.overall, issues: p.score.issues })), countedCauses, sameAs), notReached: confirmedMisses, looksLikeHome: missedByKey.size - confirmedMisses }
    // A run whose pages could not be read under today's rules shows its stored scores and says so.
    const oldRule = scored.some((p) => !p.rescored)
    // Compared only with the latest earlier check of the same platform, viewport and rubric (and model, when both say).
    let compare: CheckComparison | null = null
    const model = runModel(scored.map((p) => p.score))
    for (const cand of compareCandidates(run as never, list, partial)) {
      const { data: prev, error: prevErr } = await db.from('ux_surfaces').select('path, label, scorecard, facts').eq('run_id', cand.id).not('score', 'is', null).limit(200)
      if (prevErr) {
        slog.warn('earlier check unreadable; not compared', { projectId, run: cand.local_run_id, err: errorForLog(prevErr) })
        break
      }
      const prevPages = rescored(withoutMushiUi(((prev ?? []) as Array<{ path: string; label: string; scorecard: unknown; facts: unknown }>).map(scoredPageFromRow).filter((p): p is ScoredPage => !!p)), cand.platform as string | null | undefined)
      const prevModel = runModel(prevPages.map((p) => p.score))
      if (model && prevModel && model !== prevModel) continue
      compare = compareChecks(
        unmarked.map((p) => ({ key: p.key, overall: p.score.overall })),
        sameAs,
        {
          runId: cand.local_run_id,
          at: cand.started_at,
          pages: prevPages.map((p) => ({ key: p.key, overall: p.score.overall })),
          sameAs: findDuplicates(prevPages.map((p) => ({ key: p.key, facts: p.facts }))),
          build: runBuild(cand as Parameters<typeof runBuild>[0]),
        },
        // Two checks of one build differ only by the review: the comparison says so (verdict 'noise').
        runBuild(run as Parameters<typeof runBuild>[0]),
      )
      break
    }
    // ?shots=1 (the Screens page): one signed URL per page, its settled shot
    // when it has one, so the console can show and zip every screen.
    let shots: Record<string, string> | undefined
    if (c.req.query('shots') === '1') {
      const wanted = (pagesRes.data ?? []).flatMap((p) => {
        const names = ((p as { thumbs?: { scorecard?: unknown } }).thumbs?.scorecard ?? []) as unknown[]
        const list = names.filter((n): n is string => typeof n === 'string')
        const name = list.find((n) => n.endsWith('/settled.png')) ?? list[0]
        const path = name ? scorecardShotPath(projectId, run.id, name) : null
        return path ? [{ key: (p as { path: string }).path, path }] : []
      })
      shots = {}
      if (wanted.length) {
        // The same URL on every load while it lives, so the browser keeps the pictures (storage egress, 2026-12-02).
        // Only for a check that has ended: a running one can capture a page again under the same path.
        const byPath = await shotReadUrls(
          isRunningStatus(run.status) ? new Map() : shotUrlMemo,
          wanted.map((w) => w.path),
          async (paths) => {
            const { data: signed } = await db.storage.from(UX_CAPTURES_BUCKET).createSignedUrls(paths, READ_URL_TTL_SEC)
            return (signed ?? []).map((x) => ({ path: x.path, signedUrl: x.signedUrl ? toPublicSupabaseUrl(x.signedUrl) : null }))
          },
          { now: Date.now(), ttlSec: READ_URL_TTL_SEC, minLeftSec: SHOT_URL_MIN_LEFT_SEC, max: SHOT_URL_MEMO_MAX },
        )
        for (const w of wanted) {
          const url = byPath.get(w.path)
          if (url) shots[w.key] = url
        }
      }
    }
    return c.json({
      ok: true,
      data: {
        run: strip(run),
        runs: list.map(strip),
        rows,
        unscored,
        causes,
        summary,
        compare,
        oldRule,
        reports: reportsRes.data ?? [],
        viewport,
        rubricVersion: version,
        checking,
        // The share of marked findings that were real, every check (R6).
        accuracy: markAccuracy(marks.values()),
        // Fixes that merged after this check started: its scores predate them (owner 2026-12-04).
        fixesSince,
        // A signed-in check whose test account had no apps: the one line that says each page was checked empty (review r4).
        emptyAccount: checkedWithEmptyAccount({ has_account: run.has_account }, pageRows.map((r) => r.facts)) ? EMPTY_ACCOUNT_LINE : null,
        // The check's address is where the app used to run (ADR 0091 moved the console): null, or where it runs now.
        moved: movedSiteOrigin(checkAddress(run), sdkSeen, new Date()),
        picturesLeft,
        ...(shots ? { shots } : {}),
      },
    })
  })
}
