/**
 * FILE: packages/server/supabase/functions/api/routes/ux-site-check.ts
 * PURPOSE: "Check my site" on Screens: capture a public web app from its
 *          address with no script, then score it like an upload. Served by
 *          `api-loop` (`api` forwards the paths), beside the scorecard routes
 *          it calls.
 *
 *   GET  /v1/admin/projects/:pid/ux-site-check
 *        { url (the app's stored address: Settings → General, else the
 *          monitor address, or null), suggested (the best known address when
 *          none is stored: what the project set up, its reports, its SDK),
 *          canSave (owner or admin), firecrawl (configured?), maxPages,
 *          perPageUsd, groupUsd, active (a check that is still running:
 *          { runId, status }) }
 *   POST /v1/admin/projects/:pid/ux-site-check { url, viewport: phone|desktop, save? }
 *        The address must be on one of the app's own hosts (_shared/site-address.ts).
 *        save: true (owners and admins) stores it as the app's address first.
 *        Lists the site's pages (Firecrawl map, same origin and path, at most 25),
 *        reserves the scoring budget, opens a scorecard run and answers
 *        { runId, pages, reservedUsd }. The console then calls advance until
 *        the run is done.
 *   POST /v1/admin/projects/:pid/ux-site-check/:runId/advance
 *        One step of the job, inside the edge time limit: capture the next
 *        pages (a Firecrawl screenshot each, copied into the ux-captures
 *        bucket at once), or score the next pages, or group the causes and
 *        close the run. Scoring and grouping go through the scorecard's own
 *        routes in this function (the same rubric, cache and budget as an
 *        upload). Resumable: the job is in ux_runs.current_progress, and a
 *        lease keeps two open tabs from taking the same pages.
 *        Answers { status, total, captured, scored, failed, step }.
 *
 * Console session only (jwtAuth): it spends the project's Firecrawl credits
 * and AI budget. Viewers cannot start one. The address must be on a host that
 * is provably the app's own (an address it set up, where its SDK or its bug
 * reports came from), so this is never a way to scrape someone else's site.
 * Signed-out pages only.
 */

