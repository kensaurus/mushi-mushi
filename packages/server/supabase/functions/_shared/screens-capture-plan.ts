/**
 * FILE: packages/server/supabase/functions/_shared/screens-capture-plan.ts
 * PURPOSE: Queue one Screens capture for a computer of the person's (ADR
 *          0079): its plan of pages (the launch screen and the routes the
 *          app's visitors opened most), its AI budget reserved first, as the
 *          console upload does, then the queued row. One open capture per app.
 *
 *          Used by `api-loop` only (Capture now, build ready). Split from
 *          screens-capture-io.ts so `api-ext`, which serves the worker's claim,
 *          does not load the scorecard rubric (its upload budget,
 *          scripts/deploy-edge-function.test.mjs).
 */

import type { getServiceClient } from './db.ts'
import { log } from './logger.ts'
import { errorForLog } from './log-error.ts'
import { ACCOUNT_GRANT_MS, newLocalRunId } from './fresh-eyes-queue.ts'
import { releaseRunBudget, reserveRunBudget, scorecardReserveUsd } from './llm-reservations.ts'
import { UX_SCORECARD_PROMPT_VERSION } from './ux-scorecard.ts'
import { captureBudgetPages, capturePagePlan, captureScreensKnown, exploreVisitorRoutes, newWebCaptureProgress, newWorkerCaptureProgress, webCaptureUrl, type ExploreBudget, type WorkerCaptureProgress } from './screens-capture-queue.ts'
import { expireQueuedCaptures, openWorkerCapture, type CaptureRunRow } from './screens-capture-io.ts'
import { canonicalRoute } from './app-sessions.ts'
import { readRows } from './paged-read.ts'

type Db = ReturnType<typeof getServiceClient>

const clog = log.child('screens-capture')
const VISITS_WINDOW_MS = 7 * 86_400_000
const VISITS_READ = 2000

/** The app's own page visits in the last 7 days, per route. Best effort: none on an error. */
export async function pageVisits(db: Db, projectId: string, now: Date): Promise<Array<{ route: string; visits: number }>> {
  const { data, error } = await readRows('session_page_views', (count) => db
    .from('session_page_views')
    .select('route', { count })
    .eq('project_id', projectId)
    .gte('ts', new Date(now.getTime() - VISITS_WINDOW_MS).toISOString())
    .order('ts', { ascending: false }), { atMost: VISITS_READ })
  if (error) {
    clog.warn('page visits unreadable; the capture takes the launch screen only', { projectId, err: errorForLog(error) })
    return []
  }
  const n = new Map<string, number>()
  // One page, one path: the console's old base path folds into its page (review r8 #30).
  for (const r of (data ?? []) as Array<{ route: string | null }>) {
    if (!r.route) continue
    const route = canonicalRoute(r.route)
    n.set(route, (n.get(route) ?? 0) + 1)
  }
  return [...n].map(([route, visits]) => ({ route, visits }))
}

/**
 * How many screens the app's last finished phone capture took (its counts.pages), or null when
 * it has none. A fix's branch capture is no Screens check and is skipped. Best effort: null on an error.
 */
export async function lastPhoneCaptureScreens(db: Db, projectId: string): Promise<number | null> {
  const { data, error } = await db
    .from('ux_runs')
    .select('counts, current_progress')
    .eq('project_id', projectId)
    .eq('kind', 'scorecard')
    .eq('platform', 'android')
    .eq('status', 'done')
    .order('started_at', { ascending: false })
    .limit(5)
  if (error) {
    clog.warn('last capture unreadable; the budget is held for the plan only', { projectId, err: errorForLog(error) })
    return null
  }
  const last = ((data ?? []) as Array<{ counts?: { pages?: unknown } | null; current_progress?: { kind?: unknown } | null }>).find((r) => r.current_progress?.kind !== 'branch_capture')
  const n = Number(last?.counts?.pages)
  return Number.isFinite(n) && n > 0 ? n : null
}

/** The path the app's web build is served under (its stored address), stripped from routes the app's WebView does not use. */
async function webBasePath(db: Db, projectId: string): Promise<string | null> {
  const { data } = await db.from('project_settings').select('crawler_base_url').eq('project_id', projectId).maybeSingle()
  const raw = (data as { crawler_base_url?: string | null } | null)?.crawler_base_url
  if (!raw) return null
  try {
    const p = new URL(raw).pathname.replace(/\/+$/, '')
    return p || null
  } catch {
    return null
  }
}

