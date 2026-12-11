/**
 * FILE: packages/server/supabase/functions/api/routes/ux-site-check.ts
 * PURPOSE: "Check my site" on Screens: capture a public web app from its
 *          address with no script, then score it like an upload. Served by
 *          `api-loop` (`api` forwards the console paths), beside the
 *          scorecard routes it calls.
 *
 *   GET  /v1/admin/projects/:pid/ux-site-check
 *        { url (the app's stored address: Settings → General, else the
 *          monitor address, or null), suggested (the best known address when
 *          none is stored: what the project set up, its reports, its SDK),
 *          moved ({ from, to, lastSeenFrom, lastSeenTo } when the stored
 *          address is where the app used to run: its SDK went quiet there
 *          and reports from `to` now; else null), canSave (owner or admin), firecrawl (configured?), maxPages,
 *          perPageUsd, groupUsd, active (a check that is still running:
 *          { runId, status, startedAt, total, captured, scored, failed,
 *          notLoaded, step, address, known, version }) }
 *   POST /v1/admin/projects/:pid/ux-site-check { url, viewport: phone|desktop, save? }
 *        The address must be on one of the app's own hosts (_shared/site-address.ts).
 *        save: true (owners and admins) stores it as the app's address first.
 *        Chooses the pages: the address, then the pages visitors opened most
 *        in the last 7 days, then the site map (same origin and path, at most
 *        25 of the `known` pages). Reads the version the site shows
 *        (version.txt, else the app's bug reports of the last 24 hours,
 *        "from reports"). Reserves the scoring budget, opens a scorecard run
 *        and answers { runId, pages, known, address, version, reservedUsd }.
 *        The server then runs the check by itself.
 *   POST /v1/admin/projects/:pid/ux-site-check/:runId/advance
 *        Makes sure the check is moving and answers where it is:
 *        { status, total, captured, scored, failed, notLoaded, step, address,
 *          known, version }. On the edge runtime the step runs on the
 *        server's own loop (EdgeRuntime.waitUntil); elsewhere this call runs
 *        one step itself. Optional since 2026-12-01: a check no longer stops
 *        when the page is left.
 *   POST /v1/admin/projects/:pid/ux-site-check/:runId/cancel
 *        Stops a running check: status 'stopped', its unused budget given
 *        back. The screens it took stay; it never becomes "the last check".
 *        Answers the same shape as advance.
 *   POST /v1/internal/ux-site-check/tick        (service role only)
 *        pg_cron every minute (migration 20261201120000): every running check
 *        no loop holds gets a loop again; a check running past 3 hours is
 *        stopped with its reason.
 *
 * A step: capture the next pages (a Firecrawl screenshot each after a wait
 * for the page to load, retried once with a longer wait; copied into the
 * ux-captures bucket at once), or score the next pages, or group the causes
 * and close the run. Scoring and grouping go through the scorecard's own
 * routes (the same rubric, cache and budget as an upload): from the console
 * with the caller's session, from the server's loop as the member who
 * started the check. Resumable: the job is in ux_runs.current_progress, and a
 * lease (compare-and-set on updated_at) keeps two drivers off the same step.
 *
 * Console session only (jwtAuth): it spends the project's Firecrawl credits
 * and AI budget. Viewers cannot start one. The address must be on a host that
 * is provably the app's own (an address it set up, where its SDK or its bug
 * reports came from), so this is never a way to scrape someone else's site.
 * Signed-out pages only.
 */

import { runForRequestMethod } from '../../_shared/request-write-scope.ts'
import type { Context, Hono, MiddlewareHandler } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { jwtAuth, requireServiceRoleAuth } from '../../_shared/auth.ts'
import { log } from '../../_shared/logger.ts'
import { logAudit } from '../../_shared/audit.ts'
import { claimTenantRateLimit } from '../../_shared/tenant-observability.ts'
import { UX_CAPTURE_CACHE_SECONDS, UX_CAPTURES_BUCKET } from '../../_shared/ux-runs.ts'
import { newLocalRunId } from '../../_shared/fresh-eyes-queue.ts'
import { releaseRunBudget, reserveRunBudget, scorecardReserveUsd, UX_GROUP_CALL_RESERVE_USD, UX_SCORE_CALL_RESERVE_USD } from '../../_shared/llm-reservations.ts'
import { firecrawlMapOwnSite, firecrawlScreenshotOwnSite, resolveFirecrawl, type FirecrawlScrapeResult } from '../../_shared/firecrawl.ts'
import { MONITOR_USER_AGENT, tagMonitorUrl } from '../../_shared/monitor-url.ts'
import { readUploadReviewProgress, scorecardShotPath, scorecardSurfaceKey, scorecardSurfaceRow, uploadReviewIdle, uploadShotNames, type UploadReviewProgress } from '../../_shared/ux-scorecard-io.ts'
import { handoffUploadReview, UPLOAD_REVIEW_LEASE_MS, type UploadReviewPage } from '../../_shared/upload-review-drive.ts'
import { UX_SCORECARD_PROMPT_VERSION } from '../../_shared/ux-scorecard.ts'
import { shotHashOfBytes } from '../../_shared/ux-score-cache.ts'
import {
  allowedSiteUrl,
  browserPageVisits,
  canStartStep,
  findLookAlike,
  lookAlikeNote,
  matchesNotFound,
  notFoundFingerprint,
  notFoundProbeUrl,
  trimNotFoundPrint,
  pageKeyOfAddress,
  signedOutGuestState,
  siteCheckScopeLabel,
  captureReadiness,
  newSiteCheckProgress,
  nextSiteCheckStep,
  pageKeyOfUrl,
  rankSitePages,
  readSiteCheckProgress,
  SITE_CHECK_BATCH,
  SITE_CHECK_LEASE_MS,
  SITE_CHECK_MAX_PAGES,
  SITE_CHECK_NOT_FOUND_NOTE,
  SITE_CHECK_NOT_LOADED_NOTE,
  siteNotFound,
  SITE_CHECK_SHEET_NOTE,
  SITE_CHECK_TICK_RUNS,
  SITE_CHECK_VIEWPORTS,
  SiteCheckStart,
  siteCheckFacts,
  siteCheckLeased,
  siteCheckStale,
  siteCheckStatus,
  siteVersionFromPage,
  versionFromReports,
  versionFromText,
  type NotFoundPrint,
  type PageVisits,
  type SiteCheckProgress,
  type SiteCheckScope,
  type SiteCheckVersion,
} from '../../_shared/ux-site-check.ts'
import { callerCanAccessProject, dbError, jsonError, userCanAccessProject } from '../shared.ts'
import { isPhoneCheck, recheckDeployLabel, recheckDetail, recheckDue, recheckKind, recheckSource, RECHECK_DETAIL_PREFIX, type RecheckDeploy, type RecheckRun } from '../../_shared/screens-recheck.ts'
import { queueWebCapture, savedWebAddress } from '../../_shared/screens-capture-plan.ts'
import { readCaptureRunner } from '../../_shared/screens-capture-io.ts'
import { CAPTURE_WEB_TAKE } from '../../_shared/screens-capture-queue.ts'
import { testAccountMode } from '../../_shared/fresh-eyes-queue.ts'
import { isOwnSiteUrl, knownSiteHosts, loadSiteAddresses, movedSiteOrigin, suggestSiteUrl } from '../../_shared/site-address.ts'
import { assertSafeOutboundUrl } from '../../_shared/inventory-guards.ts'
import { codeRoutesFromFiles, CODE_ROUTE_FILES_MAX } from '../../_shared/code-routes.ts'
import { canDo, providerCannotMessage } from '../../_shared/web-fetch-provider.ts'
import { readScreenshot } from '../../_shared/screenshot-read.ts'

const slog = log.child('ux-site-check')
const CHECKS_PER_HOUR = 6
/** A screenshot copied into the bucket may be at most this big (the uploads' own cap). */
const SHOT_MAX_BYTES = 8 * 1024 * 1024
/** Page visits read to rank the pages (newest first; one PostgREST page). */
const VISITS_READ = 1000
const VISITS_WINDOW_MS = 7 * 24 * 60 * 60 * 1000
/** Bug reports read for the "from reports" version. */
const REPORTS_VERSION_WINDOW_MS = 24 * 60 * 60 * 1000
const VERSION_TXT_TIMEOUT_MS = 3000
/** Running checks the tick reads, oldest first. */
const TICK_READ = 20
/** Apps with "check again after each deploy" on that one tick looks at. */
const RECHECK_TICK_APPS = 50
const RECHECK_COLUMNS = 'status, started_at, mode, platform, capture_source, start_url, device, current_progress'

type Db = ReturnType<typeof getServiceClient>
type Ctx = Context<{ Variables: Variables }>

/** One call to a scorecard route (score, group, close), from the console or the server's loop. */
export type OwnCall = (path: string, body: unknown, method?: 'POST' | 'PUT') => Promise<{ ok: boolean; data?: unknown; message?: string }>

