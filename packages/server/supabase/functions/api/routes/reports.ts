import type { Hono } from 'npm:hono@4';
import type { Variables } from '../types.ts';
import { getServiceClient } from '../../_shared/db.ts';
import { log } from '../../_shared/logger.ts';
import { errorForLog } from '../../_shared/log-error.ts';
import { jwtAuth, adminOrApiKey } from '../../_shared/auth.ts';
import { normalizeAdminStatus, toStoredStatus } from '../../_shared/report-status.ts';
import { logAudit } from '../../_shared/audit.ts';
import { VERIFIED_IS_A_PERSONS, VERIFIED_IS_NOT_AN_AGENTS, runStatusTransitionSideEffects } from '../../_shared/report-transition.ts';
import { writeOverStatusRead } from '../../_shared/report-bulk-write.ts';
import {
  dbError,
  dbErrorAs,
  jsonError,
  callerProjectIds,
  callerReachableProjectIds,
  canAccessReportProject,
  reportNotFoundResponse,
  resolveOwnedProject,
  scopedOwnedProjectIds,
  parseUuidParam,
  OPEN_REPORT_STATUSES,
  TRIAGE_BACKLOG_STATUSES,
  userCanAccessProject,
  callerCanAccessProject,
} from '../shared.ts';
import { isUuid } from '../ids.ts';
import { questionTooLong } from '../../_shared/question-limit.ts';
import { groupUnderReport } from '../../_shared/report-groups.ts';
import { denyViewerWrite, viewerOnly } from '../viewer-gate.ts';
import { requireAudit } from '../../_shared/audit-required.ts';
import { storedNotUndone, undoCannotReverse } from '../../_shared/report-bulk-undo.ts';
import { SAMPLE_REPORT_OR_FILTER } from '../../_shared/sample-report.ts';
import { TEST_REPORT_SOURCES } from '../../_shared/first-report.ts';
import { LIBRARY_UPDATE_SOURCES, NOT_LIBRARY_UPDATE, REAL_REPORT_OR_FILTER } from '../../_shared/open-bugs.ts';
import { LIBRARY_UPDATE_FILTER, isOpenPart, listFacets, showTestFallback, type ListFacetRow, type ListFacets } from '../../_shared/report-list-facets.ts';
import { buildUnifiedReportTimeline } from '../../_shared/unified-timeline.ts';
import { postReporterReply, postTeamNote, computeTwoWayHealth } from '../../_shared/reporter-comms.ts';
import { promptSourceOf } from '../../_shared/prompt-source.ts';
import { buildReportFixPacket } from './report-agent-context.ts';
import { inventoryAnchorOf } from './report-agent-context-helpers.ts';
import { linkStoredObject, signStoredObject } from '../../_shared/report-objects.ts';
import { runInBackground } from '../../_shared/background.ts';
import { strictestPrivacyProject } from '../../_shared/byok.ts';
import { loadReportDeployLive, type MergedFixRow } from '../../_shared/report-deploy-live.ts';
import { loadReportFixTruths } from '../../_shared/fix-report-truth-load.ts';
import { isFixUndone } from '../../_shared/fix-report-truth.ts';
import { bugStateReportInput, deriveBugState } from '../../_shared/bug-state.ts';
import { loadFixOutcomeStrata } from '../../_shared/fix-outcome-strata-db.ts';
import { CLASSIFIER_REPORT_CATEGORIES, featureRequestDispatchBlock } from '../../_shared/report-category.ts';
import { CLOSED_NOTE_PREFIX, CLOSED_REASONS, acceptedRiskUntil, bulkClosedReason, closeVia, closedReasonAllowed } from '../../_shared/report-close-reasons.ts';
import { EMPTY_CLOSE_STOP, closeStopMessage, closesReport, stopWorkOnClose, type CloseStop } from '../../_shared/report-close-runs.ts';
import { parseCloseNoticeRequest, withCloseNotice, type CloseNoticeRecord } from '../../_shared/close-notice.ts';
import { closeNoticeFor, readReporterUpdateSettings } from '../../_shared/close-notice-db.ts';
import { withTakenBack } from '../../_shared/stuck-causes.ts';
import { cancelCloudAgentAttempt } from '../../_shared/cloud-agent-stop.ts';
import { REPORT_VERDICT_FILTERS, alreadyFixedReportIds } from '../../_shared/report-verdict-filter.ts';
import { checkVerdictCommit } from '../../_shared/verdict-commit-check.ts';
import { isSdkKey } from '../../_shared/setup-signals.ts';
import { requiredSetupProgress } from '../../_shared/setup-steps.ts';
import { REPORT_ORIGIN_FILTERS, reportOriginFilter } from '../../_shared/report-origin.ts';
import { REPORT_SOURCE_KINDS, isReportSourceKind, reportSourceKindFilter, reportSourceKindOf } from '../../_shared/report-source-kind.ts';
import { diagnoseAgainOffer, indexedAtDiagnosis, readIndexedFiles } from '../../_shared/diagnose-again.ts';
import { consoleSignalsOf, isAgentAccount } from '../../_shared/fix-decisions.ts';
import { claimPersonProof } from '../../_shared/person-proof-db.ts';
import { wantsProof } from '../../_shared/person-proof.ts';
import { parseWaitingOnOwnerUpdate, withWaitingOnOwner } from '../../_shared/waiting-on-owner.ts';
import {
  REPORT_KINDS,
  isReportKind,
  laneForKind,
  signalDispatchBlock,
  signalExpiresAt,
  signalWindowStartIso,
} from '../../_shared/report-signal.ts';
import {
  NEW_BUCKET_STATUSES,
  REPORT_LIST_PLATFORMS,
  REPORT_LIST_SDK_PACKAGES,
  REPORT_SORT_COLUMNS,
  resolveSdkPackageFilter,
  combineOrGroups,
  parseSeverityUpdate,
  parseWindowDays,
  platformOrClause,
  reportWindowStartIso,
} from '../../_shared/report-list-filters.ts';
import { notParked } from '../../_shared/restricted-reports.ts';
import { parseProvenanceFilter, PROVENANCE_COLUMNS } from '../../_shared/report-provenance.ts';
import { BREAKDOWN_COLUMNS, BREAKDOWN_FIELDS, MIGRATION_PENDING_MESSAGE, REPORTER_KIND_PENDING_MESSAGE, isMissingColumnError, CHECKED_BREAKDOWN_SOURCES, parseBreakdownByFilter, parseBreakdownFilter, parseReporterKindFilter } from '../../_shared/experience-read.ts';
import { liveConfirmation, parseBreakdownUpdate, personRelabel } from '../../_shared/assessment.ts';
import { breakdownWordsOf } from '../../_shared/breakdown-words.ts';
import { breakdownsShown } from '../../_shared/breakdowns-shown.ts';
import { loadSecurityFindings, parseAuditFiledFilter, parseFixStateFilter, UNSORTED_FILING_FILTER, unsortedFilers, parseRiskKindFilter, RESOLVED_STATUSES, SECURITY_FINDING_OR_FILTER, securityFixStates } from '../../_shared/security-findings.ts';
import { withSentryQuiet, type SentryLinkState } from '../../_shared/fix-queue.ts';
import { earliestLiveAt, liveProofInput, readAcceptanceRuns, readFirstVisit, readSentryLinks, SENTRY_LINKS_MAX } from '../../_shared/live-proof.ts';

/** "Search again" web searches per app per hour (each costs a few Firecrawl credits). */
const KNOWN_ISSUE_SEARCHES_PER_HOUR = 30;
/** Per person. An agent going through its reports with triage_issue makes one search each; the busiest hour up to 2026-12-24 had 43. */
const SIMILARITY_MAX_PER_HOUR = 120;

type ReportsDb = ReturnType<typeof getServiceClient>;

async function mustCount(
  query: PromiseLike<{ count: number | null; error: { message?: string } | null }>,
): Promise<number> {
  const { count, error } = await query;
  if (error) throw new Error(`reports stats: ${error.message ?? 'count failed'}`);
  return count ?? 0;
}

/**
 * /reports/stats?apps=all. Counts every project in `projectIds` — the same
 * set as the list. A caller that merely omits the project pin does not
 * land here; that still returns one app.
 */
async function unpinnedReportStats(
  db: ReportsDb,
  projectIds: string[],
  sinceIso: string,
  now: number,
) {
  // Reached only from GET /reports/stats?apps=all.
  const hourAgoIso = new Date(now - 60 * 60 * 1000).toISOString();
  // The labelled sample bug a new project starts with is never counted.
  const inProjects = () =>
    db.from('reports').select('id', { count: 'exact', head: true }).in('project_id', projectIds).or(SAMPLE_REPORT_OR_FILTER);
  // Bug counts leave machine guesses out (ADR 0075 §7); they have the Signals tab.
  const bugsIn = () => inProjects().eq('lane', 'bug');

  const [
    totalAllTime,
    total14d,
    critical14d,
    high14d,
    dismissed14d,
    criticalUntriaged14d,
    newUntriaged,
    openBacklog,
    openSignals,
    latest,
    keysRes,
    heartbeatRes,
  ] = await Promise.all([
    mustCount(inProjects()),
    mustCount(bugsIn().gte('created_at', sinceIso)),
    mustCount(bugsIn().gte('created_at', sinceIso).eq('severity', 'critical')),
    mustCount(bugsIn().gte('created_at', sinceIso).eq('severity', 'high')),
    mustCount(bugsIn().gte('created_at', sinceIso).eq('status', 'dismissed')),
    mustCount(
      bugsIn()
        .gte('created_at', sinceIso)
        .eq('severity', 'critical')
        .in('status', [...NEW_BUCKET_STATUSES]),
    ),
    mustCount(bugsIn().gte('created_at', sinceIso).in('status', ['new', 'queued'])),
    mustCount(
      // Stuck for over an hour; a report held while its person's erasure waits is not stuck.
      notParked(
        bugsIn()
          .gte('created_at', sinceIso)
          .in('status', ['new', 'queued'])
          .lt('created_at', hourAgoIso),
      ),
    ),
    mustCount(openSignalsQuery(inProjects(), new Date(now))),
    db
      .from('reports')
      .select('created_at')
      .in('project_id', projectIds)
      .eq('lane', 'bug')
      .or(SAMPLE_REPORT_OR_FILTER)
      .gte('created_at', sinceIso)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
    db.from('project_api_keys').select('id').in('project_id', projectIds).eq('is_active', true).limit(1),
    db
      .from('project_api_keys')
      .select('scopes, last_seen_at')
      .in('project_id', projectIds)
      .eq('is_active', true)
      .not('last_seen_at', 'is', null)
      .order('last_seen_at', { ascending: false })
      .limit(50),
  ]);

  const hasIngest = totalAllTime > 0;
  const hasKey = (keysRes.data ?? []).length > 0;
  // SDK keys only: an MCP or CLI key's calls are not the app checking in.
  const hasSdk = ((heartbeatRes.data ?? []) as Array<{ scopes?: string[] | null }>).some((k) => isSdkKey(k.scopes));
  // The one step list (_shared/setup-steps.ts), as /v1/admin/setup counts it.
  const { setupDone } = requiredSetupProgress({ hasKey, hasSdk, reportCount: totalAllTime });
  const lastReportAt = (latest.data?.created_at as string | null | undefined) ?? null;
  const scoped = (path: string) => `${path}${path.includes('?') ? '&' : '?'}apps=all`;

  let topPriority: 'critical' | 'backlog' | 'untriaged' | 'clear' | 'waiting_ingest' = 'waiting_ingest';
  let topPriorityLabel: string | null = null;
  let topPriorityTo: string | null = null;
  if (!hasIngest) {
    topPriority = 'waiting_ingest';
    topPriorityLabel = 'No bugs received yet — send a test report from Setup to confirm the widget works.';
    topPriorityTo = scoped('/onboarding?tab=verify');
  } else if (criticalUntriaged14d > 0) {
    topPriority = 'critical';
    topPriorityLabel = `${criticalUntriaged14d} critical bug${criticalUntriaged14d === 1 ? '' : 's'} still untriaged — users may be blocked right now.`;
    topPriorityTo = scoped('/reports?status=new&severity=critical&days=14');
  } else if (openBacklog > 0) {
    topPriority = 'backlog';
    topPriorityLabel = `${openBacklog} report${openBacklog === 1 ? '' : 's'} waiting over an hour — confirm severity before auto-fix runs.`;
    topPriorityTo = scoped('/reports?status=new&sort=created_at&dir=asc');
  } else if (newUntriaged > 0) {
    topPriority = 'untriaged';
    topPriorityLabel = `${newUntriaged} new report${newUntriaged === 1 ? '' : 's'} — classifier scored severity; you confirm or dismiss.`;
    topPriorityTo = scoped('/reports?status=new');
  } else {
    topPriority = 'clear';
    topPriorityLabel = `Queue is current — ${total14d} report${total14d === 1 ? '' : 's'} in the last 14 days.`;
    topPriorityTo = scoped('/reports');
  }

  return {
    hasAnyProject: true,
    projectId: null,
    projectName: 'All apps',
    projectCount: projectIds.length,
    setupDone,
    hasIngest,
    totalAllTime,
    total14d,
    critical14d,
    criticalUntriaged14d,
    high14d,
    newUntriaged,
    openBacklog,
    dismissed14d,
    openSignals,
    lastReportAt,
    topPriority,
    topPriorityLabel,
    topPriorityTo,
  };
}

/**
 * The Signals tab's count: open machine guesses still in their 14 days, the
 * same rows `GET /v1/admin/reports?kind=signals&status=open` lists.
 */
// deno-lint-ignore no-explicit-any
function openSignalsQuery<Q>(q: Q, now: Date): Q {
  // deno-lint-ignore no-explicit-any
  return (q as any)
    .eq('lane', 'signal')
    .in('status', [...OPEN_REPORT_STATUSES])
    .is('signal_expired_at', null)
    .gte('created_at', signalWindowStartIso(now));
}

/** Rows read for the list's chip counts; past this the console keeps its own counts. */
const FACET_ROW_CAP = 5000;
const FACET_PAGE = 1000;

/**
 * The list's chip counts (report-list-facets.ts) from up to FACET_ROW_CAP
 * filtered rows, read 1,000 at a time (PostgREST's row cap). Null when the
 * read failed or there are more rows: never a partial count.
 */
async function loadListFacets(
  page: (range: [number, number]) => PromiseLike<{ data: unknown[] | null; count: number | null; error: unknown }>,
  statusFilter: string,
  includeNonReal: boolean,
  updatesApart: boolean,
): Promise<ListFacets | null> {
  try {
    const first = await page([0, FACET_PAGE - 1]);
    if (first.error) return null;
    const total = first.count ?? (first.data ?? []).length;
    if (total > FACET_ROW_CAP) return null;
    const rows = [...((first.data ?? []) as ListFacetRow[])];
    const more = Math.ceil(total / FACET_PAGE) - 1;
    const rest = await Promise.all(Array.from({ length: Math.max(0, more) }, (_, i) => page([(i + 1) * FACET_PAGE, (i + 2) * FACET_PAGE - 1])));
    for (const r of rest) {
      if (r.error) return null;
      rows.push(...((r.data ?? []) as ListFacetRow[]));
    }
    if (rows.length < total) return null;
    return listFacets(rows, statusFilter, includeNonReal, updatesApart);
  } catch (err) {
    log.warn('reports list: facets failed', { err: errorForLog(err) });
    return null;
  }
}

/** Statuses that mean "not fixed (any more)": moving a report to one clears fixed_at. */
const OPEN_AGAIN: ReadonlySet<string> = new Set(['new', 'pending', 'submitted', 'queued', 'classified', 'grouped', 'triaged', 'in_progress', 'reopened'])