import type { Context, Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { jwtAuth } from '../../_shared/auth.ts'
import { log } from '../../_shared/logger.ts'
import { logAudit } from '../../_shared/audit.ts'
import { claimTenantRateLimit } from '../../_shared/tenant-observability.ts'
import { UX_CAPTURES_BUCKET } from '../../_shared/ux-runs.ts'
import { newLocalRunId } from '../../_shared/fresh-eyes-queue.ts'
import { releaseRunBudget, reserveRunBudget, scorecardReserveUsd, UX_GROUP_CALL_RESERVE_USD, UX_SCORE_CALL_RESERVE_USD } from '../../_shared/llm-reservations.ts'
import { firecrawlMapOwnSite, firecrawlScreenshotOwnSite, resolveFirecrawl } from '../../_shared/firecrawl.ts'
import { scorecardShotPath, scorecardSurfaceKey, scorecardSurfaceRow } from '../../_shared/ux-scorecard-io.ts'
import { UX_SCORECARD_PROMPT_VERSION } from '../../_shared/ux-scorecard.ts'
import {
  allowedSiteUrl,
  newSiteCheckProgress,
  nextSiteCheckStep,
  pageKeyOfUrl,
  readSiteCheckProgress,
  SITE_CHECK_BATCH,
  SITE_CHECK_LEASE_MS,
  SITE_CHECK_MAX_PAGES,
  SITE_CHECK_VIEWPORTS,
  SiteCheckStart,
  siteCheckFacts,
  siteCheckLeased,
  siteCheckStatus,
  sitePages,
  type SiteCheckProgress,
} from '../../_shared/ux-site-check.ts'
import { callerCanAccessProject, dbError, jsonError } from '../shared.ts'
import { isOwnSiteUrl, knownSiteHosts, loadSiteAddresses, suggestSiteUrl } from '../../_shared/site-address.ts'
import { assertSafeOutboundUrl } from '../../_shared/inventory-guards.ts'

const slog = log.child('ux-site-check')
const CHECKS_PER_HOUR = 6
/** A screenshot copied into the bucket may be at most this big (the uploads' own cap). */
const SHOT_MAX_BYTES = 8 * 1024 * 1024

type Db = ReturnType<typeof getServiceClient>

async function projectName(db: Db, projectId: string): Promise<string | null> {
  const { data } = await db.from('projects').select('name').eq('id', projectId).maybeSingle()
  return ((data ?? {}) as { name?: string | null }).name ?? null
}

const canSave = (role: unknown) => role === 'owner' || role === 'admin'

export function registerUxSiteCheckRoutes(app: Hono<{ Variables: Variables }>): void {
  app.get('/v1/admin/projects/:pid/ux-site-check', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const projectId = c.req.param('pid')!
    const db = getServiceClient()
    const access = await callerCanAccessProject(c, db, userId, projectId)
    if (!access.allowed) return jsonError(c, 'FORBIDDEN', 'Not a member of this project', 403)
    const [sources, firecrawl, active] = await Promise.all([
      loadSiteAddresses(db, projectId),
      resolveFirecrawl(db, projectId).catch(() => null),
      db.from('ux_runs').select('local_run_id, status, current_progress').eq('project_id', projectId).eq('kind', 'scorecard').eq('status', 'running').order('started_at', { ascending: false }).limit(5),
    ])
    const running = ((active.data ?? []) as Array<{ local_run_id: string; status: string; current_progress: unknown }>).find((r) => readSiteCheckProgress(r.current_progress))
    return c.json({
      ok: true,
      data: {
        url: sources.stored,
        suggested: sources.stored ? null : suggestSiteUrl(sources),
        canSave: canSave(access.role),
        firecrawl: !!firecrawl,
        maxPages: SITE_CHECK_MAX_PAGES,
        perPageUsd: UX_SCORE_CALL_RESERVE_USD,
        groupUsd: UX_GROUP_CALL_RESERVE_USD,
        active: running ? { runId: running.local_run_id, status: running.status } : null,
      },
    })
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
    const { url, viewport, save } = parsed.data

    const sources = await loadSiteAddresses(db, projectId)
    // Only the app's own hosts: an address it set up, where its SDK or its reports came from. Never another site.
    if (!isOwnSiteUrl(url, knownSiteHosts(sources)) && !allowedSiteUrl(url, [sources.stored])) {
      return jsonError(c, 'SITE_NOT_SET_UP', "Mushi checks only your own app. That address is not one this app uses. Add your app's web address in Settings, General, then try again.", 400)
    }
    if (save) {
      if (!canSave(access.role)) return jsonError(c, 'FORBIDDEN', "Only an owner or admin can set the app's address.", 403)
      if (!/^https:\/\//i.test(url) || !assertSafeOutboundUrl(url, {}).ok) return jsonError(c, 'VALIDATION_ERROR', 'The address must start with https:// and be a public site.')
      const { error: saveErr } = await db.from('project_settings').upsert({ project_id: projectId, crawler_base_url: url }, { onConflict: 'project_id' })
      if (saveErr) return dbError(c, saveErr)
      await logAudit(db, projectId, userId, 'settings.updated', 'project_settings', projectId, { fields: ['crawler_base_url'], source: 'screens_site_check' }, { actorType: 'user' })
    }
    if (!(await resolveFirecrawl(db, projectId).catch(() => null))) {
      return jsonError(c, 'FIRECRAWL_NOT_CONFIGURED', 'Checking a site needs a Firecrawl key. Add one in Settings → Keys.', 409)
    }
    const rate = await claimTenantRateLimit(db, `project:${projectId}:ux_site_check`, CHECKS_PER_HOUR, 3600)
    if (!rate.allowed) return jsonError(c, 'RATE_LIMITED', `At most ${CHECKS_PER_HOUR} site checks an hour. Try again later.`, 429)

    let links: string[] = []
    try {
      // An address with a path shares its host with other apps: read more links, then keep its own (sitePages).
      links = await firecrawlMapOwnSite(db, projectId, url, { limit: new URL(url).pathname.length > 1 ? 500 : 100 })
    } catch (err) {
      // The address alone is still worth a check.
      slog.warn('site map failed; checking the address alone', { projectId, err: String(err).slice(0, 200) })
    }
    const pages = sitePages(url, links)
    if (!pages.length) return jsonError(c, 'VALIDATION_ERROR', 'No page to check at that address.')

    const now = new Date()
    const runRowId = crypto.randomUUID()
    const localRunId = newLocalRunId(now, crypto.getRandomValues(new Uint8Array(4)))
    const held = await reserveRunBudget(db, { projectId, uxRunId: runRowId, kind: 'scorecard', usd: scorecardReserveUsd(pages.length), createdBy: userId, now })
    if (!held.ok) return jsonError(c, held.code, held.message, held.status)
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
      detail: `Check my site · viewport ${vp.width}x${vp.height}`,
      env_url: url,
      captured_at: at,
      counts: { pages: pages.length, scored: 0, failed: 0, mean: null, causes: 0, prompt: UX_SCORECARD_PROMPT_VERSION },
      current_progress: newSiteCheckProgress(pages, viewport),
      started_at: at,
      finished_at: null,
      updated_at: at,
    })
    if (error) {
      await releaseRunBudget(db, runRowId)
      return dbError(c, error)
    }
    await logAudit(db, projectId, userId, 'ux_captures.uploaded', 'ux_run', localRunId, { source: 'site_check', pages: pages.length, viewport, reserved_usd: held.reservedUsd }, { actorType: 'user' })
    return c.json({ ok: true, data: { runId: localRunId, pages: pages.length, reservedUsd: held.reservedUsd } }, 201)
  })

  app.post('/v1/admin/projects/:pid/ux-site-check/:runId/advance', jwtAuth, async (c) => advance(app, c))
}