/** What the routes reach out to; tests replace them. */
export interface SiteCheckDeps {
  /** The scorecard routes, as the member who started the check (the server's loop and the tick). */
  ownAs: (actorUserId: string) => OwnCall
  /** Keep a promise running after the response (EdgeRuntime.waitUntil), or null where there is none. */
  background: () => ((p: Promise<unknown>) => void) | null
  /** The site's own version.txt, when it has one. */
  versionTxt: (url: string) => Promise<string | null>
}

const defaultDeps: SiteCheckDeps = { ownAs: ownAsActor, background: edgeWaitUntil, versionTxt }

async function projectName(db: Db, projectId: string): Promise<string | null> {
  const { data } = await db.from('projects').select('name').eq('id', projectId).maybeSingle()
  return ((data ?? {}) as { name?: string | null }).name ?? null
}

const canSave = (role: unknown) => role === 'owner' || role === 'admin'

const RUN_COLUMNS = 'id, project_id, local_run_id, status, start_url, started_at, updated_at, created_by, current_progress'

interface RunRow {
  id: string
  project_id: string
  local_run_id: string
  status: string
  start_url: string | null
  started_at: string
  updated_at: string
  created_by: string | null
  current_progress: unknown
}

export function registerUxSiteCheckRoutes(app: Hono<{ Variables: Variables }>, given: Partial<SiteCheckDeps> = {}): void {
  const deps: SiteCheckDeps = { ...defaultDeps, ...given }
  app.get('/v1/admin/projects/:pid/ux-site-check', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const projectId = c.req.param('pid')!
    const db = getServiceClient()
    const access = await callerCanAccessProject(c, db, userId, projectId)
    if (!access.allowed) return jsonError(c, 'FORBIDDEN', 'Not a member of this project', 403)
    const [sources, firecrawl, active] = await Promise.all([
      loadSiteAddresses(db, projectId),
      resolveFirecrawl(db, projectId).catch(() => null),
      db.from('ux_runs').select('local_run_id, status, started_at, current_progress').eq('project_id', projectId).eq('kind', 'scorecard').eq('status', 'running').order('started_at', { ascending: false }).limit(5),
    ])
    const running = ((active.data ?? []) as Array<{ local_run_id: string; status: string; started_at: string; current_progress: unknown }>).find((r) => readSiteCheckProgress(r.current_progress))
    const runningProgress = running ? readSiteCheckProgress(running.current_progress) : null
    const suggested = sources.stored ? null : suggestSiteUrl(sources)
    return c.json({
      ok: true,
      data: {
        url: sources.stored,
        suggested,
        // The stored address is where the app used to run (its SDK went quiet there, another origin is live).
        moved: movedSiteOrigin(sources.stored, sources.sdkSeen ?? [], new Date()),
        canSave: canSave(access.role),
        firecrawl: !!firecrawl,
        // A self-hosted Firecrawl reads pages but takes no screenshots: the card says so instead of failing (web-fetch-provider.ts).
        firecrawlCannot: firecrawl && !canDo(firecrawl.provider, 'screenshot') ? providerCannotMessage('screenshot') : null,
        maxPages: SITE_CHECK_MAX_PAGES,
        perPageUsd: UX_SCORE_CALL_RESERVE_USD,
        groupUsd: UX_GROUP_CALL_RESERVE_USD,
        active: running && runningProgress ? { runId: running.local_run_id, status: running.status, startedAt: running.started_at, ...siteCheckStatus(runningProgress) } : null,
        afterDeploy: await afterDeployState(db, projectId),
      },
    })
  })

  // "Check again after each deploy" (owner or admin): on runs as this person, off clears it.
  app.post('/v1/admin/projects/:pid/ux-site-check/after-deploy', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const projectId = c.req.param('pid')!
    const db = getServiceClient()
    const access = await callerCanAccessProject(c, db, userId, projectId)
    if (!access.allowed) return jsonError(c, 'FORBIDDEN', 'Not a member of this project', 403)
    if (!canSave(access.role)) return jsonError(c, 'FORBIDDEN', 'Only an owner or admin can turn this on or off: it spends the AI budget.', 403)
    const body = (await c.req.json().catch(() => null)) as { on?: unknown } | null
    if (!body || typeof body.on !== 'boolean' || Object.keys(body).length !== 1) return jsonError(c, 'VALIDATION_ERROR', 'Send { on: true } or { on: false }.')
    const { error } = await db
      .from('project_settings')
      .upsert({ project_id: projectId, screens_recheck_after_deploy: body.on, screens_recheck_by: body.on ? userId : null }, { onConflict: 'project_id' })
    if (error) return dbError(c, error)
    await logAudit(db, projectId, userId, 'settings.updated', 'project_settings', projectId, { fields: ['screens_recheck_after_deploy'], on: body.on }, { actorType: 'user' })
    return c.json({ ok: true, data: await afterDeployState(db, projectId) })
  })

  app.post('/v1/admin/projects/:pid/ux-site-check', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const projectId = c.req.param('pid')!
    const db = getServiceClient()
    const access = await callerCanAccessProject(c, db, userId, projectId)
    if (!access.allowed) return jsonError(c, 'FORBIDDEN', 'Not a member of this project', 403)
    if (access.role === 'viewer') return jsonError(c, 'FORBIDDEN', 'Viewers cannot start a check.', 403)
    const parsed = SiteCheckStart.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return jsonError(c, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Give the address of your app.')
    const { url, viewport, save, publicPages } = parsed.data

    const r = await startSiteCheck(db, deps, { projectId, userId, role: access.role, url, viewport, save: save === true, publicPages, actorType: 'user' })
    if (!r.ok) return r.dbError ? dbError(c, r.dbError) : jsonError(c, r.code, r.message, r.status)
    return c.json({ ok: true, data: r.data }, 201)
  })

  app.post('/v1/admin/projects/:pid/ux-site-check/:runId/advance', jwtAuth, async (c) => advance(app, c, deps))
  app.post('/v1/admin/projects/:pid/ux-site-check/:runId/cancel', jwtAuth, async (c) => cancel(c))
  // A folder's review. The page uploads the pictures, then this runs on the server.
  app.post('/v1/admin/projects/:pid/ux-scorecard/:runId/review', jwtAuth, async (c) => startUploadReview(c, deps))

  // pg_cron, every minute: every running check no loop holds gets one again.
  app.post('/v1/internal/ux-site-check/tick', async (c) => {
    const denied = requireServiceRoleAuth(c.req.raw)
    if (denied) return denied
    const db = getServiceClient()
    const now = new Date()
    const { data, error } = await db
      .from('ux_runs')
      .select(RUN_COLUMNS)
      .eq('kind', 'scorecard')
      .eq('status', 'running')
      .eq('current_progress->>kind', 'site_check')
      .order('updated_at', { ascending: true })
      .limit(TICK_READ)
    if (error) return dbError(c, error)
    let picked = 0
    let stopped = 0
    const inline: string[] = []
    for (const run of (data ?? []) as RunRow[]) {
      const p = readSiteCheckProgress(run.current_progress)
      if (!p) continue
      if (siteCheckStale(run.started_at, now)) {
        await failRun(db, run, p, 'The check ran for more than 3 hours and was stopped. Start it again.')
        stopped += 1
        continue
      }
      if (siteCheckLeased(p, now) || picked >= SITE_CHECK_TICK_RUNS) continue
      picked += 1
      if (!startLoop(db, run.id, deps)) inline.push(run.id)
    }
    // No background runtime (a self-hosted server): the tick drives the checks itself before it answers.
    if (inline.length) await Promise.all(inline.map((id) => driveSiteCheck(db, id, deps).catch((err) => slog.error('site check loop failed', { run: id, err: String(err).slice(0, 300) }))))
    const uploads = await resumeUploadReviews(db, deps).catch((err) => {
      slog.warn('upload review tick failed', { err: String(err instanceof Error ? err.message : err).slice(0, 300) })
      return 0
    })
    // Apps that asked to be checked again after each deploy (screens-recheck.ts).
    const rechecked = await recheckAfterDeploys(db, deps, now).catch((err) => {
      slog.warn('re-check after deploys failed', { err: String(err instanceof Error ? err.message : err).slice(0, 300) })
      return 0
    })
    return c.json({ ok: true, data: { picked, stopped, rechecked, uploads } }, 202)
  })
}

// ── Starting a check ────────────────────────────────────────────────────────

type StartResult =
  | { ok: true; data: { runId: string; pages: number; known: number; address: string; version: SiteCheckVersion | null; reservedUsd: number; scope: SiteCheckScope; scopeLabel: string | null } }
  | { ok: false; code: string; message: string; status: 400 | 402 | 403 | 409 | 429 | 500 | 503; dbError?: { message?: string; code?: string; details?: string | null; hint?: string | null } }