export function registerReportsRoutes(app: Hono<{ Variables: Variables }>): void {
  // ============================================================
  // ADMIN ROUTES (JWT auth)
  // ============================================================

  // Severity breakdown over a sliding window — drives the KPI strip on
  // /reports so triagers can see "5 critical · 12 high · …" before they scroll.
  // Uses a single small SELECT (severity-only) so it stays cheap even for
  // projects with millions of historical reports.
  app.get('/v1/admin/reports/stats', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();

    const empty = {
      hasAnyProject: false,
      projectId: null as string | null,
      projectName: null as string | null,
      projectCount: 0,
      setupDone: false,
      hasIngest: false,
      totalAllTime: 0,
      total14d: 0,
      critical14d: 0,
      criticalUntriaged14d: 0,
      high14d: 0,
      newUntriaged: 0,
      openBacklog: 0,
      dismissed14d: 0,
      openSignals: 0,
      lastReportAt: null as string | null,
      topPriority: 'waiting_ingest' as 'critical' | 'backlog' | 'untriaged' | 'clear' | 'waiting_ingest',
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

    const sinceIso = reportWindowStartIso(14);
    const now = Date.now();

    // All apps is opt-in (`?apps=all`). Omitting the project pin still counts
    // the active project, which is what older clients got (glot.it, 2026-10-07).
    // A pin wins over apps=all.
    if (c.req.query('apps') === 'all' && !resolvedProject.explicit) {
      return c.json({ ok: true, data: await unpinnedReportStats(db, projectIds, sinceIso, now) });
    }

    // Every count is for the active project, like the list under the tiles.
    // `projectIds` (every project the caller can reach) once mixed other
    // apps' reports into total14d / critical14d / openBacklog (glot.it, 2026-10-07).
    const [reportsRes, reportCountRes, keysRes, heartbeatRes, openSignalsRes] = await Promise.all([
      db
        .from('reports')
        .select('id, status, severity, created_at')
        .eq('project_id', activeProject.id)
        // Bugs only: machine guesses have the Signals tab (ADR 0075 §7).
        .eq('lane', 'bug')
        .or(SAMPLE_REPORT_OR_FILTER)
        .gte('created_at', sinceIso)
        .order('created_at', { ascending: false })
        .limit(1000),
      db
        .from('reports')
        .select('id', { count: 'exact', head: true })
        .eq('project_id', activeProject.id)
        .or(SAMPLE_REPORT_OR_FILTER),
      db
        .from('project_api_keys')
        .select('id')
        .eq('project_id', activeProject.id)
        .eq('is_active', true)
        .limit(1),
      db
        .from('project_api_keys')
        .select('scopes, last_seen_at')
        .eq('project_id', activeProject.id)
        .eq('is_active', true)
        .not('last_seen_at', 'is', null)
        .order('last_seen_at', { ascending: false })
        .limit(50),
      openSignalsQuery(
        db.from('reports').select('id', { count: 'exact', head: true }).eq('project_id', activeProject.id),
        new Date(now),
      ),
    ]);

    const recentReports = reportsRes.data ?? [];
    // A failed count shows no number on the tab, never a wrong one.
    const openSignals = openSignalsRes.error ? 0 : openSignalsRes.count ?? 0;
    let total14d = 0;
    let critical14d = 0;
    // Critical AND still in the New bucket: exactly what the banner's
    // "Review N critical" link (status=new&severity=critical&days=14) lists.
    let criticalUntriaged14d = 0;
    let high14d = 0;
    let newUntriaged = 0;
    let openBacklog = 0;
    let dismissed14d = 0;

    for (const r of recentReports) {
      total14d += 1;
      const status = String(r.status ?? '');
      const sev = String(r.severity ?? '').toLowerCase();
      if (sev === 'critical') critical14d += 1;
      else if (sev === 'high') high14d += 1;
      if (status === 'dismissed') dismissed14d += 1;
      if (sev === 'critical' && (NEW_BUCKET_STATUSES as readonly string[]).includes(status)) {
        criticalUntriaged14d += 1;
      }
      if (status === 'new' || status === 'queued') {
        newUntriaged += 1;
        if (now - new Date(String(r.created_at)).getTime() > 60 * 60 * 1000) {
          openBacklog += 1;
        }
      }
    }

    const totalAllTime = reportCountRes.count ?? 0;
    const hasKey = (keysRes.data ?? []).length > 0;
    const hasSdk = ((heartbeatRes.data ?? []) as Array<{ scopes?: string[] | null }>).some((k) => isSdkKey(k.scopes));
    const hasIngest = totalAllTime > 0;
    const { setupDone } = requiredSetupProgress({ hasKey, hasSdk, reportCount: totalAllTime });
    const lastReportAt = recentReports[0]?.created_at ?? null;

    const pid = activeProject.id as string;
    const scoped = (path: string) =>
      `${path}${path.includes('?') ? '&' : '?'}project=${encodeURIComponent(pid)}`;

    let topPriority: 'critical' | 'backlog' | 'untriaged' | 'clear' | 'waiting_ingest' = 'waiting_ingest';
    let topPriorityLabel: string | null = null;
    let topPriorityTo: string | null = null;

    if (!hasIngest) {
      topPriority = 'waiting_ingest';
      topPriorityLabel =
        'No bugs received yet — send a test report from Setup to confirm the widget works.';
      topPriorityTo = scoped('/onboarding?tab=verify');
    } else if (criticalUntriaged14d > 0) {
      topPriority = 'critical';
      topPriorityLabel = `${criticalUntriaged14d} critical bug${criticalUntriaged14d === 1 ? '' : 's'} still untriaged — users may be blocked right now.`;
      topPriorityTo = scoped('/reports?status=new&severity=critical&days=14');
    } else if (openBacklog > 0) {
      topPriority = 'backlog';
      topPriorityLabel = `${openBacklog} report${openBacklog === 1 ? '' : 's'} waiting over an hour — confirm severity before auto-fix runs.`;
      topPriorityTo = scoped('/reports?status=new&sort=created_at&dir=asc');
    } else if (newUntriaged > 0) {
      topPriority = 'untriaged';
      topPriorityLabel = `${newUntriaged} new report${newUntriaged === 1 ? '' : 's'} — classifier scored severity; you confirm or dismiss.`;
      topPriorityTo = scoped('/reports?status=new');
    } else {
      topPriority = 'clear';
      topPriorityLabel = `Queue is current — ${total14d} report${total14d === 1 ? '' : 's'} in the last 14 days.`;
      topPriorityTo = scoped('/reports');
    }

    return c.json({
      ok: true,
      data: {
        hasAnyProject: true,
        projectId: activeProject.id,
        projectName: activeProject.name,
        projectCount: projectIds.length,
        setupDone,
        hasIngest,
        totalAllTime,
        total14d,
        critical14d,
        criticalUntriaged14d,
        high14d,
        newUntriaged,
        openBacklog,
        dismissed14d,
        openSignals,
        lastReportAt,
        topPriority,
        topPriorityLabel,
        topPriorityTo,
      },
    });
  });

  app.get('/v1/admin/reports/severity-stats', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const days = parseWindowDays(c.req.query('days')) ?? 14;
    // Same calendar window as the list's `days` filter, so a KPI tile and the
    // list it opens (severity=X&days=N&status=active) count the same rows.
    const sinceIso = reportWindowStartIso(days);

    const projectIds = await scopedOwnedProjectIds(c, db, userId);
    if (projectIds.length === 0) {
      return c.json({
        ok: true,
        data: {
          window_days: days,
          bySeverity: { critical: 0, high: 0, medium: 0, low: 0 },
          openBySeverity: { critical: 0, high: 0, medium: 0, low: 0 },
          total: 0,
        },
      });
    }

    const { data: rows } = await db
      .from('reports')
      .select('severity, status, created_at')
      .in('project_id', projectIds)
      .eq('lane', 'bug')
      .or(SAMPLE_REPORT_OR_FILTER)
      .gte('created_at', sinceIso)
      .neq('status', 'dismissed');

    const bySeverity = { critical: 0, high: 0, medium: 0, low: 0 } as Record<string, number>;
    // Still open (not fixed, resolved or verified): "10 critical" read as 10
    // unresolved when 7 of them were already closed (2026-10-24).
    const openBySeverity = { critical: 0, high: 0, medium: 0, low: 0 } as Record<string, number>;
    const closed = new Set(['fixed', 'resolved', 'verified', 'dismissed']);
    // Build a per-day, per-severity matrix so the Reports KPI strip can render
    // a 14d trend sparkline alongside each tile (Round 2 polish — KPI rows
    // need momentum, not just snapshots).
    const dayBuckets = new Map<
      string,
      { critical: number; high: number; medium: number; low: number; total: number }
    >();
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(Date.parse(sinceIso) + (days - 1 - i) * 24 * 60 * 60 * 1000);
      const key = d.toISOString().slice(0, 10);
      dayBuckets.set(key, { critical: 0, high: 0, medium: 0, low: 0, total: 0 });
    }
    for (const r of (rows ?? []) as Array<{ severity: string | null; status: string | null; created_at: string }>) {
      if (r.severity && r.severity in bySeverity) bySeverity[r.severity] += 1;
      if (r.severity && r.severity in openBySeverity && !closed.has(r.status ?? '')) openBySeverity[r.severity] += 1;
      const dayKey = (r.created_at ?? '').slice(0, 10);
      const bucket = dayBuckets.get(dayKey);
      if (bucket) {
        bucket.total += 1;
        if (r.severity && r.severity in bucket)
          bucket[r.severity as 'critical' | 'high' | 'medium' | 'low'] += 1;
      }
    }
    // PostgREST caps the row read at 1000. One app stays on that scan. All
    // apps (more than one id, because a pin narrows this list to one) replaces
    // the headline counts with exact counts so a busy team is not undercounted.
    // The sparkline is that same scan. When it is shorter than the exact total,
    // byDayCapped tells the console to hide it — another per-day count fan-out
    // on top of these queries would not be worth the round trips.
    let total = (rows ?? []).length;
    const scanned = total;
    if (projectIds.length > 1) {
      const severities = ['critical', 'high', 'medium', 'low'] as const;
      const windowQuery = () =>
        db
          .from('reports')
          .select('id', { count: 'exact', head: true })
          .in('project_id', projectIds)
          .eq('lane', 'bug')
          .or(SAMPLE_REPORT_OR_FILTER)
          .gte('created_at', sinceIso)
          .neq('status', 'dismissed');
      const [exactTotal, ...parts] = await Promise.all([
        mustCount(windowQuery()),
        ...severities.flatMap((sev) => [
          mustCount(windowQuery().eq('severity', sev)),
          mustCount(windowQuery().eq('severity', sev).not('status', 'in', '(fixed,resolved,verified,dismissed)')),
        ]),
      ]);
      total = exactTotal;
      severities.forEach((sev, i) => {
        bySeverity[sev] = parts[i * 2] ?? 0;
        openBySeverity[sev] = parts[i * 2 + 1] ?? 0;
      });
    }
    const byDay = Array.from(dayBuckets.entries()).map(([day, counts]) => ({ day, ...counts }));
    const byDayCapped = projectIds.length > 1 && total > scanned;
    return c.json({
      ok: true,
      data: {
        window_days: days,
        bySeverity,
        openBySeverity,
        byDay,
        byDayCapped,
        total,
      },
    });
  });

  app.get('/v1/admin/reports', adminOrApiKey(), async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();

    const projectIds = await scopedOwnedProjectIds(c, db, userId);
    if (projectIds.length === 0) return c.json({ ok: true, data: { reports: [], total: 0 } });

    // `resolved` is what people and agents call a fixed bug; one filter, also for the chip counts.
    const statusParam = c.req.query('status');
    const status = statusParam === 'resolved' ? 'fixed' : statusParam;
    const category = c.req.query('category');
    const userCategory = c.req.query('user_category');
    const severity = c.req.query('severity');
    const component = c.req.query('component');
    const reporter = c.req.query('reporter');
    const search = c.req.query('q')?.trim();
    // 2026-05-07 SDK observability filters. Each value is bounded and
    // sanitised: `tag` is `key:value`, both ≤ 120 chars; `trace` is a
    // 32-hex Sentry trace id (we don't enforce the format here — just
    // length-cap so it can't blow up the parser); `release` is the
    // user-supplied Sentry release string. Empty values are dropped so
    // the dashboard can submit the params unconditionally.
    const tagParam = c.req.query('tag')?.trim();
    const traceParam = c.req.query('trace')?.trim().slice(0, 80);
    const releaseParam = c.req.query('release')?.trim().slice(0, 200);
    const sentryEnvParam = c.req.query('sentryEnv')?.trim().slice(0, 80);
    // 2026-08-22 per-user / per-session browsing: `session` scopes the list to
    // one SDK session (all reports from a single visit); `end_user` scopes to
    // one identified end user across devices/sessions (reports.end_user_id FK,
    // set by resolveEndUser at ingest). Both are length-capped opaque ids.
    const sessionParam = c.req.query('session')?.trim().slice(0, 80);
    const endUserParam = c.req.query('end_user')?.trim().slice(0, 80);
    const limit = Math.min(Number(c.req.query('limit')) || 50, 200);
    const offset = Number(c.req.query('offset')) || 0;
    const sortField = c.req.query('sort') ?? 'created_at';
    const sortDir = c.req.query('dir') === 'asc' ? 'asc' : 'desc';
    const orderColumn = REPORT_SORT_COLUMNS[sortField] ?? 'created_at';
    // Platform / SDK / window filters (the console sent platform + sdkPackage
    // for months and nothing read them). Unknown values are a 400, not a
    // silently unfiltered list.
    const platformParam = c.req.query('platform')?.trim() ?? '';
    const sdkPackageRaw = c.req.query('sdkPackage')?.trim() ?? '';
    const sdkPackageParam = sdkPackageRaw ? resolveSdkPackageFilter(sdkPackageRaw) : '';
    const daysRaw = c.req.query('days');
    const windowDays = parseWindowDays(daysRaw);
    // `origin=local|deployed`: reports from a developer's machine vs a deployed app.
    const originParam = c.req.query('origin')?.trim() ?? '';
    if (originParam && !(REPORT_ORIGIN_FILTERS as readonly string[]).includes(originParam)) {
      return c.json(
        { ok: false, error: { code: 'VALIDATION_ERROR', message: `origin must be one of: ${REPORT_ORIGIN_FILTERS.join(', ')}` } },
        400,
      );
    }
    // `source=user|sentry|alarm|task|test|check|backlog|update`: where the report came from
    // (owner's walkthrough 2026-11-17: alarms read as user bugs).
    const sourceKindParam = c.req.query('source')?.trim() ?? '';
    if (sourceKindParam && sourceKindParam !== LIBRARY_UPDATE_FILTER && !isReportSourceKind(sourceKindParam)) {
      return c.json(
        { ok: false, error: { code: 'VALIDATION_ERROR', message: `source must be one of: ${[...REPORT_SOURCE_KINDS, LIBRARY_UPDATE_FILTER].join(', ')}` } },
        400,
      );
    }
    if (platformParam && !REPORT_LIST_PLATFORMS.includes(platformParam)) {
      return c.json(
        { ok: false, error: { code: 'VALIDATION_ERROR', message: `platform must be one of: ${REPORT_LIST_PLATFORMS.join(', ')}` } },
        400,
      );
    }
    if (sdkPackageParam === null) {
      return c.json(
        { ok: false, error: { code: 'VALIDATION_ERROR', message: `sdkPackage must be one of: ${REPORT_LIST_SDK_PACKAGES.join(', ')}` } },
        400,
      );
    }
    if (daysRaw && windowDays == null) {
      return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'days must be a whole number from 1 to 90' } }, 400);
    }
    // `kind=bugs|signals` (ADR 0075 §7), default bugs: people's reports,
    // thrown errors and promoted guesses. `signals` lists machine guesses
    // still in their 14 days.
    const kindParam = c.req.query('kind')?.trim() || 'bugs';
    if (!isReportKind(kindParam)) {
      return c.json(
        { ok: false, error: { code: 'VALIDATION_ERROR', message: `kind must be one of: ${REPORT_KINDS.join(', ')}` } },
        400,
      );
    }

    // `verdict=already_fixed` (ADR 0104): reports whose latest fix attempt
    // says the bug is already fixed, so they can be closed together.
    const verdictParam = c.req.query('verdict')?.trim() ?? '';
    if (verdictParam && !(REPORT_VERDICT_FILTERS as readonly string[]).includes(verdictParam)) {
      return c.json(
        { ok: false, error: { code: 'VALIDATION_ERROR', message: `verdict must be one of: ${REPORT_VERDICT_FILTERS.join(', ')}` } },
        400,
      );
    }
    let verdictIds: string[] | null = null;
    if (verdictParam === 'already_fixed') {
      const found = await alreadyFixedReportIds(db, projectIds);
      if ('error' in found) return dbError(c, { message: found.error });
      verdictIds = found.ids;
    }

    // Test, seed and sample reports stay out of the list, as they stay out of
    // the chips (open-bugs.ts), unless the person asks for test reports.
    const includeNonReal = sourceKindParam === 'test';
    const area = c.req.query('area')?.trim().slice(0, 60);
    // `risk_kind=security`: the findings Home's security line counts (_shared/security-findings.ts).
    const riskKind = parseRiskKindFilter(c.req.query('risk_kind'));
    if (!riskKind.ok) return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: riskKind.message } }, 400);
    // `audit_filed=unsorted`: the audit filings Home's security line cannot sort yet (security-findings.ts).
    const auditFiled = parseAuditFiledFilter(c.req.query('audit_filed'));
    if (!auditFiled.ok) return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: auditFiled.message } }, 400);
    // `fix_state=<state>` with `risk_kind=security`: the findings one of Home's security rows counts,
    // by the same rule and the same read (securityFixStates), so the row and its list agree.
    const fixState = parseFixStateFilter(c.req.query('fix_state'));
    if (!fixState.ok) return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: fixState.message } }, 400);
    let fixStateIds: string[] | null = null;
    if (fixState.state) {
      if (!riskKind.security) return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'fix_state needs risk_kind=security.' } }, 400);
      const loaded = await loadSecurityFindings(db, projectIds);
      if (!loaded.ok && loaded.tooMany) return c.json({ ok: false, error: { code: 'TOO_MANY', message: 'Too many open security findings to sort by fix state. Pick one app.' } }, 400);
      if (!loaded.ok) return dbError(c, loaded.error);
      const wanted = fixState.state;
      fixStateIds = [...securityFixStates(loaded.rows, loaded.attempts, new Date())].filter(([, s]) => s === wanted).map(([id]) => id);
    }
    // `breakdown=<code>|<family letter>` (ADR 0131) and `reporter_kind`: how the experience
    // broke and who wrote the report. Home's "Where flow breaks" cells open the list with both.
    const breakdown = parseBreakdownFilter(c.req.query('breakdown'));
    if (!breakdown.ok) return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: breakdown.message } }, 400);
    const reporterKindFilter = parseReporterKindFilter(c.req.query('reporter_kind'));
    if (!reporterKindFilter.ok) return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: reporterKindFilter.message } }, 400);
    // How it is known, how sure it is, and whether it is a risk (ADR 0143).
    const provenance = parseProvenanceFilter((name) => c.req.query(name));
    if (!provenance.ok) return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: provenance.message } }, 400);
    const breakdownCodes = breakdown.codes;
    const reporterKind = reporterKindFilter.kind;
    // `breakdown_by=checked` (review r3): only checked breakdowns, as Home's grid counts them.
    const breakdownBy = parseBreakdownByFilter(c.req.query('breakdown_by'));
    if (!breakdownBy.ok) return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: breakdownBy.message } }, 400);

    // Open bugs are counted without the library updates (open-bugs.ts): those have a source of their own. The
    // security findings keep them: an advisory is one of those (security-findings.ts). `updates=apart` (the Bugs
    // page) leaves them out of New, Sorted and Reopened too, the parts of Open; without it `status=new` and
    // `status=classified` list them, as the CLI and the agents read those.
    const updatesApart = sourceKindParam !== LIBRARY_UPDATE_FILTER && !riskKind.security;
    const bugsOnly = updatesApart && (sourceKindParam === 'check' || status === 'open' || (c.req.query('updates') === 'apart' && isOpenPart(status)));

    // Every filter but the page, in one place: the list and its chip counts
    // (`facets=1`) read the same rows. `skip` lifts the filters a chip sets.
    // deno-lint-ignore no-explicit-any
    const applyFilters = (q: any, skip: { status?: boolean; severity?: boolean; nonReal?: boolean } = {}) => {
      let query = q;
      if (kindParam === 'signals') {
        // Filter on read: a guess leaves the tab 14 days after it arrived, even
        // before the daily job stamps signal_expired_at.
        query = query.is('signal_expired_at', null).gte('created_at', signalWindowStartIso());
      }
      if (status && !skip.status) {
        // Canonical UI status "classified" must include legacy `triaged` rows
        // until the backfill migration has run on every environment.
        const legacyClassified = new Set(['classified', 'triaged', 'grouped', 'dispatched']);
        const legacyFixed = new Set(['fixed', 'resolved', 'completed']);
        // `open`: everything still waiting on a decision — the same set as the
        // dashboard's triage queue (dashboard.ts openReports).
        if (status === 'open') query = query.in('status', [...OPEN_REPORT_STATUSES]);
        else if (status === 'classified') query = query.in('status', [...legacyClassified]);
        else if (status === 'fixed') query = query.in('status', [...legacyFixed]);
        else if (status === 'new') query = query.in('status', [...NEW_BUCKET_STATUSES]);
        // `active`: everything but dismissed — what the severity KPI tiles count.
        else if (status === 'active') query = query.neq('status', 'dismissed');
        // `unresolved`: not fixed, resolved, verified or dismissed — the severity tiles' open count.
        else if (status === 'unresolved') query = query.not('status', 'in', RESOLVED_STATUSES);
        else query = query.eq('status', status);
      }
      if (category) query = query.eq('category', category);
      if (userCategory) query = query.eq('user_category', userCategory);
      if (severity && !skip.severity) query = query.eq('severity', severity);
      if (component) query = query.eq('component', component);
      if (reporter) query = query.eq('reporter_token_hash', reporter);
      if (area) query = query.eq('area_tag', area);
      if (breakdownCodes) query = breakdownCodes.length === 1 ? query.eq('eb_primary', breakdownCodes[0]) : query.in('eb_primary', breakdownCodes);
      if (reporterKind) query = query.eq('reporter_kind', reporterKind);
      for (const [column, value] of Object.entries(provenance.filter)) query = query.eq(column, value);
      if (auditFiled.unsorted) {
        // No agent account configured: nobody can tell, so the list is empty rather than everyone's filings.
        query = query.in('custom_metadata->>filed_by', unsortedFilers() ?? ['00000000-0000-0000-0000-000000000000']);
        for (const [column, value] of UNSORTED_FILING_FILTER.eq) query = query.eq(column, value);
        for (const column of UNSORTED_FILING_FILTER.isNull) query = query.is(column, null);
      }
      if (breakdownBy.checkedOnly) query = query.in('experience->>source', [...CHECKED_BREAKDOWN_SOURCES]);
      if (windowDays != null) query = query.gte('created_at', reportWindowStartIso(windowDays));
      if (sdkPackageParam) query = query.eq('sdk_package', sdkPackageParam);
      const orGroups: string[] = [];
      if (riskKind.security) orGroups.push(SECURITY_FINDING_OR_FILTER);
      if (riskKind.dataLoss) query = query.eq('risk_kind', 'data_loss');
      if (search) {
        // Bilateral OR — summary or description matches the search prefix.
        const escaped = search.replace(/[%,()"]/g, '');
        orGroups.push(`summary.ilike.%${escaped}%,description.ilike.%${escaped}%`);
      }
      if (platformParam) orGroups.push(platformOrClause(platformParam) ?? '');
      const originFilter = originParam ? reportOriginFilter(originParam) : null;
      if (originFilter?.kind === 'or') orGroups.push(originFilter.clause);
      else if (originFilter) query = query.filter(originFilter.column, originFilter.operator, originFilter.value);
      if (includeNonReal) {
        // "Test reports": the console test report, the marketing seed and the new-project sample.
        query = query.in('custom_metadata->>source', [...TEST_REPORT_SOURCES]);
      } else if (sourceKindParam === LIBRARY_UPDATE_FILTER) {
        query = query.in('source', [...LIBRARY_UPDATE_SOURCES]);
      } else if (sourceKindParam && isReportSourceKind(sourceKindParam)) {
        const sourceFilter = reportSourceKindFilter(sourceKindParam);
        if (sourceFilter.kind === 'in') query = query.in('source', [...sourceFilter.values]);
        else if (sourceFilter.kind === 'eq_meta') query = query.eq('custom_metadata->>source', sourceFilter.value);
        else orGroups.push(...sourceFilter.groups);
      }
      if (!includeNonReal && !skip.nonReal) orGroups.push(REAL_REPORT_OR_FILTER);
      if (bugsOnly && (sourceKindParam === 'check' || !skip.status)) orGroups.push(NOT_LIBRARY_UPDATE);
      const orFilter = combineOrGroups(orGroups);
      if (orFilter) query = query.or(orFilter);
      if (tagParam) {
        // `tag=key:value` → reports where tags @> {"key": "value"}. We
        // split only on the *first* `:` so values that themselves contain
        // a colon (e.g. `release:checkout@1.4.0`) round-trip correctly.
        //
        // Bare-key ("key exists") form is intentionally not supported on
        // this endpoint: the previous fallback used
        // `tags 'cs' '{"key":""}'`, which only matched empty-string values
        // (not key existence) AND interpolated user input into a JSON
        // string without escaping — quotes/backslashes in `key` could
        // break the filter. The dashboard always sends `key:value`; any
        // other shape is treated as no-op rather than silently doing the
        // wrong thing.
        const sepAt = tagParam.indexOf(':');
        if (sepAt > 0 && sepAt < tagParam.length - 1) {
          const k = tagParam.slice(0, sepAt).slice(0, 120);
          const v = tagParam.slice(sepAt + 1).slice(0, 120);
          // PostgREST `cs` (contains) operator on jsonb — uses the GIN
          // index on `reports.tags` for an indexed lookup.
          query = query.contains('tags', { [k]: v });
        }
      }
      if (traceParam) query = query.eq('sentry_trace_id', traceParam);
      if (releaseParam) query = query.eq('sentry_release', releaseParam);
      if (sentryEnvParam) query = query.eq('sentry_environment', sentryEnvParam);
      if (sessionParam) query = query.eq('session_id', sessionParam);
      if (endUserParam) query = query.eq('end_user_id', endUserParam);
      // No match is an empty list, never the whole list.
      if (verdictIds) query = query.in('id', verdictIds.length ? verdictIds : ['00000000-0000-0000-0000-000000000000']);
      if (fixStateIds) query = query.in('id', fixStateIds.length ? fixStateIds : ['00000000-0000-0000-0000-000000000000']);
      return query;
    };

    const listQuery = () => db
      .from('reports')
      .select(
        // breadcrumbs / tags / sentry_* are pulled here so the list row
        // can render the breadcrumb-peek popover without a second
        // round-trip. The cost is ~2-5 KB per row of jsonb on average
        // (capped at 100 entries × ≤2 KB by the schema), well under the
        // existing per-row payload from `environment`/`screenshot_url`.
        // end_user_id + reporter_token_hash: needed to render reporter
        // display name + verified badge in the list row without an extra
        // round-trip (batch-fetched below).
        // processing_error: pipeline dead-ends (Stage-2 handoff failure,
        // quota) and autofix_blocked stamps were invisible in every list
        // view — you had to open each report to learn the pipeline choked
        // (2026-08-16 audit P2-3). ~0.5 KB per affected row.
        // Every BUG_STATE_LIST_COLUMNS entry is in here (bug-state.test.ts
        // checks); stage2_confidence feeds bug_state's confidence fallback.
        'id, project_id, description, category, severity, summary, title, area_tag, status, created_at, environment, screenshot_path, user_category, confidence, stage1_model, stage2_model, component, report_group_id, last_reporter_reply_at, last_admin_reply_at, admin_seen_at, awaiting_reporter_at, closed_reason, breadcrumbs, tags, sentry_trace_id, sentry_release, sentry_environment, sentry_event_id, sentry_replay_id, end_user_id, reporter_token_hash, session_id, processing_error, user_intent, stage1_category:stage1_classification->>category, stage2_category:stage2_analysis->>category, stage2_confidence:stage2_analysis->>confidence, metadata_source:custom_metadata->>source, reporter_name:custom_metadata->user->>name, folded_into_pr:custom_metadata->folded_into->>pr_number, folded_into_merged_at:custom_metadata->folded_into->>merged_at, folded_into_replaces:custom_metadata->folded_into->>replaces, folded_from_pr:custom_metadata->folded_into->>from_pr_number, folded_at:custom_metadata->folded_into->>at, reopened_at, auto_paused:custom_metadata->auto_paused, not_drafted:custom_metadata->not_drafted, verified_at, resolution_kind:custom_metadata->resolution->>kind, resolution_at:custom_metadata->resolution->>at, category_confirmed_at, source, proactive_trigger, lane, signal_promoted_at, sentry_issue_url, env_platform:environment->>platform, security_later_until:custom_metadata->security_check->later->>until',
        { count: 'exact' },
      )
      .in('project_id', projectIds)
      .eq('lane', laneForKind(kindParam))
      .order(orderColumn, { ascending: sortDir === 'asc', nullsFirst: false })
      // Ties need a fixed order, or a page can repeat a bug and leave another out.
      .order('created_at', { ascending: false })
      .order('id')
      .range(offset, offset + limit - 1);
    const query = applyFilters(listQuery());

    // `facets=1` (the Bugs page): chip counts from these same filters, the
    // status and severity filters lifted (_shared/report-list-facets.ts), and whether this list
    // has a "How it broke" to show at all (_shared/breakdowns-shown.ts).
    const wantFacets = c.req.query('facets') === '1';
    const [listRes, facets, showBreakdowns] = await Promise.all([
      query,
      wantFacets
        ? loadListFacets((range) =>
          applyFilters(
            db.from('reports').select('status, severity, metadata_source:custom_metadata->>source, source, platform:environment->>platform', { count: 'exact' })
              .in('project_id', projectIds)
              .eq('lane', laneForKind(kindParam))
              .order('id', { ascending: true }),
            { status: true, severity: true, nonReal: true },
          ).range(range[0], range[1]), status ?? '', includeNonReal, updatesApart)
        : Promise.resolve(null),
      wantFacets ? breakdownsShown(db, projectIds, laneForKind(kindParam)) : null,
    ]);
    type ListResult = { data: Array<Record<string, unknown>> | null; count: number | null; error: { message: string; code?: string } | null };
    const listed = listRes as ListResult;
    // A breakdown filter on a database before 20261213300000: say so, not a 500.
    if (listed.error && (breakdownCodes || breakdownBy.checkedOnly || reporterKind) && isMissingColumnError(listed.error)) {
      return c.json({ ok: false, error: { code: 'MIGRATION_PENDING', message: breakdownCodes || breakdownBy.checkedOnly ? MIGRATION_PENDING_MESSAGE : REPORTER_KIND_PENDING_MESSAGE } }, 409);
    }
    if (listed.error) return dbError(c, listed.error);
    let reports = listed.data;
    let count = listed.count;
    // ADR 0075 §10: an app with no real report yet shows its test, sample and
    // seed reports (tagged Test), so the sample diagnosis is one click away.
    // They still enter no count: the chip counts (`facets`) stay real-only.
    const otherFilters = Boolean(category || userCategory || component || reporter || area || riskKind.security || riskKind.dataLoss || auditFiled.unsorted || breakdownCodes || breakdownBy.checkedOnly || reporterKind || windowDays != null || sdkPackageParam || search || platformParam || originParam || sourceKindParam || tagParam || traceParam || releaseParam || sentryEnvParam || sessionParam || endUserParam);
    const testFallback = showTestFallback(facets, { otherFilters, rows: (reports ?? []).length });
    if (testFallback) {
      const fb = (await applyFilters(listQuery(), { nonReal: true })) as ListResult;
      if (fb.error) return dbError(c, fb.error);
      reports = fb.data;
      count = fb.count;
    }

    // The Signals tab names why Sentry intake filed a row there (ADR 0076).
    // Its own read, so the list never fails on it: before that migration the
    // column is missing and the rows simply carry no kind.
    const signalKinds = new Map<string, string>();
    if (kindParam === 'signals' && (reports ?? []).length > 0) {
      const { data: kinds } = await db
        .from('reports')
        .select('id, signal_kind')
        .in('id', (reports ?? []).map((r) => (r as { id: string }).id))
        .not('signal_kind', 'is', null);
      for (const k of (kinds ?? []) as Array<{ id: string; signal_kind: string | null }>) {
        if (k.signal_kind) signalKinds.set(k.id, k.signal_kind);
      }
    }

    // How each row's experience broke (ADR 0131). Its own read, like signal_kind: before
    // migration 20261213300000 the columns are missing and the rows carry nulls.
    // reporter_kind (migration 20261207140000, older than the breakdown columns) is read only for
    // the row's `breakdown` object below; it is not added to the row.
    const breakdowns = new Map<string, Record<string, unknown>>();
    if ((reports ?? []).length > 0) {
      const { data: ebRows, error: ebErr } = await db
        .from('reports')
        .select(`${BREAKDOWN_COLUMNS}, reporter_kind, ${PROVENANCE_COLUMNS}`)
        .in('id', (reports ?? []).map((r) => (r as { id: string }).id));
      if (ebErr && !isMissingColumnError(ebErr)) log.warn('reports list: breakdown read failed', { err: errorForLog(ebErr) });
      for (const b of (ebRows ?? []) as unknown as Array<Record<string, unknown> & { id: string }>) breakdowns.set(b.id, b);
    }

    // All apps: name each row's app. One app already has its name in the header.
    const projectNames = new Map<string, string>();
    if (projectIds.length > 1) {
      const { data: projectRows } = await db.from('projects').select('id, name').in('id', projectIds);
      for (const p of projectRows ?? []) {
        if (p.id && p.name) projectNames.set(p.id as string, p.name as string);
      }
    }

    // Enrich each report with the real blast radius for its dedup group:
    //   dedup_count      = total reports filed against the same fingerprint
    //   unique_users     = COUNT(DISTINCT reporter_token_hash) — how many distinct
    //                      devices felt it. Token hash is the right proxy for
    //                      "people" in the dominant anonymous shake-to-report case
    //                      where reporter_user_id is NULL.
    //   unique_sessions  = COUNT(DISTINCT session_id) — how many distinct visits
    // Powered by the report_group_blast_radius RPCso we get
    // one round-trip regardless of how many groups are visible on this page.
    const groupIds = Array.from(
      new Set(
        (reports ?? [])
          .map((r) => (r as { report_group_id: string | null }).report_group_id)
          .filter((g): g is string => Boolean(g)),
      ),
    );
    const groupStatsMap = new Map<string, { reports: number; users: number; sessions: number }>();
    if (groupIds.length > 0) {
      const { data: stats } = await db.rpc('report_group_blast_radius', { p_group_ids: groupIds });
      for (const s of (stats ?? []) as Array<{
        report_group_id: string;
        report_count: number;
        unique_users: number;
        unique_sessions: number;
      }>) {
        groupStatsMap.set(s.report_group_id, {
          reports: Number(s.report_count) || 0,
          users: Number(s.unique_users) || 0,
          sessions: Number(s.unique_sessions) || 0,
        });
      }
    }

    // Batch-fetch end_users for reporter identity (display name + verified badge).
    // Only fetch for reports that have an end_user_id; one DB round-trip for up
    // to 200 rows (the list limit) is far cheaper than per-row joins.
    const endUserIds = Array.from(
      new Set(
        (reports ?? [])
          .map((r) => (r as { end_user_id: string | null }).end_user_id)
          .filter((id): id is string => Boolean(id)),
      ),
    );
    const endUsersMap = new Map<string, { display_name: string | null; jwt_verified_at: string | null }>();
    if (endUserIds.length > 0) {
      const { data: endUsers } = await db
        .from('end_users')
        .select('id, display_name, jwt_verified_at')
        .in('id', endUserIds);
      for (const eu of endUsers ?? []) {
        endUsersMap.set(eu.id, { display_name: eu.display_name, jwt_verified_at: eu.jwt_verified_at });
      }
    }

    // bug_state (ADR 0075 §4): one batched read for the page, no query per row; no deploy check, so never Live.
    // The Fix offer reads how often fixes for each kind of report shipped (ADR 0134), cached per isolate.
    // Only a diagnosed row reaches the offer, so the sidebar's "new" count probes spend no read on it.
    const strata = (reports ?? []).some((r) => bugStateReportInput(r as Record<string, unknown>).diagnosed)
      ? await loadFixOutcomeStrata(db as never)
      : null;
    const fixTruths = await loadReportFixTruths(db as never, (reports ?? []).map((r) => (r as { id: string }).id), { reviews: true, asks: true })
      .catch((err) => {
        log.warn('reports list: fix truths failed', { err: errorForLog(err) });
        return null;
      });

    const enriched = (reports ?? []).map((r) => {
      const gid = (r as { report_group_id: string | null }).report_group_id;
      const stats = gid ? groupStatsMap.get(gid) : undefined;
      const endUserId = (r as { end_user_id: string | null }).end_user_id;
      const identity = endUserId ? endUsersMap.get(endUserId) : undefined;
      // Why the row's "Fix →" must not queue (a reporter's feature request
      // not yet re-categorized), from the same rule the dispatch route
      // enforces, so the row disables Queue instead of meeting a 409.
      const cats = r as { stage1_category?: string | null; stage2_category?: string | null };
      const dispatch_block =
        signalDispatchBlock(r as { lane?: string | null }) ??
        featureRequestDispatchBlock({
          ...(r as Record<string, unknown>),
          stage1_classification: cats.stage1_category ? { category: cats.stage1_category } : null,
          stage2_analysis: cats.stage2_category ? { category: cats.stage2_category } : null,
        });
      const rid = (r as { id: string }).id;
      const src = r as { source?: string | null; metadata_source?: string | null; env_platform?: string | null; reporter_name?: string | null };
      const backlogRow = reportSourceKindOf({ source: src.source ?? null, metadata_source: src.metadata_source ?? null, platform: src.env_platform ?? null }) === 'backlog';
      const bug_state = deriveBugState({
        report: bugStateReportInput(r as Record<string, unknown>),
        truth: fixTruths?.truths.get(rid) ?? null,
        attempts: fixTruths?.attemptsByReport.get(rid) ?? [],
        reviewVerdicts: fixTruths?.reviewVerdicts ?? null, scopeNotes: fixTruths?.scopeNotes ?? null, asks: fixTruths?.asks ?? null,
        repoCheck: fixTruths?.repoChecks?.get(rid) ?? null,
        strata,
      });
      const eb = breakdowns.get(rid);
      // What an agent reads for the breakdown (first read below the agreement gate: family only;
      // a check's finding: a prediction). Both MCP transports pass it through (report-shapes.ts).
      const breakdown = eb
        ? breakdownWordsOf({
          eb_primary: eb.eb_primary,
          experience: eb.experience,
          reporter_kind: eb.reporter_kind,
          source: src.source ?? null,
          custom_metadata: src.metadata_source ? { source: src.metadata_source } : null,
          environment: (r as { environment?: unknown }).environment ?? null,
        })
        : null;
      return {
        ...r,
        ...Object.fromEntries(BREAKDOWN_FIELDS.map((f) => [f, eb?.[f] ?? null])),
        ...Object.fromEntries(['known_by', 'evidence_level', 'evidence_checks', 'author_model', 'checked_by', 'risk_kind', 'detector'].map((f) => [f, eb?.[f] ?? null])),
        ...(breakdown ? { breakdown } : {}),
        project_name: projectNames.get((r as { project_id: string }).project_id) ?? null,
        dispatch_block,
        bug_state,
        // When a guess leaves the Signals tab; null on a bug.
        signal_expires_at:
          (r as { lane?: string | null }).lane === 'signal'
            ? signalExpiresAt((r as { created_at?: string | null }).created_at)
            : null,
        signal_kind: signalKinds.get(rid) ?? null,
        dedup_count: stats?.reports ?? 1,
        // A backlog item reached nobody: the importer gave each row its own
        // anonymous key, so every one read "1 person" (re-check 2026-12-01 night).
        unique_users: backlogRow ? 0 : (stats?.users ?? 0),
        unique_sessions: backlogRow ? 0 : (stats?.sessions ?? 0),
        // A signed identity may carry only an id; the name then comes from the report itself, unsigned.
        reporter_display_name: identity?.display_name ?? src.reporter_name ?? null,
        reporter_jwt_verified: Boolean(identity?.jwt_verified_at && (identity.display_name || !src.reporter_name)),
      };
    });

    return c.json({ ok: true, data: { reports: enriched, total: count ?? 0, ...(wantFacets ? { facets, testFallback, breakdownsShown: showBreakdowns } : {}) } });
  });

  // Wave S3 (PERF / MCP): server-side semantic similarity for reports.
  //
  // The MCP client used to fetch every report in a project and run cosine
  // similarity in JS — O(N) bytes over the wire per tool call. On a project
  // with 10k reports this was ~6 MB transfer and 300 ms of client compute.
  // We push it down into pgvector here; the response is the top-K report
  // headers with a similarity score attached.
  //
  // The query text is embedded on the server (voyage-3 or fallback) so the
  // caller never has to ship vectors. That also keeps the embedding model
  // pinned server-side, matching what `getRelevantCode` uses for RAG.
  app.post('/v1/admin/reports/similarity', adminOrApiKey(), async (c) => {
    const userId = c.get('userId') as string;
    const body = (await c.req.json().catch(() => ({}))) as {
      query?: string;
      projectId?: string;
      k?: number;
      threshold?: number;
    };
    const query = body.query?.trim();
    if (!query) return c.json({ ok: false, error: { code: 'MISSING_QUERY', message: 'Say what to search for in query.' } }, 400);
    const tooLong = questionTooLong(query, 'search text');
    if (tooLong) return c.json({ ok: false, error: tooLong }, 400);

    const db = getServiceClient();

    // Scope: every project the caller can access (owner OR org member).
    // Optional projectId narrows further; we still require it to be inside
    // the accessible set so a member can't NL-query a project they don't see.
    // Without one: the chosen team's apps, and the strictest one's AI key pays.
    let projectIds = body.projectId ? await callerReachableProjectIds(c, db, userId) : await callerProjectIds(c, db, userId);
    if (body.projectId) {
      if (!projectIds.includes(body.projectId)) {
        return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'You do not have access to this.' } }, 403);
      }
      projectIds = [body.projectId];
    }
    if (projectIds.length === 0) return c.json({ ok: true, data: { results: [] } });

    // Every search pays for an embedding, so it stops when the counter can't be read. Only the MCP tools call this.
    const { error: rateErr } = await db.rpc('scoped_rate_limit_claim', {
      p_user_id: userId,
      p_scope: 'reports-similarity',
      p_max_per_window: SIMILARITY_MAX_PER_HOUR,
      p_window: '1 hour',
    });
    if (rateErr) {
      const limited = (rateErr.message ?? '').includes('rate_limit_exceeded');
      if (!limited) log.error('rate limit RPC failed; refusing the call', { scope: 'reports-similarity', err: errorForLog(rateErr) });
      c.header('Retry-After', limited ? '3600' : '30');
      return limited
        ? c.json({ ok: false, error: { code: 'RATE_LIMITED', message: `You can search for similar reports ${SIMILARITY_MAX_PER_HOUR} times an hour. Try again next hour.` } }, 429)
        : c.json({ ok: false, error: { code: 'RATE_LIMIT_UNAVAILABLE', message: 'The search for similar reports is paused for a moment. Try again shortly.' } }, 503);
    }

    const k = Math.min(Math.max(Number(body.k) || 20, 1), 100);
    const threshold = Math.min(Math.max(Number(body.threshold) || 0.2, 0), 1);

    try {
      const { createEmbedding } = await import('../../_shared/embeddings.ts');
      // One text for all of them, so the strictest AI privacy setting decides.
      const payer = await strictestPrivacyProject(db, projectIds);
      const embedding = await createEmbedding(query, { projectId: payer, functionName: 'reports-search' });
      const embeddingLiteral = `[${embedding.join(',')}]`;

      // Fan out match_report_embeddings per project concurrently; merge,
      // sort, and trim. Per-project RPC lets us reuse the existing index.
      const perProject = await Promise.all(
        projectIds.map(async (pid) => {
          const { data, error } = await db.rpc('match_report_embeddings', {
            query_embedding: embeddingLiteral,
            match_threshold: threshold,
            match_count: k,
            p_project_id: pid,
          });
          if (error) throw error;
          return (data ?? []) as Array<{
            report_id: string;
            similarity: number;
            description: string;
            category: string;
            created_at: string;
            report_group_id: string | null;
          }>;
        }),
      );

      const merged = perProject
        .flat()
        .sort((a, b) => b.similarity - a.similarity)
        .slice(0, k)
        .map((r) => ({
          reportId: r.report_id,
          similarity: r.similarity,
          description: r.description,
          category: r.category,
          createdAt: r.created_at,
          reportGroupId: r.report_group_id,
        }));

      return c.json({ ok: true, data: { results: merged } });
    } catch (err) {
      const { searchRefusal } = await import('../../_shared/embeddings.ts');
      const refused = searchRefusal(err, 'This search', projectIds.length);
      if (refused) return c.json({ ok: false, error: { code: refused.code, message: refused.message } }, refused.status);
      return dbErrorAs(c, { message: err instanceof Error ? err.message : String(err) }, 'SIMILARITY_FAILED', 'Could not look for similar reports. Try again in a moment.');
    }
  });

  app.get('/v1/admin/reports/:id', adminOrApiKey(), async (c) => {
    const idParsed = parseUuidParam(c);
    if (!idParsed.ok) return idParsed.error;
    const reportId = idParsed.value;
    const userId = c.get('userId') as string;
    const db = getServiceClient();

    const { data, error } = await db.from('reports').select('*').eq('id', reportId).single();
    if (error || !data) return reportNotFoundResponse(c, db, userId, null);

    const allowed = await canAccessReportProject(c, db, userId, data.project_id as string);
    if (!allowed) return reportNotFoundResponse(c, db, userId, data.project_id as string);
    const onlyReads = await viewerOnly(db, userId, [data.project_id as string]);

    // A person opening the report in the console has seen the reporter's
    // latest reply (clears the unread dot). MCP / API-key reads do not count:
    // an agent reading the report is not the developer seeing it. A viewer's look does not clear it
    // for the team either (security review r5, W2). `?seen=0`: the console reads it for a button
    // (copying the fix prompt from the list) and shows nobody the reply, so the mark stays.
    if (c.get('authMethod') === 'jwt' && !onlyReads && c.req.query('seen') !== '0') {
      runInBackground(
        (async () => {
          const { error: seenErr } = await db
            .from('reports')
            .update({ admin_seen_at: new Date().toISOString() })
            .eq('id', reportId);
          if (seenErr) log.warn('admin_seen_at stamp failed', { reportId, err: errorForLog(seenErr) });
        })(),
        'admin_seen_at',
      );
    }

    // Attach the LLM invocation timeline for this report so the detail page can
    // deep-link to Langfuse traces for each pipeline stage (fast-filter, classify-report,
    // judge-batch). Cheaper to fetch alongside the report than as a separate round-trip.
    // Also pull the linked fix attempts + judge eval so the PDCA receipt strip
    // on the report detail page can render without another network hop.
    // Inventory anchor: walk graph_edges to find the action node this report is
    // filed against (edge type='reports_against') and return its metadata so
    // MCP get_fix_context.inventoryAction is always populated when one exists.
    // Extract W3C traceparent trace-id from custom_metadata so we can join backend_spans.
    // traceparent format: 00-<32hex trace_id>-<16hex parent_id>-<flags>
    const customMeta = data.custom_metadata as Record<string, unknown> | null
    const rawTraceparent = typeof customMeta?.traceparent === 'string' ? customMeta.traceparent : null
    const traceparentTraceId = rawTraceparent ? (rawTraceparent.split('-')[1] ?? null) : null
    const sentryTraceId = typeof data.sentry_trace_id === 'string' ? data.sentry_trace_id : null

    // Build trace_id filter for backend_spans: match on sentry_trace_id or W3C traceparent trace-id.
    const traceIds = Array.from(new Set([traceparentTraceId, sentryTraceId].filter((t): t is string => Boolean(t))))

    const [invocationsRes, fixesRes, judgeRes, inventoryAnchorRes, endUserRes, childrenRes, testerSubRes, backendSpansRes, anomaliesRes, projectRes] = await Promise.all([
      db
        .from('llm_invocations')
        .select(
          'id, function_name, stage, used_model, primary_model, fallback_used, fallback_reason, status, error_message, latency_ms, input_tokens, output_tokens, key_source, langfuse_trace_id, prompt_version, created_at',
        )
        .eq('report_id', reportId)
        .order('created_at', { ascending: true })
        .limit(20),
      db
        .from('fix_attempts')
        .select(
          // summary / rationale / failure_category: the bug page's "Proposed fix" (ADR 0075 §4).
          'id, status, agent, pr_url, pr_number, branch, commit_sha, files_changed, lines_changed, summary, rationale, failure_category, review_passed, review_reasoning, check_run_status, check_run_conclusion, ci_infra, pr_state, merged_at, shipped_at, merged_via_pr_number, merged_via_pr_url, llm_model, error, started_at, completed_at, created_at, langfuse_trace_id, inventory_action_node_id, spec_validation_warnings',
        )
        .eq('report_id', reportId)
        .order('created_at', { ascending: false })
        .limit(5),
      db
        .from('classification_evaluations')
        .select('id, judge_score, classification_agreed, judge_reasoning, created_at')
        .eq('report_id', reportId)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
      // Resolve the inventory action this report was filed against via
      // `get_report_inventory_action` (migration 20260511120000). The RPC
      // walks two paths in order:
      //   1. graph_nodes(node_type='report_group', label=reportId)
      //        → graph_edges(edge_type='reports_against')
      //        → graph_nodes(node_type='action')
      //      (populated by classify-report → linkReportToAction)
      //   2. fix_dispatch_jobs.inventory_action_node_id fallback
      //      (covers reports that were dispatched but never classified)
      // Returns NULL when neither path resolves — UI shows no Origin drawer.
      db
        .rpc('get_report_inventory_action', { p_report_id: reportId })
        .maybeSingle(),
      // Join end_users for display_name + jwt_verified_at (reporter identity).
      // Only run if the report row has an end_user_id FK.
      data.end_user_id
        ? db
            .from('end_users')
            .select('id, display_name, email_hash, jwt_verified_at, external_user_id, jwt_provider')
            .eq('id', data.end_user_id)
            .maybeSingle()
        : Promise.resolve({ data: null, error: null }),
      db
        .from('reports')
        .select('id')
        .eq('parent_report_id', reportId)
        .order('created_at', { ascending: false })
        .limit(20),
      data.tester_submission_id
        ? db
            .from('tester_submissions')
            .select(`
              id, status, points_awarded, reviewer_note,
              mushi_testers!tester_submissions_tester_id_fkey ( public_handle, display_name ),
              published_apps!tester_submissions_app_id_fkey ( name )
            `)
            .eq('id', data.tester_submission_id)
            .maybeSingle()
        : Promise.resolve({ data: null, error: null }),
      // Phase 1a: JOIN backend_spans on trace_id — server-side spans recorded when the
      // client's W3C traceparent header was propagated. Keyed on sentry_trace_id or
      // the trace-id from custom_metadata.traceparent (whichever is present).
      traceIds.length > 0
        ? db
            .from('backend_spans')
            .select('id, trace_id, session_id, span_json, ingested_at')
            .eq('project_id', data.project_id as string)
            .in('trace_id', traceIds)
            .order('ingested_at', { ascending: true })
            .limit(50)
        : Promise.resolve({ data: null, error: null }),
      // Phase 2a: JOIN anomaly_detections when this report was auto-filed by CI metrics
      // pipeline, providing statistical provenance ("X σ above baseline") for diagnoses.
      db
        .from('anomaly_detections')
        // `ts` keeps the response field the console reads; the column is detected_at.
        .select('metric_name, baseline_mean, baseline_std, score, threshold, value, ts:detected_at')
        .eq('auto_report_id', reportId)
        .order('detected_at', { ascending: false })
        .limit(5),
      // The header's Project chip shows the name, not an 8-char uuid prefix.
      db.from('projects').select('name').eq('id', data.project_id as string).maybeSingle(),
    ]);

    const testerSubRow = testerSubRes.data as {
      id: string
      status: string
      points_awarded: number | null
      reviewer_note: string | null
      mushi_testers: { public_handle?: string; display_name?: string } | null
      published_apps: { name?: string } | null
    } | null

    const tester_submission = testerSubRow
      ? {
          id: testerSubRow.id,
          status: testerSubRow.status,
          points_awarded: testerSubRow.points_awarded ?? 0,
          tester_handle:
            testerSubRow.mushi_testers?.public_handle
            ?? testerSubRow.mushi_testers?.display_name
            ?? null,
          app_name: testerSubRow.published_apps?.name ?? null,
          reviewer_note: testerSubRow.reviewer_note ?? null,
        }
      : null

    // Compose a first-class, paste-ready fix packet so every surface
    // (report-detail UI, MCP get_fix_context, GET …/fix-context, CLI mushi fix)
    // shares one generator instead of each reshaping the row. Best-effort: RAG
    // hints and blast radius enrich the packet when available but never block
    // the response.
    // Merged fix → is it live? Places each deploy target's newest commit
    // before or after the merge (deploy_drift run heads, earlier
    // deploy_observations). null unless the report reads as fixed, a fix
    // merged and a declared production deploy target reported a commit;
    // `unknown` (never `live`) on a failed read or when a merged attempt's PR
    // is in a repo other than the one the deploy heads come from.
    const [{ fixPacket: fix_packet, agentNotices, agentNotice, lastDeploy }, deploy_live, knownIssuesRes, knownIssuesOptInRes, sentryLinksRes, fixTruths, repairRes] = await Promise.all([
      buildReportFixPacket(
        db,
        data as Record<string, unknown>,
        inventoryAnchorOf(inventoryAnchorRes.data),
        !onlyReads,
      ),
      loadReportDeployLive(
        db,
        { project_id: data.project_id as string, status: (data.status as string | null) ?? null },
        (fixesRes.data ?? []) as MergedFixRow[],
      ),
      // "Has anyone hit this?" results (known-issues.ts) and snippets a
      // person attached from the Research page; attached_by null = automatic.
      db
        .from('research_snippets')
        .select('id, url, title, snippet, attached_by, attached_at')
        .eq('attached_to_report_id', reportId)
        // Newest first: "Search again" adds results, and the oldest-five cut
        // hid exactly the ones the toast announced (review 2026-10-10).
        .order('attached_at', { ascending: false })
        .limit(12),
      // Whether the automatic search is on, so the page can say it is off.
      db
        .from('project_settings')
        .select('known_issues_search_enabled')
        .eq('project_id', data.project_id as string)
        .maybeSingle(),
      // The Sentry issues this report came from. resolved_at is stamped only
      // after Sentry answered a resolve (sentry-resolve-back.ts), so the page
      // can say "resolves when the fix merges" vs "resolved in Sentry".
      // last_seen_at: when Sentry last saw the issue (sentry-ingest.ts
      // recordSentryLastSeen); read without it while its migration is pending.
      // The same read fix-verifier's E4 sweep uses (live-proof.ts).
      readSentryLinks(db as never, data.project_id as string, reportId, 'external_id, external_url, resolved_at, archived_at'),
      // Every attempt and the key health, the same truth the list and every
      // fix count read. Not `fixesRes`: that stops at 5 rows.
      loadReportFixTruths(db as never, [reportId], { reviews: true, asks: true }).catch((err) => {
        log.warn('report detail: fix truths failed', { reportId, err: errorForLog(err) });
        return null;
      }),
      // How it was repaired (docs/experience/repair.md), derived by the view report_repair
      // (migration 20261215100000). null on any error, the view not applied yet included.
      db
        .from('report_repair')
        .select('initiator, repairer, path, timing, visibility, decided_by, fix_attempt_id, shipped_at, live_at, repaired_at, told_merged_at, told_fixed_at')
        .eq('report_id', reportId)
        .maybeSingle(),
    ]);
    // R4-2: how the decider was known, so the page tells a verified person from a console nobody
    // proved. Its own read of fix_decisions (the view stays as it is); an error leaves it out.
    const repairRow = (repairRes.error ? null : repairRes.data) as { fix_attempt_id?: string | null; decided_evidence?: string | null } | null;
    if (repairRow?.fix_attempt_id) {
      const { data: ev } = await db.from('fix_decisions').select('actor_evidence').eq('fix_attempt_id', repairRow.fix_attempt_id).maybeSingle();
      repairRow.decided_evidence = (ev as { actor_evidence?: string | null } | null)?.actor_evidence ?? null;
    }
    // F4: whether each open PR conflicts with its base (ci-sync, migration 20261215130100). Its own
    // read, so a database without the columns still serves the page (an error leaves them out).
    const fixRows = (fixesRes.data ?? []) as Array<Record<string, unknown>>;
    if (fixRows.length) {
      const { data: mergeRows, error: mergeErr } = await db
        .from('fix_attempts')
        .select('id, pr_mergeable_state, pr_base_ref')
        .in('id', fixRows.map((f) => f.id as string));
      if (!mergeErr) {
        const byId = new Map(((mergeRows ?? []) as Array<{ id: string; pr_mergeable_state: string | null; pr_base_ref: string | null }>).map((r) => [r.id, r]));
        for (const f of fixRows) {
          const m = byId.get(f.id as string);
          if (m) Object.assign(f, { pr_mergeable_state: m.pr_mergeable_state, pr_base_ref: m.pr_base_ref });
        }
      }
    }
    // E4 (ADR 0139): is the fix proved to work in production? Only for a bug closed as fixed. The
    // acceptance checks made from this report are read only once a deploy carried the fix. The
    // reads and the input are live-proof.ts's, which fix-verifier's sweep uses to write `verified`.
    // A fix a reopen or a regression undid proves nothing about this bug now (review r3 P1-1).
    const liveAt = earliestLiveAt((fixTruths?.attemptsByReport.get(reportId) ?? []).filter((a) => !isFixUndone(a, data as { status?: string | null; reopened_at?: string | null })));
    const acceptanceRuns = liveAt && (data.status === 'fixed' || data.status === 'resolved')
      ? await readAcceptanceRuns(db as never, data.project_id as string, reportId, liveAt)
      : [];
    const live_confirmation = liveConfirmation(liveProofInput(data as never, {
      liveAt,
      acceptanceRuns,
      sentryLinks: sentryLinksRes.error ? null : ((sentryLinksRes.data ?? []) as unknown as Array<{ last_seen_at?: string | null }>),
      // Silence proves the fix only if somebody used the app since (ADR 0139, amendment 2027-01-02).
      firstVisitAt: liveAt && (sentryLinksRes.data ?? []).length > 0 ? await readFirstVisit(db as never, data.project_id as string, liveAt) : null,
    }));
    // One status for the bug page header (ADR 0075 §4); the Fix offer reads the kinds (ADR 0134).
    const strata = await loadFixOutcomeStrata(db as never);
    const bug_state = deriveBugState({
      confirmed: live_confirmation,
      report: bugStateReportInput(data as Record<string, unknown>),
      truth: fixTruths?.truths.get(reportId) ?? null,
      // With the files of each fix: a merged fix to a server function says why it is not called live.
      attempts: (fixTruths?.attemptsByReport.get(reportId) ?? []).map((a) => ({ ...a, files_changed: (fixesRes.data ?? []).find((f) => f.id === a.id)?.files_changed })),
      reviewVerdicts: fixTruths?.reviewVerdicts ?? null, scopeNotes: fixTruths?.scopeNotes ?? null, asks: fixTruths?.asks ?? null,
      repoCheck: fixTruths?.repoChecks?.get(reportId) ?? null,
      deployLive: deploy_live,
      strata,
    });
    // Sentry settled it and has not seen it since: the page leads with the close, as the Fixes list does.
    const links = (sentryLinksRes.data ?? []) as unknown as SentryLinkState[];
    // true / false from project_settings; null when unknown (no row, the
    // column not migrated yet, or a failed read), so the page never claims
    // "off" on a guess.
    const optIn = (knownIssuesOptInRes.data as { known_issues_search_enabled?: unknown } | null)
      ?.known_issues_search_enabled;
    const known_issues_search_enabled = !knownIssuesOptInRes.error && typeof optIn === 'boolean' ? optIn : null;

    // A fix a local worker is running on it right now (ADR 0104): the close
    // dialogs say closing stops it. null when none, or when it cannot be read.
    // Its id, and the dispatch job's, are what "Stop this fix" stops.
    let active_run: { id: string; lane: string | null; started_at: string } | null = null;
    const jobRes = await db.from('fix_dispatch_jobs').select('id').eq('report_id', reportId).in('status', ['queued', 'running']).order('created_at', { ascending: false }).limit(1);
    const active_dispatch = ((jobRes.data ?? []) as Array<{ id: string }>)[0] ?? null;
    {
      const { data: run } = await db
        .from('work_claims')
        .select('id, lane_id, claimed_at')
        .eq('report_id', reportId)
        .eq('status', 'active')
        .gt('lease_until', new Date().toISOString())
        .limit(1);
      const row = ((run ?? []) as Array<{ id: string; lane_id: string; claimed_at: string }>)[0];
      if (row) {
        const { data: lane } = await db.from('work_lanes').select('name').eq('id', row.lane_id).maybeSingle();
        active_run = { id: row.id, lane: (lane as { name?: string } | null)?.name ?? null, started_at: row.claimed_at };
      }
    }

    // J3: offer "Diagnose again" when the code index grew a lot since the diagnosis. Read only when
    // Stage 2 recorded the count (one single-row read).
    const diagnose_again = indexedAtDiagnosis(data.stage2_analysis) == null
      ? null
      : diagnoseAgainOffer(data.stage2_analysis, await readIndexedFiles(db, data.project_id as string));

    // What an agent reads for the breakdown, beside the stored codes (_shared/breakdown-words.ts).
    const breakdown = breakdownWordsOf(data as Record<string, unknown>);

    return c.json({
      ok: true,
      data: {
        ...data,
        // Text written for an AI in what the reporter sent (a fixed check): said before it reaches a coding agent.
        ...agentNotices,
        // The packet's own sentences, for a prompt that puts the packet in its own data block (`mushi work`).
        agent_notice: agentNotice,
        // What the console's "Copy fix prompt" quotes. Agents get the packet; a second copy of the report would only cost them tokens.
        ...(c.get('authMethod') === 'jwt' ? { prompt_source: promptSourceOf(data as Record<string, unknown>) } : {}),
        ...(breakdown ? { breakdown } : {}),
        diagnose_again,
        // Signed now, for at most an hour, after the access check above. A stored link is never returned.
        screenshot_url: await signStoredObject(db, data.project_id as string, data.screenshot_path as string | null),
        llm_invocations: invocationsRes.data ?? [],
        fix_attempts: fixesRes.data ?? [],
        deploy_live,
        last_deploy: lastDeploy,
        bug_state: withSentryQuiet(bug_state, sentryLinksRes.error || links.length >= SENTRY_LINKS_MAX ? [] : links),
        live_confirmation,
        repair: repairRes.error ? null : (repairRes.data ?? null),
        project_name: (projectRes.data as { name?: string | null } | null)?.name ?? null,
        judge_eval: judgeRes.data ?? null,
        inventory_action: inventoryAnchorRes.data ?? null,
        reporter_identity: endUserRes.data ?? null,
        // Flat fallback so the console can show a reporter name even when
        // end_user_id was set after classification (or is missing entirely).
        reporter_display_name:
          (endUserRes.data as { display_name?: string | null } | null)?.display_name
          ?? ((customMeta?.user as { name?: unknown } | undefined)?.name as string | undefined)
          ?? (data as { reporter_user_id?: string | null }).reporter_user_id
          ?? null,
        child_report_ids: (childrenRes.data ?? []).map((r: { id: string }) => r.id),
        // null on a failed read, so the page never claims "not from Sentry" on a guess.
        sentry_links: sentryLinksRes.error ? null : (sentryLinksRes.data ?? []),
        tester_submission,
        fix_packet,
        // Phase 1a: backend spans joined by W3C trace_id for trace waterfall display.
        // Spans have the shape: { id, trace_id, session_id, span_json, ingested_at }
        // where span_json = { spanId, parentSpanId, name, status, duration_ms, attributes }.
        backend_spans: backendSpansRes.data ?? [],
        // Phase 2a: anomaly context when this report was auto-filed by CI metric regression.
        // Provides provenance: baseline_mean/std + score (σ above baseline) + threshold.
        anomalies: anomaliesRes.data ?? [],
        known_issues: knownIssuesRes.data ?? [],
        known_issues_search_enabled,
        active_run,
        active_dispatch,
      },
    });
  });

  // "Search again" on "Others who hit this": run the known-issue lookup now
  // (developer index, then GitHub / Stack Overflow) and attach any results
  // not already on the report. Spends the project's own Firecrawl credits.
  // "Check this commit" (ADR 0104): is the commit an agent named as the fix
  // on the app's default branch? Reads only the commit that agent named, from
  // the app's connected GitHub repositories. Closing stays the person's call.
  app.post('/v1/admin/reports/:id/check-commit', jwtAuth, async (c) => {
    const idParsed = parseUuidParam(c);
    if (!idParsed.ok) return idParsed.error;
    const reportId = idParsed.value;
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const { data: report, error } = await db.from('reports').select('id, project_id, created_at').eq('id', reportId).maybeSingle();
    if (error) return dbError(c, error);
    const access = report ? await userCanAccessProject(db, userId, report.project_id as string) : { allowed: false };
    if (!report || !access.allowed) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Report not found' } }, 404);
    }
    try {
      const check = await checkVerdictCommit(db, report as { id: string; project_id: string; created_at: string | null });
      return c.json({ ok: true, data: check });
    } catch (err) {
      log.warn('check-commit failed', { reportId, err: errorForLog(err) });
      return c.json({ ok: false, error: { code: 'CHECK_FAILED', message: 'The check could not run. Try again in a minute.' } }, 503);
    }
  });

  app.post('/v1/admin/reports/:id/known-issues', jwtAuth, async (c) => {
    const idParsed = parseUuidParam(c);
    if (!idParsed.ok) return idParsed.error;
    const reportId = idParsed.value;
    const userId = c.get('userId') as string;
    const db = getServiceClient();

    const { data: report, error } = await db
      .from('reports')
      .select('id, project_id, description, custom_metadata, console_logs')
      .eq('id', reportId)
      .maybeSingle();
    if (error) return dbError(c, error);
    if (!report) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Report not found' } }, 404);
    }
    const access = await userCanAccessProject(db, userId, report.project_id as string);
    if (!access.allowed) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Report not found' } }, 404);
    }
    // A search spends the project's Firecrawl credits: viewers are read-only,
    // and each app gets KNOWN_ISSUE_SEARCHES_PER_HOUR searches an hour. A
    // limiter error refuses the search rather than letting it through.
    const viewerDenied = denyViewerWrite(c, access.role, 'search the web for this error');
    if (viewerDenied) return viewerDenied;
    const { error: rateErr } = await db.rpc('scoped_rate_limit_claim', {
      p_user_id: report.project_id as string,
      p_scope: 'known_issues_search',
      p_max_per_window: KNOWN_ISSUE_SEARCHES_PER_HOUR,
      p_window: '1 hour',
    });
    if (rateErr) {
      const limited = (rateErr.message ?? '').includes('rate_limit_exceeded');
      if (!limited) log.warn('known-issues rate limit check failed', { err: errorForLog(rateErr) });
      return c.json(
        {
          ok: false,
          error: {
            code: limited ? 'RATE_LIMITED' : 'RATE_LIMIT_UNAVAILABLE',
            message: limited
              ? `This app already ran ${KNOWN_ISSUE_SEARCHES_PER_HOUR} web searches in the last hour. Try again later.`
              : 'The search did not run. Retry in a moment.',
          },
        },
        limited ? 429 : 503,
      );
    }

    const { lookupKnownIssues } = await import('../../_shared/known-issues.ts');
    const result = await lookupKnownIssues(db, {
      projectId: report.project_id as string,
      reportId,
      description: (report.description as string | null) ?? null,
      customMetadata: (report.custom_metadata as Record<string, unknown> | null) ?? null,
      consoleLogs: report.console_logs,
      force: true,
      requestedBy: userId,
    });
    if (result.skipped === 'disabled') {
      return c.json(
        { ok: false, error: { code: 'KNOWN_ISSUES_SEARCH_OFF', message: 'Turn on "Search the web for known fixes" in Settings → Web tools first.' } },
        412,
      );
    }
    if (result.skipped === 'no_key') {
      return c.json(
        { ok: false, error: { code: 'FIRECRAWL_NOT_CONFIGURED', message: 'Add a Firecrawl key in Settings → AI keys first.' } },
        412,
      );
    }
    if (result.skipped === 'error') {
      return c.json({ ok: false, error: { code: 'SEARCH_FAILED', message: 'The search did not run. Retry in a moment.' } }, 502);
    }
    return c.json({ ok: true, data: result });
  });

  // Unified timeline — merges reporter comments, fixes, QA, pipelines, Ask Mushi.
  app.get('/v1/admin/reports/:id/timeline', adminOrApiKey(), async (c) => {
    const idParsed = parseUuidParam(c);
    if (!idParsed.ok) return idParsed.error;
    const reportId = idParsed.value;
    const userId = c.get('userId') as string;
    const db = getServiceClient();

    const projectIds = await callerReachableProjectIds(c, db, userId);

    const { data: report, error } = await db
      .from('reports')
      .select('id, project_id')
      .eq('id', reportId)
      .in('project_id', projectIds)
      .maybeSingle();

    if (error) return dbError(c, error);
    if (!report) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Report not found' } }, 404);
    }

    const timeline = await buildUnifiedReportTimeline(db, report.project_id as string, reportId);
    return c.json({ ok: true, data: { report_id: reportId, timeline } });
  });

  // Short-lived signed URL for the report's stored rrweb replay JSON. The SDK
  // uploads replays > 120 events to object storage (custom_metadata.replayPath)
  // instead of inlining them; the console player fetches through here.
  app.get('/v1/admin/reports/:id/replay-url', adminOrApiKey(), async (c) => {
    const idParsed = parseUuidParam(c);
    if (!idParsed.ok) return idParsed.error;
    const reportId = idParsed.value;
    const userId = c.get('userId') as string;
    const db = getServiceClient();

    const projectIds = await callerReachableProjectIds(c, db, userId);

    const { data: report, error } = await db
      .from('reports')
      .select('id, project_id, custom_metadata')
      .eq('id', reportId)
      .in('project_id', projectIds)
      .maybeSingle();

    if (error) return dbError(c, error);
    if (!report) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Report not found' } }, 404);
    }

    const replayPath = (report.custom_metadata as { replayPath?: unknown } | null)?.replayPath;
    if (typeof replayPath !== 'string' || !replayPath) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'No stored replay for this report' } }, 404);
    }

    const link = await linkStoredObject(db, report.project_id as string, replayPath, 600);
    if (link.url === null && link.why !== 'failed') {
      // Not a storage failure: the path is not this app's (refused, as the
      // delete does), or the file is gone while its report was kept.
      log.warn('Replay not available', { reportId, why: link.why });
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'No stored replay for this report' } }, 404);
    }
    if (link.url === null) {
      log.error('Replay signed URL failed', { reportId, error: errorForLog(link.error) });
      return c.json(
        { ok: false, error: { code: 'STORAGE_ERROR', message: 'Could not sign replay URL' } },
        502,
      );
    }
    return c.json({ ok: true, data: { url: link.url, expires_in: 600 } });
  });

  // Admin/MCP twin of POST /v1/sync/reports/:id/reply. Behind adminOrApiKey so
  // org-scoped MCP keys can reply (the /v1/sync route's apiKeyAuth rejects
  // them). Shares postReporterReply() with the SDK/CLI route — one impl.
  app.post('/v1/admin/reports/:id/reply', adminOrApiKey({ scope: 'mcp:write' }), async (c) => {
    const idParsed = parseUuidParam(c);
    if (!idParsed.ok) return idParsed.error;
    const reportId = idParsed.value;
    const userId = c.get('userId') as string;
    const db = getServiceClient();

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid JSON body' } }, 400);
    }

    const body = (rawBody ?? {}) as { message?: unknown; author_name?: unknown };
    const message = typeof body.message === 'string' ? body.message.trim() : '';
    if (!message || message.length > 10_000) {
      return c.json(
        { ok: false, error: { code: 'VALIDATION_ERROR', message: 'message is required (1–10000 chars)' } },
        422,
      );
    }
    const authorName =
      typeof body.author_name === 'string' && body.author_name.trim().length > 0
        ? body.author_name.trim().slice(0, 100)
        : 'Mushi Mushi Admin';

    // Resolve the report's owning project within the caller's scope (handles
    // org-scoped keys via callerProjectIds) before posting the reply.
    const projectIds = await callerReachableProjectIds(c, db, userId);
    if (projectIds.length === 0) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Report not found' } }, 404);
    }

    const { data: report, error } = await db
      .from('reports')
      .select('project_id')
      .eq('id', reportId)
      .in('project_id', projectIds)
      .maybeSingle();
    if (error) return dbError(c, error);
    if (!report) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Report not found' } }, 404);
    }

    const result = await postReporterReply(db, {
      projectId: report.project_id as string,
      reportId,
      message,
      authorName,
    });
    return c.json(result.body, result.status);
  });

  // Admin/MCP twin of GET /v1/sync/two-way-health. two-way health is a
  // single-project snapshot: the caller's scope must resolve to exactly one
  // project (project-scoped key, JWT + X-Mushi-Project-Id, or org key +
  // project_id). Powers get_two_way_comms_health for org-scoped keys.
  app.get('/v1/admin/two-way-health', adminOrApiKey(), async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();

    const projectIds = await callerProjectIds(c, db, userId);
    if (projectIds.length === 0) {
      return c.json(
        { ok: false, error: { code: 'PROJECT_SCOPE', message: 'No accessible project for this caller' } },
        403,
      );
    }
    if (projectIds.length > 1) {
      return c.json(
        {
          ok: false,
          error: {
            code: 'PROJECT_REQUIRED',
            message: 'Multiple projects in scope — specify project_id (org-scoped key).',
          },
        },
        400,
      );
    }

    return c.json({ ok: true, data: await computeTwoWayHealth(db, projectIds[0]) });
  });

  app.patch('/v1/admin/reports/:id', adminOrApiKey({ scope: 'mcp:write' }), async (c) => {
    const idParsed = parseUuidParam(c);
    if (!idParsed.ok) return idParsed.error;
    const reportId = idParsed.value;
    const userId = c.get('userId') as string;
    const body = await c.req.json();
    const db = getServiceClient();

    const projectIds = await callerReachableProjectIds(c, db, userId);

    const allowedFields: Record<string, boolean> = {
      status: true,
      severity: true,
      category: true,
      component: true,
      closed_reason: true,
    };
    const updates: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(body)) {
      if (allowedFields[key]) updates[key] = value;
    }

    // "Unset" clears severity (null). '' violates the DB CHECK and used to
    // surface as a 500 "could not load this data" on every attempt.
    if (updates.severity !== undefined) {
      const sev = parseSeverityUpdate(updates.severity);
      if (!sev.ok) {
        return c.json(
          { ok: false, error: { code: 'VALIDATION_ERROR', message: 'severity must be critical, high, medium, low, or empty to clear it' } },
          400,
        );
      }
      updates.severity = sev.value;
    }

    // A person setting the category in triage is the decision that lets a
    // reporter's feature request go to auto-fix (report-category.ts).
    if (updates.category !== undefined) {
      if (typeof updates.category !== 'string' || !(CLASSIFIER_REPORT_CATEGORIES as readonly string[]).includes(updates.category)) {
        return c.json(
          { ok: false, error: { code: 'VALIDATION_ERROR', message: `category must be one of: ${CLASSIFIER_REPORT_CATEGORIES.join(', ')}` } },
          400,
        );
      }
      updates.category_confirmed_at = new Date().toISOString();
      updates.category_confirmed_by = userId;
    }

    // Plan 018: why a dismissed report was closed (shown to the reporter) and
    // an optional message posted to the reporter as a visible developer reply.
    if (updates.closed_reason !== undefined && updates.closed_reason !== null) {
      if (typeof updates.closed_reason !== 'string' || !CLOSED_REASONS.has(updates.closed_reason)) {
        return c.json(
          {
            ok: false,
            error: {
              code: 'VALIDATION_ERROR',
              message: `closed_reason must be one of: ${[...CLOSED_REASONS].join(', ')}`,
            },
          },
          400,
        );
      }
    }
    const reporterMessage =
      typeof body.reporter_message === 'string' ? body.reporter_message.trim() : '';
    if (reporterMessage.length > 10_000) {
      return c.json(
        { ok: false, error: { code: 'VALIDATION_ERROR', message: 'reporter_message is at most 10000 chars' } },
        400,
      );
    }
    // `note`: why the change was made, kept as a team note (internal, never
    // sent to the reporter). MCP transition_status sends its `reason` here.
    let teamNote = typeof body.note === 'string' ? body.note.trim() : '';
    if (teamNote.length > 4_000) {
      return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'note is at most 4000 chars' } }, 400);
    }
    // "How was it fixed?" from the close dialog (a commit, a PR link or a
    // short note): kept as a team note with the close, so closing carries its
    // evidence in one step (ADR 0104). Only with a close as fixed.
    const fixedHow = typeof body.fixed_how === 'string' ? body.fixed_how.trim() : '';
    if (fixedHow) {
      if (fixedHow.length > 1_000) {
        return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'fixed_how is at most 1000 chars' } }, 400);
      }
      if (updates.status !== 'resolved' && updates.status !== 'fixed') {
        return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'fixed_how goes with status "fixed"' } }, 400);
      }
      teamNote = [`How it was fixed: ${fixedHow}`, teamNote].filter(Boolean).join('\n\n');
    }
    // "Anything to add?" from the close picker: why it was closed, in the
    // person's own words. Kept as a team note with the dismiss, so saying why
    // is not a second step after closing (live walk 2026-12-05).
    const closedNote = typeof body.closed_note === 'string' ? body.closed_note.trim() : '';
    if (closedNote) {
      if (closedNote.length > 1_000) {
        return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'closed_note is at most 1000 chars' } }, 400);
      }
      if (updates.status !== 'dismissed') {
        return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'closed_note goes with status "dismissed"' } }, 400);
      }
      teamNote = [`${CLOSED_NOTE_PREFIX}${closedNote}`, teamNote].filter(Boolean).join('\n\n');
    }
    // "Accept the risk" (F14): a reason, and the day to look again (`accepted_until`).
    let acceptedUntil: string | null = null;
    if (updates.closed_reason === 'accepted_risk') {
      if (!closedNote) {
        return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'Say why you accept the risk (closed_note).' } }, 400);
      }
      const until = acceptedRiskUntil(body.accepted_until, new Date());
      if (!until.ok) return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: until.message } }, 400);
      acceptedUntil = until.value;
    } else if (body.accepted_until !== undefined) {
      return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'accepted_until goes with closed_reason "accepted_risk"' } }, 400);
    }
    // What the reporter of an end user's report hears about the close (close-notice.ts): their
    // one line (`reporter_line`), or why they are not told (`reporter_silent_why`). Neither: the
    // default line for the reason. Never silent without a recorded reason (P1-E, 2026-12-09).
    const closeNoticeReq = parseCloseNoticeRequest(body);
    if (!closeNoticeReq.ok) return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: closeNoticeReq.message } }, 400);
    if ((closeNoticeReq.value.line || closeNoticeReq.value.silentWhy) && updates.status !== 'dismissed') {
      return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'reporter_line and reporter_silent_why go with status "dismissed"' } }, 400);
    }

    if (typeof updates.status === 'string') {
      const normalized = normalizeAdminStatus(updates.status as string);
      if (!normalized) {
        return c.json(
          { ok: false, error: { code: 'INVALID_STATUS', message: `Unknown status: ${updates.status}` } },
          400,
        );
      }
      // resolved (admin alias) maps to fixed for storage + reporter notifications
      updates.status = normalized === 'resolved' ? 'fixed' : normalized;
      if (updates.status === 'verified' && c.get('authMethod') !== 'jwt') {
        return c.json({ ok: false, error: { code: 'PERSON_ONLY', message: VERIFIED_IS_A_PERSONS } }, 403);
      }
      if (updates.status === 'verified' && isAgentAccount(userId)) {
        return c.json({ ok: false, error: { code: 'AGENT_ACCOUNT', message: VERIFIED_IS_NOT_AN_AGENTS } }, 403);
      }
    }

    // Leaving `dismissed` clears the reason; a reason only rides on dismissed.
    if (typeof updates.status === 'string' && updates.status !== 'dismissed' && updates.closed_reason === undefined) {
      updates.closed_reason = null;
    }
    // How it was closed: one at a time by a person, or a bulk button or an agent looping here.
    if (updates.status === 'dismissed') {
      updates.closed_via = closeVia(body.via, c.get('authMethod') === 'jwt' ? consoleSignalsOf(body, c.req.header('User-Agent')) : null);
    }
    // Reopening by hand records when, as an alert or a reporter reply does;
    // the console's regression chain reads it.
    if (updates.status === 'reopened') {
      updates.reopened_at = new Date().toISOString();
    }
    // Fixed by hand (or by an API key, e.g. `mushi work --recheck`) records
    // when, as a merged fix does: time-to-fix and the release notes read it.
    // 2026-11-12: 128 reports closed this way had no fixed_at.
    if (updates.status === 'fixed') {
      updates.fixed_at = new Date().toISOString();
    } else if (typeof updates.status === 'string' && OPEN_AGAIN.has(updates.status)) {
      updates.fixed_at = null;
    }

    // "Waiting on the owner" (waiting-on-owner.ts): set with an optional reason, or cleared.
    const waitingChange = parseWaitingOnOwnerUpdate(body.waiting_on_owner);
    if (waitingChange === 'invalid') {
      return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'waiting_on_owner is null, true or { reason } (at most 1000 chars)' } }, 400);
    }

    // "Not how it broke?": a person's correction of the breakdown (ADR 0133), { primary, secondary?, reason? }.
    const breakdownParsed = body.breakdown === undefined ? null : parseBreakdownUpdate(body.breakdown);
    if (breakdownParsed && !breakdownParsed.ok) {
      return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: breakdownParsed.message } }, 400);
    }
    const breakdown = breakdownParsed?.ok ? breakdownParsed.value : null;
    // A person's label is the calibration ground truth: an API key (an agent, MCP) cannot write one.
    if (breakdown && c.get('authMethod') !== 'jwt') {
      return c.json({ ok: false, error: { code: 'PERSON_ONLY', message: 'A person corrects the breakdown in the console; an API key cannot.' } }, 403);
    }

    if (Object.keys(updates).length === 0 && !reporterMessage && !teamNote && !waitingChange && !breakdown) {
      return c.json(
        { ok: false, error: { code: 'NO_FIELDS', message: 'No valid fields to update' } },
        400,
      );
    }

    // Fetch report before update for reputation tracking
    const { data: report } = await db
      .from('reports')
      .select('project_id, reporter_token_hash, reporter_kind, status, report_group_id, source, custom_metadata')
      .eq('id', reportId)
      .in('project_id', projectIds)
      .single();
    if (!report) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Report not found' } }, 404);
    // Viewers have read-only access (an API key bound to the app resolves as its owner).
    const patchAccess = await callerCanAccessProject(c, db, userId, report.project_id as string);
    if (!patchAccess.allowed) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Report not found' } }, 404);
    const patchViewer = denyViewerWrite(c, patchAccess.role, 'change a report');
    if (patchViewer) return patchViewer;
    // R4-2: a category a person set counts as a Judge review only with the console's fresh passkey
    // or authenticator proof (Accept / Keep); otherwise it is saved, unverified.
    if (updates.category_confirmed_at !== undefined) {
      const proof = wantsProof(body) ? await claimPersonProof(c, db, { purpose: 'category', items: [reportId] }) : null;
      updates.category_confirmed_evidence = isAgentAccount(userId) ? 'agent_account' : proof?.ok ? 'person_verified' : 'console_unverified';
    }
    // Read apart from the select above, so a database without the breakdown columns still saves a close.
    let relabelledFrom: string | null = null;
    if (breakdown) {
      const { data: prev, error: prevErr } = await db.from('reports').select('eb_primary, experience').eq('id', reportId).maybeSingle();
      if (prevErr) {
        return isMissingColumnError(prevErr)
          ? c.json({ ok: false, error: { code: 'MIGRATION_PENDING', message: MIGRATION_PENDING_MESSAGE } }, 409)
          : dbError(c, prevErr);
      }
      relabelledFrom = typeof prev?.eb_primary === 'string' ? prev.eb_primary : null;
      Object.assign(updates, personRelabel(prev ?? {}, breakdown, new Date().toISOString()));
    }
    if (acceptedUntil) {
      // Kept with the report; nothing reopens it on that day yet (report-close-reasons.ts).
      const meta = ((report as { custom_metadata?: Record<string, unknown> | null }).custom_metadata ?? {}) as Record<string, unknown>;
      updates.custom_metadata = { ...meta, accepted_risk: { until: acceptedUntil, at: new Date().toISOString(), by: userId ?? null } };
    }
    if (waitingChange) {
      updates.custom_metadata = withWaitingOnOwner((updates.custom_metadata as Record<string, unknown> | undefined) ?? (report as { custom_metadata?: Record<string, unknown> | null }).custom_metadata, waitingChange, userId ?? null, new Date().toISOString());
    }
    // Review r3 follow-up: a reopen starts a new automatic-work budget, so its stop goes too
    // (report-auto-budget.ts activeAutoPause ignores an older stop on every other reopen path).
    if (updates.status === 'reopened') {
      const meta = ((updates.custom_metadata as Record<string, unknown> | undefined) ?? (report as { custom_metadata?: Record<string, unknown> | null }).custom_metadata ?? {}) as Record<string, unknown>;
      if ('auto_paused' in meta) {
        const { auto_paused: _cleared, ...rest } = meta;
        updates.custom_metadata = rest;
      }
    }
    // The status before this change, read once (the stop-on-close below compares against it).
    let statusBefore = (report as { status?: string | null } | null)?.status ?? null;

    if (typeof updates.closed_reason === 'string') {
      const targetStatus = (updates.status as string | undefined) ?? report?.status;
      if (targetStatus !== 'dismissed') {
        return c.json(
          { ok: false, error: { code: 'VALIDATION_ERROR', message: 'closed_reason applies only to dismissed reports' } },
          400,
        );
      }
      // The reasons Mushi sets itself (the backlog cap, an expiry) are not set by hand.
      // "Test or false alarm" fits any report since 2026-12-04 (ADR 0104).
      const metadataSource = (report as { custom_metadata?: { source?: unknown } | null } | null)?.custom_metadata?.source
      if (!closedReasonAllowed(updates.closed_reason, (report as { source?: string | null } | null)?.source, typeof metadataSource === 'string' ? metadataSource : null)) {
        return c.json(
          {
            ok: false,
            error: {
              code: 'VALIDATION_ERROR',
              message: updates.closed_reason === 'sample_data'
                ? 'closed_reason "sample_data" is only for a sample report (the sample bug, a test report, the demo seed)'
                : updates.closed_reason === 'accepted_risk'
                  ? 'closed_reason "accepted_risk" is only for a security finding (an advisory, a dependency scan, a Security check)'
                  : `closed_reason "${updates.closed_reason}" is set by Mushi Mushi itself, not by hand`,
            },
          },
          400,
        );
      }
      // "We'll update you there" must be true: a duplicate close needs a
      // canonical report for the reporter's updates to follow.
      if (updates.closed_reason === 'duplicate') {
        // "Same as which report?": group it under that one first, so a report
        // the dedup never grouped can still close as a duplicate (triage 2026-12-05).
        const duplicateOf = typeof body.duplicate_of === 'string' ? body.duplicate_of.trim().toLowerCase() : '';
        if (duplicateOf) {
          if (!isUuid(duplicateOf)) {
            return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'duplicate_of must be a report id' } }, 400);
          }
          const grouped = await groupUnderReport(db as never, { projectId: report.project_id as string, reportId, targetId: duplicateOf });
          if (!grouped.ok) {
            return c.json(
              { ok: false, error: { code: grouped.status === 500 ? 'GROUP_FAILED' : 'VALIDATION_ERROR', message: grouped.message } },
              grouped.status,
            );
          }
          (report as { report_group_id?: string | null }).report_group_id = grouped.groupId;
        }
        const groupId = report?.report_group_id as string | null | undefined;
        const { data: group } = groupId
          ? await db.from('report_groups').select('canonical_report_id').eq('id', groupId).maybeSingle()
          : { data: null };
        const canonical = (group as { canonical_report_id?: string | null } | null)?.canonical_report_id ?? null;
        if (!canonical || canonical === reportId) {
          return c.json(
            {
              ok: false,
              error: {
                code: 'VALIDATION_ERROR',
                message: 'closed_reason "duplicate" needs the report grouped under another canonical report first',
              },
            },
            400,
          );
        }
      }
    }

    // A close of an end user's report records whether its reporter is told, in this same update.
    let closeNotice: CloseNoticeRecord | null = null;
    if (updates.status === 'dismissed' && toStoredStatus(statusBefore) !== 'dismissed') {
      closeNotice = closeNoticeFor({
        row: report as never,
        closedReason: (updates.closed_reason as string | null | undefined) ?? null,
        request: closeNoticeReq.value,
        settings: await readReporterUpdateSettings(db, report.project_id as string),
        by: (updates.closed_via as 'person' | 'bulk' | 'agent' | undefined) ?? 'person',
        now: new Date(),
      });
      const meta = withCloseNotice(updates.custom_metadata ?? (report as { custom_metadata?: unknown }).custom_metadata, closeNotice);
      if (meta) updates.custom_metadata = meta;
    }
    // A closed report taken back counts as progress: the 30-day expiry starts again.
    const takenBack = withTakenBack(updates.custom_metadata ?? (report as { custom_metadata?: unknown }).custom_metadata, toStoredStatus(statusBefore), updates.status, new Date());
    if (takenBack) updates.custom_metadata = takenBack;

    // Only the call that really changed the status goes on to its effects, as in sync.ts: a write that no
    // longer finds the status it read looks again. Somebody else set the same status: this call sends no
    // effects and saves its other fields, or, when what it says about the change itself would be lost,
    // saves nothing and answers so.
    for (let round = 1; Object.keys(updates).length > 0; round++) {
      let write = db.from('reports').update(updates).eq('id', reportId).in('project_id', projectIds);
      if (typeof updates.status === 'string') write = write.eq('status', statusBefore);
      const { data: written, error } = await write.select('id');
      if (error) return dbError(c, error);
      if (typeof updates.status !== 'string' || (written ?? []).length > 0) break;
      const { data: now, error: nowErr } = await db.from('reports').select('status, closed_reason').eq('id', reportId).in('project_id', projectIds).maybeSingle();
      if (nowErr) return dbError(c, nowErr);
      if (!now) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Report not found' } }, 404);
      if (round === 5) return c.json({ ok: false, error: { code: 'CONFLICT', message: 'The report was changed by others at the same moment. Try again.' } }, 409);
      statusBefore = (now as { status: string }).status;
      if (toStoredStatus(statusBefore) !== updates.status) continue;
      const otherReason = body.closed_reason !== undefined && (updates.closed_reason ?? null) !== ((now as { closed_reason?: string | null }).closed_reason ?? null);
      if (otherReason || acceptedUntil || waitingChange || closeNoticeReq.value.line || closeNoticeReq.value.silentWhy) {
        return jsonError(c, 'CONFLICT', `Somebody else set this report to ${statusBefore} at the same moment, so nothing of yours was saved. Look at it, then try again.`, 409, { current_status: statusBefore });
      }
      for (const key of ['status', 'closed_reason', 'closed_via', 'fixed_at', 'reopened_at', 'custom_metadata']) delete updates[key];
      closeNotice = null;
    }
    if (breakdown) {
      await logAudit(db, report.project_id as string, userId, 'report.breakdown_relabelled', 'report', reportId, {
        from: relabelledFrom, to: breakdown.primary, secondary: breakdown.secondary, reason: breakdown.reason,
      }).catch(() => {});
    }

    // Award reputation points on status transitions. Compare on the stored
    // canonical form (resolved is persisted as fixed) so a legacy `resolved`
    // row being canonicalized to `fixed` isn't treated as a real transition —
    // otherwise it would re-award points and re-fire a `fixed` notification.
    // Side effects live in _shared/report-transition.ts so the Slack card
    // buttons run the exact same contract.
    if (report && statusBefore && updates.status && updates.status !== toStoredStatus(statusBefore)) {
      runStatusTransitionSideEffects(db, {
        reportId,
        projectId: report.project_id,
        reporterTokenHash: report.reporter_token_hash ?? null,
        previousStatus: statusBefore,
        newStatus: updates.status as string,
        actor: { kind: 'admin', id: userId },
        closedReason: (updates.closed_reason as string | null | undefined) ?? null,
        closeNotice,
      });
    }
    if (updates.status && updates.status !== toStoredStatus(statusBefore)) {
      await logAudit(db, report.project_id as string, userId, 'report.status_changed', 'report', reportId, {
        from: statusBefore, to: updates.status, via: c.get('authMethod') === 'jwt' ? 'console' : 'api_key',
      }).catch(() => {});
    }

    // Closing stops the fix still running on it (ADR 0104): a dismissed
    // report's worker run used to go on until someone stopped it by hand.
    let stoppedWork: CloseStop | null = null;
    if (report && closesReport(toStoredStatus(statusBefore), updates.status)) {
      const apiKeyId = c.get('authMethod') === 'apiKey' ? ((c.get('apiKeyId') as string | undefined) ?? null) : null;
      const res = await stopWorkOnClose(db, [reportId], { now: new Date(), callerApiKeyId: apiKeyId, closedAs: String(updates.status), cancelCloud: cancelCloudAgentAttempt });
      stoppedWork = res.byReport.get(reportId) ?? EMPTY_CLOSE_STOP;
      for (const s of res.stopped) {
        await logAudit(db, s.projectId, userId, 'fix_dispatch.cancelled', 'work_claim', s.id, {
          source: 'report_closed', lane: s.lane, report_id: s.reportId, kind: s.kind, closed_as: updates.status,
        }).catch(() => {});
      }
    }

    // The developer's own words go to the reporter verbatim, as a reply.
    if (report && reporterMessage) {
      const reply = await postReporterReply(db, {
        projectId: report.project_id as string,
        reportId,
        message: reporterMessage,
        authorName: 'Developer',
      });
      if (reply.status !== 201) return c.json(reply.body, reply.status);
    }

    if (teamNote) {
      // A note for a report this caller cannot read must not look saved.
      if (!report) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Report not found' } }, 404);
      const author = c.get('authMethod') === 'apiKey' ? 'API key / MCP' : 'Team';
      const saved = await postTeamNote(db, { projectId: report.project_id as string, reportId, body: teamNote, authorName: author });
      if (!saved.ok) {
        // The status change already happened: say the change landed and the note did not.
        if (Object.keys(updates).length > 0) {
          return c.json({ ok: true, data: { stopped: stoppedWork, message: closeStopMessage(stoppedWork ?? EMPTY_CLOSE_STOP), note_saved: false, warning: `Saved, but the note was not: ${saved.error}. Add it as a team note.` } });
        }
        return c.json({ ok: false, error: { code: 'NOTE_NOT_SAVED', message: saved.error } }, 500);
      }
    }

    return c.json({ ok: true, data: { stopped: stoppedWork, message: stoppedWork ? closeStopMessage(stoppedWork) : null, ...(teamNote ? { note_saved: true } : {}), ...(closeNotice ? { close_notice: closeNotice } : {}) } });
  });

  const BULK_COLUMNS = 'id, project_id, reporter_token_hash, reporter_kind, source, custom_metadata, status, severity, category, closed_reason' as const;

  // Bulk mutations on reports — drives the triage table's checkbox toolbar.
  // Limit batch size so a single request can't touch thousands of rows;
  // front-end sends ids in chunks if needed. Same allow-listed fields as the
  // per-row PATCH so we don't widen the attack surface. One app per call
  // (`projectId`, or the one app every id belongs to); viewers are refused;
  // the audit row is written first, under that app (ADR 0090).
  app.post('/v1/admin/reports/bulk', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const body = (await c.req.json().catch(() => null)) as {
      ids?: unknown;
      action?: unknown;
      value?: unknown;
      /** Close reason for a dismiss; the reporter message follows it ("spam" sends none). */
      reason?: unknown;
      /** `close_fixed`: how they were fixed, one note kept on each report (ADR 0104). */
      note?: unknown;
      /** The app every id belongs to. Optional while older consoles omit it; then the ids must share one app. */
      projectId?: unknown;
      /** A dismiss as duplicates: the report every id is the same as (same app). Groups each under it. */
      duplicate_of?: unknown;
      /** A dismiss: the one line each end user's reporter gets (close-notice.ts). */
      reporter_line?: unknown;
      /** A dismiss: why their reporters are not told. */
      reporter_silent_why?: unknown;
    } | null;
    if (!body || !Array.isArray(body.ids) || body.ids.length === 0) {
      return c.json(
        { ok: false, error: { code: 'INVALID_INPUT', message: 'ids[] required' } },
        400,
      );
    }
    const ids = body.ids.filter((x): x is string => typeof x === 'string').slice(0, 200);
    if (ids.length === 0) {
      return c.json({ ok: false, error: { code: 'INVALID_INPUT', message: 'No valid ids' } }, 400);
    }
    const action = String(body.action ?? '');
    // `close_fixed` (ADR 0104): "Close as fixed" with one shared note, e.g. every
    // report an agent says is already fixed. Logged as set_status for undo.
    const allowedActions = new Set(['set_status', 'set_severity', 'set_category', 'dismiss', 'close_fixed']);
    if (!allowedActions.has(action)) {
      return c.json(
        { ok: false, error: { code: 'INVALID_ACTION', message: `Unsupported action: ${action}` } },
        400,
      );
    }

    const requestedApp = body.projectId;
    if (requestedApp !== undefined && requestedApp !== null && (typeof requestedApp !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestedApp))) {
      return c.json({ ok: false, error: { code: 'INVALID_INPUT', message: 'projectId must be an app id' } }, 400);
    }

    const db = getServiceClient();
    const projectIds = await callerReachableProjectIds(c, db, userId);
    if (projectIds.length === 0) {
      return c.json(
        { ok: false, error: { code: 'NO_PROJECTS', message: 'No accessible projects for this user' } },
        403,
      );
    }

    // One shared note: how they were fixed ("Close as fixed"), or why they were
    // closed (a dismiss). Any other action ignores it.
    const rawNote = typeof body.note === 'string' ? body.note.trim() : '';
    if (rawNote.length > 1_000) {
      return c.json({ ok: false, error: { code: 'INVALID_VALUE', message: 'note is at most 1000 chars' } }, 400);
    }

    const updates: Record<string, unknown> = {};
    if (action === 'dismiss') {
      updates.status = 'dismissed';
    } else if (action === 'close_fixed') {
      updates.status = 'fixed';
    } else if (action === 'set_status') {
      const allowed = new Set(['new', 'classified', 'fixing', 'fixed', 'dismissed']);
      if (!allowed.has(String(body.value))) {
        return c.json(
          { ok: false, error: { code: 'INVALID_VALUE', message: 'Invalid status value' } },
          400,
        );
      }
      updates.status = String(body.value);
    } else if (action === 'set_severity') {
      const allowed = new Set(['critical', 'high', 'medium', 'low']);
      if (!allowed.has(String(body.value))) {
        return c.json(
          { ok: false, error: { code: 'INVALID_VALUE', message: 'Invalid severity value' } },
          400,
        );
      }
      updates.severity = String(body.value);
    } else if (action === 'set_category') {
      const allowed = new Set(['bug', 'slow', 'visual', 'confusing', 'other']);
      if (!allowed.has(String(body.value))) {
        return c.json(
          { ok: false, error: { code: 'INVALID_VALUE', message: 'Invalid category value' } },
          400,
        );
      }
      updates.category = String(body.value);
    }

    // "Same as another report" (2026-12-06): a dismiss as duplicates of one report, as the
    // single-report close does: each is grouped under it, so the reporters follow that report.
    const duplicateOf = typeof body.duplicate_of === 'string' ? body.duplicate_of.trim().toLowerCase() : '';
    if (body.duplicate_of !== undefined && body.duplicate_of !== null && body.duplicate_of !== '') {
      if (!duplicateOf || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(duplicateOf)) {
        return c.json({ ok: false, error: { code: 'INVALID_INPUT', message: 'duplicate_of must be a report id' } }, 400);
      }
      if (updates.status !== 'dismissed' || (body.reason !== undefined && body.reason !== null && body.reason !== '' && body.reason !== 'duplicate')) {
        return c.json({ ok: false, error: { code: 'INVALID_INPUT', message: 'duplicate_of goes with a dismiss whose reason is duplicate' } }, 400);
      }
    } else if (body.reason === 'duplicate') {
      return c.json({ ok: false, error: { code: 'INVALID_VALUE', message: 'A dismiss as duplicates needs duplicate_of: the report they are the same as' } }, 400);
    }

    // A dismiss may carry why; any other status clears an old reason, as PATCH does.
    const reasonVerdict = duplicateOf ? ({ ok: true, value: 'duplicate' } as const) : bulkClosedReason(updates.status, body.reason);
    if (!reasonVerdict.ok) {
      return c.json({ ok: false, error: { code: 'INVALID_VALUE', message: reasonVerdict.message } }, 400);
    }
    if (reasonVerdict.value !== undefined) updates.closed_reason = reasonVerdict.value;
    // Progress counts a bulk dismiss apart from one a person made one at a time.
    if (updates.status === 'dismissed') updates.closed_via = 'bulk';
    // Fixed by hand records when, as the single-report PATCH does (time-to-fix, release notes).
    if (updates.status === 'fixed') updates.fixed_at = new Date().toISOString();
    if (updates.status === 'reopened') updates.reopened_at = new Date().toISOString();
    const closeNote = action === 'close_fixed' || updates.status === 'dismissed' ? rawNote : '';
    // What each end user's reporter hears about a dismiss (close-notice.ts), recorded per report.
    const closeNoticeReq = parseCloseNoticeRequest(body);
    if (!closeNoticeReq.ok) return c.json({ ok: false, error: { code: 'INVALID_VALUE', message: closeNoticeReq.message } }, 400);
    if ((closeNoticeReq.value.line || closeNoticeReq.value.silentWhy) && updates.status !== 'dismissed') {
      return c.json({ ok: false, error: { code: 'INVALID_VALUE', message: 'reporter_line and reporter_silent_why go with a dismiss' } }, 400);
    }
    const notePrefix = action === 'close_fixed' ? 'How it was fixed: ' : CLOSED_NOTE_PREFIX;

    // Snapshot pre-update rows so we can fan out reputation events for status
    // transitions, identical to the per-row PATCH path. We also capture
    // severity + category here so the Wave T.2.4a undo path can revert every
    // field this endpoint is capable of changing with a single replay.
    const { data: before } = await db
      .from('reports')
      .select(BULK_COLUMNS)
      .in('id', ids)
      .in('project_id', projectIds);
    // One app per call: the role check, the audit row and undo all belong to one app.
    const apps = new Set((before ?? []).map((r) => r.project_id as string));
    if (typeof requestedApp === 'string') apps.add(requestedApp);
    if (apps.size > 1) {
      return c.json(
        { ok: false, error: { code: 'ONE_APP_PER_CALL', message: 'These reports belong to more than one app. Change one app at a time; nothing was changed.' } },
        400,
      );
    }
    const appId = [...apps][0] ?? null;
    if (appId) {
      const access = await callerCanAccessProject(c, db, userId, appId);
      if (!access.allowed) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'No reports matched' } }, 404);
      const viewer = denyViewerWrite(c, access.role, 'change reports');
      if (viewer) return viewer;
    }
    // Copies: the prior state for undo must not follow the rows after the update.
    const beforeMap = new Map((before ?? []).map((r) => [r.id, { ...r }]));
    // What each row did, for the result: ids the caller cannot see, and (for
    // "Close as fixed") reports already closed, are listed with the reason.
    const failed: Array<{ id: string; reason: string }> = ids
      .filter((id) => !beforeMap.has(id))
      .map((id) => ({ id, reason: 'Not found, or not in your apps.' }));
    const skipped: Array<{ id: string; reason: string }> = [];
    if (action === 'close_fixed') {
      for (const [id, r] of beforeMap) {
        if (closesReport(null, toStoredStatus(String(r.status ?? '')))) {
          skipped.push({ id, reason: `Already closed (${toStoredStatus(String(r.status ?? ''))}).` });
          beforeMap.delete(id);
        }
      }
    }
    if (duplicateOf) {
      // The report the others are the same as stays open, and must be in the same app.
      if (beforeMap.delete(duplicateOf)) skipped.push({ id: duplicateOf, reason: 'This is the report the others are the same as: it stays open.' });
      const { data: target } = appId
        ? await db.from('reports').select('id').eq('id', duplicateOf).eq('project_id', appId).maybeSingle()
        : { data: null };
      if (!target) {
        return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'duplicate_of is not a report in this app. Nothing was changed.' } }, 400);
      }
    }
    let allowedIds = [...beforeMap.keys()];
    // Each row's status before this change, read once (the stop-on-close below compares against it).
    const statusBefore = new Map(allowedIds.map((id) => [id, String(beforeMap.get(id)?.status ?? '')]));
    if (allowedIds.length === 0) {
      if (action === 'close_fixed' && (skipped.length || failed.length)) {
        return c.json({ ok: true, data: { updated: 0, ids: [], mutation_id: null, closed: 0, skipped, failed, stopped: null, message: 'Nothing closed: every report was already closed or not found.' } });
      }
      return c.json(
        { ok: false, error: { code: 'NOT_FOUND', message: 'No reports matched' } },
        404,
      );
    }

    // Audit first (ADR 0090): no row, no change. Filed under the one app the rows belong to.
    const plannedMutationId = crypto.randomUUID();
    const refusedAudit = await requireAudit(c, db, {
      projectId: appId as string,
      actorId: userId,
      action: 'report.triaged',
      resourceType: 'report',
      metadata: {
        action,
        value: body.value ?? null,
        reason: updates.closed_reason ?? null,
        count: allowedIds.length,
        ids: allowedIds,
        mutation_id: plannedMutationId,
        ...(duplicateOf ? { duplicate_of: duplicateOf } : {}),
      },
    });
    if (refusedAudit) return refusedAudit;

    // Group each under the report they are the same as; one that cannot be grouped stays open.
    if (duplicateOf) {
      const grouped: string[] = [];
      for (const id of allowedIds) {
        const g = await groupUnderReport(db as never, { projectId: appId as string, reportId: id, targetId: duplicateOf });
        if (g.ok) grouped.push(id);
        else failed.push({ id, reason: `Not grouped, so not closed: ${g.message}` });
      }
      allowedIds = grouped;
      if (!allowedIds.length) {
        return c.json({ ok: true, data: { updated: 0, ids: [], mutation_id: null, closed: 0, skipped, failed, stopped: null, message: 'Nothing closed: no report could be grouped under that one.' } });
      }
    }

    // A status is written only over the one that was read, as in PATCH: of two closes at the same moment
    // only one goes on to the effects below, and the other one says so.
    let faster = 0;
    if (typeof updates.status === 'string') {
      const result = await writeOverStatusRead(db, {
        projectId: appId as string,
        updates: { ...updates, status: updates.status },
        rows: allowedIds.map((id) => beforeMap.get(id)!),
        columns: BULK_COLUMNS,
      });
      if (result.error) return dbError(c, result.error);
      failed.push(...result.failed);
      for (const [id, status] of result.faster) {
        faster++;
        skipped.push({ id, reason: `Somebody else was faster: it is already marked ${toStoredStatus(status)}.` });
      }
      allowedIds = allowedIds.filter((id) => result.written.has(id));
      for (const [id, row] of result.written) {
        beforeMap.set(id, row);
        statusBefore.set(id, row.status);
      }
      if (!allowedIds.length) {
        const message = faster ? 'Nothing changed: somebody else was faster.' : 'Nothing changed.';
        return c.json({ ok: true, data: { updated: 0, ids: [], mutation_id: null, closed: 0, skipped, failed, stopped: null, message } });
      }
    } else {
      const { error: updErr } = await db.from('reports').update(updates).in('id', allowedIds).eq('project_id', appId as string);
      if (updErr) return dbError(c, updErr);
    }

    // The undo record is written after the side effects below, so it can say
    // what undo cannot take back. We only surface `mutation_id` to the client
    // when the insert succeeded — a failure there disables undo but leaves the
    // data change intact, the safer failure mode than rolling back triage work.
    const priorState = allowedIds.map((id) => {
      const prev = beforeMap.get(id);
      return {
        id,
        status: prev?.status ?? null,
        severity: (prev as { severity?: string | null } | undefined)?.severity ?? null,
        category: (prev as { category?: string | null } | undefined)?.category ?? null,
        closed_reason: (prev as { closed_reason?: string | null } | undefined)?.closed_reason ?? null,
      };
    });
    // Each end user's report closed here records whether its reporter is told (close-notice.ts),
    // in its own custom_metadata, right after the shared update (the rows differ).
    const closeNotices = new Map<string, CloseNoticeRecord>();
    if (updates.status === 'dismissed' && appId) {
      const settings = await readReporterUpdateSettings(db, appId);
      const now = new Date();
      for (const id of allowedIds) {
        const prev = beforeMap.get(id);
        if (!prev || toStoredStatus(String(prev.status ?? '')) === 'dismissed') continue;
        const record = closeNoticeFor({
          row: prev as never,
          closedReason: (updates.closed_reason as string | null | undefined) ?? null,
          request: closeNoticeReq.value,
          settings,
          by: 'bulk',
          now,
        });
        if (!record) continue;
        closeNotices.set(id, record);
        const { error: metaErr } = await db
          .from('reports')
          .update({ custom_metadata: withCloseNotice((prev as { custom_metadata?: unknown }).custom_metadata, record) })
          .eq('id', id)
          .eq('project_id', appId);
        if (metaErr) log.warn('close_notice_record_failed', { reportId: id, error: errorForLog(metaErr) });
      }
    }
    // Closed reports taken back, as in PATCH: the 30-day expiry starts again.
    for (const id of allowedIds) {
      const prev = beforeMap.get(id) as { status?: string | null; custom_metadata?: unknown } | undefined;
      const takenBack = withTakenBack(prev?.custom_metadata, toStoredStatus(prev?.status), updates.status, new Date());
      if (!takenBack) continue;
      const { error: metaErr } = await db.from('reports').update({ custom_metadata: takenBack }).eq('id', id).eq('project_id', appId as string);
      if (metaErr) log.warn('taken_back_record_failed', { reportId: id, error: errorForLog(metaErr) });
    }

    // Side effects mirror PATCH: reputation, notifications, plugin dispatch on
    // status changes. Done sequentially per row but each kicked off without await
    // so the bulk endpoint stays snappy.
    if (typeof updates.status === 'string') {
      const newStatus = updates.status;
      for (const id of allowedIds) {
        const prev = beforeMap.get(id);
        if (!prev || prev.status === newStatus) continue;
        // Single consolidated helper (shared with PATCH and the Slack card
        // buttons) owns plugin dispatch, external-issue resolution, and
        // reporter notification so the code paths never diverge.
        runStatusTransitionSideEffects(db, {
          reportId: id,
          projectId: prev.project_id,
          reporterTokenHash: prev.reporter_token_hash ?? null,
          previousStatus: prev.status,
          newStatus,
          actor: { kind: 'admin', id: userId },
          closedReason: (updates.closed_reason as string | null | undefined) ?? null,
          closeNotice: closeNotices.get(id) ?? null,
        });
      }
    }

    // Closing stops the fixes still running on them (ADR 0104), in this same request.
    let stoppedRuns = 0;
    const stoppedLanes: string[] = [];
    let stopFailed = 0;
    let cloudStopped = 0;
    let cloudLeft = 0;
    if (typeof updates.status === 'string') {
      const closing = allowedIds.filter((id) => closesReport(toStoredStatus(statusBefore.get(id)), updates.status));
      if (closing.length) {
        const res = await stopWorkOnClose(db, closing, { now: new Date(), closedAs: String(updates.status), cancelCloud: cancelCloudAgentAttempt });
        for (const st of res.byReport.values()) {
          stoppedRuns += st.stoppedRuns;
          cloudStopped += st.cancelledDispatches + st.stoppedCloud;
          cloudLeft += st.runningCloud;
          for (const l of st.lanes) if (!stoppedLanes.includes(l)) stoppedLanes.push(l);
          if (st.failed) stopFailed++;
        }
        for (const st of res.stopped) {
          await logAudit(db, st.projectId, userId, 'fix_dispatch.cancelled', 'work_claim', st.id, {
            source: 'report_closed', lane: st.lane, report_id: st.reportId, kind: st.kind, closed_as: updates.status, bulk: true,
          }).catch(() => {});
        }
      }
    }

    // What undo cannot take back: the side effects of the status change and the stops above.
    const changedRows = typeof updates.status === 'string'
      ? allowedIds.map((id) => beforeMap.get(id)!).filter((r) => toStoredStatus(String(r.status ?? '')) !== updates.status)
      : [];
    const notUndone = undoCannotReverse({
      newStatus: typeof updates.status === 'string' ? updates.status : null,
      closedReason: (updates.closed_reason as string | null | undefined) ?? null,
      changed: changedRows.length,
      withReporter: changedRows.filter((r) => r.reporter_token_hash).length,
      stoppedRuns,
      cloudStopped,
    });
    if (duplicateOf) notUndone.push(`Undo reopens them but leaves them grouped under report ${duplicateOf.slice(0, 8)}.`);
    let mutationId: string | null = null;
    const { data: mutationRow, error: mutationErr } = await db
      .from('report_bulk_mutations')
      .insert({
        id: plannedMutationId,
        admin_id: userId,
        project_id: appId,
        // The table's action check predates close_fixed; undo treats it as the status change it is.
        action: action === 'close_fixed' ? 'set_status' : action,
        payload: { action, value: action === 'close_fixed' ? 'fixed' : body.value ?? null, reason: updates.closed_reason ?? null, ids: allowedIds, ...(closeNote ? { note: closeNote } : {}), ...(notUndone.length ? { not_undone: notUndone } : {}) },
        prior_state: priorState,
        affected_count: allowedIds.length,
      })
      .select('id')
      .single();
    if (mutationErr) {
      log.warn('Bulk mutation log insert failed', { err: errorForLog(mutationErr) });
    } else if (mutationRow) {
      mutationId = mutationRow.id as string;
    }

    // One shared note, kept on each report closed (as fixed, or dismissed).
    const noteMissing: Array<{ id: string; reason: string }> = [];
    if (closeNote) {
      for (const id of allowedIds) {
        const row = beforeMap.get(id)!;
        const saved = await postTeamNote(db, { projectId: row.project_id as string, reportId: id, body: `${notePrefix}${closeNote}`, authorName: 'Team' });
        if (!saved.ok) noteMissing.push({ id, reason: `Closed, but the note was not saved: ${saved.error}` });
      }
    }
    const closed = allowedIds.length;

    const parts: string[] = [];
    if (action === 'close_fixed') parts.push(`Closed ${closed} as fixed.`);
    if (duplicateOf) parts.push(`Closed ${closed} as the same as report ${duplicateOf.slice(0, 8)}; their reporters follow that report.`);
    const notGrouped = failed.filter((f) => f.reason.startsWith('Not grouped')).length;
    if (skipped.length > faster) parts.push(duplicateOf ? 'The report they are the same as stays open.' : `Skipped ${skipped.length - faster}: already closed.`);
    if (faster) parts.push(`Skipped ${faster}: somebody else was faster.`);
    const notChanged = failed.filter((f) => f.reason.startsWith('Not changed')).length;
    const notFound = failed.length - notGrouped - notChanged;
    if (notFound) parts.push(`${notFound} not found or not in your apps.`);
    if (notChanged) parts.push(`${notChanged} could not be changed.`);
    if (notGrouped) parts.push(`${notGrouped} could not be grouped under it, so stayed open.`);
    if (noteMissing.length) parts.push(`The note was not saved on ${noteMissing.length}: add it as a team note.`);
    if (stoppedRuns) parts.push(`Stopped ${stoppedRuns === 1 ? 'the fix' : `${stoppedRuns} fixes`} running on ${stoppedLanes.join(', ') || 'a worker'}.`);
    if (cloudStopped) parts.push(`Stopped ${cloudStopped === 1 ? 'a cloud fix' : `${cloudStopped} cloud fixes`}.`);
    if (cloudLeft) parts.push(`${cloudLeft === 1 ? 'A cloud agent' : `${cloudLeft} cloud agents`} may still finish, because the service has no stop. Close any PR it opens.`);
    if (stopFailed) parts.push('Could not check every report for a running fix: look on Fix progress > Workers.');

    return c.json({
      ok: true,
      data: {
        updated: allowedIds.length,
        ids: allowedIds,
        mutation_id: mutationId,
        closed: typeof updates.status === 'string' && closesReport(null, updates.status) ? closed : 0,
        skipped,
        failed: [...failed, ...noteMissing],
        stopped: { runs: stoppedRuns, lanes: stoppedLanes, cloud: cloudStopped, cloudLeft },
        // What the Undo button will not take back (empty when it restores everything).
        notUndone,
        message: parts.length ? parts.join(' ') : null,
      },
    });
  });

  // Wave T.2.4a: undo a bulk mutation within its 10-minute expiry window.
  // The logic is strictly "replay prior_state" — we don't try to compute a
  // diff against the current row because the user may have mutated some of
  // those reports individually in the meantime and those edits should be
  // respected (the undo just reverts the specific fields this bulk action
  // touched on the specific ids it touched).
  app.post('/v1/admin/reports/bulk/:mutationId/undo', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const mutationId = c.req.param('mutationId')!;
    if (!mutationId || !/^[0-9a-f-]{36}$/i.test(mutationId)) {
      return c.json(
        { ok: false, error: { code: 'INVALID_INPUT', message: 'mutationId must be a UUID' } },
        400,
      );
    }

    const db = getServiceClient();
    const { data: mutation, error: fetchErr } = await db
      .from('report_bulk_mutations')
      .select('id, admin_id, project_id, action, payload, prior_state, expires_at, undone_at')
      .eq('id', mutationId)
      .maybeSingle();
    if (fetchErr) return dbError(c, fetchErr);
    if (!mutation) {
      return c.json(
        { ok: false, error: { code: 'NOT_FOUND', message: 'Mutation not found' } },
        404,
      );
    }
    if (mutation.admin_id !== userId) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Not your mutation' } }, 403);
    }
    if (mutation.undone_at) {
      return c.json(
        { ok: false, error: { code: 'ALREADY_UNDONE', message: 'Mutation already undone' } },
        409,
      );
    }
    if (new Date(mutation.expires_at).getTime() < Date.now()) {
      return c.json(
        { ok: false, error: { code: 'EXPIRED', message: 'Undo window has passed' } },
        410,
      );
    }

    const priorState = Array.isArray(mutation.prior_state) ? mutation.prior_state : [];
    if (priorState.length === 0) {
      return c.json(
        { ok: false, error: { code: 'EMPTY', message: 'No prior state to restore' } },
        422,
      );
    }

    // Only restore the field(s) this bulk action actually mutated. A
    // `set_status` undo must not clobber a severity that the admin tuned
    // between apply and undo, etc. The `action` column tells us which
    // field(s) to touch.
    type PriorRow = {
      id: string;
      status: string | null;
      severity: string | null;
      category: string | null;
      /** Absent on mutations recorded before close reasons were bulk-settable. */
      closed_reason?: string | null;
    };
    const action = mutation.action as string;
    const restrictFields = (prev: PriorRow): Record<string, unknown> => {
      const patch: Record<string, unknown> = {};
      if (action === 'dismiss' || action === 'set_status') {
        if (prev.status !== null) patch.status = prev.status;
        if (prev.closed_reason !== undefined) patch.closed_reason = prev.closed_reason;
        // A bulk close as fixed stamped fixed_at (ADR 0104): back to an open status clears it, as PATCH does.
        if (prev.status !== null && OPEN_AGAIN.has(prev.status)) patch.fixed_at = null;
      } else if (action === 'set_severity') {
        patch.severity = prev.severity;
      } else if (action === 'set_category') {
        if (prev.category !== null) patch.category = prev.category;
      }
      return patch;
    };

    // Scope every write to projects this admin can still access so a stolen
    // undo call can't rewrite history across account boundaries. Teams v1:
    // org members with read access can also undo their own actions.
    const projectIds = await callerReachableProjectIds(c, db, userId);
    if (projectIds.length === 0) {
      return c.json(
        { ok: false, error: { code: 'NO_PROJECTS', message: 'No accessible projects for this user' } },
        403,
      );
    }

    // Still a member who may write in that app (a role lowered to viewer since cannot undo).
    const undoAccess = await callerCanAccessProject(c, db, userId, mutation.project_id as string);
    if (!undoAccess.allowed) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Mutation not found' } }, 404);
    const undoViewer = denyViewerWrite(c, undoAccess.role, 'undo a change');
    if (undoViewer) return undoViewer;
    const notUndone = storedNotUndone(mutation.payload);
    // Audit first (ADR 0090): no row, no undo.
    const refusedAudit = await requireAudit(c, db, {
      projectId: mutation.project_id as string,
      actorId: userId,
      action: 'report.bulk_undone',
      resourceType: 'report',
      metadata: { mutation_id: mutationId, action, rows: priorState.length, not_undone: notUndone },
    });
    if (refusedAudit) return refusedAudit;

    let restored = 0;
    for (const raw of priorState as unknown[]) {
      const prev = raw as PriorRow;
      if (!prev || typeof prev.id !== 'string') continue;
      const patch = restrictFields(prev);
      if (Object.keys(patch).length === 0) continue;
      if (typeof patch.status === 'string') {
        // Undoing a dismiss takes the report back too: the 30-day expiry starts again.
        const { data: now } = await db.from('reports').select('status, custom_metadata').eq('id', prev.id).in('project_id', projectIds).maybeSingle();
        const takenBack = withTakenBack(now?.custom_metadata, toStoredStatus(now?.status), patch.status, new Date());
        if (takenBack) patch.custom_metadata = takenBack;
      }
      const { error: restoreErr, data: restoredRows } = await db
        .from('reports')
        .update(patch)
        .eq('id', prev.id)
        .in('project_id', projectIds)
        .select('id');
      if (restoreErr) {
        log.warn('Bulk undo restore failed for row', { id: prev.id, err: errorForLog(restoreErr) });
        continue;
      }
      if ((restoredRows?.length ?? 0) > 0) restored += 1;
    }

    await db
      .from('report_bulk_mutations')
      .update({ undone_at: new Date().toISOString() })
      .eq('id', mutationId);

    // The fields are back; what already left Mushi is not, and the answer says so.
    return c.json({ ok: true, data: { mutation_id: mutationId, restored, notUndone } });
  });

}
