import type { Context, Hono } from 'npm:hono@4';
import type { Variables } from '../types.ts';
import { getServiceClient } from '../../_shared/db.ts';
import { jwtAuth, adminOrApiKey } from '../../_shared/auth.ts';
import { dbError, callerProjectIds, isProjectAdmin, requireProjectAdmin, resolveOwnedProject } from '../shared.ts';
import { loadLlmWindowStats } from '../../_shared/llm-window-stats.ts';
import { log } from '../../_shared/logger.ts';
import { logAudit } from '../../_shared/audit.ts';
import { triggerClassification } from '../helpers.ts';
import { recoverStranded, recoverSummary } from '../queue-actions.ts';
import { jobKey, loadScheduledJobs, scheduledJobCounts, type CatalogJob } from '../../_shared/scheduled-jobs.ts';
import { isOperatorUser } from '../../_shared/operator-gate.ts';

export function registerHealthRoutes(app: Hono<{ Variables: Variables }>): void {
  // ============================================================
  // Admin: telemetry & operational health
  // ============================================================

  // ============================================================
  // GET /v1/admin/integrations/health
  //
  // Returns the latest health check result for every configured BYOK
  // channel (Sentry, GitHub, LangFuse, etc.) for projects the caller
  // owns. Orchestrators (LangGraph, OpenAI Agents, CrewAI) can poll
  // this before dispatching a fix to fail-fast on broken channels rather
  // than burning LLM budget and time only to fail at the last step.
  //
  // Response shape:
  //   {
  //     ok: true,
  //     data: {
  //       channels: Array<{
  //         projectId: string
  //         kind: string           // e.g. "sentry", "github", "langfuse"
  //         status: "ok" | "degraded" | "error" | "unknown"
  //         latencyMs: number | null
  //         checkedAt: string      // ISO timestamp
  //         detail: string | null
  //       }>
  //       staleSince: string | null  // ISO — oldest check timestamp, null if no data
  //       summary: "healthy" | "degraded" | "error"
  //     }
  //   }
  // ============================================================
  app.get('/v1/admin/integrations/health', adminOrApiKey({ scope: 'mcp:read' }), async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const projectIds = await callerProjectIds(c, db, userId);
    if (projectIds.length === 0) {
      return c.json({ ok: true, data: { channels: [], staleSince: null, summary: 'healthy' } });
    }

    // Optional filter: ?projectId=<uuid> to scope to a single project.
    const filterProjectId = c.req.query('projectId');
    const scopedIds =
      filterProjectId && projectIds.includes(filterProjectId) ? [filterProjectId] : projectIds;

    // Return the most recent health row per (project_id, kind).
    // We use a subquery in JS since Supabase JS client doesn't expose
    // DISTINCT ON directly — we fetch the last 200 rows and dedupe in memory.
    const { data: rows, error } = await db
      .from('integration_health_history')
      .select('project_id, kind, status, latency_ms, checked_at, message, source')
      .in('project_id', scopedIds)
      .order('checked_at', { ascending: false })
      .limit(500);

    if (error) {
      return c.json({ ok: false, error: { code: 'DB_ERROR', message: error.message } }, 500);
    }

    // Dedupe: keep only the newest row per (project_id, kind).
    const seen = new Set<string>();
    const channels: Array<{
      projectId: string;
      kind: string;
      status: string;
      latencyMs: number | null;
      checkedAt: string;
      message: string | null;
      source: string | null;
    }> = [];
    for (const row of rows ?? []) {
      const key = `${row.project_id}:${row.kind}`;
      if (seen.has(key)) continue;
      seen.add(key);
      channels.push({
        projectId: row.project_id,
        kind: row.kind,
        status: row.status ?? 'unknown',
        latencyMs: row.latency_ms ?? null,
        checkedAt: row.checked_at,
        message: row.message ?? null,
        source: row.source ?? null,
      });
    }

    const staleSince =
      channels.length > 0
        ? channels.reduce(
            (min, c) => (c.checkedAt < min ? c.checkedAt : min),
            channels[0].checkedAt,
          )
        : null;

    const hasError = channels.some((ch) => ch.status === 'error');
    const hasDegraded = channels.some((ch) => ch.status === 'degraded');
    const summary = hasError ? 'error' : hasDegraded ? 'degraded' : 'healthy';

    return c.json({ ok: true, data: { channels, staleSince, summary } });
  });

  // GET /v1/admin/health/stats — posture banner + HEALTH SNAPSHOT.
  app.get('/v1/admin/health/stats', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const windowParam = c.req.query('window') ?? '24h';
    const windowMs: Record<string, number> = {
      '1h': 60 * 60 * 1000,
      '24h': 24 * 60 * 60 * 1000,
      '7d': 7 * 24 * 60 * 60 * 1000,
    };
    const ms = windowMs[windowParam] ?? windowMs['24h'];

    const empty = {
      hasAnyProject: false,
      projectId: null as string | null,
      projectName: null as string | null,
      projectCount: 0,
      window: windowParam,
      totalCalls: 0,
      errorRatePct: 0,
      fallbackRatePct: 0,
      avgLatencyMs: 0,
      p95LatencyMs: 0,
      cronJobCount: 3,
      cronHealthyCount: 0,
      cronErrorCount: 0,
      cronStaleCount: 0,
      cronWarnCount: 0,
      redCount: 0,
      amberCount: 0,
      lastLlmCallAt: null as string | null,
      topPriority: 'no_project' as
        | 'no_project'
        | 'llm_errors'
        | 'cron_error'
        | 'llm_fallbacks'
        | 'cron_stale'
        | 'idle'
        | 'cron_warn'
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
    const activeProject = resolvedProject.project;
    const pid = activeProject.id;

    const since = new Date(Date.now() - ms).toISOString();
    const KNOWN_JOBS = ['judge-batch', 'intelligence-report', 'data-retention'] as const;
    // Minutes between runs, matching cron.job. judge-batch runs nightly (14 3 * * *);
    // at 60 it read as overdue every day from 06:14 UTC.
    const EXPECTED_CADENCE_MIN: Record<string, number> = {
      'judge-batch': 60 * 24,
      'intelligence-report': 60 * 24 * 7,
      'data-retention': 60 * 24,
    };

    const [llmStats, cronRes, lastCallRes, jobViews] = await Promise.all([
      // Exact window totals (was: newest 500 rows, counted as the total).
      loadLlmWindowStats(db, [pid], since).catch((err: unknown) => err as Error),
      // Latest row per job (migration 20260923000000). The previous read —
      // the 100 most recent rows overall — spans ~40 minutes because three
      // jobs run every minute, so judge-batch, intelligence-report and
      // data-retention never appeared and were counted as stale: a false
      // "3 scheduled jobs missed their expected run time" warning on the
      // dashboard while all three ran on schedule.
      db
        .from('cron_runs_latest')
        .select('job_name, status, started_at')
        .in('job_name', [...KNOWN_JOBS]),
      db
        .from('llm_invocations')
        .select('created_at')
        .eq('project_id', pid)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
      // Every job in the pg_cron catalog, one status each (_shared/scheduled-jobs.ts). The
      // three KNOWN_JOBS below only stand in when the catalog cannot be read.
      loadScheduledJobs(db),
    ]);

    if (llmStats instanceof Error) {
      log.error('health/stats: llm totals failed', { projectId: pid, err: llmStats.message });
      return c.json(
        { ok: false, error: { code: 'DB_ERROR', message: 'Could not count AI calls for this project. Retry in a moment.' } },
        500,
      );
    }
    const { totalCalls, errorRatePct, fallbackRatePct, avgLatencyMs, p95LatencyMs, latencyExact } = llmStats;

    const cronRows = cronRes.data ?? [];
    const now = Date.now();
    let cronErrorCount = 0;
    let cronStaleCount = 0;
    let cronWarnCount = 0;
    let cronHealthyCount = 0;

    let cronJobCount: number = KNOWN_JOBS.length;
    if (jobViews) {
      // The banner counts what the Scheduled jobs list shows (2026-12-05: it counted three jobs
      // and said OK while the catalog held 79). Failed or stopped → red; late or unanswered → amber.
      const counts = scheduledJobCounts(jobViews);
      cronJobCount = counts.total;
      cronHealthyCount = counts.ok;
      cronErrorCount = counts.failed;
      cronStaleCount = counts.needsLook;
    }
    for (const job of jobViews ? [] : KNOWN_JOBS) {
      const jobRuns = cronRows.filter((r) => r.job_name === job);
      const lastRun = jobRuns[0];
      const lastStatus = lastRun?.status ?? null;
      if (lastStatus === 'error') {
        cronErrorCount += 1;
        continue;
      }
      const lastRunIso = lastRun?.started_at ?? null;
      if (!lastRunIso) {
        cronStaleCount += 1;
        continue;
      }
      const ageMin = Math.max(0, Math.round((now - new Date(lastRunIso).getTime()) / 60_000));
      const expected = EXPECTED_CADENCE_MIN[job] ?? 60 * 24;
      if (ageMin > expected * 3) cronStaleCount += 1;
      else if (ageMin > expected) cronWarnCount += 1;
      else cronHealthyCount += 1;
    }

    const redCount = (errorRatePct > 5 ? 1 : 0) + cronErrorCount;
    const amberCount = (fallbackRatePct > 10 ? 1 : 0) + cronWarnCount + cronStaleCount;

    let topPriority = empty.topPriority;
    let topPriorityLabel: string | null = null;
    let topPriorityTo: string | null = null;
    const scoped = (path: string) =>
      `${path}${path.includes('?') ? '&' : '?'}project=${encodeURIComponent(pid)}`;

    if (errorRatePct > 5) {
      topPriority = 'llm_errors';
      topPriorityLabel = `${errorRatePct}% of AI calls failed recently. Check your API keys in Settings or inspect the failing model on the LLM tab.`;
      topPriorityTo = scoped('/health?tab=llm');
    } else if (cronErrorCount > 0) {
      topPriority = 'cron_error';
      topPriorityLabel =
        cronErrorCount === 1
          ? 'A scheduled background job failed. Open Cron to see which job broke and when it last ran.'
          : `${cronErrorCount} scheduled jobs failed. Open Cron to see which jobs broke and when they last ran.`;
      topPriorityTo = scoped('/health?tab=cron');
    } else if (fallbackRatePct > 10) {
      topPriority = 'llm_fallbacks';
      topPriorityLabel = `${fallbackRatePct}% of AI calls used the backup model — your primary provider may be rate-limiting.`;
      topPriorityTo = scoped('/health?tab=llm');
    } else if (cronStaleCount > 0) {
      topPriority = 'cron_stale';
      topPriorityLabel =
        cronStaleCount === 1
          ? 'A scheduled job needs a look: it is late, not in the scheduler, or its last call got no answer. Open Cron to see which one.'
          : `${cronStaleCount} scheduled jobs need a look: late, not in the scheduler, or no answer. Open Cron to see which ones.`;
      topPriorityTo = scoped('/health?tab=cron');
    } else if (totalCalls === 0) {
      topPriority = 'idle';
      topPriorityLabel = `No AI activity in the last ${windowParam} — send a test report from Setup to verify routing.`;
      topPriorityTo = scoped('/onboarding?tab=verify');
    } else if (cronWarnCount > 0) {
      topPriority = 'cron_warn';
      topPriorityLabel =
        cronWarnCount === 1
          ? 'One scheduled job is running late — not yet blocking the pipeline.'
          : `${cronWarnCount} scheduled jobs are running late — not yet blocking the pipeline.`;
      topPriorityTo = scoped('/health?tab=cron');
    } else {
      topPriority = 'healthy';
      topPriorityLabel = `${totalCalls} LLM calls · ${errorRatePct}% errors · ${fallbackRatePct}% fallbacks — all systems nominal.`;
      topPriorityTo = scoped('/health?tab=activity');
    }

    return c.json({
      ok: true,
      data: {
        hasAnyProject: true,
        projectId: pid,
        projectName: activeProject.name ?? null,
        projectCount: projectIds.length,
        window: windowParam,
        totalCalls,
        errorRatePct,
        fallbackRatePct,
        avgLatencyMs,
        p95LatencyMs,
        // False while latency is computed from the newest calls only.
        latencyExact,
        cronJobCount,
        cronHealthyCount,
        cronErrorCount,
        cronStaleCount,
        cronWarnCount,
        redCount,
        amberCount,
        lastLlmCallAt: lastCallRes.data?.created_at ?? null,
        // Trigger now (POST /health/cron/:job/trigger) is owner/admin only.
        canRunJobs: isProjectAdmin(activeProject),
        topPriority,
        topPriorityLabel,
        topPriorityTo,
      },
    });
  });

  app.get('/v1/admin/health/llm', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const projectIds = await callerProjectIds(c, db, userId);

    const windowParam = c.req.query('window') ?? '24h';
    const windowMs: Record<string, number> = {
      '1h': 60 * 60 * 1000,
      '24h': 24 * 60 * 60 * 1000,
      '7d': 7 * 24 * 60 * 60 * 1000,
    };
    const ms = windowMs[windowParam] ?? windowMs['24h'];

    if (projectIds.length === 0) {
      return c.json({
        ok: true,
        data: {
          window: windowParam,
          totalCalls: 0,
          fallbacks: 0,
          fallbackRate: 0,
          errors: 0,
          errorRate: 0,
          avgLatencyMs: 0,
          p95LatencyMs: 0,
          byModel: {},
          byFunction: {},
          recent: [],
        },
      });
    }

    const since = new Date(Date.now() - ms).toISOString();
    const { data: invocations } = await db
      .from('llm_invocations')
      .select(
        'function_name, used_model, primary_model, fallback_used, status, latency_ms, input_tokens, output_tokens, cost_usd, created_at, langfuse_trace_id, report_id, key_source',
      )
      .in('project_id', projectIds)
      .gte('created_at', since)
      .order('created_at', { ascending: false })
      .limit(500);

    const rows = invocations ?? [];
    // Window totals are exact (same helper as /health/stats); the per-model
    // and per-function breakdowns below cover the newest `rows.length` calls.
    let totals;
    try {
      totals = await loadLlmWindowStats(db, projectIds, since);
    } catch (err) {
      log.error('health/llm: llm totals failed', { err: err instanceof Error ? err.message : String(err) });
      return c.json(
        { ok: false, error: { code: 'DB_ERROR', message: 'Could not count AI calls. Retry in a moment.' } },
        500,
      );
    }
    const totalCalls = totals.totalCalls;
    const fallbacks = totals.fallbacks;
    const errors = totals.errors;
    const avgLatency = totals.avgLatencyMs;
    const p95Latency = totals.p95LatencyMs;

    const byModel: Record<string, { calls: number; errors: number; tokens: number }> = {};
    const byFunction: Record<
      string,
      {
        calls: number;
        errors: number;
        fallbacks: number;
        avgLatencyMs: number;
        p95LatencyMs: number;
        /** Priced spend only. */
        costUsd: number;
        /** Calls with no price in the shared catalog (cost_usd NULL), counted, not added as $0. */
        unpricedCalls: number;
        lastFailureAt: string | null;
      }
    > = {};
    const fnLatency: Record<string, number[]> = {};
    for (const r of rows) {
      const modelKey = r.used_model;
      byModel[modelKey] ??= { calls: 0, errors: 0, tokens: 0 };
      byModel[modelKey].calls += 1;
      if (r.status !== 'success') byModel[modelKey].errors += 1;
      byModel[modelKey].tokens += (r.input_tokens ?? 0) + (r.output_tokens ?? 0);

      const fnKey = r.function_name;
      byFunction[fnKey] ??= {
        calls: 0,
        errors: 0,
        fallbacks: 0,
        avgLatencyMs: 0,
        p95LatencyMs: 0,
        costUsd: 0,
        unpricedCalls: 0,
        lastFailureAt: null,
      };
      const fnAgg = byFunction[fnKey];
      fnAgg.calls += 1;
      if (r.status !== 'success') {
        fnAgg.errors += 1;
        // Track the most recent failure timestamp so the FE can render
        // "last failure 12m ago" without a second query.
        if (!fnAgg.lastFailureAt || r.created_at > fnAgg.lastFailureAt) {
          fnAgg.lastFailureAt = r.created_at as string;
        }
      }
      if (r.fallback_used) fnAgg.fallbacks += 1;
      // The persisted cost_usd, priced at write time from the shared catalog.
      // NULL is unpriced: counted, never re-priced or added as $0.
      if (r.cost_usd != null) fnAgg.costUsd += Number(r.cost_usd);
      else fnAgg.unpricedCalls += 1;
      fnLatency[fnKey] ??= [];
      fnLatency[fnKey].push(r.latency_ms ?? 0);
    }
    for (const fn of Object.keys(byFunction)) {
      const arr = fnLatency[fn].slice().sort((a, b) => a - b);
      byFunction[fn].avgLatencyMs =
        arr.length > 0 ? Math.round(arr.reduce((s, v) => s + v, 0) / arr.length) : 0;
      byFunction[fn].p95LatencyMs =
        arr.length > 0 ? (arr[Math.min(arr.length - 1, Math.floor(arr.length * 0.95))] ?? 0) : 0;
      byFunction[fn].costUsd = Math.round(byFunction[fn].costUsd * 10000) / 10000;
    }

    return c.json({
      ok: true,
      data: {
        window: windowParam,
        totalCalls,
        fallbacks,
        fallbackRate: totalCalls > 0 ? fallbacks / totalCalls : 0,
        errors,
        errorRate: totalCalls > 0 ? errors / totalCalls : 0,
        avgLatencyMs: avgLatency,
        p95LatencyMs: p95Latency,
        latencyExact: totals.latencyExact,
        byModel,
        byFunction,
        // The breakdowns cover the newest `breakdownCalls` of `totalCalls`.
        breakdownCalls: rows.length,
        recent: rows.slice(0, 100),
      },
    });
  });

  app.get('/v1/admin/health/cron', jwtAuth, async (c) => {
    const db = getServiceClient();
    // Two reads. `cron_runs_latest` (one row per job_name, migration
    // 20260923000000) is the source of truth for lastRun / lastStatus /
    // staleness. The 100 most recent rows overall feed the success-rate and
    // duration aggregates plus the `recent` list. The latter alone used to
    // drive everything, and because three jobs run every minute that window
    // is ~40 minutes — judge-batch (nightly), intelligence-report (weekly)
    // and data-retention (daily) never made it in and the console reported
    // all three as "never run" while they ran on schedule.
    // Scheduled jobs run for every app. Only the platform operator gets the run rows (with their
    // messages and metadata) and the job catalog; anyone else gets each job's health from the
    // columns that make it (the console then lists its known jobs from byJob).
    const operator = isOperatorUser(c.get('userId') as string | undefined);
    const [{ data: latestRows }, { data: runs }, jobs, { data: recentRows }] = await Promise.all([
      db.from('cron_runs_latest').select('job_name, status, started_at'),
      db.from('cron_runs').select('job_name, status, started_at, duration_ms').order('started_at', { ascending: false }).limit(100),
      // Every scheduled job in the pg_cron catalog with one status word, its last run and the
      // reason (_shared/scheduled-jobs.ts). null = the catalog could not be read.
      operator ? loadScheduledJobs(db) : Promise.resolve(undefined),
      operator
        ? db.from('cron_runs').select('*').order('started_at', { ascending: false }).limit(30)
        : Promise.resolve({ data: null }),
    ]);

    const byJob: Record<
      string,
      {
        lastRun: string | null;
        lastStatus: string | null;
        successRate: number;
        avgDurationMs: number;
        runs: number;
        /** Minutes since last run; null when the job has never executed. */
        stalenessMinutes: number | null;
        /** Staleness tier for the UI: `ok` (within expected cadence),
         *  `warn` (up to 3x expected), `stale` (beyond 3x), `never` (no run on record). */
        staleness: 'ok' | 'warn' | 'stale' | 'never';
      }
    > = {};

    // Expected cadences in minutes. Any job we don't know about defaults to
    // 24h (day-scale), which keeps the probe conservative for new crons.
    // Minutes between runs; judge-batch is nightly (see the stats route above).
    const EXPECTED_CADENCE_MIN: Record<string, number> = {
      'judge-batch': 60 * 24,
      'intelligence-report': 60 * 24 * 7,
      'data-retention': 60 * 24,
      'pipeline-recovery': 5,
      'repo-indexer': 60 * 24,
      'seer-poller': 15,
      'ci-sync': 60,
    };
    // Jobs whose pg_cron tick calls them only when there is work
    // (migration 20261111091825_cron_edge_work_gates). A quiet day writes no
    // cron_runs row, which is health, not staleness.
    const ON_DEMAND_JOBS = new Set(['plugin-dispatch-retry', 'qa-story-runner']);
    const now = Date.now();
    const rowsOrEmpty = runs ?? [];

    // Seed every job from its latest row first, so a job absent from the
    // recent window still reports its real lastRun instead of `never`.
    for (const r of latestRows ?? []) {
      byJob[r.job_name] = {
        lastRun: r.started_at,
        lastStatus: r.status,
        successRate: r.status === 'success' ? 1 : 0,
        avgDurationMs: 0,
        runs: 0,
        stalenessMinutes: null,
        staleness: 'never',
      };
    }

    for (const r of rowsOrEmpty) {
      byJob[r.job_name] ??= {
        lastRun: null,
        lastStatus: null,
        successRate: 0,
        avgDurationMs: 0,
        runs: 0,
        stalenessMinutes: null,
        staleness: 'never',
      };
      const j = byJob[r.job_name];
      if (!j.lastRun) {
        j.lastRun = r.started_at;
        j.lastStatus = r.status;
      }
      j.runs += 1;
    }
    for (const job of Object.keys(byJob)) {
      const jobRuns = rowsOrEmpty.filter((r) => r.job_name === job);
      const successes = jobRuns.filter((r) => r.status === 'success').length;
      // A job outside the recent window only has its seeded latest-run
      // status; keep that rather than reporting a 0% success rate.
      if (jobRuns.length > 0) byJob[job].successRate = successes / jobRuns.length;
      const durations = jobRuns.map((r) => r.duration_ms ?? 0).filter((d) => d > 0);
      byJob[job].avgDurationMs =
        durations.length > 0
          ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length)
          : 0;
      // Staleness: how long since the most recent run compared to the
      // expected cadence. This lets the UI surface "judge-batch hasn't run
      // in 6h" without every page having to hard-code cadences.
      const lastRunIso = byJob[job].lastRun;
      if (lastRunIso) {
        const ageMin = Math.max(0, Math.round((now - new Date(lastRunIso).getTime()) / 60_000));
        const expected = EXPECTED_CADENCE_MIN[job] ?? 60 * 24;
        byJob[job].stalenessMinutes = ageMin;
        byJob[job].staleness = ON_DEMAND_JOBS.has(job)
          ? 'ok'
          : ageMin <= expected ? 'ok' : ageMin <= expected * 3 ? 'warn' : 'stale';
      }
    }

    // Trigger now for any job that calls an edge function: the platform operator only, since
    // most jobs run for every app (POST /health/cron/:job/trigger).
    if (!operator) return c.json({ ok: true, data: { byJob, canRunAnyJob: false } });
    return c.json({ ok: true, data: { byJob, jobs, recent: recentRows ?? [], canRunAnyJob: true } });
  });

  // Wave T.5.8a: unified chart-annotation feed. Reads the admin_chart_events
  // view (deploys, non-success cron ticks, BYOK rotations) within the
  // requested window and kind filter. Output is capped at 200 events to
  // keep the overlay snappy on long time ranges; UIs can narrow the
  // window or `kinds` filter to see more.
  app.get('/v1/admin/chart-events', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const url = new URL(c.req.url);
    const projectIdRaw = url.searchParams.get('project_id');
    const from = url.searchParams.get('from');
    const to = url.searchParams.get('to');
    const kindsParam = url.searchParams.get('kinds');
    const allowedKinds = new Set(['deploy', 'cron', 'byok']);
    const kinds = (kindsParam ?? 'deploy,cron,byok')
      .split(',')
      .map((k) => k.trim())
      .filter((k) => allowedKinds.has(k));
    if (kinds.length === 0) {
      return c.json(
        {
          ok: false,
          error: { code: 'INVALID_INPUT', message: 'kinds[] must include one of deploy/cron/byok' },
        },
        400,
      );
    }

    // Authorization: scope strictly to projects this user owns. The service
    // client bypasses RLS, and `admin_chart_events` is `SECURITY INVOKER` so
    // RLS only protects callers who use the user JWT — which we do not. We
    // therefore enforce ownership ourselves by computing the accessible
    // project ids (Teams v1: owner OR org-member OR project-member) and
    // filtering with `.in('project_id', ...)`. Global rows (cron ticks with
    // NULL project_id) are still surfaced because they don't belong to any
    // specific tenant.
    const db = getServiceClient();
    const ownedIds = await callerProjectIds(c, db, userId);

    // Validate the optional caller-supplied `project_id` filter as a UUID
    // before threading it into the query — both to reject obvious garbage
    // and to defuse PostgREST `.or()` filter-string injection (commas /
    // dots in a raw value can broaden the filter beyond ownership).
    const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    let projectFilter: string[] | null = null;
    if (projectIdRaw) {
      if (!UUID_RE.test(projectIdRaw)) {
        return c.json(
          { ok: false, error: { code: 'INVALID_INPUT', message: 'project_id must be a UUID' } },
          400,
        );
      }
      if (!ownedIds.includes(projectIdRaw)) {
        return c.json(
          { ok: false, error: { code: 'FORBIDDEN', message: 'Not your project' } },
          403,
        );
      }
      projectFilter = [projectIdRaw];
    } else {
      projectFilter = ownedIds;
    }

    let query = db
      .from('admin_chart_events')
      .select('occurred_at, kind, label, href, project_id')
      .in('kind', kinds)
      .order('occurred_at', { ascending: false })
      .limit(200);
    if (from) query = query.gte('occurred_at', from);
    if (to) query = query.lte('occurred_at', to);
    // Owned rows OR globally-scoped rows (project_id IS NULL — deploy /
    // cron events that aren't tenant-specific). When the user owns no
    // projects, only the global rows are visible.
    if (projectFilter.length > 0) {
      const idList = projectFilter.map((id) => `"${id}"`).join(',');
      query = query.or(`project_id.in.(${idList}),project_id.is.null`);
    } else {
      query = query.is('project_id', null);
    }

    const { data, error } = await query;
    if (error) return dbError(c, error);

    return c.json({
      ok: true,
      data: {
        events: (data ?? []).map((e) => ({
          occurred_at: e.occurred_at,
          kind: e.kind,
          label: e.label,
          href: e.href ?? null,
          project_id: e.project_id ?? null,
        })),
      },
    });
  });

  app.post('/v1/admin/health/cron/:job/trigger', jwtAuth, async (c) => {
    const job = c.req.param('job')!;
    const allowed = ['judge-batch', 'intelligence-report', 'pipeline-recovery'] as const;
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    if (!allowed.includes(job as (typeof allowed)[number])) return runAnyJob(c, db, userId, job);
    const resolvedProject = await resolveOwnedProject(c, db, userId);
    if ('response' in resolvedProject) return resolvedProject.response;
    const project = resolvedProject.project;
    // These jobs spend LLM budget, so running one by hand is owner/admin work.
    const forbidden = requireProjectAdmin(c, project, 'Only organization owners and admins can run jobs by hand.');
    if (forbidden) return forbidden;

    // pipeline-recovery is a pg_cron SQL function (recover_stranded_pipeline),
    // not an edge function, and it recovers every tenant. By hand it runs the
    // same recovery as the queue's "Recover stranded", for this app only. No
    // cron_runs row: the doctor reads that job's freshness, and a manual run
    // must not make a skipping cron look healthy.
    if (job === 'pipeline-recovery') {
      const recovered = await recoverStranded(db, [project.id], triggerClassification, new Date());
      await logAudit(db, project.id, userId, 'settings.updated', 'queue', undefined, {
        kind: 'recover_stranded',
        trigger: 'health',
        reports: recovered.reports,
        queue: recovered.queue,
        reconciled: recovered.reconciled,
      }).catch(() => {});
      return c.json({
        ok: true,
        data: {
          reports: recovered.reports,
          queue: recovered.queue,
          reconciled: recovered.reconciled,
          message: recoverSummary(recovered),
        },
      });
    }

    const res = await fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/${job}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ projectId: project.id, trigger: 'manual' }),
    });
    const result = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      // This used to answer 200 `{ ok: false, data }` with no error, so the
      // console could only say "Request failed". Say what the job said.
      const upstream = result.error as { message?: unknown } | string | undefined;
      const said =
        typeof upstream === 'string'
          ? upstream
          : typeof upstream?.message === 'string'
            ? upstream.message
            : typeof result.message === 'string'
              ? result.message
              : '';
      log.warn('manual cron trigger failed', { job, status: res.status, said: said.slice(0, 300) });
      return c.json(
        {
          ok: false,
          error: {
            code: 'JOB_FAILED',
            message: `${job} did not run (it answered HTTP ${res.status})${said ? `: ${said.slice(0, 200)}` : ''}. Retry in a minute; if it keeps failing, check the job's logs.`,
          },
        },
        502,
      );
    }
    return c.json({ ok: true, data: result.data ?? result });
  });
}