/**
 * Start one website check: the address is checked against the app's own
 * hosts, the budget reserved, the run opened and the server's loop started.
 * A person's press and an automatic check after a deploy (screens-recheck.ts)
 * both come here, so both pass the same checks.
 */
async function startSiteCheck(
  db: Db,
  deps: SiteCheckDeps,
  input: { projectId: string; userId: string; role: string | null | undefined; url: string; viewport: 'phone' | 'desktop'; save: boolean; publicPages?: boolean; actorType: 'user' | 'system'; afterDeploy?: RecheckDeploy },
): Promise<StartResult> {
  const { projectId, userId, role, url, viewport, save } = input
  const sources = await loadSiteAddresses(db, projectId)
  // Only the app's own hosts: an address it set up, where its SDK or its reports came from. Never another site.
  if (!isOwnSiteUrl(url, knownSiteHosts(sources)) && !allowedSiteUrl(url, [sources.stored])) {
    return { ok: false, code: 'SITE_NOT_SET_UP', message: "Mushi checks only your own app. That address is not one this app uses. Add your app's web address in Settings, General, then try again.", status: 400 }
  }
  if (save) {
    if (!canSave(role)) return { ok: false, code: 'FORBIDDEN', message: "Only an owner or admin can set the app's address.", status: 403 }
    if (!/^https:\/\//i.test(url) || !assertSafeOutboundUrl(url, {}).ok) return { ok: false, code: 'VALIDATION_ERROR', message: 'The address must start with https:// and be a public site.', status: 400 }
    const { error: saveErr } = await db.from('project_settings').upsert({ project_id: projectId, crawler_base_url: url }, { onConflict: 'project_id' })
    if (saveErr) return { ok: false, code: 'DB_ERROR', message: saveErr.message, status: 500, dbError: saveErr }
    await logAudit(db, projectId, userId, 'settings.updated', 'project_settings', projectId, { fields: ['crawler_base_url'], source: 'screens_site_check' }, { actorType: 'user' })
  }
  const firecrawl = await resolveFirecrawl(db, projectId).catch(() => null)
  if (!firecrawl) {
    return { ok: false, code: 'FIRECRAWL_NOT_CONFIGURED', message: 'Checking a site needs a Firecrawl key. Add one in Settings → Keys.', status: 409 }
  }
  if (!canDo(firecrawl.provider, 'screenshot')) return { ok: false, code: 'PROVIDER_CANNOT', message: providerCannotMessage('screenshot'), status: 409 }
  const rate = await claimTenantRateLimit(db, `project:${projectId}:ux_site_check`, CHECKS_PER_HOUR, 3600)
  if (!rate.allowed) return { ok: false, code: 'RATE_LIMITED', message: `At most ${CHECKS_PER_HOUR} site checks an hour. Try again later.`, status: 429 }

  const now = new Date()
  const [links, visits, version, codeRoutes] = await Promise.all([
    // An address with a path shares its host with other apps: read more links, then keep its own (rankSitePages).
    firecrawlMapOwnSite(db, projectId, url, { limit: new URL(url).pathname.length > 1 ? 500 : 100 }).catch((err) => {
      // The address alone is still worth a check.
      slog.warn('site map failed; checking the address alone', { projectId, err: String(err).slice(0, 200) })
      return [] as string[]
    }),
    pageVisits(db, projectId, now),
    siteVersion(db, projectId, url, now, deps),
    appCodeRoutes(db, projectId),
  ])
  // The app's own pages (its code, its visitors), and public pages only when asked or when no app page is known.
  const { pages, known, kinds, like, scope } = rankSitePages(url, { visits, links, codeRoutes, include: input.publicPages ? 'app+public' : 'app' })
  if (!pages.length) return { ok: false, code: 'VALIDATION_ERROR', message: 'No page to check at that address.', status: 400 }

  const runRowId = crypto.randomUUID()
  const localRunId = newLocalRunId(now, crypto.getRandomValues(new Uint8Array(4)))
  const held = await reserveRunBudget(db, { projectId, uxRunId: runRowId, kind: 'scorecard', usd: scorecardReserveUsd(pages.length), createdBy: userId, now })
  if (!held.ok) return { ok: false, code: held.code, message: held.message, status: held.status }
  const vp = SITE_CHECK_VIEWPORTS[viewport]
  const at = now.toISOString()
  const { error } = await db.from('ux_runs').insert({
    id: runRowId,
    project_id: projectId,
    local_run_id: localRunId,
    created_by: userId,
    kind: 'scorecard',
    mode: 'cloud',
    agent: 'ux-scorecard',
    model: 'server',
    status: 'running',
    start_url: url,
    platform: 'web',
    device: viewport === 'phone' ? 'Phone size' : 'Computer size',
    capture_source: 'other',
    detail: input.afterDeploy ? recheckDetail(input.afterDeploy, `Check my site · ${siteCheckScopeLabel(scope)} · viewport ${vp.width}x${vp.height}`) : `Check my site · ${siteCheckScopeLabel(scope)} · viewport ${vp.width}x${vp.height}`,
    env_url: url,
    captured_at: at,
    ...(version?.appVersion ? { app_version: version.appVersion } : {}),
    ...(version?.buildNumber ? { build_number: version.buildNumber } : {}),
    counts: { pages: pages.length, scored: 0, failed: 0, mean: null, causes: 0, prompt: UX_SCORECARD_PROMPT_VERSION },
    current_progress: newSiteCheckProgress(pages, viewport, { address: url, known, version, scope, kinds, like, probe: true }),
    started_at: at,
    finished_at: null,
    updated_at: at,
  })
  if (error) {
    await releaseRunBudget(db, runRowId)
    return { ok: false, code: 'DB_ERROR', message: error.message, status: 500, dbError: error }
  }
  await logAudit(db, projectId, userId, 'ux_captures.uploaded', 'ux_run', localRunId, { source: 'site_check', pages: pages.length, viewport, reserved_usd: held.reservedUsd, ...(input.afterDeploy ? { after_deploy: recheckDeployLabel(input.afterDeploy) } : {}) }, { actorType: input.actorType })
  // The server runs the check from here; the open page only watches.
  startLoop(db, runRowId, deps)
  return { ok: true, data: { runId: localRunId, pages: pages.length, known, address: url, version, reservedUsd: held.reservedUsd, scope, scopeLabel: siteCheckScopeLabel(scope) } }
}

// ── Checking again after a deploy ───────────────────────────────────────────

/** The app's newest checks (any status, any kind), newest first. */
async function recentChecks(db: Db, projectId: string): Promise<RecheckRun[]> {
  const { data } = await db.from('ux_runs').select(RECHECK_COLUMNS).eq('project_id', projectId).eq('kind', 'scorecard').order('started_at', { ascending: false }).limit(20)
  return (data ?? []) as RecheckRun[]
}

/** What the website check card says about "Check again after each deploy". */
async function afterDeployState(db: Db, projectId: string): Promise<{ on: boolean; kind: 'site' | 'signed_in' | null; why: string | null }> {
  const [{ data }, runs] = await Promise.all([
    db.from('project_settings').select('screens_recheck_after_deploy').eq('project_id', projectId).maybeSingle(),
    recentChecks(db, projectId),
  ])
  const k = recheckKind(recheckSource(runs))
  return { on: (data as { screens_recheck_after_deploy?: boolean } | null)?.screens_recheck_after_deploy === true, kind: k.kind, why: k.kind ? null : k.why }
}

/**
 * One pass over the apps with "check again after each deploy" on: a check of
 * the same kind as the newest one, for a production deploy Mushi saw after
 * it (screens-recheck.ts recheckDue), as the person who turned it on while
 * they may still start checks. Answers how many it started.
 */
async function recheckAfterDeploys(db: Db, deps: SiteCheckDeps, now: Date): Promise<number> {
  const { data, error } = await db.from('project_settings').select('project_id, screens_recheck_by, screens_recheck_tried_at').eq('screens_recheck_after_deploy', true).limit(RECHECK_TICK_APPS)
  if (error) return 0
  let started = 0
  for (const s of (data ?? []) as Array<{ project_id: string; screens_recheck_by: string | null; screens_recheck_tried_at?: string | null }>) {
    const projectId = s.project_id
    if (!s.screens_recheck_by) continue
    const [runs, deployRes, lastAutoRes] = await Promise.all([
      recentChecks(db, projectId),
      db.from('deploy_observations').select('observed_at, observed_version, observed_commit').eq('project_id', projectId).eq('environment', 'production').eq('ok', true).order('observed_at', { ascending: false }).limit(1).maybeSingle(),
      db.from('ux_runs').select('started_at').eq('project_id', projectId).eq('kind', 'scorecard').like('detail', `${RECHECK_DETAIL_PREFIX}%`).order('started_at', { ascending: false }).limit(1).maybeSingle(),
    ])
    const deploy = (deployRes.data ?? null) as RecheckDeploy | null
    // Phone captures are another kind: they neither stand in for a website check nor hold one back.
    const webRuns = runs.filter((r) => !isPhoneCheck(r))
    const due = recheckDue({
      deploy,
      newestCheckAt: webRuns[0]?.started_at ?? null,
      lastAutoAt: (lastAutoRes.data as { started_at?: string } | null)?.started_at ?? null,
      // A folder's review (no progress of its own) runs in a console page and may have lost it: it never holds this back.
      checkOpen: webRuns.some((r) => (r.status === 'queued' || r.status === 'running') && r.current_progress != null),
      now,
      triedAt: s.screens_recheck_tried_at ?? null,
    })
    if (!due) continue
    // Marked before the start, whatever comes of it: a refused start is not tried again for this deploy.
    const { error: markErr } = await db.from('project_settings').update({ screens_recheck_tried_at: now.toISOString() }).eq('project_id', projectId)
    if (markErr) continue
    const kind = recheckKind(recheckSource(runs))
    if (!kind.kind) continue
    // The person who turned it on must still be an owner or admin of the app.
    const access = await userCanAccessProject(db, s.screens_recheck_by, projectId)
    if (!access.allowed || !canSave(access.role)) {
      slog.info('re-check after deploy skipped: the person who turned it on can no longer start one', { projectId })
      continue
    }
    const address = await savedWebAddress(db, projectId).catch(() => null)
    if (!address) continue
    if (kind.kind === 'site') {
      const r = await startSiteCheck(db, deps, { projectId, userId: s.screens_recheck_by, role: access.role, url: address, viewport: kind.viewport, save: false, actorType: 'system', afterDeploy: due })
      if (r.ok) started += 1
      else slog.info('re-check after deploy not started', { projectId, code: r.code })
      continue
    }
    // Signed-in pages: queued for a computer of the person's, which must be able to take it now.
    const read = await readCaptureRunner(db, projectId, now, CAPTURE_WEB_TAKE).catch(() => null)
    const runner = read && 'runner' in read ? read.runner : null
    if (!runner || (runner.state !== 'ready' && runner.state !== 'busy')) continue
    const { data: acc } = await db.from('project_settings').select('fresh_eyes_accounts').eq('project_id', projectId).maybeSingle()
    const mode = testAccountMode((acc as { fresh_eyes_accounts?: unknown } | null)?.fresh_eyes_accounts)
    const q = await queueWebCapture(db, {
      projectId,
      userId: s.screens_recheck_by,
      url: address,
      viewport: kind.viewport === 'phone' ? { width: 412, height: 915 } : { width: 1440, height: 900 },
      device: kind.viewport === 'phone' ? 'Phone size' : 'Desktop browser 1440x900',
      hostname: runner.hostname,
      // The claim checks the grant again (the person's own computer, within 2 hours).
      grantAccount: mode !== 'off',
      now,
    })
    if (q.ok && q.created) {
      await db.from('ux_runs').update({ detail: recheckDetail(due, 'Signed-in pages') }).eq('id', q.run.id)
      started += 1
    }
  }
  return started
}

// ── Driving the job ─────────────────────────────────────────────────────────

/** EdgeRuntime.waitUntil when the function runs on Supabase's edge runtime, else null. */
function edgeWaitUntil(): ((p: Promise<unknown>) => void) | null {
  const rt = (globalThis as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } }).EdgeRuntime
  return rt ? (p) => rt.waitUntil(p) : null
}