interface RunRow {
  id: string
  status: string
  start_url: string | null
  started_at: string
  updated_at: string
  current_progress: unknown
}

async function advance(app: Hono<{ Variables: Variables }>, c: Context<{ Variables: Variables }>): Promise<Response> {
  const userId = c.get('userId') as string
  const projectId = c.req.param('pid')!
  const localRunId = c.req.param('runId')!
  const db = getServiceClient()
  const access = await callerCanAccessProject(c, db, userId, projectId)
  if (!access.allowed) return jsonError(c, 'FORBIDDEN', 'Not a member of this project', 403)
  if (access.role === 'viewer') return jsonError(c, 'FORBIDDEN', 'Viewers cannot run a check.', 403)
  const { data, error } = await db.from('ux_runs').select('id, status, start_url, started_at, updated_at, current_progress').eq('project_id', projectId).eq('local_run_id', localRunId).eq('kind', 'scorecard').maybeSingle()
  if (error) return dbError(c, error)
  const run = data as RunRow | null
  const progress = run ? readSiteCheckProgress(run.current_progress) : null
  if (!run || !progress || !run.start_url) return jsonError(c, 'NOT_FOUND', 'No site check with that id in this app.', 404)
  const answer = (p: SiteCheckProgress, status: string) => c.json({ ok: true, data: { status, ...siteCheckStatus(p) } })
  if (run.status !== 'running') return answer(progress, run.status)
  const now = new Date()
  if (siteCheckLeased(progress, now)) return answer(progress, 'running')

  // Take the job: a compare-and-set on updated_at, so a second tab waits instead of repeating the step.
  const leased: SiteCheckProgress = { ...progress, leaseUntil: new Date(now.getTime() + SITE_CHECK_LEASE_MS).toISOString() }
  const { data: took, error: leaseErr } = await db.from('ux_runs').update({ current_progress: leased, updated_at: now.toISOString() }).eq('id', run.id).eq('updated_at', run.updated_at).select('id')
  if (leaseErr) return dbError(c, leaseErr)
  if (!took || !(took as unknown[]).length) return answer(progress, 'running')

  const save = async (p: SiteCheckProgress, extra: Record<string, unknown> = {}) => {
    const at = new Date().toISOString()
    await db.from('ux_runs').update({ current_progress: { ...p, leaseUntil: null }, updated_at: at, ...extra }).eq('id', run.id)
  }
  const step = nextSiteCheckStep(progress)
  const next: SiteCheckProgress = { ...progress, scored: [...progress.scored], failed: [...progress.failed] }
  try {
    if (step.step === 'capture') {
      const vp = SITE_CHECK_VIEWPORTS[progress.viewport]
      const results = await Promise.all(step.pages.map((page) => capturePage(db, { projectId, runRowId: run.id, page, siteUrl: run.start_url!, viewport: vp, mobile: progress.viewport === 'phone' })))
      results.forEach((why, i) => {
        if (why) next.failed.push({ page: step.pages[i]!, why })
      })
      next.captured += step.pages.length
      await save(next)
    } else if (step.step === 'score') {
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
          const r = await callOwn(app, c, `/v1/admin/projects/${projectId}/ux-scorecard/${localRunId}/score`, {
            facts: row.facts,
            shots: row.shots,
            app: appName,
            other_pages: labels.filter((l) => l !== row.label),
            ...(row.shotHash ? { shot_hash: row.shotHash } : {}),
          })
          if (r.ok) next.scored.push(key)
          else next.failed.push({ page: u, why: (r.message ?? 'Not reviewed.').slice(0, 300) })
        }),
      )
      await save(next)
    } else if (step.step === 'group') {
      const grouped = await callOwn(app, c, `/v1/admin/projects/${projectId}/ux-scorecard/${localRunId}/group`, {})
      const causes = grouped.ok ? (((grouped.data as { causes?: unknown[] } | null)?.causes ?? []) as unknown[]) : []
      const rows = await surfacesFor(db, run.id)
      const vp = SITE_CHECK_VIEWPORTS[progress.viewport]
      next.grouped = true
      // Close through the scorecard's own sync: it counts the run, keeps each page's shots and releases the unused budget.
      const closed = await callOwn(
        app,
        c,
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
      await save(next, closed.ok ? {} : { status: 'failed', error: `The check could not be closed: ${closed.message ?? 'failed'}`.slice(0, 1000), finished_at: new Date().toISOString() })
      if (!closed.ok) await releaseRunBudget(db, run.id)
      return answer(next, closed.ok ? 'done' : 'failed')
    } else {
      await save(next)
    }
  } catch (err) {
    // Never silent: the run ends with its reason, and gives its budget back.
    const msg = `The check stopped: ${String(err instanceof Error ? err.message : err).slice(0, 300)}`
    slog.error('site check step failed', { projectId, run: localRunId, err: msg })
    await save(next, { status: 'failed', error: msg, finished_at: new Date().toISOString() })
    await releaseRunBudget(db, run.id)
    return answer(next, 'failed')
  }
  return answer(next, 'running')
}

