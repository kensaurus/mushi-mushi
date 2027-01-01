/**
 * FILE: site-watch.ts (api routes)
 * PURPOSE: Live-site watch (ADR 0024; monitor shape ADR 0059: a marked
 *          page list from the app's map, not a crawl). The console turns a Firecrawl
 *          monitor on or off for an app's live site, runs a check now, and
 *          reads the pages the watch found broken. The monitor runs and bills
 *          on the project's own Firecrawl key; site-watch-poll reads its
 *          results and files reports (_shared/site-watch.ts).
 *
 *   GET    /v1/admin/projects/:id/site-watch        watch, open problems, suggested URL
 *   PUT    /v1/admin/projects/:id/site-watch        { baseUrl, pageLimit } create or change
 *   POST   /v1/admin/projects/:id/site-watch/run    check now
 *   DELETE /v1/admin/projects/:id/site-watch        turn off (deletes the monitor)
 */

import type { Context, Hono } from 'npm:hono@4';
import type { Variables } from '../types.ts';
import { getServiceClient } from '../../_shared/db.ts';
import { jwtAuth } from '../../_shared/auth.ts';
import { log } from '../../_shared/logger.ts';
import { errorForLog } from '../../_shared/log-error.ts';
import { logAudit } from '../../_shared/audit.ts';
import { runInBackground } from '../../_shared/background.ts';
import { firecrawlMapOwnSite, resolveFirecrawl } from '../../_shared/firecrawl.ts';
import { canDo, providerCannotMessage } from '../../_shared/web-fetch-provider.ts';
import { siteWatchRun } from '../../_shared/check-outcome.ts';

/** A Firecrawl the person hosts has no monitors: the watch says so, and the key never goes to the cloud. */
const CANNOT_WATCH = { ok: false, error: { code: 'PROVIDER_CANNOT', message: providerCannotMessage('monitor') } } as const;
import { assertSafeOutboundUrl } from '../../_shared/inventory-guards.ts';
import {
  createMonitor,
  DEFAULT_SCHEDULE_CRON,
  deleteMonitor,
  FirecrawlMonitorError,
  getMonitor,
  liveTargetUrls,
  mapLimit,
  monitorNeedsReconcile,
  resolvePagesOutside,
  resolveSameSiteRedirects,
  runMonitor,
  sameUrlSet,
  selectWatchUrls,
  updateMonitor,
} from '../../_shared/site-watch.ts';
import { dbError, parseUuidParam, userCanAccessProject } from '../shared.ts';
import { denyViewerWrite } from '../viewer-gate.ts';

const slog = log.child('site-watch-routes');

type Ctx = Context<{ Variables: Variables }>;
type Db = ReturnType<typeof getServiceClient>;