/** Start the server's own loop on a check, in the background. Without a background runtime nothing starts (the console's advance calls step it). */
function startLoop(db: Db, runRowId: string, deps: SiteCheckDeps): boolean {
  const bg = deps.background()
  if (!bg) return false
  bg(
    driveSiteCheck(db, runRowId, deps).catch((err) => {
      slog.error('site check loop failed', { run: runRowId, err: String(err instanceof Error ? err.message : err).slice(0, 300) })
    }),
  )
  return true
}

/**
 * The server's own loop: step after step while one more step fits in the
 * edge time limit (canStartStep), holding the lease between its own steps so
 * no other driver starts. Out of time, it hands the job back (lease cleared)
 * and the minute tick starts a new loop.
 */
export async function driveSiteCheck(db: Db, runRowId: string, deps: SiteCheckDeps, startedMs = Date.now()): Promise<void> {
  let owned: string | null = null
  let last: SiteCheckProgress | null = null
  while (canStartStep(startedMs, Date.now())) {
    const { data } = await db.from('ux_runs').select(RUN_COLUMNS).eq('id', runRowId).maybeSingle()
    const run = data as RunRow | null
    if (!run || run.status !== 'running') return
    if (!run.created_by) {
      const p = readSiteCheckProgress(run.current_progress)
      if (p) await failRun(db, run, p, 'The person who started this check is no longer a member. Start it again.')
      return
    }
    // Each save hands the lease back (keep: false). Edge workers are often shut
    // down after one step (seen 2026-12-01: one step, then the job sat under a
    // 3-minute lease nobody held), so a kept lease turned a 25-page check into
    // more than an hour. Saves are compare-and-set on updated_at, so the tick
    // or a tab taking the next step can never repeat one.
    const r = await advanceOnce(db, run, deps.ownAs(run.created_by), { ownedUpdatedAt: owned, keep: false })
    if (r.outcome !== 'stepped' || r.status !== 'running' || !r.updatedAt) return
    owned = r.updatedAt
    last = r.progress
  }
  if (owned && last) {
    await db.from('ux_runs').update({ current_progress: { ...last, leaseUntil: null }, updated_at: new Date().toISOString() }).eq('id', runRowId).eq('updated_at', owned).eq('status', 'running')
  }
}

type StepResult = { outcome: 'stepped' | 'held' | 'idle'; status: string; progress: SiteCheckProgress; updatedAt: string | null }

/**
 * One step of a check: take the lease (compare-and-set on updated_at, so a
 * second driver waits instead of repeating the step), do the step, save.
 * `ownedUpdatedAt`: the caller's own last save, so a loop goes on under the
 * lease it holds. `keep`: renew the lease at the save (the loop goes on).
 */