export type QueueResult =
  | { ok: true; run: CaptureRunRow; created: boolean }
  | { ok: false; code: string; message: string; status: 402 | 409 | 500 | 503 }

/**
 * Queue one capture for the app: its plan of pages (the launch screen and the
 * most visited routes), its scoring budget reserved first (ADR 0073, as the
 * console upload does), then the queued row. An open capture is answered
 * instead of a second one (the unique index settles two presses at once).
 */
export async function queueWorkerCapture(
  db: Db,
  input: { projectId: string; userId: string; repo: string; hostname: string | null; now: Date; admit?: () => Promise<boolean> },
): Promise<QueueResult | { ok: false; code: 'RATE_LIMITED'; message: string; status: 429 }> {
  await expireQueuedCaptures(db, input.projectId, input.now)
  const open = await openWorkerCapture(db, input.projectId).catch(() => null)
  if (open) return { ok: true, run: open, created: false }
  // The hourly limit counts new captures only: a press that answers the open one is free.
  if (input.admit && !(await input.admit())) return { ok: false, code: 'RATE_LIMITED', message: 'At most 6 captures an hour. Try again later.', status: 429 }
  const [visits, base, lastTaken] = await Promise.all([pageVisits(db, input.projectId, input.now), webBasePath(db, input.projectId), lastPhoneCaptureScreens(db, input.projectId).catch(() => null)])
  const pages = capturePagePlan(visits, { webBasePath: base })
  const id = crypto.randomUUID()
  const localRunId = newLocalRunId(input.now, crypto.getRandomValues(new Uint8Array(4)))
  // The budget covers the screens the app's last capture took, not only the visited routes (g17).
  const budgetPages = captureBudgetPages(pages.length, lastTaken)
  const reserve = (n: number) => reserveRunBudget(db, { projectId: input.projectId, uxRunId: id, kind: 'scorecard', usd: scorecardReserveUsd(n), createdBy: input.userId, now: input.now })
  let held = await reserve(budgetPages)
  // A month with too little left for them all still captures on the plan's budget; the rest wait for "Score the rest".
  if (!held.ok && held.status === 402 && budgetPages > pages.length) held = await reserve(pages.length)
  if (!held.ok) return { ok: false, code: held.code, message: held.message, status: held.status === 402 ? 402 : 503 }
  const at = input.now.toISOString()
  const known = captureScreensKnown(visits, { webBasePath: base })
  const progress: WorkerCaptureProgress = newWorkerCaptureProgress({ pages, repo: input.repo, hostname: input.hostname, known })
  const row = {
    id,
    project_id: input.projectId,
    local_run_id: localRunId,
    created_by: input.userId,
    requested_by: input.userId,
    kind: 'scorecard',
    mode: 'local',
    agent: 'ux-scorecard',
    model: 'server',
    status: 'queued',
    start_url: null,
    platform: 'android',
    capture_source: 'adb',
    detail: `Phone app capture${input.hostname ? ` on ${input.hostname}` : ''}`.slice(0, 300),
    counts: { pages: pages.length, scored: 0, failed: 0, mean: null, causes: 0, prompt: UX_SCORECARD_PROMPT_VERSION },
    current_progress: progress,
    started_at: at,
    finished_at: null,
    updated_at: at,
  }
  const { error } = await db.from('ux_runs').insert(row)
  if (error) {
    await releaseRunBudget(db, id)
    if ((error as { code?: string }).code === '23505') {
      const raced = await openWorkerCapture(db, input.projectId).catch(() => null)
      if (raced) return { ok: true, run: raced, created: false }
    }
    clog.warn('capture not queued', { projectId: input.projectId, err: errorForLog(error) })
    return { ok: false, code: 'DB_ERROR', message: 'The capture could not be queued. Try again in a minute.', status: 500 }
  }
  return { ok: true, run: { id, local_run_id: localRunId, project_id: input.projectId, status: 'queued', started_at: at, error: null, claim_id: null, current_progress: progress }, created: true }
}

/** The app's saved web address (Settings, General), or null when it has none or it cannot be opened in a browser. */
export async function savedWebAddress(db: Db, projectId: string): Promise<string | null> {
  const { data } = await db.from('project_settings').select('crawler_base_url').eq('project_id', projectId).maybeSingle()
  return webCaptureUrl((data as { crawler_base_url?: string | null } | null)?.crawler_base_url ?? null)
}

