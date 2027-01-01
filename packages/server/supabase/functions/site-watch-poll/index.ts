// ============================================================
// site-watch-poll — read the live-site watches' finished checks and
// file broken pages as reports (ADR 0024).
//
// Trigger: pg_cron hourly at :14 (migration 20261010190000), and
//          POST {"projectId": "<uuid>"} from the api after "Check now".
// Auth:    requireServiceRoleAuth (internal only).
//
// Firecrawl loads each watch's page list on its own schedule and bills the
// project's Firecrawl key. For each active watch this function reads the
// checks finished since the last one read, oldest first, and records each
// broken page as a suspect. Then it refreshes the watch's page list (ADR
// 0059: scrape targets, every URL marked; once a day, or on a stale shape). Then it settles every watch's suspects in
// parallel: a confirm scrape on the project's own key (at most
// CONFIRM_SCRAPES_PER_RUN per run shared fairly across watches, 1 credit
// each, none on the platform env key, none that could overrun the run
// deadline) or a second failing check decides whether a suspect files
// (ADR 0029). Settling runs on every poll, so a suspect is retried hourly.
// See _shared/site-watch.ts.
//
// A watch Firecrawl could not check (no key, no credits) still gets one plain
// request to its address, so Home can say whether the site answers.
// ============================================================

import { getServiceClient } from '../_shared/db.ts'
import { log } from '../_shared/logger.ts'
import { errorForLog } from '../_shared/log-error.ts'
import { withSentry } from '../_shared/sentry.ts'
import { requireServiceRoleAuth } from '../_shared/auth.ts'
import { firecrawlMapOwnSite, resolveFirecrawl } from '../_shared/firecrawl.ts'
import { canDo, providerCannotMessage } from '../_shared/web-fetch-provider.ts'
import { queueReportClassification } from '../_shared/report-classification.ts'
import { runEdgeCanaries } from '../_shared/edge-canary.ts'
import { SITE_WATCH_SENTENCE, siteWatchFailedSentence } from '../_shared/check-outcome.ts'
import { checkFrontPage } from '../_shared/site-front-page.ts'
import { scheduleCanaryOps } from '../_shared/ops-sources.ts'
import {
  allocateConfirms,
  checkPages,
  checksToProcess,
  CONFIRM_RUN_DEADLINE_MS,
  CONFIRM_SCRAPES_PER_RUN,
  confirmScrape,
  FirecrawlMonitorError,
  listChecks,
  pendingConfirmsByWatch,
  processCheck,
  refreshWatchPages,
  resolveSameSiteRedirects,
  settleSuspects,
  type ConfirmBudget,
  type MonitorPage,
  type ProcessDeps,
} from '../_shared/site-watch.ts'

const plog = log.child('site-watch-poll')
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const deps: ProcessDeps = {
  now: () => new Date(),
  classify: (db, reportId, projectId) => queueReportClassification(db as never, reportId, projectId),
  confirmFixed: async (db, reportId, projectId) => {
    const { confirmAlreadyFixedBySiteCheck } = await import('../_shared/agent-verdict.ts')
    return confirmAlreadyFixedBySiteCheck(db as never, { reportId, projectId })
  },
}

/**
 * last_error is shown on the console card: a sentence, never a code. Every sentence comes from
 * check-outcome.ts, whose siteWatchRun tells "did not run" from "failed" for each reader.
 */
