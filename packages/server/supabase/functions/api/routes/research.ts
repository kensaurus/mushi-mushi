/**
 * FILE: packages/server/supabase/functions/api/routes/research.ts
 * PURPOSE: The Research page: manual web research through Firecrawl. A search is saved as a
 *          session with its snippets, and a snippet can be attached to a report as evidence.
 *          Served by `api-repo` since 2026-12-14 (api was 254 bytes under its upload budget);
 *          `api` forwards these paths, so the URLs did not change. Moved out of
 *          settings-research.ts unchanged.
 */

import type { Hono } from 'npm:hono@4';
import type { Variables } from '../types.ts';
import { getServiceClient } from '../../_shared/db.ts';
import { log } from '../../_shared/logger.ts';
import { jwtAuth } from '../../_shared/auth.ts';
import { logAudit } from '../../_shared/audit.ts';
import { dbError, resolveOwnedProject, callerProjectIds } from '../shared.ts';
import { keyOwnerFilter, ownKeysFirst } from '../../_shared/byok-scope.ts';
import { isRunnableByokPoolState } from '../../_shared/byok-validation.ts';
import { appKeyOwner } from './byok-key-guards.ts';

export function registerResearchRoutes(app: Hono<{ Variables: Variables }>): void {
  // ============================================================
  // Research page admin endpoints
  //
  // Manual web research powered by Firecrawl. Admin types a query, we hit
  // Firecrawl, persist the session + snippets, and let the user attach any
  // snippet to a specific report as triage evidence.
  // ============================================================

  app.post('/v1/admin/research/search', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const body = (await c.req.json().catch(() => ({}))) as {
      query?: string;
      domains?: string[];
      limit?: number;
    };
    const query = typeof body.query === 'string' ? body.query.trim() : '';
    if (query.length < 2 || query.length > 500) {
      return c.json(
        {
          ok: false,
          error: { code: 'BAD_QUERY', message: 'Query must be between 2 and 500 characters.' },
        },
        400,
      );
    }

    const db = getServiceClient();
    const resolvedProject = await resolveOwnedProject(c, db, userId);
    if ('response' in resolvedProject) return resolvedProject.response;
    const project = resolvedProject.project;

    const { firecrawlSearch } = await import('../../_shared/firecrawl.ts');

    let results: Array<{ url: string; title: string; snippet: string; markdown?: string }> = [];
    let errCode: string | null = null;
    try {
      results = await firecrawlSearch(db, project.id, query, {
        domains: Array.isArray(body.domains)
          ? body.domains.filter((d): d is string => typeof d === 'string')
          : undefined,
        limit: typeof body.limit === 'number' ? body.limit : 5,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === 'FIRECRAWL_NOT_CONFIGURED') {
        return c.json(
          {
            ok: false,
            error: {
              code: 'FIRECRAWL_NOT_CONFIGURED',
              message: 'Add a Firecrawl API key in Settings → BYOK first.',
            },
          },
          412,
        );
      }
      if (msg === 'FIRECRAWL_AUTH_FAILED') {
        return c.json(
          {
            ok: false,
            error: {
              code: 'FIRECRAWL_AUTH_FAILED',
              message: 'Firecrawl rejected the key. Check Settings → BYOK.',
            },
          },
          401,
        );
      }
      if (msg === 'FIRECRAWL_RATE_LIMITED') {
        return c.json(
          {
            ok: false,
            error: { code: 'RATE_LIMITED', message: 'Firecrawl rate-limited. Try again shortly.' },
          },
          429,
        );
      }
      errCode = msg;
      log.warn('research search failed', { projectId: project.id, error: msg });
      return c.json({ ok: false, error: { code: 'SEARCH_FAILED', message: msg } }, 502);
    }

    const { data: session, error: sErr } = await db
      .from('research_sessions')
      .insert({
        project_id: project.id,
        query,
        mode: 'search',
        domains: Array.isArray(body.domains) ? body.domains : [],
        result_count: results.length,
        created_by: userId,
      })
      .select('id, created_at')
      .single();

    if (sErr || !session) {
      return dbError(c, sErr ?? { message: 'Failed to persist session' });
    }

    if (results.length > 0) {
      await db.from('research_snippets').insert(
        results.map((r) => ({
          session_id: session.id,
          project_id: project.id,
          url: r.url,
          title: r.title,
          snippet: r.snippet,
          markdown: r.markdown ?? null,
        })),
      );
    }

    await logAudit(db, project.id, userId, 'settings.updated', 'research', session.id, {
      query: query.slice(0, 120),
      results: results.length,
    }).catch(() => {});

    const { data: snippets } = await db
      .from('research_snippets')
      .select('id, url, title, snippet, attached_to_report_id')
      .eq('session_id', session.id)
      .order('created_at', { ascending: true });

    return c.json({
      ok: true,
      data: {
        sessionId: session.id,
        createdAt: session.created_at,
        query,
        results: snippets ?? [],
        errCode,
      },
    });
  });

  app.get('/v1/admin/research/stats', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();

    const empty = {
      hasAnyProject: false,
      projectId: null as string | null,
      projectName: null as string | null,
      projectCount: 0,
      sessions: 0,
      snippets: 0,
      attached: 0,
      unattachedSnippets: 0,
      lastSessionAt: null as string | null,
      daysSinceLastSearch: null as number | null,
      firecrawlConfigured: false,
      firecrawlReady: false,
      firecrawlTestStatus: null as string | null,
      firecrawlKeyHint: null as string | null,
      allowedDomainsCount: 0,
      maxPagesPerCall: 5,
      topPriority: 'no_project' as
        | 'no_project'
        | 'firecrawl_not_configured'
        | 'firecrawl_auth_failed'
        | 'firecrawl_error'
        | 'firecrawl_untested'
        | 'ready_no_sessions'
        | 'unattached_snippets'
        | 'healthy',
      topPriorityLabel: null as string | null,
      topPriorityTo: null as string | null,
    };

    const projectIds = await callerProjectIds(c, db, userId);
    if (projectIds.length === 0) {
      return c.json({ ok: true, data: empty });
    }

    const resolvedProject = await resolveOwnedProject(c, db, userId, {
      noProjectResponse: () =>
        c.json({
          ok: true,
          data: { ...empty, hasAnyProject: true, projectCount: projectIds.length },
        }),
    });
    if ('response' in resolvedProject) return resolvedProject.response;
    const project = resolvedProject.project;
    const pid = project.id;

    const [
      { count: sessionCount },
      { count: snippetCount },
      { count: attachedCount },
      { data: lastSessionRow },
      { data: settingsRow },
      { data: pooledFirecrawlRows },
      { data: latestUnattachedRow },
    ] = await Promise.all([
      db
        .from('research_sessions')
        .select('id', { count: 'exact', head: true })
        .eq('project_id', pid),
      db
        .from('research_snippets')
        .select('id', { count: 'exact', head: true })
        .eq('project_id', pid),
      db
        .from('research_snippets')
        .select('id', { count: 'exact', head: true })
        .eq('project_id', pid)
        .not('attached_to_report_id', 'is', null),
      db
        .from('research_sessions')
        .select('created_at')
        .eq('project_id', pid)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
      db
        .from('project_settings')
        .select(
          'byok_firecrawl_key_ref, byok_firecrawl_key_hint, byok_firecrawl_test_status, firecrawl_allowed_domains, firecrawl_max_pages_per_call',
        )
        .eq('project_id', pid)
        .maybeSingle(),
      db
        .from('byok_keys')
        .select('key_hint, test_status, status, cooldown_until, priority, project_id, organization_id')
        // The project's own keys, its organization's shared ones (ADR 0023)
        // and its organization owners' universal ones (ADR 0031).
        .or(keyOwnerFilter(await appKeyOwner(db, project)))
        .eq('provider_slug', 'firecrawl')
        .order('priority', { ascending: true })
        .order('created_at', { ascending: true }),
      // The session holding the newest unattached snippet: "Attach evidence"
      // opens it, instead of an empty Search tab.
      db
        .from('research_snippets')
        .select('session_id')
        .eq('project_id', pid)
        .is('attached_to_report_id', null)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);

    const sessions = sessionCount ?? 0;
    const latestUnattachedSessionId = (latestUnattachedRow?.session_id as string | null) ?? null;
    const snippets = snippetCount ?? 0;
    const attached = attachedCount ?? 0;
    const unattachedSnippets = Math.max(0, snippets - attached);
    const lastSessionAt = (lastSessionRow?.created_at as string | null) ?? null;
    const daysSinceLastSearch = lastSessionAt
      ? Math.floor((Date.now() - new Date(lastSessionAt).getTime()) / (24 * 60 * 60 * 1000))
      : null;

    // The app's own key first, then its organization's shared one (ADR 0023).
    const poolRows = ownKeysFirst((pooledFirecrawlRows ?? []) as Array<{
      key_hint: string | null;
      test_status: 'ok' | 'error_auth' | 'error_network' | 'error_quota' | null;
      status: 'pending_validation' | 'active' | 'disabled' | 'quota_exhausted' | 'auth_failed';
      cooldown_until: string | null;
      project_id: string | null;
      priority: number | null;
    }>);
    const runnablePoolRow = poolRows.find((row) => isRunnableByokPoolState(row)) ?? null;
    const diagnosticPoolRow = runnablePoolRow ?? poolRows[0] ?? null;
    const legacyConfigured = Boolean(settingsRow?.byok_firecrawl_key_ref);
    const legacyTestStatus = (settingsRow?.byok_firecrawl_test_status as string | null) ?? null;
    const legacyReady = legacyConfigured && legacyTestStatus === 'ok';
    const firecrawlConfigured = poolRows.length > 0 || legacyConfigured;
    const firecrawlReady = Boolean(runnablePoolRow || legacyReady);
    const firecrawlTestStatus =
      (runnablePoolRow?.test_status as string | null) ??
      (legacyReady ? legacyTestStatus : null) ??
      (diagnosticPoolRow?.test_status as string | null) ??
      legacyTestStatus;
    const firecrawlKeyHint =
      (runnablePoolRow?.key_hint as string | null) ??
      (legacyReady ? (settingsRow?.byok_firecrawl_key_hint as string | null) : null) ??
      (diagnosticPoolRow?.key_hint as string | null) ??
      (settingsRow?.byok_firecrawl_key_hint as string | null) ??
      '';
    const allowedDomains = (settingsRow?.firecrawl_allowed_domains as string[] | null) ?? [];
    const maxPagesPerCall = (settingsRow?.firecrawl_max_pages_per_call as number | null) ?? 5;

    let topPriority = empty.topPriority;
    let topPriorityLabel: string | null = null;
    let topPriorityTo: string | null = null;

    if (!firecrawlConfigured) {
      topPriority = 'firecrawl_not_configured';
      topPriorityLabel =
        'Add a BYOK Firecrawl API key in Settings → Firecrawl before running web research.';
      topPriorityTo = '/settings?tab=byok#key-firecrawl';
    } else if (firecrawlTestStatus === 'error_auth') {
      topPriority = 'firecrawl_auth_failed';
      topPriorityLabel = `Firecrawl rejected key ${firecrawlKeyHint} — re-test in Settings.`;
      topPriorityTo = '/settings?tab=byok#key-firecrawl';
    } else if (firecrawlTestStatus && firecrawlTestStatus !== 'ok') {
      topPriority = 'firecrawl_error';
      topPriorityLabel = `Firecrawl test status: ${firecrawlTestStatus} — fix connectivity or quota in Settings.`;
      topPriorityTo = '/settings?tab=byok#key-firecrawl';
    } else if (firecrawlConfigured && !firecrawlTestStatus) {
      topPriority = 'firecrawl_untested';
      topPriorityLabel = 'Key saved but not tested — run Test connection in Settings → Firecrawl.';
      topPriorityTo = '/settings?tab=byok#key-firecrawl';
    } else if (sessions === 0) {
      topPriority = 'ready_no_sessions';
      topPriorityLabel = `Firecrawl ready · ${allowedDomains.length} allowed domain${allowedDomains.length === 1 ? '' : 's'} · run your first search.`;
      topPriorityTo = '/research?tab=search';
    } else if (unattachedSnippets > 0) {
      topPriority = 'unattached_snippets';
      topPriorityLabel = `${unattachedSnippets} snippet${unattachedSnippets === 1 ? '' : 's'} not attached to reports — open the search and attach each to its report.`;
      topPriorityTo = latestUnattachedSessionId
        ? `/research?tab=search&session=${encodeURIComponent(latestUnattachedSessionId)}`
        : '/research?tab=history';
    } else {
      topPriority = 'healthy';
      topPriorityLabel = `${sessions} session${sessions === 1 ? '' : 's'} · ${attached} attached · last search ${daysSinceLastSearch ?? 0}d ago.`;
      topPriorityTo = '/research?tab=history';
    }

    return c.json({
      ok: true,
      data: {
        hasAnyProject: true,
        projectId: pid,
        projectName: project.name ?? null,
        projectCount: projectIds.length,
        sessions,
        snippets,
        attached,
        unattachedSnippets,
        latestUnattachedSessionId,
        lastSessionAt,
        daysSinceLastSearch,
        firecrawlConfigured,
        firecrawlReady,
        firecrawlTestStatus,
        firecrawlKeyHint: firecrawlKeyHint || null,
        allowedDomainsCount: allowedDomains.length,
        maxPagesPerCall,
        topPriority,
        topPriorityLabel,
        topPriorityTo,
      },
    });
  });

  app.get('/v1/admin/research/sessions', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const limit = Math.min(parseInt(c.req.query('limit') ?? '20', 10), 100);
    const db = getServiceClient();
    const resolvedProject = await resolveOwnedProject(c, db, userId, {
      noProjectResponse: () => c.json({ ok: true, data: { sessions: [] } }),
    });
    if ('response' in resolvedProject) return resolvedProject.response;
    const project = resolvedProject.project;

    const { data: sessions, error } = await db
      .from('research_sessions')
      .select('id, query, mode, result_count, created_at, created_by')
      .eq('project_id', project.id)
      .order('created_at', { ascending: false })
      .limit(limit);

    if (error) return dbError(c, error);
    return c.json({ ok: true, data: { sessions: sessions ?? [] } });
  });

  app.get('/v1/admin/research/sessions/:id', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const sessionId = c.req.param('id')!;
    const db = getServiceClient();
    const resolvedProject = await resolveOwnedProject(c, db, userId);
    if ('response' in resolvedProject) return resolvedProject.response;
    const project = resolvedProject.project;

    const { data: session, error: sErr } = await db
      .from('research_sessions')
      .select('id, query, mode, domains, result_count, created_at')
      .eq('id', sessionId)
      .eq('project_id', project.id)
      .maybeSingle();
    if (sErr) return dbError(c, sErr);
    if (!session) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Not found, or not yours to see.' } }, 404);

    const { data: snippets } = await db
      .from('research_snippets')
      .select('id, url, title, snippet, attached_to_report_id, attached_at')
      .eq('session_id', session.id)
      .order('created_at', { ascending: true });

    return c.json({ ok: true, data: { session, snippets: snippets ?? [] } });
  });

  app.post('/v1/admin/research/snippets/:id/attach', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const snippetId = c.req.param('id')!;
    const body = (await c.req.json().catch(() => ({}))) as { reportId?: string };
    const reportId = typeof body.reportId === 'string' ? body.reportId : '';
    if (!reportId) {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: 'reportId is required' } },
        400,
      );
    }

    const db = getServiceClient();
    const resolvedProject = await resolveOwnedProject(c, db, userId);
    if ('response' in resolvedProject) return resolvedProject.response;
    const project = resolvedProject.project;

    const { data: report } = await db
      .from('reports')
      .select('id')
      .eq('id', reportId)
      .eq('project_id', project.id)
      .maybeSingle();
    if (!report) return c.json({ ok: false, error: { code: 'REPORT_NOT_FOUND', message: 'Report not found.' } }, 404);

    const { error } = await db
      .from('research_snippets')
      .update({
        attached_to_report_id: reportId,
        attached_at: new Date().toISOString(),
        attached_by: userId,
      })
      .eq('id', snippetId)
      .eq('project_id', project.id);

    if (error) return dbError(c, error);

    await logAudit(db, project.id, userId, 'report.triaged', 'research_snippet', snippetId, {
      reportId,
    }).catch(() => {});
    return c.json({ ok: true });
  });
}