async function advanceOnce(db: Db, run: RunRow, own: OwnCall, opts: { ownedUpdatedAt?: string | null; keep?: boolean } = {}): Promise<StepResult> {
  const progress = readSiteCheckProgress(run.current_progress)!
  const now = new Date()
  if (run.status !== 'running') return { outcome: 'idle', status: run.status, progress, updatedAt: null }
  if (siteCheckLeased(progress, now) && run.updated_at !== opts.ownedUpdatedAt) return { outcome: 'held', status: 'running', progress, updatedAt: null }

  const claimAt = now.toISOString()
  const leased: SiteCheckProgress = { ...progress, leaseUntil: new Date(now.getTime() + SITE_CHECK_LEASE_MS).toISOString() }
  const { data: took, error: leaseErr } = await db.from('ux_runs').update({ current_progress: leased, updated_at: claimAt }).eq('id', run.id).eq('updated_at', run.updated_at).eq('status', 'running').select('id')
  if (leaseErr) throw new Error(leaseErr.message)
  if (!took || !(took as unknown[]).length) return { outcome: 'held', status: 'running', progress, updatedAt: null }

  const projectId = run.project_id
  const localRunId = run.local_run_id
  /** Save the step: only while the run is still this driver's (a cancel moves updated_at and status). */
  const save = async (p: SiteCheckProgress, extra: Record<string, unknown> = {}): Promise<string | null> => {
    const at = new Date().toISOString()
    const lease = opts.keep && !extra.status ? new Date(Date.now() + SITE_CHECK_LEASE_MS).toISOString() : null
    const { data } = await db.from('ux_runs').update({ current_progress: { ...p, leaseUntil: lease }, updated_at: at, ...extra }).eq('id', run.id).eq('updated_at', claimAt).eq('status', 'running').select('id')
    return data && (data as unknown[]).length ? at : null
  }
  const step = nextSiteCheckStep(progress)
  const next: SiteCheckProgress = { ...progress, scored: [...progress.scored], failed: [...progress.failed], leaseUntil: null }
  try {
    if (step.step === 'probe') {
      // One random address first: what the site shows for a page it does not have.
      next.nfPrint = await probeNotFound(db, { projectId, siteUrl: run.start_url!, viewport: SITE_CHECK_VIEWPORTS[progress.viewport], mobile: progress.viewport === 'phone' })
      next.probed = true
      const at = await save(next)
      return { outcome: at ? 'stepped' : 'held', status: 'running', progress: next, updatedAt: at }
    }
    if (step.step === 'capture') {
      const vp = SITE_CHECK_VIEWPORTS[progress.viewport]
      const results = await Promise.all(
        step.pages.map((page) =>
          capturePage(db, { projectId, runRowId: run.id, page, siteUrl: run.start_url!, viewport: vp, mobile: progress.viewport === 'phone', nfPrint: progress.nfPrint, kind: progress.info[page]?.kind ?? null }),
        ),
      )
      const extra: Record<string, unknown> = {}
      next.info = { ...progress.info }
      // In page order, so a page folds into an earlier one of the same step too.
      for (const [i, r] of results.entries()) {
        const page = step.pages[i]!
        // The address shares nothing with the not-found page: what it does share leaves the fingerprint.
        if (r.addressPrint && next.nfPrint) next.nfPrint = trimNotFoundPrint(next.nfPrint, r.addressPrint)
        if (!r.shot) continue
        const info = { ...(next.info[page] ?? { kind: 'app' as const }), ...(r.final ? { final: r.final } : {}), ...(r.guest ? { guest: true } : {}) }
        next.info[page] = info
        if (r.code) continue
        const same = findLookAlike(next, page, { shot: r.shot, final: r.final ?? null })
        if (!same) {
          next.info[page] = { ...info, shot: r.shot }
          continue
        }
        // The same picture, or the same page by a redirect: one tile, "1 of N pages like this".
        const note = lookAlikeNote(same.key, same.redirected)
        next.info[page] = { ...info, same: same.key }
        const first = next.pages.find((u) => pageKeyOfUrl(u) === same.key)
        if (first && next.info[first]) next.info[first] = { ...next.info[first]!, like: (next.info[first]!.like ?? 1) + 1 }
        results[i] = { ...r, why: note, code: 'look_alike' }
        await db.from('ux_surfaces').update({ status: 'blocked', note }).eq('run_id', run.id).eq('path', pageKeyOfUrl(page))
      }
      results.forEach((r, i) => {
        if (r.why) next.failed.push({ page: step.pages[i]!, why: r.why, ...(r.code ? { code: r.code } : {}) })
        // The site said which version it is: that beats the reports' guess.
        if (r.version && next.version?.from !== 'site') {
          next.version = { appVersion: r.version.appVersion, buildNumber: r.version.buildNumber, from: 'site' }
          if (r.version.appVersion) extra.app_version = r.version.appVersion
          if (r.version.buildNumber) extra.build_number = r.version.buildNumber
        }
      })
      next.captured += step.pages.length
      const at = await save(next, extra)
      return { outcome: at ? 'stepped' : 'held', status: 'running', progress: next, updatedAt: at }
    }
    if (step.step === 'score') {
      const failed = new Set(next.failed.map((f) => f.page))
      const waiting = next.pages.filter((u) => !failed.has(u) && !next.scored.includes(pageKeyOfUrl(u))).slice(0, SITE_CHECK_BATCH)
      const rows = await surfacesFor(db, run.id)
      const labels = rows.map((r) => r.label)
      const appName = (await projectName(db, projectId)) ?? 'this app'
      await Promise.all(
        waiting.map(async (u) => {
          const key = pageKeyOfUrl(u)
          const row = rows.find((r) => r.path === key)
          if (!row) {
            next.failed.push({ page: u, why: 'Not captured.' })
            return
          }
          // The stored picture's hash: an unchanged page keeps its score from the cache (ADR 0072) instead of a new sample.
          const shotHash = await storedShotHash(db, projectId, run.id, row.shots)
          const r = await own(`/v1/admin/projects/${projectId}/ux-scorecard/${localRunId}/score`, {
            facts: row.facts,
            shots: row.shots,
            app: appName,
            other_pages: labels.filter((l) => l !== row.label),
            ...(shotHash ? { shot_hash: shotHash } : {}),
          })
          if (r.ok) next.scored.push(key)
          else next.failed.push({ page: u, why: (r.message ?? 'Not reviewed.').slice(0, 300) })
        }),
      )
      const at = await save(next)
      return { outcome: at ? 'stepped' : 'held', status: 'running', progress: next, updatedAt: at }
    }
    if (step.step === 'group') {
      const grouped = await own(`/v1/admin/projects/${projectId}/ux-scorecard/${localRunId}/group`, {})
      const causes = grouped.ok ? (((grouped.data as { causes?: unknown[] } | null)?.causes ?? []) as unknown[]) : []
      const rows = await surfacesFor(db, run.id)
      const vp = SITE_CHECK_VIEWPORTS[progress.viewport]
      next.grouped = true
      // Cancelled while grouping: the run stays stopped.
      const { data: still } = await db.from('ux_runs').select('status').eq('id', run.id).maybeSingle()
      if ((still as { status?: string } | null)?.status !== 'running') return { outcome: 'idle', status: (still as { status?: string } | null)?.status ?? 'stopped', progress, updatedAt: null }
      // Close through the scorecard's own sync: it counts the run, keeps each page's shots and releases the unused budget.
      const closed = await own(
        `/v1/admin/projects/${projectId}/ux-scorecard/${localRunId}`,
        {
          status: 'done',
          start_url: run.start_url,
          viewport: `${vp.width}x${vp.height}`,
          scored_by: 'server',
          started_at: run.started_at,
          finished_at: new Date().toISOString(),
          error: grouped.ok ? null : `Grouping did not finish: ${grouped.message ?? 'failed'}`.slice(0, 1000),
          pages: rows.map((r) => ({ facts: r.facts, score: r.scorecard ?? null, shots: r.shots, ...(r.scorecard ? {} : { error: r.note ?? 'Not reviewed.' }) })),
          causes,
        },
        'PUT',
      )
      // The sync moved updated_at and the status: the final progress is written without the claim check.
      const at = new Date().toISOString()
      await db
        .from('ux_runs')
        .update({
          current_progress: { ...next, leaseUntil: null },
          updated_at: at,
          ...(closed.ok ? {} : { status: 'failed', error: `The check could not be closed: ${closed.message ?? 'failed'}`.slice(0, 1000), finished_at: at }),
        })
        .eq('id', run.id)
      if (!closed.ok) await releaseRunBudget(db, run.id)
      return { outcome: 'stepped', status: closed.ok ? 'done' : 'failed', progress: next, updatedAt: at }
    }
    const at = await save(next)
    return { outcome: 'idle', status: 'running', progress: next, updatedAt: at }
  } catch (err) {
    // Never silent: the run ends with its reason, and gives its budget back.
    const msg = `The check stopped: ${String(err instanceof Error ? err.message : err).slice(0, 300)}`
    slog.error('site check step failed', { projectId, run: localRunId, err: msg })
    await save(next, { status: 'failed', error: msg, finished_at: new Date().toISOString() })
    await releaseRunBudget(db, run.id)
    return { outcome: 'idle', status: 'failed', progress: next, updatedAt: null }
  }
}

/** End a running check with its reason, and give its budget back. */
async function failRun(db: Db, run: RunRow, p: SiteCheckProgress, why: string): Promise<void> {
  const at = new Date().toISOString()
  await db.from('ux_runs').update({ status: 'failed', error: why, finished_at: at, updated_at: at, current_progress: { ...p, leaseUntil: null } }).eq('id', run.id).eq('status', 'running')
  await releaseRunBudget(db, run.id)
}

async function loadRun(c: Ctx, db: Db, deny: string): Promise<{ ok: true; run: RunRow; progress: SiteCheckProgress } | { ok: false; res: Response }> {
  const userId = c.get('userId') as string
  const projectId = c.req.param('pid')!
  const localRunId = c.req.param('runId')!
  const access = await callerCanAccessProject(c, db, userId, projectId)
  if (!access.allowed) return { ok: false, res: jsonError(c, 'FORBIDDEN', 'Not a member of this project', 403) }
  if (access.role === 'viewer') return { ok: false, res: jsonError(c, 'FORBIDDEN', deny, 403) }
  const { data, error } = await db.from('ux_runs').select(RUN_COLUMNS).eq('project_id', projectId).eq('local_run_id', localRunId).eq('kind', 'scorecard').maybeSingle()
  if (error) return { ok: false, res: dbError(c, error) }
  const run = data as RunRow | null
  const progress = run ? readSiteCheckProgress(run.current_progress) : null
  if (!run || !progress || !run.start_url) return { ok: false, res: jsonError(c, 'NOT_FOUND', 'No site check with that id in this app.', 404) }
  return { ok: true, run: { ...run, project_id: run.project_id ?? projectId, local_run_id: run.local_run_id ?? localRunId }, progress }
}

async function advance(app: Hono<{ Variables: Variables }>, c: Ctx, deps: SiteCheckDeps): Promise<Response> {
  const db = getServiceClient()
  const loaded = await loadRun(c, db, 'Viewers cannot run a check.')
  if (!loaded.ok) return loaded.res
  const { run, progress } = loaded
  const answer = (p: SiteCheckProgress, status: string) => c.json({ ok: true, data: { status, ...siteCheckStatus(p) } })
  if (run.status !== 'running') return answer(progress, run.status)
  if (siteCheckLeased(progress, new Date())) return answer(progress, 'running')
  // On the edge runtime the server's loop does the work; this call only makes sure one is running.
  if (deps.background() && run.created_by) {
    startLoop(db, run.id, deps)
    return answer(progress, 'running')
  }
  // No background runtime (tests, a self-hosted server): this call runs one step, as the caller.
  const r = await advanceOnce(db, run, ownAsCaller(app, c))
  return answer(r.progress, r.status)
}