/** Capture one page: scrape with a screenshot, copy the picture into the bucket, save the page row. Returns why it failed, or null. */
async function capturePage(
  db: Db,
  input: { projectId: string; runRowId: string; page: string; siteUrl: string; viewport: { width: number; height: number }; mobile: boolean },
): Promise<string | null> {
  try {
    const scrape = await firecrawlScreenshotOwnSite(db, input.projectId, input.page, input.siteUrl, { ...input.viewport, mobile: input.mobile })
    const facts = siteCheckFacts({ url: input.page, title: scrape.title, markdown: scrape.markdown }, input.viewport)
    let shots: string[] = []
    if (scrape.screenshot) {
      const res = await fetch(scrape.screenshot, { signal: AbortSignal.timeout(20_000) })
      const type = res.headers.get('content-type') ?? ''
      if (!res.ok || !/^image\/(png|jpeg)/i.test(type)) return `The screenshot could not be read (${res.status}).`
      const bytes = new Uint8Array(await res.arrayBuffer())
      if (bytes.byteLength > SHOT_MAX_BYTES) return 'The screenshot is over 8 MB.'
      const name = `${scorecardSurfaceKey(facts.key)}/settled.${/jpeg/i.test(type) ? 'jpg' : 'png'}`
      const path = scorecardShotPath(input.projectId, input.runRowId, name)
      if (!path) return 'The page makes no valid screenshot name.'
      const { error } = await db.storage.from(UX_CAPTURES_BUCKET).upload(path, bytes, { contentType: type.split(';')[0], upsert: true })
      if (error) return 'The screenshot could not be stored.'
      shots = [name]
    }
    const row = { ...scorecardSurfaceRow({ facts, shots }, { projectId: input.projectId, runRowId: input.runRowId, now: new Date() }), ...(shots.length ? {} : { status: 'blocked', note: 'No screenshot.' }) }
    const { error } = await db.from('ux_surfaces').upsert(row, { onConflict: 'run_id,surface_key' })
    if (error) return 'The page could not be saved.'
    return shots.length ? null : 'No screenshot came back for this page.'
  } catch (err) {
    const m = String(err instanceof Error ? err.message : err)
    if (m === 'FIRECRAWL_DOMAIN_NOT_ALLOWED') return 'That page is not on your app.'
    if (m === 'FIRECRAWL_RATE_LIMITED') return 'Firecrawl is busy. Try again in a minute.'
    if (m === 'FIRECRAWL_AUTH_FAILED') return 'The Firecrawl key was refused.'
    return `Not captured: ${m.slice(0, 200)}`
  }
}

