/**
 * FILE: packages/server/supabase/functions/api/routes/firecrawl-apps.ts
 * PURPOSE: One read for the Firecrawl table on /credits: per app its live-site watch (ADR 0024), its
 *          site audit (ADR 0040) and its search ranks. The page asked three routes per app, so ten apps
 *          were thirty requests. Served by `api-repo` (the one with room);
 *          `api` forwards the path.
 *
 *   GET /v1/admin/firecrawl/apps               every app of the active team that the person can open
 *   GET /v1/admin/firecrawl/apps?project_id=   one of them, after a change to it
 *
 * The values are those of GET …/site-watch, …/site-audit and …/search-ranks. A part that could not be
 * read is named in `failed`, so the page never shows it as switched off.
 */

import type { Hono } from 'npm:hono@4';
import type { Variables } from '../types.ts';
import { getServiceClient } from '../../_shared/db.ts';
import { jwtAuth } from '../../_shared/auth.ts';
import { log } from '../../_shared/logger.ts';
import { errorForLog } from '../../_shared/log-error.ts';
import { siteWatchRun } from '../../_shared/check-outcome.ts';
import { mapWithConcurrency } from '../../_shared/concurrency.ts';
import { resolveFirecrawl } from '../../_shared/firecrawl.ts';
import { enumerateAccessibleProjectIds } from '../shared.ts';

const slog = log.child('firecrawl-apps');

type Db = ReturnType<typeof getServiceClient>;
type Part = 'watch' | 'audit' | 'ranks';

/** Apps read at the same time. */
const APPS_AT_ONCE = 5;
/** GET …/search-ranks reads this many checks per keyword; the table needs the last two (the rank and its move). */
const HISTORY_READ = 8;
const HISTORY_SHOWN = 2;

/** What a query answered, or a throw that names the part. */
function read<T>(res: { data: T; error: { message: string } | null }): T {
  if (res.error) throw new Error(res.error.message);
  return res.data;
}

async function watchPart(db: Db, projectId: string) {
  const [watchRes, settingsRes, mapRes] = await Promise.all([
    db
      .from('site_watches')
      .select('id, base_url, page_limit, schedule_cron, status, last_checked_at, last_summary, last_error, estimated_credits_per_month, created_at')
      .eq('project_id', projectId)
      .maybeSingle(),
    db.from('project_settings').select('crawler_base_url').eq('project_id', projectId).maybeSingle(),
    db.from('story_map_runs').select('base_url').eq('project_id', projectId).order('created_at', { ascending: false }).limit(1).maybeSingle(),
  ]);
  const watch = read(watchRes);
  return {
    watch: watch ? { ...watch, last_run: siteWatchRun(watch.last_error as string | null, watch.last_checked_at as string | null) } : null,
    suggestedUrl: (settingsRes.data?.crawler_base_url as string | null | undefined) ?? (mapRes.data?.base_url as string | null | undefined) ?? null,
  };
}

async function auditPart(db: Db, projectId: string) {
  const audit = read(
    await db
      .from('site_audits')
      .select('id, enabled, base_url, page_limit, cadence_days, next_run_at, batch_id, batch_started_at, last_run_at, last_summary, last_error')
      .eq('project_id', projectId)
      .maybeSingle(),
  );
  if (!audit) return { audit: null, auditFindings: 0 };
  const { count, error } = await db.from('site_audit_findings').select('id', { count: 'exact', head: true }).eq('audit_id', audit.id).is('resolved_at', null);
  if (error) throw new Error(error.message);
  return { audit, auditFindings: count ?? 0 };
}

async function ranksPart(db: Db, projectId: string) {
  const keywords = (read(
    await db
      .from('search_rank_keywords')
      .select('id, query, country, target, last_rank, last_top, last_checked_at, last_error')
      .eq('project_id', projectId)
      .order('created_at', { ascending: true }),
  ) ?? []) as Array<{ id: string }>;
  if (keywords.length === 0) return { ranks: [] };
  const history = (read(
    await db
      .from('search_rank_history')
      .select('keyword_id, checked_at, rank')
      .in('keyword_id', keywords.map((k) => k.id))
      .order('checked_at', { ascending: false })
      .limit(keywords.length * HISTORY_READ),
  ) ?? []) as Array<{ keyword_id: string; checked_at: string; rank: number | null }>;
  return {
    ranks: keywords.map((k) => ({
      ...k,
      history: history.filter((h) => h.keyword_id === k.id).slice(0, HISTORY_SHOWN).map((h) => ({ at: h.checked_at, rank: h.rank })),
    })),
  };
}

async function readApp(db: Db, projectId: string) {
  const failed: Part[] = [];
  const part = <T>(name: Part, p: Promise<T>, empty: T): Promise<T> =>
    p.catch((err: unknown) => {
      failed.push(name);
      slog.warn('part not read', { projectId, part: name, err: errorForLog(err) });
      return empty;
    });
  const [w, a, r, key] = await Promise.all([
    part('watch', watchPart(db, projectId), { watch: null, suggestedUrl: null }),
    part('audit', auditPart(db, projectId), { audit: null, auditFindings: 0 }),
    part('ranks', ranksPart(db, projectId), { ranks: [] }),
    resolveFirecrawl(db, projectId).catch(() => null),
  ]);
  const site = (w.watch?.base_url as string | undefined) ?? (a.audit?.base_url as string | undefined) ?? null;
  return {
    projectId,
    ...w,
    ...a,
    ...r,
    // The address to look for in search results, as GET …/search-ranks derives it.
    rankTarget: site ? site.replace(/^https?:\/\//, '').replace(/\/$/, '') : null,
    firecrawlReady: Boolean(key),
    failed,
  };
}

export function registerFirecrawlAppsRoutes(app: Hono<{ Variables: Variables }>): void {
  app.get('/v1/admin/firecrawl/apps', jwtAuth, async (c) => {
    const db = getServiceClient();
    // The list GET /v1/admin/projects shows: this person's apps in the active team.
    let ids = await enumerateAccessibleProjectIds(c, db, c.get('userId') as string);
    const one = c.req.query('project_id');
    if (one) {
      ids = ids.filter((id) => id === one);
      if (ids.length === 0) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found' } }, 404);
    }
    return c.json({ ok: true, data: { apps: await mapWithConcurrency(ids, APPS_AT_ONCE, (id) => readApp(db, id)) } });
  });
}