async function cancel(c: Ctx): Promise<Response> {
  const db = getServiceClient()
  const loaded = await loadRun(c, db, 'Viewers cannot stop a check.')
  if (!loaded.ok) return loaded.res
  const { run, progress } = loaded
  const answer = (status: string) => c.json({ ok: true, data: { status, ...siteCheckStatus(progress) } })
  if (run.status !== 'running') return answer(run.status)
  const at = new Date().toISOString()
  // Moving updated_at and the status makes a step in flight drop its save.
  const { data, error } = await db
    .from('ux_runs')
    .update({ status: 'stopped', error: null, finished_at: at, updated_at: at, current_progress: { ...progress, leaseUntil: null } })
    .eq('id', run.id)
    .eq('status', 'running')
    .select('id')
  if (error) return dbError(c, error)
  if (!data || !(data as unknown[]).length) {
    const { data: now } = await db.from('ux_runs').select('status').eq('id', run.id).maybeSingle()
    return answer((now as { status?: string } | null)?.status ?? run.status)
  }
  await releaseRunBudget(db, run.id)
  return answer('stopped')
}

// ── Choosing the pages and the version ──────────────────────────────────────

/**
 * The app's own page visits in the last 7 days from browser sessions, per route
 * (the newest VISITS_READ). A mobile app's screens are left out: on the web
 * address they are 404 pages (browserPageVisits). Best effort: none on an error.
 */
async function pageVisits(db: Db, projectId: string, now: Date): Promise<PageVisits[]> {
  const since = new Date(now.getTime() - VISITS_WINDOW_MS).toISOString()
  const [views, sessions] = await Promise.all([
    db
      .from('session_page_views')
      .select('route, session_id')
      .eq('project_id', projectId)
      .gte('ts', since)
      .order('ts', { ascending: false })
      .limit(VISITS_READ),
    db
      .from('end_user_sessions')
      .select('session_id, user_agent')
      .eq('project_id', projectId)
      .gte('last_seen_at', since)
      .order('last_seen_at', { ascending: false })
      .limit(VISITS_READ),
  ])
  const error = views.error ?? sessions.error
  if (error) {
    slog.warn('page visits unreadable; pages ranked by the site map only', { projectId, err: error.message })
    return []
  }
  const { visits, leftOut } = browserPageVisits(
    (views.data ?? []) as Array<{ route: string | null; session_id: string | null }>,
    (sessions.data ?? []) as Array<{ session_id: string; user_agent: string | null }>,
  )
  if (leftOut) slog.debug('page visits outside a browser left out', { projectId, leftOut })
  return visits
}

/**
 * The web pages the app's code defines, from its indexed file paths
 * (code-routes.ts: Next.js only). Best effort: none when the app has no index
 * or the read fails, and the check then knows the app's pages from visits only.
 */
async function appCodeRoutes(db: Db, projectId: string): Promise<string[]> {
  const { data, error } = await db
    .from('project_codebase_files')
    .select('file_path')
    .eq('project_id', projectId)
    // Both routers' files say "page": app/**/page.tsx and pages/** (pages/_app marks a pages-router app).
    .like('file_path', '%page%')
    .limit(CODE_ROUTE_FILES_MAX)
  if (error) {
    slog.warn('code routes unreadable; app pages from visits only', { projectId, err: error.message })
    return []
  }
  return codeRoutesFromFiles(((data ?? []) as Array<{ file_path: string }>).map((r) => r.file_path))
}

/**
 * The version the site shows: its version.txt (next to the address, marked as
 * Mushi's traffic), else the highest version in the app's bug reports of the
 * last 24 hours ("from reports"). A page's own <meta name="version"> or build
 * id, read when it is captured, replaces either. Null when nothing says.
 */
async function siteVersion(db: Db, projectId: string, url: string, now: Date, deps: Pick<SiteCheckDeps, 'versionTxt'>): Promise<SiteCheckVersion | null> {
  const fromFile = await deps.versionTxt(url).catch(() => null)
  if (fromFile) return { appVersion: fromFile, buildNumber: null, from: 'site' }
  const { data, error } = await db
    .from('reports')
    .select('app_version, sentry_release')
    .eq('project_id', projectId)
    .gte('created_at', new Date(now.getTime() - REPORTS_VERSION_WINDOW_MS).toISOString())
    .or('app_version.not.is.null,sentry_release.not.is.null')
    .order('created_at', { ascending: false })
    .limit(50)
  if (error) return null
  const v = versionFromReports((data ?? []) as Array<{ app_version: string | null; sentry_release: string | null }>)
  return v ? { appVersion: v, buildNumber: null, from: 'reports' } : null
}

async function versionTxt(url: string): Promise<string | null> {
  try {
    const target = `${url.replace(/[?#].*$/, '').replace(/\/+$/, '')}/version.txt`
    if (!assertSafeOutboundUrl(target, {}).ok) return null
    const res = await fetch(tagMonitorUrl(target, 'qa'), { headers: { 'User-Agent': MONITOR_USER_AGENT }, redirect: 'manual', signal: AbortSignal.timeout(VERSION_TXT_TIMEOUT_MS) })
    // A single-page app answers every path with its HTML: only a plain-text answer counts.
    if (!res.ok || !/^text\/plain/i.test(res.headers.get('content-type') ?? '')) {
      await res.body?.cancel()
      return null
    }
    return versionFromText((await res.text()).slice(0, 200))
  } catch {
    return null
  }
}

// ── Capturing a page ────────────────────────────────────────────────────────

interface CaptureResult {
  /** Why the page could not be used, or null. */
  why: string | null
  code?: 'not_loaded' | 'not_found' | 'look_alike'
  /** The version the page states about itself, when it does. */
  version?: { appVersion: string | null; buildNumber: string | null } | null
  /** The stored picture's hash, to fold identical pictures (none when no picture was kept). */
  shot?: string
  /** Where the page ended up (page key), when it moved: a redirect. */
  final?: string
  /** Signed out, an app page showed a sign-in or guest state. */
  guest?: boolean
  /** The check's own address, fingerprinted like the not-found probe (to trim what they share). */
  addressPrint?: NotFoundPrint
}

/**
 * Capture one page: a screenshot after a wait for the page to load; a page
 * that still looks unloaded gets one more try with a longer wait, and if it
 * still has not loaded it is saved with its picture as "did not finish
 * loading" and never scored. The picture is copied into the bucket and the
 * page row saved.
 */