/** Project access; for a change, viewers are refused. */
async function access(c: Ctx, db: Db, write: boolean): Promise<{ projectId: string } | { response: Response }> {
  const parsed = parseUuidParam(c);
  if (!parsed.ok) return { response: parsed.error };
  const projectId = parsed.value;
  const { allowed, role } = await userCanAccessProject(db, c.get('userId') as string, projectId);
  if (!allowed) return { response: c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found' } }, 404) };
  if (write) {
    const denied = denyViewerWrite(c, role, 'change the live-site watch');
    if (denied) return { response: denied };
  }
  return { projectId };
}

/** A Firecrawl failure as a response the console can explain. */
function firecrawlFailure(c: Ctx, err: unknown): Response {
  const msg = err instanceof Error ? err.message : String(err);
  if (msg === 'FIRECRAWL_AUTH_FAILED') {
    return c.json({ ok: false, error: { code: 'FIRECRAWL_AUTH_FAILED', message: 'Firecrawl rejected the key. Check it in Settings → AI keys.' } }, 401);
  }
  if (msg === 'FIRECRAWL_NO_CREDITS') {
    return c.json({ ok: false, error: { code: 'FIRECRAWL_NO_CREDITS', message: 'The Firecrawl account is out of credits.' } }, 402);
  }
  if (msg === 'FIRECRAWL_RATE_LIMITED') {
    return c.json({ ok: false, error: { code: 'RATE_LIMITED', message: 'Firecrawl is rate-limiting this key. Retry in a minute.' } }, 429);
  }
  slog.warn('firecrawl monitor call failed', { err: msg.slice(0, 300) });
  return c.json({ ok: false, error: { code: 'FIRECRAWL_FAILED', message: 'Firecrawl did not accept the request. Retry in a moment.' } }, 502);
}

/** assertSafeOutboundUrl's reason codes, as sentences for the console. */
function unsafeUrlSentence(reason: string | undefined): string {
  switch (reason) {
    case 'EMBEDDED_CREDENTIALS':
      return 'Remove the user name and password from the address.';
    case 'BLOCKED_PORT':
      return 'Use the standard https port; this one cannot be crawled.';
    case 'PRIVATE_HOST':
    case 'HOST_NOT_ALLOWED':
      return 'Use the public address of your live site; private and local addresses cannot be crawled.';
    default:
      return 'Enter the https:// address of your live site.';
  }
}

/** Manual "Check now" runs per app per hour. */
const RUNS_PER_HOUR = 6;

const NO_KEY = { ok: false, error: { code: 'FIRECRAWL_NOT_CONFIGURED', message: 'Add a Firecrawl key in Settings → AI keys first. A key shared with all your apps works too.' } };

/**
 * Read the new check's results shortly after "Check now" instead of waiting
 * for the hourly poll: at 60 s, and again at 140 s for a bigger site (a
 * 63-page glot.it check took 47 s). Reading twice is safe: the poll only
 * processes checks newer than the last one read.
 */
function pollSoon(projectId: string): void {
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !serviceKey) return;
  const poll = () =>
    fetch(`${supabaseUrl}/functions/v1/site-watch-poll`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${serviceKey}` },
      body: JSON.stringify({ projectId }),
    });
  runInBackground(
    (async () => {
      await new Promise((r) => setTimeout(r, 60_000));
      await poll();
      await new Promise((r) => setTimeout(r, 80_000));
      await poll();
    })(),
    'site-watch-poll-soon',
  );
}

export function registerSiteWatchRoutes(app: Hono<{ Variables: Variables }>): void {
  app.get('/v1/admin/projects/:id/site-watch', jwtAuth, async (c) => {
    const db = getServiceClient();
    const a = await access(c, db, false);
    if ('response' in a) return a.response;

    const [watchRes, pagesRes, settingsRes, mapRes, fc] = await Promise.all([
      db
        .from('site_watches')
        .select('id, base_url, page_limit, schedule_cron, status, last_checked_at, last_summary, last_error, estimated_credits_per_month, created_at')
        .eq('project_id', a.projectId)
        .maybeSingle(),
      db
        .from('site_watch_pages')
        .select('id, url, problem, status_code, detail, first_seen_at, last_seen_at, report_id')
        .eq('project_id', a.projectId)
        .is('resolved_at', null)
        // Filed findings only: a suspect seen failing once is not "broken" yet
        // (ADR 0029). The poll deployed before 0029 files rows with report_id
        // set and confirmed_at null; those are filed too.
        .or('confirmed_at.not.is.null,report_id.not.is.null')
        .order('last_seen_at', { ascending: false })
        .limit(50),
      db.from('project_settings').select('crawler_base_url').eq('project_id', a.projectId).maybeSingle(),
      db
        .from('story_map_runs')
        .select('base_url')
        .eq('project_id', a.projectId)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
      resolveFirecrawl(db, a.projectId).catch(() => null),
    ]);
    if (watchRes.error) return dbError(c, watchRes.error);
    if (pagesRes.error) return dbError(c, pagesRes.error);

    return c.json({
      ok: true,
      data: {
        // The last check as passed, failed or did not run, with its reason (check-outcome.ts, G5).
        watch: watchRes.data
          ? { ...watchRes.data, last_run: siteWatchRun(watchRes.data.last_error as string | null, watchRes.data.last_checked_at as string | null) }
          : null,
        openPages: pagesRes.data ?? [],
        suggestedUrl:
          (settingsRes.data?.crawler_base_url as string | null | undefined) ??
          (mapRes.data?.base_url as string | null | undefined) ??
          null,
        firecrawlReady: Boolean(fc),
      },
    });
  });

  app.put('/v1/admin/projects/:id/site-watch', jwtAuth, async (c) => {
    const db = getServiceClient();
    const a = await access(c, db, true);
    if ('response' in a) return a.response;

    const body = (await c.req.json().catch(() => ({}))) as { baseUrl?: unknown; pageLimit?: unknown };
    const baseUrl = typeof body.baseUrl === 'string' ? body.baseUrl.trim() : '';
    const pageLimit = typeof body.pageLimit === 'number' ? Math.floor(body.pageLimit) : 25;
    // https only: assertSafeOutboundUrl refuses http, so say so up front.
    if (!/^https:\/\//i.test(baseUrl)) {
      return c.json({ ok: false, error: { code: 'INVALID_URL', message: 'Enter the https:// address of your live site.' } }, 400);
    }
    const safe = assertSafeOutboundUrl(baseUrl, {});
    if (!safe.ok) {
      return c.json({ ok: false, error: { code: 'UNSAFE_URL', message: unsafeUrlSentence(safe.reason) } }, 400);
    }
    if (!Number.isFinite(pageLimit) || pageLimit < 1 || pageLimit > 100) {
      return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'Pages per check must be between 1 and 100.' } }, 400);
    }

    const fc = await resolveFirecrawl(db, a.projectId);
    if (!fc) return c.json(NO_KEY, 412);
    if (fc.provider && !canDo(fc.provider, 'monitor')) return c.json(CANNOT_WATCH, 409);

    const { data: project } = await db.from('projects').select('name').eq('id', a.projectId).maybeSingle();
    const { data: existing, error: readErr } = await db
      .from('site_watches')
      .select('id, firecrawl_monitor_id, schedule_cron, base_url')
      .eq('project_id', a.projectId)
      .maybeSingle();
    if (readErr) return dbError(c, readErr);

    const name = `Mushi Mushi live-site watch: ${(project?.name as string | undefined) ?? a.projectId}`;
    const scheduleCron = (existing?.schedule_cron as string | undefined) ?? DEFAULT_SCHEDULE_CRON;
    let monitorId = (existing?.firecrawl_monitor_id as string | null | undefined) ?? null;
    let estimate: number | null = null;
    // The pages the monitor loads (ADR 0059): the pages already watched on
    // the same address, then the app's map. URL discovery renders no page,
    // so the map is not marked; every listed page is (`monitorBody`). A
    // failed map still starts the watch on what it has; the daily refresh
    // after each check fills the list.
    let urls: string[] = [];
    let watchedNow: string[] = [];
    try {
      let stale = true;
      if (monitorId && existing?.base_url === baseUrl) {
        try {
          const live = await getMonitor(fc.key, monitorId);
          watchedNow = liveTargetUrls(live);
          stale = monitorNeedsReconcile(live);
        } catch (err) {
          if (!(err instanceof FirecrawlMonitorError && err.status === 404)) throw err;
          monitorId = null;
        }
      }
      const mapped = await firecrawlMapOwnSite(db, a.projectId, baseUrl, { limit: mapLimit(pageLimit) }).catch((err) => {
        slog.warn('site-watch map failed', { projectId: a.projectId, err: errorForLog(err) });
        return null;
      });
      urls = selectWatchUrls({ baseUrl, limit: pageLimit, current: watchedNow, lastPages: [], mapped });
      // New pages in the site's own spelling, so a slash redirect cannot strip
      // the marker (a HEAD, no redirect followed, no page script runs).
      const known = new Set(watchedNow);
      const fresh = urls.filter((u) => !known.has(u));
      const resolved = fresh.length > 0 ? await resolveSameSiteRedirects(fresh, fetch, { deadlineMs: 15_000 }) : [];
      const spelled = new Map(fresh.map((u, i) => [u, resolved[i] ?? u]));
      urls = urls.map((u) => spelled.get(u) ?? u);
      if (monitorId) {
        // Sending the page list resets every page's history: only when it changed.
        const send = stale || !sameUrlSet(watchedNow, urls);
        try {
          estimate = (
            await updateMonitor(fc.key, monitorId, { name, scheduleCron, status: 'active', ...(send ? { urls } : {}) })
          ).estimatedCreditsPerMonth;
          if (!send) urls = watchedNow;
        } catch (err) {
          // The monitor was deleted on Firecrawl's side: make a new one.
          if (!(err instanceof FirecrawlMonitorError && err.status === 404)) throw err;
          monitorId = null;
        }
      }
      if (!monitorId) {
        const created = await createMonitor(fc.key, { name, urls, scheduleCron });
        monitorId = created.id;
        estimate = created.estimatedCreditsPerMonth;
      }
    } catch (err) {
      return firecrawlFailure(c, err);
    }

    const row = {
      project_id: a.projectId,
      base_url: baseUrl,
      page_limit: pageLimit,
      schedule_cron: scheduleCron,
      firecrawl_monitor_id: monitorId,
      status: 'active',
      last_error: null,
      estimated_credits_per_month: estimate,
      updated_at: new Date().toISOString(),
    };
    const { error: writeErr } = existing
      ? await db.from('site_watches').update(row).eq('id', existing.id)
      : await db.from('site_watches').insert({ ...row, created_by: c.get('userId') as string });
    if (writeErr) return dbError(c, writeErr);
    // A new address: the old address's open findings will never be re-checked.
    if (existing && existing.base_url !== baseUrl) {
      await db
        .from('site_watch_pages')
        .update({ resolved_at: new Date().toISOString() })
        .eq('watch_id', existing.id)
        .is('resolved_at', null);
    } else if (existing) {
      // Pages left out of the new list are no longer checked.
      await resolvePagesOutside(db, existing.id as string, urls, new Date().toISOString()).catch((err) => {
        slog.warn('site-watch close dropped findings failed', { projectId: a.projectId, err: errorForLog(err) });
      });
    }

    await logAudit(db, a.projectId, c.get('userId') as string, 'settings.updated', 'site_watch', a.projectId, {
      baseUrl,
      pageLimit,
      pages: urls.length,
    }).catch(() => {});
    return c.json({ ok: true, data: { monitorId, estimatedCreditsPerMonth: estimate, pages: urls.length } });
  });

  app.post('/v1/admin/projects/:id/site-watch/run', jwtAuth, async (c) => {
    const db = getServiceClient();
    const a = await access(c, db, true);
    if ('response' in a) return a.response;

    const { data: watch, error } = await db
      .from('site_watches')
      .select('firecrawl_monitor_id, status')
      .eq('project_id', a.projectId)
      .maybeSingle();
    if (error) return dbError(c, error);
    if (!watch?.firecrawl_monitor_id) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Turn the watch on first.' } }, 404);
    }
    const fc = await resolveFirecrawl(db, a.projectId);
    if (!fc) return c.json(NO_KEY, 412);
    if (fc.provider && !canDo(fc.provider, 'monitor')) return c.json(CANNOT_WATCH, 409);

    // Each run spends up to page_limit Firecrawl credits on the owner's key,
    // and any member may press the button: cap runs per app. A limiter error
    // refuses the run rather than letting it through unmetered.
    const { error: rateErr } = await db.rpc('scoped_rate_limit_claim', {
      p_user_id: a.projectId,
      p_scope: 'site_watch_run',
      p_max_per_window: RUNS_PER_HOUR,
      p_window: '1 hour',
    });
    if (rateErr) {
      const limited = (rateErr.message ?? '').includes('rate_limit_exceeded');
      if (limited) c.header('Retry-After', '3600');
      if (!limited) slog.warn('site-watch run rate limit check failed', { err: errorForLog(rateErr) });
      return c.json(
        {
          ok: false,
          error: {
            code: limited ? 'RATE_LIMITED' : 'RATE_LIMIT_UNAVAILABLE',
            message: limited
              ? `This app's watch already ran ${RUNS_PER_HOUR} checks in the last hour. The daily check still runs.`
              : 'The check did not start. Retry in a moment.',
          },
        },
        limited ? 429 : 503,
      );
    }
    try {
      const { checkId } = await runMonitor(fc.key, watch.firecrawl_monitor_id as string);
      pollSoon(a.projectId);
      return c.json({ ok: true, data: { checkId } });
    } catch (err) {
      return firecrawlFailure(c, err);
    }
  });

  app.delete('/v1/admin/projects/:id/site-watch', jwtAuth, async (c) => {
    const db = getServiceClient();
    const a = await access(c, db, true);
    if ('response' in a) return a.response;

    const { data: watch, error } = await db
      .from('site_watches')
      .select('id, firecrawl_monitor_id')
      .eq('project_id', a.projectId)
      .maybeSingle();
    if (error) return dbError(c, error);
    if (!watch) return c.json({ ok: true, data: { deleted: false } });

    if (watch.firecrawl_monitor_id) {
      const fc = await resolveFirecrawl(db, a.projectId);
      // Without a key Mushi cannot stop the Firecrawl monitor, which would
      // keep crawling (and billing) daily with nothing reading it: refuse,
      // and name the monitor so it can be deleted in Firecrawl.
      if (!fc) {
        return c.json(
          {
            ok: false,
            error: {
              code: 'FIRECRAWL_NOT_CONFIGURED',
              message:
                `Mushi Mushi needs the Firecrawl key to stop the crawl. Add the key back in Settings → AI keys and turn the watch off again, ` +
                `or delete monitor ${watch.firecrawl_monitor_id} in your Firecrawl dashboard.`,
            },
          },
          412,
        );
      }
      // The key now in use belongs to the person's own server: it never goes to the cloud's monitor.
      if (fc.provider && !canDo(fc.provider, 'monitor')) {
        return c.json({ ok: false, error: { code: 'PROVIDER_CANNOT', message: `Your Firecrawl key now points to your own server, which has no monitors. Delete monitor ${watch.firecrawl_monitor_id} in your Firecrawl cloud dashboard.` } }, 409);
      }
      try {
        await deleteMonitor(fc.key, watch.firecrawl_monitor_id as string);
      } catch (err) {
        return firecrawlFailure(c, err);
      }
    }
    const { error: delErr } = await db.from('site_watches').delete().eq('id', watch.id);
    if (delErr) return dbError(c, delErr);
    await logAudit(db, a.projectId, c.get('userId') as string, 'settings.updated', 'site_watch', a.projectId, {
      turnedOff: true,
    }).catch(() => {});
    return c.json({ ok: true, data: { deleted: true } });
  });
}
