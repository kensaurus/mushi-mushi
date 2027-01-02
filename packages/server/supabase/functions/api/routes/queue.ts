import type { Context, Hono } from 'npm:hono@4';
import type { Variables } from '../types.ts';
import { getServiceClient } from '../../_shared/db.ts';
import { jwtAuth } from '../../_shared/auth.ts';
import { logAudit } from '../../_shared/audit.ts';
import { requireAudit } from '../../_shared/audit-required.ts';
import { dbError, callerProjectIds, callerReachableProjectIds, userCanAccessProject } from '../shared.ts';
import { queueRetryDenial } from '../../_shared/queue-retry-policy.ts';
import { denyViewerWrite } from '../viewer-gate.ts';
import { ingestReport, triggerClassification } from '../helpers.ts';
import { recoverStranded, resetQueueJob } from '../queue-actions.ts';
import { loadFreezeRefusal } from '../../_shared/load-freeze-gate.ts';
import { FIXED_REPORT_STATUSES } from '../../_shared/open-bugs.ts';
import { readRows } from '../../_shared/paged-read.ts';

/**
 * Bulk flush/recover re-run triage (LLM spend) across the caller's projects.
 * Viewers are read-only, so those projects are left out. `readable` is the
 * full set, so a caller who only views projects gets a 403, not "0 flushed".
 */
async function writableProjectIds(
  c: Context,
  db: ReturnType<typeof getServiceClient>,
  userId: string,
): Promise<{ readable: string[]; writable: string[] }> {
  const readable = await callerProjectIds(c, db, userId);
  if (!userId) return { readable, writable: readable };
  const access = await Promise.all(readable.map((id) => userCanAccessProject(db, userId, id)));
  return { readable, writable: readable.filter((_, i) => access[i]!.allowed && access[i]!.role !== 'viewer') };
}

/** Report statuses that need no triage any more. */
const SETTLED_REPORTS: ReadonlySet<string> = new Set([...FIXED_REPORT_STATUSES, 'verified', 'dismissed'])