async function capturePage(
  db: Db,
  input: { projectId: string; runRowId: string; page: string; siteUrl: string; viewport: { width: number; height: number }; mobile: boolean; nfPrint?: NotFoundPrint | null; kind?: 'app' | 'public' | null },
): Promise<CaptureResult> {
  try {
    const shoot = (wait: 'normal' | 'long') => firecrawlScreenshotOwnSite(db, input.projectId, input.page, input.siteUrl, { ...input.viewport, mobile: input.mobile, wait })
    const read = (s: FirecrawlScrapeResult) => {
      const facts = siteCheckFacts({ url: input.page, title: s.title, markdown: s.markdown, html: s.html }, input.viewport)
      return { scrape: s, facts, ready: captureReadiness({ text: facts.text, html: s.html }) }
    }
    let got = read(await shoot('normal'))
    // Mushi's own report sheet would be in the picture (R1): retake it, never keep it.
    const sheetShows = (s: FirecrawlScrapeResult) => s.captureGuard?.showsAtShot === true
    if (!got.ready.ready || sheetShows(got.scrape)) {
      try {
        got = read(await shoot('long'))
      } catch (err) {
        slog.warn('second capture failed; keeping the first', { page: input.page.slice(0, 200), err: String(err).slice(0, 200) })
      }
    }
    if (sheetShows(got.scrape)) return { why: SITE_CHECK_SHEET_NOTE }
    if (got.scrape.captureGuard?.openBefore) slog.info('mushi sheet was open on load; hidden for the picture', { page: input.page.slice(0, 200) })
    const { scrape, facts, ready } = got
    const version = siteVersionFromPage({ metadata: scrape.metadata, html: scrape.html })
    let shots: string[] = []
    let shot: string | undefined
    if (scrape.screenshot) {
      // Only an inline picture or a public https address, no redirects: a provider's answer is never fetched blindly (web-fetch-provider.ts).
      const pic = await readScreenshot(scrape.screenshot, { maxBytes: SHOT_MAX_BYTES })
      if (!pic.ok) return { why: pic.why, version }
      const { bytes, type } = pic
      shot = await shotHashOfBytes(bytes)
      const name = `${scorecardSurfaceKey(facts.key)}/settled.${type === 'image/jpeg' ? 'jpg' : 'png'}`
      const path = scorecardShotPath(input.projectId, input.runRowId, name)
      if (!path) return { why: 'The page makes no valid screenshot name.', version }
      // A long cache lifetime, so a browser does not download the picture again (UX_CAPTURE_CACHE_SECONDS).
      const { error } = await db.storage.from(UX_CAPTURES_BUCKET).upload(path, bytes, { contentType: type, upsert: true, cacheControl: UX_CAPTURE_CACHE_SECONDS })
      if (error) return { why: 'The screenshot could not be stored.', version }
      shots = [name]
    }
    // Where the page ended up: "/settings" opened "/account?tab=preferences".
    const ownKey = pageKeyOfUrl(input.page)
    const landed = pageKeyOfAddress(scrape.finalUrl)
    const final = landed && landed !== ownKey && sameOrigin(scrape.finalUrl!, input.page) ? landed : undefined
    // The site's own not-found page is shown, never scored: an address the site does not have is not a bad page.
    // The check's probe is its fingerprint (glot.it's "You wandered off the path"); the wording rule is the fallback. The address itself never is one.
    const isAddress = ownKey === pageKeyOfUrl(input.siteUrl)
    const notFound =
      shots.length > 0 &&
      (siteNotFound({ statusCode: scrape.metadata?.statusCode, title: scrape.title ?? facts.title, headings: facts.headings }) ||
        (!isAddress && matchesNotFound(input.nfPrint, { title: scrape.title ?? facts.title, headings: facts.headings, text: facts.text, path: new URL(input.page).pathname, shotHash: shot })))
    const guest = input.kind === 'app' && !notFound && signedOutGuestState({ requestedPath: ownKey, finalPath: final ?? null, text: facts.text })
    const addressPrint = isAddress && input.nfPrint ? notFoundFingerprint({ title: scrape.title ?? facts.title, headings: facts.headings, text: facts.text, path: new URL(input.page).pathname, shotHash: shot ?? null }) : undefined
    const seen = { ...(shot ? { shot } : {}), ...(final ? { final } : {}), ...(guest ? { guest } : {}), ...(addressPrint ? { addressPrint } : {}) }
    const notLoaded = shots.length > 0 && !notFound && !ready.ready ? `${SITE_CHECK_NOT_LOADED_NOTE} ${ready.reasons.join(' ')}`.slice(0, 1000) : null
    const base = scorecardSurfaceRow({ facts, shots }, { projectId: input.projectId, runRowId: input.runRowId, now: new Date() })
    const row = {
      ...base,
      ...(shots.length ? {} : { status: 'blocked', note: 'No screenshot.' }),
      ...(notLoaded ? { status: 'blocked', note: notLoaded } : {}),
      ...(notFound ? { status: 'blocked', note: SITE_CHECK_NOT_FOUND_NOTE } : {}),
    }
    const { error } = await db.from('ux_surfaces').upsert(row, { onConflict: 'run_id,surface_key' })
    if (error) return { why: 'The page could not be saved.', version }
    if (!shots.length) return { why: 'No screenshot came back for this page.', version }
    if (notFound) return { why: SITE_CHECK_NOT_FOUND_NOTE, code: 'not_found', version, ...seen }
    if (notLoaded) return { why: `${SITE_CHECK_NOT_LOADED_NOTE} ${ready.reasons[0] ?? ''}`.trim(), code: 'not_loaded', version, ...seen }
    return { why: null, version, ...seen }
  } catch (err) {
    const m = String(err instanceof Error ? err.message : err)
    if (m === 'FIRECRAWL_DOMAIN_NOT_ALLOWED') return { why: 'That page is not on your app.' }
    if (m === 'FIRECRAWL_RATE_LIMITED') return { why: 'Firecrawl is busy. Try again in a minute.' }
    if (m === 'FIRECRAWL_AUTH_FAILED') return { why: 'The Firecrawl key was refused.' }
    return { why: `Not captured: ${m.slice(0, 200)}` }
  }
}

function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin
  } catch {
    return false
  }
}

/**
 * The site's not-found page: one random address under the check's address,
 * captured like any page (Mushi's monitor marker and user agent, so the app's
 * analytics and site watch never count it), and kept as a fingerprint, never as
 * a screen. Null when it shows nothing to compare, or when the address
 * redirected (an app that sends unknown addresses home has no not-found page,
 * and its home page must not match). Best effort: a failed probe costs only
 * the fingerprint.
 */
async function probeNotFound(db: Db, input: { projectId: string; siteUrl: string; viewport: { width: number; height: number }; mobile: boolean }): Promise<NotFoundPrint | null> {
  try {
    const random = [...crypto.getRandomValues(new Uint8Array(6))].map((b) => b.toString(16).padStart(2, '0')).join('')
    const probe = notFoundProbeUrl(input.siteUrl, random)
    const s = await firecrawlScreenshotOwnSite(db, input.projectId, probe, input.siteUrl, { ...input.viewport, mobile: input.mobile, wait: 'normal' })
    const path = new URL(probe).pathname
    const landed = pageKeyOfAddress(s.finalUrl)
    if (landed && landed !== pageKeyOfUrl(probe)) return null
    const facts = siteCheckFacts({ url: probe, title: s.title, markdown: s.markdown, html: s.html }, input.viewport)
    let shotHash: string | null = null
    if (s.screenshot) {
      const pic = await readScreenshot(s.screenshot, { maxBytes: SHOT_MAX_BYTES })
      if (pic.ok) shotHash = await shotHashOfBytes(pic.bytes)
    }
    const print = notFoundFingerprint({ title: s.title ?? facts.title, headings: facts.headings, text: facts.text, path, shotHash })
    return print.textHash || print.shotHash || print.heading ? print : null
  } catch (err) {
    slog.info('not-found probe failed; the wording rule alone tells not-found pages', { projectId: input.projectId, err: String(err instanceof Error ? err.message : err).slice(0, 200) })
    return null
  }
}

/**
 * The shot hash of a page's stored settled picture, or null when it cannot be
 * read (the page is then scored without the cache, as before). Best effort:
 * a failed read costs one model call, never the page.
 */
async function storedShotHash(db: Db, projectId: string, runRowId: string, shots: readonly string[]): Promise<string | null> {
  const name = shots.find((n) => /\/settled\.(png|jpg)$/.test(n))
  const path = name ? scorecardShotPath(projectId, runRowId, name) : null
  if (!path) return null
  try {
    const { data, error } = await db.storage.from(UX_CAPTURES_BUCKET).download(path)
    if (error || !data) return null
    return await shotHashOfBytes(new Uint8Array(await data.arrayBuffer()))
  } catch (err) {
    slog.warn('stored picture unreadable; scored without the cache', { path: path.slice(0, 200), err: String(err).slice(0, 200) })
    return null
  }
}

interface SurfaceRow {
  path: string
  label: string
  facts: unknown
  scorecard: unknown
  note: string | null
  shots: string[]
}

async function surfacesFor(db: Db, runRowId: string): Promise<SurfaceRow[]> {
  const { data } = await db.from('ux_surfaces').select('path, label, facts, scorecard, note, thumbs').eq('run_id', runRowId).limit(200)
  return ((data ?? []) as Array<{ path: string; label: string; facts: unknown; scorecard: unknown; note: string | null; thumbs: { scorecard?: unknown } | null }>).map((r) => {
    const shots = Array.isArray(r.thumbs?.scorecard) ? (r.thumbs!.scorecard as unknown[]).filter((n): n is string => typeof n === 'string') : []
    return { path: r.path, label: r.label, facts: r.facts, scorecard: r.scorecard, note: r.note, shots }
  })
}

// ── A folder's review, on the server ────────────────────────────────────────

async function loadUploadPages(db: Db, runRowId: string): Promise<UploadReviewPage[]> {
  const { data, error } = await db.from('ux_surfaces').select('path, label, facts, score, thumbs').eq('run_id', runRowId).limit(200)
  if (error) throw new Error(error.message)
  return ((data ?? []) as Array<{ path: string; label: string | null; facts: unknown; score: number | null; thumbs: unknown }>).map((r) => ({
    key: r.path,
    label: r.label ?? r.path,
    facts: r.facts,
    shots: uploadShotNames(r.thumbs),
    scored: r.score != null,
  }))
}