function pollErrorSentence(msg: string): string {
  if (msg === 'FIRECRAWL_AUTH_FAILED') return SITE_WATCH_SENTENCE.authRejected
  if (msg === 'FIRECRAWL_NO_CREDITS') return SITE_WATCH_SENTENCE.noCredits
  if (msg === 'FIRECRAWL_RATE_LIMITED') return SITE_WATCH_SENTENCE.rateLimited
  return SITE_WATCH_SENTENCE.unreadable
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/** Whether the watched address answers a plain request, kept beside the last check's counts. */
async function recordFrontPage(db: ReturnType<typeof getServiceClient>, w: WatchRow): Promise<void> {
  const frontPage = await checkFrontPage(w.base_url, { sleep, now: () => new Date() })
  if (!frontPage) return
  // Read again: a check read earlier in this run may have written new counts.
  const { data, error } = await db.from('site_watches').select('last_summary').eq('id', w.id).maybeSingle()
  if (error) throw new Error(`site_watches read failed: ${error.message}`)
  const counts = (data as { last_summary?: Record<string, unknown> | null } | null)?.last_summary ?? {}
  const { error: saveError } = await db.from('site_watches').update({ last_summary: { ...counts, frontPage } }).eq('id', w.id)
  if (saveError) throw new Error(`site_watches update failed: ${saveError.message}`)
}

interface WatchRow {
  id: string
  project_id: string
  base_url: string
  page_limit: number
  schedule_cron: string
  firecrawl_monitor_id: string | null
  last_check_id: string | null
}


Deno.serve(
  withSentry('site-watch-poll', async (req: Request) => {
    const runStart = Date.now()
    const authResp = requireServiceRoleAuth(req)
    if (authResp) return authResp
    const db = getServiceClient()

    let only: string | null = null
    if (req.method === 'POST') {
      const body = (await req.json().catch(() => ({}))) as { projectId?: unknown }
      if (typeof body.projectId === 'string') {
        if (!UUID_RE.test(body.projectId)) return json({ ok: false, error: 'projectId must be a uuid' }, 400)
        only = body.projectId
      }
    }

    let q = db
      .from('site_watches')
      .select('id, project_id, base_url, page_limit, schedule_cron, firecrawl_monitor_id, last_check_id')
      .eq('status', 'active')
      .not('firecrawl_monitor_id', 'is', null)
    if (only) q = q.eq('project_id', only)
    const { data: watches, error } = await q
    if (error) {
      plog.error('failed to read site watches', { err: error.message })
      return json({ ok: false, error: { code: 'WATCHES_READ_FAILED', message: 'Could not read the site watches.' } }, 500)
    }

    const results: Array<Record<string, unknown>> = []
    // Watches whose checks were read; they are settled after every watch is read.
    const ready: Array<{ w: WatchRow; line: Record<string, unknown>; confirmKey: string | null }> = []
    // Watches Firecrawl could not check this time.
    const notRun: WatchRow[] = []
    for (const w of (watches ?? []) as WatchRow[]) {
      const line: Record<string, unknown> = { projectId: w.project_id, checks: 0, filed: 0, resolved: 0, confirmScrapes: 0, dismissed: 0 }
      try {
        const fc = await resolveFirecrawl(db, w.project_id)
        if (!fc) {
          await db.from('site_watches').update({ last_error: SITE_WATCH_SENTENCE.noKey }).eq('id', w.id)
          notRun.push(w)
          results.push({ ...line, status: 'no_key' })
          continue
        }
        // A Firecrawl the person hosts has no monitors: say so, and never send its key to the cloud.
        if (fc.provider && !canDo(fc.provider, 'monitor')) {
          await db.from('site_watches').update({ last_error: providerCannotMessage('monitor') }).eq('id', w.id)
          notRun.push(w)
          results.push({ ...line, status: 'provider_cannot' })
          continue
        }
        const checks = await listChecks(fc.key, w.firecrawl_monitor_id!, 10)
        const todo = checksToProcess(checks, w.last_check_id)
        // The newest check's pages, for the page-list refresh below.
        let lastPages: MonitorPage[] | null = null
        for (const check of todo) {
          const pages = await checkPages(fc.key, w.firecrawl_monitor_id!, check.id)
          lastPages = pages
          const r = await processCheck(db, w, pages, deps, check.id)
          line.checks = (line.checks as number) + 1
          line.resolved = (line.resolved as number) + r.resolved
          await db
            .from('site_watches')
            .update({
              last_check_id: check.id,
              last_checked_at: check.finishedAt ?? new Date().toISOString(),
              last_summary: {
                ...(check.summary ?? {}),
                broken: r.broken,
                suspects: r.suspects,
                // Not checked: the site's bot protection stopped the crawl (inconclusive, never a pass).
                blocked: r.blocked,
                actualCredits: check.actualCredits ?? null,
              },
              last_error: null,
              updated_at: new Date().toISOString(),
            })
            .eq('id', w.id)
        }
        // A skipped or failed newest check is worth showing, not filing.
        const newest = checks[0]
        if (newest?.status === 'skipped_no_credits') notRun.push(w)
        if (newest && (newest.status === 'failed' || newest.status === 'skipped_no_credits')) {
          await db
            .from('site_watches')
            .update({
              last_error:
                newest.status === 'skipped_no_credits'
                  ? SITE_WATCH_SENTENCE.skippedNoCredits
                  : siteWatchFailedSentence(newest.error),
            })
            .eq('id', w.id)
        }
        // Keep the monitor on its current shape and page list (ADR 0059):
        // scrape targets, every URL marked, refreshed from the map once a day
        // (after a new check was read) or whenever the shape is stale (a crawl
        // monitor from before ADR 0059, a missing User-Agent or marker).
        // Reading results already ran; a failure here retries next poll.
        try {
          const refreshed = await refreshWatchPages(db, w, fc.key, checks, lastPages, {
            // URL discovery: renders no page, so not marked (monitor-url.ts).
            map: (baseUrl, limit) => firecrawlMapOwnSite(db, w.project_id, baseUrl, { limit }),
            // A HEAD per new page, no redirect followed: no page script runs.
            resolve: (urls) => resolveSameSiteRedirects(urls, fetch, { deadlineMs: 20_000 }),
            now: () => new Date(),
          })
          if (refreshed) {
            Object.assign(line, refreshed)
            if (refreshed.mapFailed) plog.warn('site watch map failed', { projectId: w.project_id })
          }
        } catch (err) {
          if (err instanceof FirecrawlMonitorError && err.status === 404) throw err
          plog.warn('site watch page-list refresh failed', {
            projectId: w.project_id,
            err: (err instanceof Error ? err.message : String(err)).slice(0, 300),
          })
        }
        // Confirm scrapes bill the project's own key (own or shared, ADR
        // 0023), never the platform's FIRECRAWL_API_KEY fallback.
        ready.push({ w, line, confirmKey: fc.source === 'byok' ? fc.key : null })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        const lost = err instanceof FirecrawlMonitorError && err.status === 404
        await db
          .from('site_watches')
          .update(
            lost
              ? {
                  status: 'error',
                  last_error:
                    'Firecrawl no longer finds this watch. If you switched to a key from a different Firecrawl account, ' +
                    'delete the old monitor in that account; then press Change and Save to start a new one.',
                }
              : { last_error: pollErrorSentence(msg) },
          )
          .eq('id', w.id)
        if (!lost && !notRun.includes(w)) notRun.push(w)
        plog.warn('site watch poll failed', { projectId: w.project_id, err: msg.slice(0, 300) })
        results.push({ ...line, status: 'error' })
      }
    }

    // Settle every read watch, new check or not, so a suspect left
    // unconfirmed (budget, a Firecrawl hiccup) is retried within the hour.
    // The run's confirm scrapes are shared fairly (oldest pending suspect
    // first, one per watch before any gets a second), and all watches settle
    // in parallel so every confirm can finish by the run deadline.
    const now = new Date()
    let allocation = new Map<string, number>()
    try {
      const confirmable = ready.filter((r) => r.confirmKey).map((r) => r.w)
      allocation = allocateConfirms(await pendingConfirmsByWatch(db, confirmable, now), CONFIRM_SCRAPES_PER_RUN)
    } catch (err) {
      plog.warn('site watch confirm allocation failed', { err: String(err).slice(0, 300) })
    }
    const frontPages = Promise.all(
      notRun.map((w) =>
        recordFrontPage(db, w).catch((err) => plog.warn('front page check failed', { projectId: w.project_id, err: errorForLog(err) })),
      ),
    )
    await Promise.all(
      ready.map(async ({ w, line, confirmKey }) => {
        const budget: ConfirmBudget = {
          remaining: confirmKey ? (allocation.get(w.id) ?? 0) : 0,
          deadline: runStart + CONFIRM_RUN_DEADLINE_MS,
        }
        try {
          const settled = await settleSuspects(db, w, {
            ...deps,
            confirm: (url) =>
              confirmKey ? confirmScrape(confirmKey, url) : Promise.resolve({ kind: 'unavailable', reason: 'NO_PROJECT_KEY' }),
            budget,
            canConfirm: confirmKey !== null,
          })
          results.push({ ...line, filed: settled.filed, confirmScrapes: settled.scrapes, dismissed: settled.dismissed, status: 'ok' })
        } catch (err) {
          plog.warn('site watch settle failed', { projectId: w.project_id, err: String(err).slice(0, 300) })
          results.push({ ...line, status: 'error' })
        }
      }),
    )
    await frontPages
    // Edge canaries (ADR 0061): plain no-redirect requests, no Firecrawl.
    // Only on the hourly cron pass, so runs never overlap and a fail streak
    // counts hours; "Check now" (a projectId POST) leaves them alone.
    let canaries: Record<string, unknown> | null = null
    if (!only) {
      try {
        canaries = { ...(await runEdgeCanaries(db, {
          fetch,
          now: () => new Date(),
          sleep,
          classify: deps.classify,
          // Ops hub: down / back up goes to the team's #alerts when its Slack bot is on.
          onTransition: (t) => scheduleCanaryOps(db as never, t),
        })) }
      } catch (err) {
        plog.warn('edge canaries failed', { err: String(err).slice(0, 300) })
        canaries = { error: 'edge canaries failed; the next hourly pass retries' }
      }
    }
    return json({ ok: true, data: { watches: results.length, results, canaries } })
  }),
)