export function registerQueueRoutes(app: Hono<{ Variables: Variables }>): void {
  // DLQ admin endpoints

  // GET /v1/admin/queue/stats — QueueStatusBanner posture data.
  app.get('/v1/admin/queue/stats', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const db = getServiceClient()

    const empty = {
      hasAnyProject: false,
      projectId: null as string | null,
      projectName: null as string | null,
      projectCount: 0,
      pending: 0,
      running: 0,
      completed: 0,
      failed: 0,
      deadLetter: 0,
      reportsQueued: 0,
      strandedReports: 0,
      retryableFailed: 0,
      stalePending: 0,
      recoverable: 0,
      oldestPendingMinutes: null as number | null,
      topStage: null as string | null,
      topStageDeadLetter: 0,
      todayCreated: 0,
      todayCompleted: 0,
      todayFailed: 0,
      topPriority: 'no_project' as
        | 'no_project' | 'dead_letter' | 'failed' | 'circuit_breaker' | 'stalled' | 'healthy',
      topPriorityLabel: null as string | null,
      topPriorityTo: null as string | null,
    }

    const projectIds = await callerProjectIds(c, db, userId)
    if (projectIds.length === 0) return c.json({ ok: true, data: empty })

    const projectRes = await db
      .from('projects')
      .select('id, name')
      .in('id', projectIds)
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle()
    const pid = projectRes.data?.id ?? projectIds[0]
    const projectName = projectRes.data?.name ?? null

    const todayStart = new Date()
    todayStart.setUTCHours(0, 0, 0, 0)

    // Same table, scope and row cap as /queue/summary, so the snapshot tiles
    // and the KPI row read the same numbers. This read `process_queue` (no
    // such table) until 2026-10-04: the error was dropped and every tile and
    // the "Queue healthy" banner read 0 whatever the queue held.
    const strandedCutoff = new Date(Date.now() - 5 * 60_000).toISOString()
    const [queueRes, reportsQueuedRes, strandedRes] = await Promise.all([
      readRows('processing_queue', (count) => db.from('processing_queue')
        .select('id, status, stage, created_at, started_at, attempts, max_attempts, reports(status)', { count })
        .in('project_id', projectIds)
        .order('created_at', { ascending: false })),
      db.from('reports')
        .select('id', { count: 'exact', head: true })
        .in('project_id', projectIds)
        .eq('status', 'queued'),
      // What POST /queue/recover would re-fire: reports stuck before triage.
      db.from('reports')
        .select('id', { count: 'exact', head: true })
        .in('project_id', projectIds)
        .in('status', ['new', 'queued'])
        .lt('created_at', strandedCutoff)
        .lt('processing_attempts', 3),
    ])
    if (queueRes.error) return dbError(c, queueRes.error)
    if (strandedRes.error) return dbError(c, strandedRes.error)

    const items = queueRes.data ?? []
    const pending = items.filter((i) => i.status === 'pending').length
    const running = items.filter((i) => i.status === 'running').length
    const completed = items.filter((i) => i.status === 'completed').length
    const failed = items.filter((i) => i.status === 'failed').length
    const deadLetter = items.filter((i) => i.status === 'dead_letter').length
    const reportsQueued = reportsQueuedRes.count ?? 0
    const strandedReports = strandedRes.count ?? 0
    // A job whose report was closed in the meantime waits for nobody: nothing would be triaged. All six
    // "waiting 15 min+" jobs of 2026-12-29 were of fixed or dismissed reports, the oldest from October.
    const wanted = items.filter((i) => {
      const report = i.reports as unknown as { status?: string | null } | null | undefined
      return !SETTLED_REPORTS.has(report?.status ?? '')
    })
    const retryableFailed = wanted.filter(
      (i) => i.status === 'failed' && (i.attempts ?? 0) < (i.max_attempts ?? 3),
    ).length
    const staleCutoffMs = Date.now() - 15 * 60_000
    const stalePending = wanted.filter(
      (i) => i.status === 'pending' && new Date(i.created_at).getTime() < staleCutoffMs,
    ).length
    // "Recover stranded" is offered only when it would do something.
    const recoverable = strandedReports + retryableFailed + stalePending

    const todayItems = items.filter((i) => i.created_at >= todayStart.toISOString())
    const todayCreated = todayItems.length
    const todayCompleted = todayItems.filter((i) => i.status === 'completed').length
    const todayFailed = todayItems.filter((i) => i.status === 'failed').length

    const oldestPendingItem = wanted.filter((i) => i.status === 'pending').at(-1)
    const oldestPendingMinutes = oldestPendingItem
      ? Math.floor((Date.now() - new Date(oldestPendingItem.created_at).getTime()) / 60000)
      : null

    const stageCounts = new Map<string, number>()
    for (const i of items.filter((it) => it.status === 'dead_letter')) {
      const s = i.stage ?? 'unknown'
      stageCounts.set(s, (stageCounts.get(s) ?? 0) + 1)
    }
    const topEntry = [...stageCounts.entries()].sort((a, b) => b[1] - a[1])[0]

    let topPriority: typeof empty.topPriority = 'healthy'
    let topPriorityLabel: string | null = null
    let topPriorityTo: string | null = null

    if (deadLetter > 0) {
      topPriority = 'dead_letter'
      topPriorityLabel = `${deadLetter} dead-letter job${deadLetter === 1 ? '' : 's'} — inspect and republish.`
      topPriorityTo = '/queue?status=dead_letter'
    } else if (failed > 0) {
      topPriority = 'failed'
      topPriorityLabel = `${failed} job${failed === 1 ? '' : 's'} failed — retry or quarantine.`
      topPriorityTo = '/queue?status=failed'
    } else if (reportsQueued > 0) {
      topPriority = 'circuit_breaker'
      topPriorityLabel = `${reportsQueued} report${reportsQueued === 1 ? '' : 's'} queued behind circuit breaker — flush when ready.`
      topPriorityTo = '/queue'
    } else if (oldestPendingMinutes !== null && oldestPendingMinutes > 15) {
      topPriority = 'stalled'
      // An age, not a minute count ("34865m old" read as a clock; console audit 2026-11-21).
      const waited =
        oldestPendingMinutes < 120
          ? `${oldestPendingMinutes} min`
          : oldestPendingMinutes < 48 * 60
            ? `${Math.round(oldestPendingMinutes / 60)} h`
            : `${Math.round(oldestPendingMinutes / 1440)} d`
      topPriorityLabel = `The oldest waiting job has waited ${waited} — possible stall.`
      topPriorityTo = '/queue?status=pending'
    } else {
      topPriorityLabel = `${running} running · ${pending} pending — pipeline nominal.`
      topPriorityTo = '/queue'
    }

    return c.json({
      ok: true,
      data: {
        hasAnyProject: true,
        projectId: pid,
        projectName,
        projectCount: projectIds.length,
        pending,
        running,
        completed,
        failed,
        deadLetter,
        reportsQueued,
        strandedReports,
        retryableFailed,
        stalePending,
        recoverable,
        oldestPendingMinutes,
        topStage: topEntry?.[0] ?? null,
        topStageDeadLetter: topEntry?.[1] ?? 0,
        todayCreated,
        todayCompleted,
        todayFailed,
        topPriority,
        topPriorityLabel,
        topPriorityTo,
      },
    })
  })

  app.get('/v1/admin/queue', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();

    const projectIds = await callerProjectIds(c, db, userId);
    if (projectIds.length === 0) {
      return c.json({ ok: true, data: { items: [], total: 0, page: 1, pageSize: 50 } });
    }

    const status = c.req.query('status') ?? 'dead_letter';
    const stage = c.req.query('stage');
    const page = Math.max(1, Number(c.req.query('page') ?? 1));
    const pageSize = Math.min(100, Math.max(10, Number(c.req.query('pageSize') ?? 25)));
    const from = (page - 1) * pageSize;
    const to = from + pageSize - 1;

    let query = db
      .from('processing_queue')
      .select('*, reports(description, user_category, created_at)', { count: 'exact' })
      .in('project_id', projectIds)
      .eq('status', status)
      .order('created_at', { ascending: false })
      .range(from, to);
    if (stage) query = query.eq('stage', stage);

    const { data: items, count } = await query;
    return c.json({
      ok: true,
      data: { items: items ?? [], total: count ?? 0, page, pageSize },
    });
  });

  // Counts per stage/status so the queue page can show "where is the
  // backlog" at a glance without paginating through everything.
  app.get('/v1/admin/queue/summary', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const projectIds = await callerProjectIds(c, db, userId);
    if (projectIds.length === 0) {
      return c.json({ ok: true, data: { byStatus: {}, byStage: {}, stages: [] } });
    }
    const { data, error } = await readRows('processing_queue', (count) => db
      .from('processing_queue')
      .select('stage, status', { count })
      .in('project_id', projectIds));
    if (error) return dbError(c, error);
    const byStatus: Record<string, number> = {};
    const byStage: Record<string, Record<string, number>> = {};
    for (const r of data ?? []) {
      byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
      byStage[r.stage] ??= {};
      byStage[r.stage][r.status] = (byStage[r.stage][r.status] ?? 0) + 1;
    }
    return c.json({
      ok: true,
      data: { byStatus, byStage, stages: Object.keys(byStage).sort() },
    });
  });

  // 14-day daily throughput across all stages — Pending/Completed/Failed.
  // Drives the sparkline at the top of the queue page.
  app.get('/v1/admin/queue/throughput', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const projectIds = await callerProjectIds(c, db, userId);
    if (projectIds.length === 0) return c.json({ ok: true, data: { days: [] } });
    const since = new Date();
    since.setUTCDate(since.getUTCDate() - 13);
    since.setUTCHours(0, 0, 0, 0);
    const { data, error } = await readRows('processing_queue', (count) => db
      .from('processing_queue')
      .select('status, created_at, completed_at', { count })
      .in('project_id', projectIds)
      .gte('created_at', since.toISOString())
      .order('created_at', { ascending: true }));
    if (error) return dbError(c, error);
    const days: { day: string; created: number; completed: number; failed: number }[] = [];
    for (let i = 0; i < 14; i++) {
      const d = new Date(since);
      d.setUTCDate(since.getUTCDate() + i);
      days.push({ day: d.toISOString().slice(0, 10), created: 0, completed: 0, failed: 0 });
    }
    const byDay = new Map(days.map((d) => [d.day, d]));
    for (const r of data ?? []) {
      const k = String(r.created_at).slice(0, 10);
      const bucket = byDay.get(k);
      if (!bucket) continue;
      bucket.created++;
      if (r.status === 'completed') bucket.completed++;
      if (r.status === 'failed' || r.status === 'dead_letter') bucket.failed++;
    }
    return c.json({ ok: true, data: { days } });
  });

  app.post('/v1/admin/queue/:id/retry', jwtAuth, async (c) => {
    const queueId = c.req.param('id')!;
    const userId = c.get('userId') as string;
    const db = getServiceClient();

    const projectIds = await callerReachableProjectIds(c, db, userId);

    const { data: item } = await db
      .from('processing_queue')
      .select(
        'id, report_id, project_id, stage, status, attempts, max_attempts, last_error, scheduled_at, started_at, completed_at, created_at',
      )
      .eq('id', queueId)
      .in('project_id', projectIds)
      .single();

    if (!item)
      return c.json(
        { ok: false, error: { code: 'NOT_FOUND', message: 'Queue item not found' } },
        404,
      );

    const access = await userCanAccessProject(db, userId, item.project_id);
    const viewerDenied = denyViewerWrite(c, access.role, 'retry pipeline jobs');
    if (viewerDenied) return viewerDenied;

    // Retrying re-runs classification (LLM spend, may overwrite triage), so
    // completed and still-active jobs are refused. See queue-retry-policy.ts.
    const denial = queueRetryDenial(item, Date.now());
    if (denial) {
      return c.json({ ok: false, error: { code: 'NOT_RETRYABLE', message: denial } }, 409);
    }

    await resetQueueJob(db, queueId, { now: new Date() });

    triggerClassification(item.report_id, item.project_id);
    return c.json({ ok: true });
  });

  // v2.2: bulk flush for circuit-breaker queued reports.
  // When `checkCircuitBreaker` trips, ingestReport sets `reports.status='queued'`
  // and skips the per-report fast-filter invoke. Once the breaker clears, those
  // reports stay queued until manually rerun. This endpoint replays them in a
  // single click. Bounded at 50/call to avoid runaway invocations.
  app.post('/v1/admin/queue/flush-queued', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();

    const { readable, writable: projectIds } = await writableProjectIds(c, db, userId);
    if (readable.length > 0 && projectIds.length === 0) {
      return denyViewerWrite(c, 'viewer', 'flush queued reports')!;
    }
    // Re-runs diagnosis for up to 50 reports at once: refused under a load freeze.
    const frozen = await loadFreezeRefusal(c);
    if (frozen) return frozen;
    if (projectIds.length === 0) {
      return c.json({ ok: true, data: { flushed: 0, scanned: 0 } });
    }

    const { data: queued, error } = await db
      .from('reports')
      .select('id, project_id')
      .in('project_id', projectIds)
      .eq('status', 'queued')
      .order('created_at', { ascending: true })
      .limit(50);

    if (error) {
      return dbError(c, error);
    }

    const items = queued ?? [];
    // Audit first (ADR 0090): releasing reports the circuit breaker held is a
    // breaker reset. Nothing is released without its record.
    if (items.length > 0) {
      const refused = await requireAudit(c, db, [...new Set(items.map((i) => i.project_id as string))].map((projectId) => ({
        projectId,
        actorId: userId,
        action: 'queue.breaker_released' as const,
        resourceType: 'queue',
        metadata: { kind: 'flush_queued', flushed: items.filter((i) => i.project_id === projectId).length },
      })));
      if (refused) return refused;
    }
    for (const r of items) {
      await db.from('reports').update({ status: 'new' }).eq('id', r.id);
      triggerClassification(r.id, r.project_id);
    }

    return c.json({ ok: true, data: { flushed: items.length, scanned: items.length } });
  });

  // Pipeline recovery: broader scope than flush-queued. Re-fires fast-filter
  // for `status IN ('new','queued')` reports older than 5min that never got
  // past stage1, plus pending queue items past their SLA, plus failed queue
  // items with attempts left. Mirrors what the `mushi-pipeline-recovery-5m`
  // pg_cron does, but scoped to the requesting admin's projects.
  app.post('/v1/admin/queue/recover', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();

    const { readable, writable: projectIds } = await writableProjectIds(c, db, userId);
    if (readable.length > 0 && projectIds.length === 0) {
      return denyViewerWrite(c, 'viewer', 'recover the pipeline')!;
    }
    const frozen = await loadFreezeRefusal(c);
    if (frozen) return frozen;
    if (projectIds.length === 0) {
      return c.json({ ok: true, data: { reports: 0, queue: 0, reconciled: 0 } });
    }

    const recovered = await recoverStranded(db, projectIds, triggerClassification, new Date());

    for (const [projectId, reports] of recovered.reportsByProject) {
      await logAudit(db, projectId, userId, 'settings.updated', 'queue', undefined, {
        kind: 'recover_stranded',
        reports,
        queue: recovered.queue,
      }).catch(() => {});
    }

    return c.json({
      ok: true,
      data: {
        reports: recovered.reports,
        queue: recovered.queue,
        reconciled: recovered.reconciled,
      },
    });
  });

}