interface SurfaceRow {
  path: string
  label: string
  facts: unknown
  scorecard: unknown
  note: string | null
  shots: string[]
  shotHash: string | null
}

async function surfacesFor(db: Db, runRowId: string): Promise<SurfaceRow[]> {
  const { data } = await db.from('ux_surfaces').select('path, label, facts, scorecard, note, thumbs').eq('run_id', runRowId).limit(200)
  return ((data ?? []) as Array<{ path: string; label: string; facts: unknown; scorecard: unknown; note: string | null; thumbs: { scorecard?: unknown } | null }>).map((r) => {
    const shots = Array.isArray(r.thumbs?.scorecard) ? (r.thumbs!.scorecard as unknown[]).filter((n): n is string => typeof n === 'string') : []
    return { path: r.path, label: r.label, facts: r.facts, scorecard: r.scorecard, note: r.note, shots, shotHash: null }
  })
}

/**
 * Call one of the scorecard's own routes in this function, with the caller's
 * session, so the site check scores through exactly the path an upload takes
 * (auth, rubric, score cache, run budget). No network hop.
 */
async function callOwn(
  app: Hono<{ Variables: Variables }>,
  c: Context<{ Variables: Variables }>,
  path: string,
  body: unknown,
  method: 'POST' | 'PUT' = 'POST',
): Promise<{ ok: boolean; data?: unknown; message?: string }> {
  const at = c.req.path.indexOf('/v1/')
  const prefix = at > 0 ? c.req.path.slice(0, at) : ''
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  for (const h of ['authorization', 'apikey', 'x-mushi-project-id']) {
    const v = c.req.header(h)
    if (v) headers[h] = v
  }
  const res = await app.request(`${prefix}${path}`, { method, headers, body: JSON.stringify(body) })
  const json = (await res.json().catch(() => null)) as { ok?: boolean; data?: unknown; error?: { message?: string } } | null
  return { ok: res.ok && json?.ok !== false, data: json?.data, message: json?.error?.message }
}