/**
 * Queue one check of the website's signed-in pages for a computer of the
 * person's (ADR 0110): the pages are the address and the routes the app's
 * visitors opened most, its scoring budget reserved first, then the queued
 * row. `grantAccount`: the person may let the computer sign in with a test
 * account (an owner or admin of an app with test accounts on); the claim
 * checks it again and makes the account then, never here. One open capture
 * per app, phone or web.
 */
export async function queueWebCapture(
  db: Db,
  input: {
    projectId: string
    userId: string
    url: string
    viewport: { width: number; height: number }
    device: string
    hostname: string | null
    grantAccount: boolean
    now: Date
    admit?: () => Promise<boolean>
    /**
     * Explore the app as a persona (ADR 0137) instead of the planned pages: the
     * worker that takes 'screens_explore' maps every page it can reach and the
     * states they open. Its scoring budget is held for the plan's pages; the
     * rest of what it photographs waits for "Score the rest".
     */
    explore?: { budget: ExploreBudget; persona: { id: string; label: string; locale: string } | null } | null
  },
): Promise<QueueResult | { ok: false; code: 'RATE_LIMITED'; message: string; status: 429 }> {
  await expireQueuedCaptures(db, input.projectId, input.now)
  const open = await openWorkerCapture(db, input.projectId).catch(() => null)
  if (open) return { ok: true, run: open, created: false }
  if (input.admit && !(await input.admit())) return { ok: false, code: 'RATE_LIMITED', message: 'At most 6 checks an hour. Try again later.', status: 429 }
  const base = (() => {
    const p = new URL(input.url).pathname.replace(/\/+$/, '')
    return p || null
  })()
  const visits = await pageVisits(db, input.projectId, input.now)
  const pages = capturePagePlan(visits, { webBasePath: base }).map((x) => (x.path === null ? { ...x, label: 'Start page' } : x))
  const id = crypto.randomUUID()
  const localRunId = newLocalRunId(input.now, crypto.getRandomValues(new Uint8Array(4)))
  const held = await reserveRunBudget(db, { projectId: input.projectId, uxRunId: id, kind: 'scorecard', usd: scorecardReserveUsd(pages.length), createdBy: input.userId, now: input.now })
  if (!held.ok) return { ok: false, code: held.code, message: held.message, status: held.status === 402 ? 402 : 503 }
  const at = input.now.toISOString()
  const explore = input.explore ? { budget: input.explore.budget, persona: input.explore.persona, visitorRoutes: exploreVisitorRoutes(visits, { webBasePath: base }) } : null
  const progress: WorkerCaptureProgress = newWebCaptureProgress({ pages, url: input.url, viewport: input.viewport, hostname: input.hostname, known: captureScreensKnown(visits, { webBasePath: base }), explore })
  const row = {
    id,
    project_id: input.projectId,
    local_run_id: localRunId,
    created_by: input.userId,
    requested_by: input.userId,
    kind: 'scorecard',
    mode: 'local',
    agent: 'ux-scorecard',
    model: 'server',
    status: 'queued',
    start_url: input.url,
    platform: 'web',
    capture_source: 'playwright',
    device: input.device,
    detail: `${explore ? `Exploring your app${explore.persona ? ` as ${explore.persona.label}` : ''}` : 'Signed-in pages'}${input.hostname ? ` on ${input.hostname}` : ''}`.slice(0, 300),
    counts: { pages: pages.length, scored: 0, failed: 0, mean: null, causes: 0, prompt: UX_SCORECARD_PROMPT_VERSION },
    current_progress: progress,
    // The same grant a first-time user test uses (ADR 0073): only the person's own computer, within 2 hours.
    account_granted_by: input.grantAccount ? input.userId : null,
    account_grant_until: input.grantAccount ? new Date(input.now.getTime() + ACCOUNT_GRANT_MS).toISOString() : null,
    started_at: at,
    finished_at: null,
    updated_at: at,
  }
  const { error } = await db.from('ux_runs').insert(row)
  if (error) {
    await releaseRunBudget(db, id)
    if ((error as { code?: string }).code === '23505') {
      const raced = await openWorkerCapture(db, input.projectId).catch(() => null)
      if (raced) return { ok: true, run: raced, created: false }
    }
    clog.warn('signed-in check not queued', { projectId: input.projectId, err: errorForLog(error) })
    return { ok: false, code: 'DB_ERROR', message: 'The check could not be queued. Try again in a minute.', status: 500 }
  }
  return { ok: true, run: { id, local_run_id: localRunId, project_id: input.projectId, status: 'queued', started_at: at, error: null, claim_id: null, current_progress: progress }, created: true }
}
