/**
 * FILE: packages/server/supabase/functions/api/routes/firecrawl-levers.ts
 * PURPOSE: One read for the /credits Firecrawl table (console `FirecrawlLevers`):
 *          each app's live-site watch, site audit (with its open finding count)
 *          and search ranks, instead of three requests per app. Served by
 *          `api-repo` (deploy size limit; `api` forwards this path).
 *
 *   GET /v1/admin/firecrawl-levers[?projectIds=a,b]   every app the caller reaches, or just those named
 *
 * Each row has the shape the three per-app routes (site-watch.ts,
 * site-audit.ts, search-rank.ts) give together, reading with the same
 * columns; the audit's findings come back as a count, not the rows. A row
 * that cannot be read carries `error` and does not fail the others.
 */

import type { Hono } from 'npm:hono@4';
import type { Variables } from '../types.ts';
import { getServiceClient } from '../../_shared/db.ts';
import { jwtAuth } from '../../_shared/auth.ts';
import { resolveFirecrawl } from '../../_shared/firecrawl.ts';
import { siteWatchRun } from '../../_shared/check-outcome.ts';
import { callerCanAccessProjects, enumerateAccessibleProjectIds } from '../shared.ts';
import { isUuid } from '../ids.ts';

const MAX_APPS = 100;
const HISTORY_POINTS = 8;
const WATCH_COLUMNS = 'project_id, id, base_url, page_limit, schedule_cron, status, last_checked_at, last_summary, last_error, estimated_credits_per_month, created_at';
const AUDIT_COLUMNS = 'project_id, id, enabled, base_url, page_limit, cadence_days, next_run_at, batch_id, batch_started_at, last_run_at, last_summary, last_error';
const KEYWORD_COLUMNS = 'id, project_id, query, country, target, last_rank, last_top, last_checked_at, last_error';

type Row = Record<string, unknown> & { project_id: string };

function byProject<T extends { project_id: string }>(rows: T[] | null | undefined): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const r of rows ?? []) out.set(r.project_id, [...(out.get(r.project_id) ?? []), r]);
  return out;
}

function withoutProject<T extends { project_id: string }>(row: T | undefined): Omit<T, 'project_id'> | null {
  if (!row) return null;
  const { project_id: _drop, ...rest } = row;
  return rest;
}

export function registerFirecrawlLeversRoutes(app: Hono<{ Variables: Variables }>): void {
  app.get('/v1/admin/firecrawl-levers', jwtAuth, async (c) => {
    const db = getServiceClient();
    const userId = c.get('userId') as string;
    const asked = (c.req.query('projectIds') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    if (asked.length > MAX_APPS || asked.some((id) => !isUuid(id))) {
      return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: `projectIds takes up to ${MAX_APPS} app ids` } }, 400);
    }
    let ids: string[];
    if (asked.length > 0) {
      const access = await callerCanAccessProjects(c, db, userId, asked);
      ids = [...new Set(asked)].filter((id) => access.get(id)?.allowed);
    } else {
      ids = (await enumerateAccessibleProjectIds(c, db, userId)).slice(0, MAX_APPS);
    }
    if (ids.length === 0) return c.json({ ok: true, data: { apps: [] } });

    const [watchRes, auditRes, settingsRes, mapRes, kwRes] = await Promise.all([
      db.from('site_watches').select(WATCH_COLUMNS).in('project_id', ids),
      db.from('site_audits').select(AUDIT_COLUMNS).in('project_id', ids),
      db.from('project_settings').select('project_id, crawler_base_url').in('project_id', ids),
      db.from('story_map_runs').select('project_id, base_url').in('project_id', ids).order('created_at', { ascending: false }).limit(ids.length * 5),
      db.from('search_rank_keywords').select(KEYWORD_COLUMNS).in('project_id', ids).order('created_at', { ascending: true }),
    ]);

    const watches = new Map((watchRes.data as Row[] | null ?? []).map((r) => [r.project_id, r]));
    const audits = new Map((auditRes.data as Row[] | null ?? []).map((r) => [r.project_id, r]));
    const crawlerUrls = new Map((settingsRes.data as Row[] | null ?? []).map((r) => [r.project_id, r.crawler_base_url as string | null]));
    const mapUrls = new Map<string, string>();
    for (const r of (mapRes.data as Row[] | null) ?? []) if (!mapUrls.has(r.project_id) && r.base_url) mapUrls.set(r.project_id, r.base_url as string);
    const keywords = byProject(kwRes.data as Row[] | null);

    const auditIds = [...audits.values()].map((a) => a.id as string);
    const keywordIds = [...keywords.values()].flat().map((k) => k.id as string);
    const [findingsRes, historyRes] = await Promise.all([
      auditIds.length
        ? db.from('site_audit_findings').select('audit_id').in('audit_id', auditIds).is('resolved_at', null)
        : Promise.resolve({ data: [], error: null }),
      keywordIds.length
        ? db.from('search_rank_history').select('keyword_id, checked_at, rank').in('keyword_id', keywordIds).order('checked_at', { ascending: false }).limit(keywordIds.length * HISTORY_POINTS)
        : Promise.resolve({ data: [], error: null }),
    ]);
    const findingCount = new Map<string, number>();
    for (const f of (findingsRes.data as Array<{ audit_id: string }> | null) ?? []) findingCount.set(f.audit_id, (findingCount.get(f.audit_id) ?? 0) + 1);
    const history = new Map<string, Array<{ at: string; rank: number | null }>>();
    for (const h of (historyRes.data as Array<{ keyword_id: string; checked_at: string; rank: number | null }> | null) ?? []) {
      const list = history.get(h.keyword_id) ?? [];
      if (list.length < HISTORY_POINTS) history.set(h.keyword_id, [...list, { at: h.checked_at, rank: h.rank }]);
    }

    const apps = await Promise.all(ids.map(async (projectId) => {
      const watch = withoutProject(watches.get(projectId));
      const audit = audits.get(projectId);
      const target = ((watches.get(projectId)?.base_url ?? audit?.base_url) as string | undefined)?.replace(/^https?:\/\//, '').replace(/\/$/, '') ?? null;
      return {
        projectId,
        watch: watch ? { ...watch, last_run: siteWatchRun(watch.last_error as string | null, watch.last_checked_at as string | null) } : null,
        suggestedUrl: crawlerUrls.get(projectId) ?? mapUrls.get(projectId) ?? null,
        firecrawlReady: Boolean(await resolveFirecrawl(db, projectId).catch(() => null)),
        audit: withoutProject(audit),
        auditFindings: audit ? (findingCount.get(audit.id as string) ?? 0) : 0,
        ranks: (keywords.get(projectId) ?? []).map((k) => ({ ...withoutProject(k), history: history.get(k.id as string) ?? [] })),
        rankTarget: target,
        ...(watchRes.error ? { error: 'Could not read' } : {}),
      };
    }));
    return c.json({ ok: true, data: { apps } });
  });
}