/**
 * Trigger now for any scheduled job that calls an edge function (2026-12-06, release 8). Most
 * jobs run for every app, so only the platform operator may: an app's owner gets 403. The job
 * runs as its schedule would, with `trigger: 'manual'`, and the run is audited.
 */
async function runAnyJob(c: Context<{ Variables: Variables }>, db: ReturnType<typeof getServiceClient>, userId: string, job: string) {
  if (!isOperatorUser(userId)) {
    return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Only the Mushi Mushi operator can run a job for every app by hand.' } }, 403);
  }
  const { data, error } = await db.rpc('mushi_scheduled_jobs');
  if (error) return dbError(c, error);
  const found = ((data ?? []) as CatalogJob[]).find((j) => j.jobname === job || jobKey(j.jobname) === job);
  if (!found) return c.json({ ok: false, error: { code: 'UNKNOWN_JOB', message: `Unknown job: ${job}` } }, 400);
  if (!found.target || !/^[a-z0-9-]+$/.test(found.target)) {
    return c.json({ ok: false, error: { code: 'NOT_AN_HTTP_JOB', message: `${found.jobname} runs inside the database, not as an edge function: it cannot be run by hand here.` } }, 400);
  }
  const resolved = await resolveOwnedProject(c, db, userId);
  const auditProject = 'response' in resolved ? null : resolved.project.id;
  const res = await fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/${found.target}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')}`, 'Content-Type': 'application/json', 'X-Mushi-Internal': 'cron' },
    body: JSON.stringify({ trigger: 'manual' }),
  }).catch(() => null);
  if (auditProject) {
    await logAudit(db, auditProject, userId, 'cron_job.run_now', 'cron_job', found.jobname, {
      target: found.target, scope: 'every app', status: res?.status ?? null,
    }).catch(() => {});
  }
  if (!res || !res.ok) {
    return c.json({ ok: false, error: { code: 'JOB_FAILED', message: `${found.jobname} did not run (${res ? `it answered HTTP ${res.status}` : 'no answer'}). Retry in a minute; if it keeps failing, check the job's logs.` } }, 502);
  }
  return c.json({ ok: true, data: { job: found.jobname, target: found.target, status: res.status } });
}