function uploadHooks(
  db: Db,
  run: { id: string; project_id: string; local_run_id: string; started_at: string },
  app: string,
  own: OwnCall,
  seen: { at: string },
) {
  let claimAt = seen.at
  return {
    load: () => loadUploadPages(db, run.id),
    score: async (page: UploadReviewPage, otherLabels: string[]) => {
      const r = await own(`/v1/admin/projects/${run.project_id}/ux-scorecard/${run.local_run_id}/score`, { facts: page.facts, shots: page.shots, app, other_pages: otherLabels })
      return { ok: r.ok }
    },
    group: async () => {
      const r = await own(`/v1/admin/projects/${run.project_id}/ux-scorecard/${run.local_run_id}/group`, {})
      const causes = r.ok ? (((r.data as { causes?: unknown[] } | null)?.causes ?? []) as unknown[]) : []
      return { ok: r.ok, causes, message: r.message }
    },
    close: async (causes: unknown[], error: string | null) => {
      const r = await own(
        `/v1/admin/projects/${run.project_id}/ux-scorecard/${run.local_run_id}`,
        { status: 'done', viewport: '1440x900', scored_by: 'server', started_at: run.started_at, finished_at: new Date().toISOString(), error, pages: [], fromSaved: true, causes },
        'PUT',
      )
      return r.ok
    },
    save: async (p: { scored: number; total: number; step: 'score' | 'group' }) => {
      const at = new Date().toISOString()
      const progress: UploadReviewProgress = { kind: 'upload_review', app, total: p.total, scored: p.scored, step: p.step, leaseUntil: new Date(Date.now() + UPLOAD_REVIEW_LEASE_MS).toISOString() }
      const { data, error } = await db.from('ux_runs').update({ current_progress: progress, updated_at: at }).eq('id', run.id).eq('updated_at', claimAt).eq('status', 'running').select('id')
      if (error) throw new Error(error.message)
      if (!data || !(data as unknown[]).length) throw new Error('lost')
      claimAt = at
    },
  }
}

async function startUploadReview(c: Ctx, deps: SiteCheckDeps): Promise<Response> {
  const userId = c.get('userId') as string
  const projectId = c.req.param('pid')!
  const localRunId = c.req.param('runId')!
  const db = getServiceClient()
  const access = await callerCanAccessProject(c, db, userId, projectId)
  if (!access.allowed) return jsonError(c, 'FORBIDDEN', 'Not a member of this project', 403)
  if (access.role === 'viewer') return jsonError(c, 'FORBIDDEN', 'Viewers cannot start a review.', 403)
  const body = (await c.req.json().catch(() => null)) as { app?: unknown } | null
  const app = typeof body?.app === 'string' && body.app.trim() ? body.app.trim().slice(0, 80) : 'this app'
  const { data, error } = await db
    .from('ux_runs')
    .select('id, local_run_id, status, project_id, created_by, started_at, current_progress, updated_at')
    .eq('project_id', projectId)
    .eq('local_run_id', localRunId)
    .eq('kind', 'scorecard')
    .maybeSingle()
  if (error) return dbError(c, error)
  const run = data as { id: string; local_run_id: string; status: string; project_id: string; created_by: string | null; started_at: string; current_progress: unknown; updated_at: string } | null
  if (!run) return jsonError(c, 'NOT_FOUND', 'That check is not on this app.', 404)
  if (run.status !== 'running' && run.status !== 'queued') return jsonError(c, 'NOT_RUNNING', 'That check is already finished.', 409)
  const existing = readUploadReviewProgress(run.current_progress)
  if (existing && !uploadReviewIdle(run.updated_at, existing.leaseUntil, new Date())) {
    return c.json({ ok: true, data: { status: 'running', scored: existing.scored, total: existing.total } }, 202)
  }
  if (!run.created_by) return jsonError(c, 'NOT_RUNNING', 'The person who uploaded these screens is no longer a member.', 409)
  const pages = await loadUploadPages(db, run.id)
  const scored = pages.filter((p) => p.scored).length
  const progress: UploadReviewProgress = { kind: 'upload_review', app, total: pages.length, scored, step: 'score', leaseUntil: new Date(Date.now() + UPLOAD_REVIEW_LEASE_MS).toISOString() }
  const at = new Date().toISOString()
  const { data: took, error: leaseErr } = await db.from('ux_runs').update({ status: 'running', current_progress: progress, updated_at: at }).eq('id', run.id).eq('updated_at', run.updated_at).in('status', ['running', 'queued']).select('id')
  if (leaseErr) return dbError(c, leaseErr)
  if (!took || !(took as unknown[]).length) return c.json({ ok: true, data: { status: 'running', scored, total: pages.length } }, 202)
  const hooks = uploadHooks(db, run, app, deps.ownAs(run.created_by), { at })
  const bg = deps.background()
  const handed = handoffUploadReview(hooks, bg ? (p) => bg(p.catch((err) => slog.error('upload review failed', { run: run.id, err: String(err).slice(0, 300) }))) : null)
  if (!handed.inline) return c.json({ ok: true, data: { status: 'running', scored, total: pages.length } }, 202)
  const result = await handed.inline
  return c.json({ ok: true, data: { status: result.status === 'done' ? 'done' : 'running', scored: result.scored, total: result.total } })
}

async function resumeUploadReviews(db: Db, deps: SiteCheckDeps): Promise<number> {
  const now = new Date()
  const { data, error } = await db
    .from('ux_runs')
    .select('id, local_run_id, project_id, created_by, started_at, current_progress, updated_at')
    .eq('kind', 'scorecard')
    .eq('status', 'running')
    .eq('current_progress->>kind', 'upload_review')
    .order('updated_at', { ascending: true })
    .limit(5)
  if (error) throw new Error(error.message)
  let n = 0
  for (const run of (data ?? []) as Array<{ id: string; local_run_id: string; project_id: string; created_by: string | null; started_at: string; current_progress: unknown; updated_at: string }>) {
    const p = readUploadReviewProgress(run.current_progress)
    if (!p || !run.created_by || !uploadReviewIdle(run.updated_at, p.leaseUntil, now)) continue
    const hooks = uploadHooks(db, run, p.app, deps.ownAs(run.created_by), { at: run.updated_at })
    const bg = deps.background()
    const handed = handoffUploadReview(hooks, bg ? (job) => bg(job.catch((err) => slog.error('upload review failed', { run: run.id, err: String(err).slice(0, 300) }))) : null)
    if (handed.inline) await handed.inline.catch((err) => slog.error('upload review failed', { run: run.id, err: String(err).slice(0, 300) }))
    n += 1
  }
  return n
}

// ── Calling the scorecard's own routes ──────────────────────────────────────

function own(res: Response): Promise<{ ok: boolean; data?: unknown; message?: string }> {
  return res
    .json()
    .catch(() => null)
    .then((json: { ok?: boolean; data?: unknown; error?: { message?: string } } | null) => ({ ok: res.ok && json?.ok !== false, data: json?.data, message: json?.error?.message }))
}

/**
 * The scorecard routes in this function, with the caller's session (a console
 * advance with no background runtime), so a step scores through exactly the
 * path an upload takes (auth, rubric, score cache, run budget). No network hop.
 */
function ownAsCaller(app: Hono<{ Variables: Variables }>, c: Ctx): OwnCall {
  const at = c.req.path.indexOf('/v1/')
  const prefix = at > 0 ? c.req.path.slice(0, at) : ''
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  for (const h of ['authorization', 'apikey', 'x-mushi-project-id']) {
    const v = c.req.header(h)
    if (v) headers[h] = v
  }
  return async (path, body, method = 'POST') => own(await app.request(`${prefix}${path}`, { method, headers, body: JSON.stringify(body) }))
}

const ACTOR_HEADER = 'x-mushi-site-check-actor'
let actorApp: Promise<Hono<{ Variables: Variables }>> | null = null

/**
 * The scorecard routes on a private app that is never served (no Deno.serve,
 * no basePath): its only way in is this function. The server's loop has no
 * browser session, so it scores as the member who started the check: the
 * routes' own access check still runs for that member (a member who left, or
 * became a viewer, stops the check), and every budget and cache rule is the
 * same as an upload's.
 */
function ownAsActor(actorUserId: string): OwnCall {
  actorApp ??= (async () => {
    const [{ Hono }, { registerUxScorecardRoutes }] = await Promise.all([import('npm:hono@4'), import('./ux-scorecard.ts')])
    const a = new Hono<{ Variables: Variables }>()
    const asActor: MiddlewareHandler = async (c, next) => {
      const actor = c.req.header(ACTOR_HEADER)
      if (!actor) return c.json({ ok: false, error: { code: 'UNAUTHORIZED', message: 'No member to act as.' } }, 401)
      c.set('userId', actor)
      c.set('authMethod', 'jwt')
      await runForRequestMethod(c.req.method, () => next())
    }
    registerUxScorecardRoutes(a, { auth: asActor })
    return a
  })()
  return async (path, body, method = 'POST') => {
    const a = await actorApp!
    return own(await a.request(path, { method, headers: { 'Content-Type': 'application/json', [ACTOR_HEADER]: actorUserId }, body: JSON.stringify(body) }))
  }
}
