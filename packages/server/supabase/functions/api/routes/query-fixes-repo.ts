import type { Hono, Context } from 'npm:hono@4';
import type { Variables } from '../types.ts'
import { streamSSE } from 'npm:hono@4/streaming';

import { toSseEvent, sanitizeSseString, sseHeartbeat } from '../../_shared/sse.ts';
import { AguiEmitter } from '../../_shared/agui.ts';
import { getServiceClient } from '../../_shared/db.ts';
import { log } from '../../_shared/logger.ts';
import { errorForLog } from '../../_shared/log-error.ts';
import { reportError } from '../../_shared/sentry.ts';
import { apiKeyAuth, jwtAuth, adminOrApiKey } from '../../_shared/auth.ts';
import {
  requireFeature,
  resolveActiveEntitlement,
  GATED_ROUTES,
  type FeatureFlag,
} from '../../_shared/entitlements.ts';
import { requireSuperAdmin } from '../../_shared/super-admin.ts';
import { checkIngestQuota } from '../../_shared/quota.ts';
import { currentRegion, lookupProjectRegion, regionEndpoint } from '../../_shared/region.ts';
import { getStorageAdapter, invalidateStorageCache } from '../../_shared/storage.ts';
import { reportSubmissionSchema } from '../../_shared/schemas.ts';
import { checkAntiGaming } from '../../_shared/anti-gaming.ts';
import { logAntiGamingEvent } from '../../_shared/telemetry.ts';
import { awardPoints, getReputation } from '../../_shared/reputation.ts';
import { createNotification, buildNotificationMessage } from '../../_shared/notifications.ts';
import { getBlastRadius } from '../../_shared/knowledge-graph.ts';
import { logAudit } from '../../_shared/audit.ts';
import { stripTerminalCodes } from '../../_shared/terminal-text.ts';
import { payerNameFromRef } from '../../_shared/cursor-payer.ts';
import { createExternalIssue } from '../../_shared/integrations.ts';
import { getActivePlugins, dispatchPluginEventDetached } from '../../_shared/plugins.ts';
import { withIdempotency } from '../../_shared/idempotency.ts';
import { getAvailableTags } from '../../_shared/ontology.ts';
import { executeNaturalLanguageQuery } from '../../_shared/nl-query.ts';
import { getPlan, listPlans } from '../../_shared/plans.ts';
import { ANTHROPIC_SONNET } from '../../_shared/models.ts';
import {
  finalizeFixMerge,
  parsePrRepoRef,
  type MergeMethod,
} from '../../_shared/fix-merge.ts';
import {
  ciCheckEvent,
  mergeStoredFixTimeline,
  pendingDispatchEvents,
  synthesizeFixTimeline,
  withMergeOverride,
  type FixTimelineEvent,
} from '../../_shared/fix-timeline.ts';
import { isFixCountedFailed } from '../../_shared/fix-loop-status.ts';
import { ciTextFailed, describeCi, REVIEW_RERUNS_PER_HOUR, REVIEW_RUN_STALE_MS, toPublicReview } from '../../_shared/fix-review.ts';
import { runInBackground } from '../../_shared/background.ts';
import { claimTenantRateLimit } from '../../_shared/tenant-observability.ts';
import { enqueueFixReview, loadFixReview, loadFixReviewRow, withReviewExperience } from '../../_shared/fix-review-db.ts';
import { attachCombinedAttempts, leadAttemptId, moveCombinedReportsToFixing } from '../../_shared/fix-together-fanout.ts';
import { mergeMethodOf, runFixMerge } from './fix-merge-run.ts';
import { claimPersonProof, useProofItem } from '../../_shared/person-proof-db.ts';
import { wantsProof } from '../../_shared/person-proof.ts';
import { consoleSignalsOf } from '../../_shared/fix-decisions.ts';
import { PERSON_CONFIRMED_HEADER, verifyPersonConfirmation } from '../../_shared/person-confirmation.ts';
import { loadFixVerification } from '../../_shared/fix-verify-db.ts';
import { loadDiffReadView } from '../../_shared/diff-read-db.ts';
import { loadFixSupervision } from '../../_shared/fix-supervision.ts';
import { loadHeldByCheck, loadOpenStopsByCause } from '../../_shared/fix-queue-stops.ts';
import { canonicalPrUrl, parsePullRequestUrl } from '../../_shared/pr-substance.ts';
import { summarizeFixTruths } from '../../_shared/fix-report-truth.ts';
import { loadRecentFixTruths, loadReportFixTruths } from '../../_shared/fix-report-truth-load.ts';
import { reportTitle } from '../../_shared/report-display-title.ts';
import { loadAskStatuses } from '../../_shared/person-changes-db.ts';
import { loadFixQueue } from '../../_shared/fix-queue-load.ts';
import { resolveUserDisplays } from '../../_shared/user-display.ts';
import { isWorkerOnlyKey, workerClaimDenial } from '../../_shared/work-claims.ts';
import {
  fetchPullRequest,
  installationIdForAttempt,
  parseGithubRepoUrl,
  resolveProjectGithubToken,
} from '../../_shared/github.ts';
import { GithubAppScopeError, githubJobScope } from '../../_shared/github-job-scope.ts';
import { resolveBranchForConnect } from '../../_shared/github-branch.ts';
import { canMergeReportGroups, mergeReportGroups } from '../../_shared/report-groups.ts';
import { groupsView, type GroupReportRow, type GroupRow } from '../../_shared/report-group-view.ts';
import { readAllPages, type PagedRead, readRows } from '../../_shared/paged-read.ts';
import { noPrCategoryFromError, noPrErrorText, parseDeclaredVerdict } from '../../_shared/cloud-agent-no-pr.ts';
import type { NoPrCategory } from '../../_shared/agent-verdict.ts';
import { viewerOnly } from '../viewer-gate.ts';
import { auditReaderOf } from './audit-trail.ts';
import { loadMergeOverride } from '../../_shared/merge-override.ts';
import { dbError, ownedProjectIds, callerProjectIds, callerReachableProjectIds, resolveOwnedProject, scopedOwnedProjectIds, callerCanAccessProject, callerCanAccessProjects } from '../shared.ts';
import {
  canManageProjectSdkConfig,
  coerceSdkConfigUpdate,
  ingestReport,
  invokeFixWorker,
  normalizeSdkConfig,
  triggerClassification,
  type SdkConfigRow,
} from '../helpers.ts';
import {
  PROJECT_REPO_ROLES,
  REPO_BRANCH_WINDOW,
  classifyRepoBranch,
  countRepoBranches,
  markSupersededFailures,
  isProjectRepoRole,
} from '../../_shared/repo-branch-counts.ts';
import { isBugFix, UPKEEP_AGENT, UPKEEP_NO_CHANGES } from '../../_shared/upkeep-link.ts';
import { upkeepReports } from '../../_shared/upkeep-link-db.ts';
import { OUTSIDE_FIX_AGENT } from '../../_shared/auto-decide.ts';

function repoRoleMessage(role: unknown): string {
  return `"${String(role).slice(0, 32)}" is not a repo role. Use one of: ${PROJECT_REPO_ROLES.join(', ')}.`;
}

/**
 * Make `repoId` the project's primary repo. The unique partial index allows
 * one primary per project, so setting a second one without unsetting the
 * first always failed (console QA #20). Callers run this only AFTER their own
 * write succeeded, so a failed save never leaves the project without one.
 */
async function movePrimaryRepo(
  db: ReturnType<typeof getServiceClient>,
  projectId: string,
  repoId: string,
): Promise<{ message: string; code?: string } | null> {
  const { error: clearErr } = await db
    .from('project_repos')
    .update({ is_primary: false })
    .eq('project_id', projectId)
    .eq('is_primary', true)
    .neq('id', repoId);
  if (clearErr) return clearErr;
  const { error } = await db
    .from('project_repos')
    .update({ is_primary: true })
    .eq('id', repoId)
    .eq('project_id', projectId);
  return error ?? null;
}

/** Report statuses a newly opened fix PR moves to `fixing` (never fixed, resolved, verified or dismissed). */
const OPEN_FOR_FIXING = ['new', 'pending', 'submitted', 'queued', 'classified', 'grouped', 'triaged', 'in_progress', 'reopened'];

/** Groups, and reports in groups, read for one answer. Beyond it the answer says `truncated`. */
const GROUPS_READ_MAX = 20_000;

export function registerQueryFixesRepoRoutes(app: Hono<{ Variables: Variables }>): void {
  app.get('/v1/admin/query/stats', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();

    const empty = {
      projectId: null as string | null,
      projectName: null as string | null,
      planId: 'hobby',
      planDisplayName: 'Hobby',
      savedCount: 0,
      recentCount: 0,
      teamSavedCount: 0,
      runs24h: 0,
      errors24h: 0,
      nlRuns24h: 0,
      rawRuns24h: 0,
      avgLatencyMs: null as number | null,
      lastRunAt: null as string | null,
      lastRunPrompt: null as string | null,
      lastRunError: null as string | null,
      schemaDegraded: false,
    };

    const resolvedProject = await resolveOwnedProject(c, db, userId, {
      noProjectResponse: () => c.json({ ok: true, data: empty }),
    });
    if ('response' in resolvedProject) return resolvedProject.response;
    const project = resolvedProject.project;

    const entitlement = await resolveActiveEntitlement(c);
    const plan = entitlement?.plan;
    const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

    const [userHistoryRes, teamCountRes, runs24hRes] = await Promise.all([
      db
        .from('nl_query_history')
        .select('id, is_saved, error, latency_ms, mode, prompt, created_at')
        .eq('user_id', userId)
        .eq('project_id', project.id)
        .order('created_at', { ascending: false })
        .limit(200),
      db
        .from('nl_query_history')
        .select('id', { count: 'exact', head: true })
        .in('project_id', await callerProjectIds(c, db, userId))
        .eq('is_saved', true)
        .neq('user_id', userId),
      db
        .from('nl_query_history')
        .select('error, latency_ms, mode, created_at')
        .eq('project_id', project.id)
        .gte('created_at', since24h),
    ]);

    const schemaDegraded =
      userHistoryRes.error?.code === '42703' ||
      teamCountRes.error?.code === '42703' ||
      runs24hRes.error?.code === '42703';

    if (userHistoryRes.error && userHistoryRes.error.code !== '42703') {
      return dbError(c, userHistoryRes.error);
    }
    if (teamCountRes.error && teamCountRes.error.code !== '42703') {
      return dbError(c, teamCountRes.error);
    }
    if (runs24hRes.error && runs24hRes.error.code !== '42703') {
      return dbError(c, runs24hRes.error);
    }

    const userRows = userHistoryRes.data ?? [];
    let savedCount = 0;
    let recentCount = 0;
    for (const row of userRows) {
      if (row.is_saved) savedCount += 1;
      else recentCount += 1;
    }

    const runs24hRows = runs24hRes.data ?? [];
    let errors24h = 0;
    let nlRuns24h = 0;
    let rawRuns24h = 0;
    let latencySum = 0;
    let latencyCount = 0;
    for (const row of runs24hRows) {
      if (row.error) errors24h += 1;
      const mode = (row.mode as string | null) ?? 'nl';
      if (mode === 'raw') rawRuns24h += 1;
      else nlRuns24h += 1;
      if (typeof row.latency_ms === 'number') {
        latencySum += row.latency_ms;
        latencyCount += 1;
      }
    }

    const latest = userRows[0] ?? null;

    return c.json({
      ok: true,
      data: {
        projectId: project.id,
        projectName: project.name,
        planId: plan?.id ?? 'hobby',
        planDisplayName: plan?.display_name ?? 'Hobby',
        savedCount,
        recentCount,
        teamSavedCount: teamCountRes.count ?? 0,
        runs24h: runs24hRows.length,
        errors24h,
        nlRuns24h,
        rawRuns24h,
        avgLatencyMs: latencyCount > 0 ? Math.round(latencySum / latencyCount) : null,
        lastRunAt: latest?.created_at ?? null,
        lastRunPrompt: latest?.prompt ?? null,
        lastRunError: latest?.error ?? null,
        schemaDegraded,
      },
    });
  });

  app.get('/v1/admin/query/history', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const limit = Math.min(Math.max(Number(c.req.query('limit') ?? 20), 1), 100);
    const onlySaved = c.req.query('saved') === '1';
    let query = db
      .from('nl_query_history')
      .select(
        'id, project_id, prompt, sql, summary, explanation, row_count, error, latency_ms, is_saved, created_at',
      )
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(limit);
    if (onlySaved) query = query.eq('is_saved', true);
    const { data, error } = await query;
    if (error) {
      // resilience: if the deploy is mid-flight (Edge Function is on
      // the new bundle but the `is_saved` migration hasn't landed yet — the
      // exact failure mode that bit the 04-20 dogfood), return an empty
      // history list with a soft-warning instead of 500. The saved sidebar
      // simply renders empty until the migration lands; the rest of the
      // /query page (POST endpoint, sample queries) keeps working.
      if (error.code === '42703') {
        reportError(error, {
          tags: {
            path: c.req.path,
            method: c.req.method,
            db_code: '42703',
            error_type: 'migration_drift',
          },
          extra: {
            hint: 'Run `supabase db push` to apply the nl_query_history.is_saved migration.',
          },
        });
        return c.json({ ok: true, data: { history: [], degraded: 'schema_pending' } });
      }
      return dbError(c, error);
    }
    return c.json({ ok: true, data: { history: data ?? [] } });
  });

  // PATCH the is_saved flag — used by the Query page Saved sidebar.
  app.patch('/v1/admin/query/history/:id', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const id = c.req.param('id')!;
    const body = (await c.req.json().catch(() => ({}))) as { is_saved?: boolean };
    if (typeof body.is_saved !== 'boolean') {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: 'is_saved boolean required' } },
        400,
      );
    }
    const db = getServiceClient();
    const { error } = await db
      .from('nl_query_history')
      .update({ is_saved: body.is_saved })
      .eq('id', id)
      .eq('user_id', userId);
    if (error) return dbError(c, error);
    return c.json({ ok: true, data: { id, is_saved: body.is_saved } });
  });

  app.delete('/v1/admin/query/history/:id', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const id = c.req.param('id')!;
    const db = getServiceClient();
    const { error } = await db.from('nl_query_history').delete().eq('id', id).eq('user_id', userId);
    if (error) return dbError(c, error);
    return c.json({ ok: true, data: { deleted: id } });
  });

  // Saved queries from *teammates* — anyone the caller shares an org/project
  // with (via `accessibleProjectIds`), excluding the caller themselves.
  // Powers the "Team" tab in the /query sidebar so a colleague's pinned
  // question is one click away instead of trapped in their console.
  // Each row carries the author's display name + email so the UI can
  // attribute the prompt without a second round-trip per row. Service
  // client + JWT auth: RLS already permits org-member SELECT on
  // nl_query_history, but we go through service-role to keep latency
  // predictable and to attach the author display info via auth.admin.
  app.get('/v1/admin/query/team', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const limit = Math.min(Math.max(Number(c.req.query('limit') ?? 25), 1), 100);

    const projectIds = await callerProjectIds(c, db, userId);
    if (projectIds.length === 0) {
      return c.json({ ok: true, data: { team: [] } });
    }

    const { data, error } = await db
      .from('nl_query_history')
      .select(
        'id, project_id, user_id, prompt, sql, summary, explanation, row_count, error, latency_ms, is_saved, created_at',
      )
      .in('project_id', projectIds)
      .eq('is_saved', true)
      .neq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(limit);
    if (error) {
      // Same `is_saved`-column resilience the GET history endpoint has —
      // if a self-host is mid-migration we soft-degrade instead of 500.
      if (error.code === '42703') {
        reportError(error, {
          tags: {
            path: c.req.path,
            method: c.req.method,
            db_code: '42703',
            error_type: 'migration_drift',
          },
          extra: {
            hint: 'Run `supabase db push` to apply nl_query_history.is_saved migration.',
          },
        });
        return c.json({ ok: true, data: { team: [], degraded: 'schema_pending' } });
      }
      return dbError(c, error);
    }

    const rows = data ?? [];
    // Decorate each row with author display info. Dedupe by user_id first
    // because a single power user often owns 5+ saved prompts and we
    // don't want N admin.getUserById calls when 1 would do (mirrors the
    // organizations.ts inviter-email pattern).
    const authorById = await resolveUserDisplays(
      db as unknown as Parameters<typeof resolveUserDisplays>[0],
      rows.map((r) => r.user_id),
    );

    const decorated = rows.map((r) => {
      const author = (r.user_id && authorById.get(r.user_id)) || { email: null, name: null };
      return {
        ...r,
        author_email: author.email,
        author_name: author.name,
      };
    });

    return c.json({ ok: true, data: { team: decorated } });
  });

  // ============================================================
  // PHASE 2: REPORT GROUPS
  // ============================================================

  app.get('/v1/admin/groups', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const projectIds = await callerProjectIds(c, db, userId);

    // Counted from the reports, all of them: a capped read or the stored report_count would show a
    // number that is not true (2026-12-24).
    let groups: PagedRead<GroupRow>;
    let reports: PagedRead<GroupReportRow>;
    try {
      [groups, reports] = await Promise.all([
        readAllPages<GroupRow>(
          (from, to, count) =>
            db.from('report_groups').select('id, project_id, title, canonical_report_id, created_at, updated_at', { count })
              .in('project_id', projectIds).order('id').range(from, to),
          { what: 'report groups', maxRows: GROUPS_READ_MAX },
        ),
        readAllPages<GroupReportRow>(
          (from, to, count) =>
            db.from('reports')
              .select('id, report_group_id, title, summary, component, severity, status, created_at, closed_reason, source, lane, reopened_at, regression_count, sentry_issue_url, url:environment->>url', { count })
              .in('project_id', projectIds).not('report_group_id', 'is', null).order('id').range(from, to),
          { what: 'grouped reports', maxRows: GROUPS_READ_MAX },
        ),
      ]);
    } catch (err) {
      return dbError(c, { message: err instanceof Error ? err.message : String(err) });
    }
    const [access, settings] = await Promise.all([
      callerCanAccessProjects(c, db, userId, projectIds),
      db.from('project_settings').select('project_id, crawler_base_url').in('project_id', projectIds),
    ]);
    // Without the app's own address a page keeps its whole path, so this read never fails the page.
    if (settings.error) log.warn('groups_app_address_failed', { error: errorForLog(settings.error) });
    const addresses = new Map(((settings.data ?? []) as Array<{ project_id: string; crawler_base_url: string | null }>).map((s) => [s.project_id, s.crawler_base_url]));
    const view = groupsView(groups.rows, reports.rows, addresses);
    return c.json({
      ok: true,
      data: { ...view, truncated: groups.truncated || reports.truncated, groups: view.groups.map((g) => ({ ...g, can_merge: canMergeReportGroups(access.get(g.project_id)?.role) })) },
    });
  });

  app.post('/v1/admin/groups/:id/merge', jwtAuth, async (c) => {
    const groupId = c.req.param('id')!;
    const body = (await c.req.json().catch(() => null)) as { targetGroupId?: unknown } | null;
    const targetGroupId = typeof body?.targetGroupId === 'string' ? body.targetGroupId : '';
    if (!targetGroupId || targetGroupId === groupId) {
      return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'Pick a different group to merge into.' } }, 400);
    }
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const projectIds = await callerReachableProjectIds(c, db, userId);

    const { data: sourceGroup } = await db
      .from('report_groups')
      .select('id, project_id')
      .eq('id', groupId)
      .in('project_id', projectIds)
      .single();
    const { data: targetGroup } = await db
      .from('report_groups')
      .select('id, project_id')
      .eq('id', targetGroupId)
      .in('project_id', projectIds)
      .single();
    if (!sourceGroup || !targetGroup)
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Group not found' } }, 404);
    if (sourceGroup.project_id !== targetGroup.project_id)
      return c.json(
        {
          ok: false,
          error: { code: 'INVALID', message: 'Groups must belong to the same project' },
        },
        400,
      );
    // Merging deletes the source group: viewers are read-only.
    const access = await callerCanAccessProject(c, db, userId, sourceGroup.project_id as string);
    if (!access.allowed || !canMergeReportGroups(access.role)) {
      return c.json(
        { ok: false, error: { code: 'FORBIDDEN', message: 'Viewers cannot merge groups. Ask a member or admin.' } },
        403,
      );
    }

    const result = await mergeReportGroups(db, groupId, targetGroupId, sourceGroup.project_id as string);
    if (!result.ok) {
      log.error('report group merge failed', { groupId, targetGroupId, step: result.step, error: errorForLog(result.message) });
      return c.json(
        { ok: false, error: { code: 'MERGE_FAILED', message: 'The merge stopped part way. No group was deleted; retry the merge.' } },
        500,
      );
    }

    return c.json({ ok: true, data: { moved: result.moved, report_count: result.reportCount } });
  });

  // ============================================================
  // PHASE 2: FIX VERIFICATIONS
  // ============================================================

  app.get('/v1/admin/verifications', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const projectIds = await callerProjectIds(c, db, userId);
    if (projectIds.length === 0) return c.json({ ok: true, data: { verifications: [] } });

    const { data } = await db
      .from('fix_verifications')
      .select('*, reports:report_id!inner(id, summary, category, project_id)')
      .in('reports.project_id', projectIds)
      .order('verified_at', { ascending: false })
      .limit(50);

    return c.json({ ok: true, data: { verifications: data ?? [] } });
  });

  // ============================================================
  // PHASE 3: FIX ATTEMPTS
  // ============================================================

  // GET /v1/admin/fixes/stats — FixesStatusBanner posture data.
  app.get('/v1/admin/fixes/stats', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const db = getServiceClient()

    const empty = {
      hasAnyProject: false,
      projectId: null as string | null,
      projectName: null as string | null,
      projectCount: 0,
      hasGithub: false,
      codebaseIndexEnabled: false,
      indexedFiles: 0,
      totalAttempts: 0,
      failed: 0,
      retryable: 0,
      inProgress: 0,
      completed: 0,
      prsOpen: 0,
      prsCiPassing: 0,
      specWarnings: 0,
      inflightDispatches: 0,
      topFailureCategory: null as string | null,
      topFailureCount: 0,
      successRatePct: null as number | null,
      topPriority: 'no_project' as
        | 'no_project' | 'no_github' | 'no_index' | 'failed'
        | 'inflight' | 'waiting' | 'healthy',
      topPriorityLabel: null as string | null,
      topPriorityTo: null as string | null,
    }

    const projectIds = await callerProjectIds(c, db, userId)
    if (projectIds.length === 0) return c.json({ ok: true, data: empty })

    const resolvedProject = await resolveOwnedProject(c, db, userId, {
      noProjectResponse: () =>
        c.json({ ok: true, data: { ...empty, hasAnyProject: true, projectCount: projectIds.length } }),
    })
    if ('response' in resolvedProject) return resolvedProject.response
    const activeProject = resolvedProject.project
    const pid = activeProject.id

    const since = new Date()
    since.setUTCDate(since.getUTCDate() - 29)
    since.setUTCHours(0, 0, 0, 0)

    // ?counts=1: the sidebar's three numbers (nav-meta include=sidebar), without the GitHub,
    // index and dispatch reads the banner needs (MB-089). The same access checks ran above.
    const countsOnly = c.req.query('counts') === '1'
    const skipped = Promise.resolve({ data: null, count: 0, error: null })
    const [attemptsRes, integrationRes, codebaseRes, inflightRes] = await Promise.all([
      db.from('fix_attempts')
        .select('id, report_id, agent, check_run_conclusion, ci_infra, spec_validation_warnings')
        .eq('project_id', pid)
        .gte('created_at', since.toISOString())
        .limit(500),
      // Check project_settings for GitHub connectivity — the fix-worker uses
      // github_installation_token_ref + github_repo_url (not project_integrations).
      // project_integrations uses integration_type/is_active columns (not provider/enabled).
      countsOnly ? skipped : db.from('project_settings')
        .select('github_repo_url, github_installation_token_ref')
        .eq('project_id', pid)
        .maybeSingle(),
      countsOnly ? skipped : db.from('project_codebase_files')
        .select('id', { count: 'exact', head: true })
        .eq('project_id', pid),
      countsOnly ? skipped : db.from('fix_dispatch_jobs')
        .select('report_id')
        .eq('project_id', pid)
        .in('status', ['queued', 'running'])
        .limit(200),
    ])

    const attempts = (attemptsRes.data ?? []).filter(isBugFix)
    // Counts are per REPORT and from its current state (fix-report-truth.ts):
    // a report fixed by a merged PR never counts as failed or open, however
    // many earlier attempts failed (glot.it 2026-10-04).
    const { truths } = await loadRecentFixTruths(db as unknown as Parameters<typeof loadRecentFixTruths>[0], [pid])
    const truth = summarizeFixTruths(truths.values())
    const failed = truth.failed
    const retryable = truth.retryable
    const inProgress = truth.inFlight
    const completed = truth.fixed
    const prsOpen = truth.prOpen
    const prsCiPassing = attempts.filter((a) => a.check_run_conclusion === 'success').length
    const specWarnings = attempts.filter((a) => {
      const w = a.spec_validation_warnings as unknown
      return Array.isArray(w) && w.length > 0
    }).length

    if (countsOnly) return c.json({ ok: true, data: { failed, inProgress, specWarnings } })

    const topEntry = truth.failureBreakdown[0]

    const hasGithub = !!(integrationRes.data?.github_repo_url) || !!(integrationRes.data?.github_installation_token_ref)
    const indexedFiles = codebaseRes.count ?? 0
    // Dispatches queued before their attempt row exists. A report already
    // counted in `inProgress` is not counted twice (the strip adds both).
    const inflightDispatches = new Set(
      (inflightRes.data ?? [])
        .map((d) => d.report_id as string)
        .filter((rid) => truths.get(rid)?.state !== 'in_flight'),
    ).size
    const successRatePct = completed + failed > 0
      ? Math.round((completed / (completed + failed)) * 100)
      : null

    let topPriority: typeof empty.topPriority = 'healthy'
    let topPriorityLabel: string | null = null
    let topPriorityTo: string | null = null

    if (!hasGithub) {
      topPriority = 'no_github'
      topPriorityLabel = 'Connect GitHub to enable auto-fix PR dispatch.'
      topPriorityTo = '/integrations/config'
    } else if (indexedFiles === 0) {
      topPriority = 'no_index'
      topPriorityLabel = 'Index your codebase to ground auto-fix in real file context.'
      topPriorityTo = '/integrations/config'
    } else if (failed > 0) {
      topPriority = 'failed'
      topPriorityLabel =
        retryable > 0
          ? `${failed} report${failed === 1 ? '' : 's'} still unfixed after the last attempt — ${retryable} can be retried now; open the rest to read why.`
          : `${failed} report${failed === 1 ? '' : 's'} still unfixed after the last attempt — open ${failed === 1 ? 'it' : 'each one'} to read why and what to do.`
      // tab=attempts: the failed list lives there, not on Overview (QA #94).
      topPriorityTo = `/fixes?tab=attempts&status=failed&project=${encodeURIComponent(pid)}`
    } else if (inflightDispatches + inProgress > 0) {
      topPriority = 'inflight'
      topPriorityLabel = `${inflightDispatches + inProgress} fix${inflightDispatches + inProgress === 1 ? '' : 'es'} dispatching — check back shortly.`
      topPriorityTo = '/fixes?tab=pipeline'
    } else if (prsOpen > 0) {
      topPriority = 'waiting'
      topPriorityLabel = `${prsOpen} PR${prsOpen === 1 ? '' : 's'} open — merge or close to advance the loop.`
      topPriorityTo = '/repo?tab=branches&status=open'
    } else {
      topPriorityLabel = `${completed} report${completed === 1 ? '' : 's'} fixed in the last 30 days.`
      topPriorityTo = '/fixes'
    }

    return c.json({
      ok: true,
      data: {
        hasAnyProject: true,
        projectId: pid,
        projectName: activeProject.name ?? null,
        projectCount: projectIds.length,
        hasGithub,
        codebaseIndexEnabled: indexedFiles > 0,
        indexedFiles,
        totalAttempts: attempts.length,
        failed,
        retryable,
        inProgress,
        completed,
        prsOpen,
        prsCiPassing,
        specWarnings,
        inflightDispatches,
        topFailureCategory: topEntry?.category ?? null,
        topFailureCount: topEntry?.count ?? 0,
        successRatePct,
        topPriority,
        topPriorityLabel,
        topPriorityTo,
      },
    })
  })

  app.get('/v1/admin/fixes', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    // Teams v1: use accessibleProjectIds() so collaborators reached via
    // organization membership (the new normal) AND project_members rows
    // (legacy / per-project shares) AND direct owner_id all see the same
    // pipeline. The previous project_members-only filter showed "0 fixes"
    // to invited org members.
    const projectIds = await callerProjectIds(c, db, userId);
    if (projectIds.length === 0) return c.json({ ok: true, data: { fixes: [], total: 0 } });

    // Optional `q` substring search — the admin command palette needs fast
    // alias-matching against summary/rationale/branch, otherwise live search
    // never surfaces in-flight or completed fixes by their change text.
    const search = c.req.query('q')?.trim();
    const queryLimit = Math.min(Number(c.req.query('limit')) || 50, 200);
    // One app's attempts. /fixes shows one app, but read the newest 200
    // attempts of every app, so its "PR open" and its list mixed apps
    // ("PR open 0" while that app had open fix PRs; journey walk 2026-11-28).
    // An app the caller cannot open returns nothing rather than an error.
    const projectIdParam = c.req.query('project_id')?.trim();
    if (projectIdParam && !/^[0-9a-f-]{36}$/i.test(projectIdParam)) {
      return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'project_id must be a project id' } }, 400);
    }
    const listProjectIds = projectIdParam ? projectIds.filter((id) => id === projectIdParam) : projectIds;
    if (listProjectIds.length === 0) return c.json({ ok: true, data: { fixes: [], total: 0 } });
    // One report's attempts (the report page's progress panel). Without it
    // the panel searched the 50 newest fixes client-side and showed nothing
    // for a report whose fix was older.
    const reportIdParam = c.req.query('report_id')?.trim();
    if (reportIdParam && !/^[0-9a-f-]{36}$/i.test(reportIdParam)) {
      return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'report_id must be a report id' } }, 400);
    }
    // `offset` + the exact `total` let /fixes load older attempts instead of
    // stopping at the first page (console QA #91).
    const queryOffset = Math.max(Math.floor(Number(c.req.query('offset')) || 0), 0);

    let query = db
      .from('fix_attempts')
      .select(
        // cursor_* / claude_workflow_run_url / check_run_updated_at feed the
        // agent badges, links, artifacts gallery and "CI synced" (QA #89).
        'id, report_id, project_id, agent, branch, pr_url, pr_number, commit_sha, status, files_changed, lines_changed, summary, rationale, review_passed, review_reasoning, started_at, completed_at, created_at, langfuse_trace_id, llm_model, llm_input_tokens, llm_output_tokens, check_run_status, check_run_conclusion, ci_infra, check_run_updated_at, pr_state, merged_at, merged_via_pr_number, merged_via_pr_url, error, spec_validation_warnings, inventory_action_node_id, failure_category, cursor_agent_id, cursor_artifacts, claude_workflow_run_url, external_agent_ref',
        { count: 'exact' },
      )
      .in('project_id', listProjectIds)
      .order('started_at', { ascending: false })
      .range(queryOffset, queryOffset + queryLimit - 1);

    if (reportIdParam) query = query.eq('report_id', reportIdParam);
    if (search) {
      const escaped = search.replace(/[%,]/g, '');
      query = query.or(
        `summary.ilike.%${escaped}%,rationale.ilike.%${escaped}%,branch.ilike.%${escaped}%`,
      );
    }

    const { data, error: listErr, count } = await query;
    if (listErr) return dbError(c, listErr);
    const fixes = data ?? [];

    // Every row carries its report's CURRENT fix state, so the console can
    // show "Superseded — fixed by PR #N" instead of a red failure, and only
    // offer Retry on reports that are still unfixed (fix-report-truth.ts).
    const loaded = await loadReportFixTruths(
      db as unknown as Parameters<typeof loadReportFixTruths>[0],
      fixes.map((f) => f.report_id as string),
      { titles: true },
    );
    // The latest completed Opus verdict per attempt (ADR 0030), so /fixes can
    // list the open PRs the review already said to merge. A read failure
    // leaves it null: the list still loads.
    // head_sha: the commit the verdict is about, so a review of an older
    // commit never reads as "ready to merge" (console countDefinitions).
    const verdicts = new Map<string, { verdict: string; headSha: string | null }>();
    if (fixes.length > 0) {
      const { data: reviews } = await db
        .from('fix_reviews')
        .select('fix_attempt_id, verdict, head_sha, created_at')
        .in('fix_attempt_id', fixes.map((f) => f.id as string))
        .eq('status', 'completed')
        .order('created_at', { ascending: false });
      for (const r of (reviews ?? []) as Array<{ fix_attempt_id: string; verdict: string | null; head_sha: string | null }>) {
        if (r.verdict && !verdicts.has(r.fix_attempt_id)) verdicts.set(r.fix_attempt_id, { verdict: r.verdict, headSha: r.head_sha ?? null });
      }
    }
    // ADR 0112: the newest quality verdict per fix and its screens line ("Screens: 7 → 5 on /settings
    // (held)"), so the row says it without opening the fix. A read failure leaves them null.
    const screens = new Map<string, { line: string; status: string; verdict: string; headSha: string }>();
    if (fixes.length > 0) {
      const { data: checks } = await db
        .from('fix_quality_checks')
        .select('fix_attempt_id, head_sha, verdict, checks, evaluated_at')
        .in('fix_attempt_id', fixes.map((f) => f.id as string))
        .order('evaluated_at', { ascending: false });
      for (const q of (checks ?? []) as Array<{ fix_attempt_id: string; head_sha: string; verdict: string; checks: unknown }>) {
        if (screens.has(q.fix_attempt_id)) continue;
        const sc = (Array.isArray(q.checks) ? q.checks : []).find((x: { id?: string }) => x?.id === 'screens') as { label?: string; status?: string } | undefined;
        if (sc?.label && sc.status && sc.status !== 'not_needed') screens.set(q.fix_attempt_id, { line: sc.label.slice(0, 160), status: sc.status, verdict: q.verdict, headSha: q.head_sha });
      }
    }
    // MB-007: the newest "Ask for changes" on each open pull request, never its words.
    const asks = await loadAskStatuses(db as never, fixes.filter((f) => f.pr_url && !f.merged_at && (f.pr_state === 'open' || f.pr_state === 'draft')).map((f) => f.id as string));
    const enriched = fixes.map((f) => {
      const row = f as typeof f & { external_agent_ref?: unknown }
      const { external_agent_ref, ...rest } = row
      const t = loaded.truths.get(f.report_id as string);
      const report = loaded.reports.get(f.report_id as string);
      return {
        ...rest,
        payer_label: payerNameFromRef(external_agent_ref, (c.get('userId') as string | undefined) ?? null),
        // Older workers stored hook output with its colour codes.
        error: stripTerminalCodes(f.error as string | null),
        report_title: reportTitle(report),
        report_status: report?.status ?? null,
        // The Sentry issue the report came from, so a fix links back to it.
        report_sentry_url: report?.sentry_issue_url ?? null,
        report_fix_state: t?.state ?? null,
        report_fixed_by_pr: t?.mergedPrNumber ?? null,
        is_latest_attempt: t ? t.latestAttemptId === f.id : null,
        retryable: t ? t.retryable && t.latestAttemptId === f.id : false,
        credential_block: t && t.latestAttemptId === f.id ? t.credential : null,
        review_verdict: verdicts.get(f.id as string)?.verdict ?? null,
        review_head_sha: verdicts.get(f.id as string)?.headSha ?? null,
        screens_line: screens.get(f.id as string)?.line ?? null,
        screens_status: screens.get(f.id as string)?.status ?? null,
        quality_verdict: screens.get(f.id as string)?.verdict ?? null,
        changes: asks.get(f.id as string) ?? null,
      };
    });

    return c.json({ ok: true, data: { fixes: enriched, total: count ?? enriched.length, offset: queryOffset } });
  });

  // A local worker's key (worker:run, ADR 0048) records fixes too, but only on
  // a report its host holds an active claim on (workerClaimDenial).
  app.post('/v1/admin/fixes', adminOrApiKey({ scope: ['mcp:write', 'worker:run'] }), async (c) => {
    // withIdempotency: submit_fix_result (MCP) sends a stable derived
    // Idempotency-Key so a retried call must not insert a second
    // fix_attempts row — the wrapper was opt-in and this route never opted
    // in, so the key was silently ignored (2026-08-16 resilience audit C7).
    return withIdempotency(c, async () => {
    const userId = c.get('userId') as string;
    const body = await c.req.json();
    const db = getServiceClient();

    const projectIds = await callerReachableProjectIds(c, db, userId);

    const { data: report } = await db
      .from('reports')
      .select('id, project_id')
      .eq('id', body.reportId)
      .in('project_id', projectIds)
      .single();

    if (!report)
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Report not found' } }, 404);
    const unclaimed = await workerClaimDenial(c, db, report.id);
    if (unclaimed) return unclaimed;
    // Both names say who wrote a pull request, and numbers and merges go by them: only the server gives them.
    if ([UPKEEP_AGENT, OUTSIDE_FIX_AGENT].includes(String(body.agent ?? '').trim().toLowerCase())) {
      return c.json({ ok: false, error: { code: 'AGENT_RESERVED', message: `"${String(body.agent).trim()}" is a name that only Mushi Mushi gives. Send the name of the agent that makes the fix, such as cursor or claude_code.` } }, 400);
    }
    if ((await upkeepReports(db, [report.id])).size) return c.json({ ok: false, error: { code: 'UPKEEP_FIX', message: UPKEEP_NO_CHANGES } }, 409);

    const { data: fix, error } = await db
      .from('fix_attempts')
      .insert({
        report_id: report.id,
        project_id: report.project_id,
        agent: body.agent ?? 'claude_code',
        status: 'pending',
      })
      .select('id')
      .single();

    if (error) return dbError(c, error);
    // A combined claim (ADR 0111): its other reports each get an attempt under this one.
    const combined = await attachCombinedAttempts(db, { attemptId: fix!.id, reportId: report.id, projectId: report.project_id, agent: body.agent ?? 'claude_code' });

    return c.json({ ok: true, data: { fixId: fix!.id, ...(combined.length ? { combinedReportIds: combined } : {}) } });
    }); // withIdempotency
  });

  // GET /v1/admin/fixes/queue — the Fixes queue (ADR 0075, fix-queue.ts):
  // Needs you, Working on it, Done, each bug once with its server status.
  // `counts.needs_you` is the one "needs you" number (Home and the sidebar
  // read the same loader). Registered before /v1/admin/fixes/:id.
  app.get('/v1/admin/fixes/queue', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const db = getServiceClient()
    const empty = { projectId: null as string | null, needs_you: [], working: [], done: [], counts: { needs_you: 0, working: 0, done: 0 } }
    const projectIds = await callerProjectIds(c, db, userId)
    if (projectIds.length === 0) return c.json({ ok: true, data: empty })
    const resolvedProject = await resolveOwnedProject(c, db, userId, {
      noProjectResponse: () => c.json({ ok: true, data: empty }),
    })
    if ('response' in resolvedProject) return resolvedProject.response
    const pid = resolvedProject.project.id as string
    const limit = Math.min(Math.max(Number(c.req.query('limit')) || 50, 1), 200)
    // `counts=1`: the sidebar badge reads only the numbers (no proposed-fix columns).
    const countsOnly = c.req.query('counts') === '1'
    // ADR 0132: the supervision strip (show only), never on the sidebar's counts read.
    // ADR 0092: open safety stops by cause, the queue's andon (same rule: not on counts).
    // Plan B4: held fixes (ADR 0102 quality holds) by the check that failed, beside the stops.
    const [queue, supervision, stops, held] = await Promise.all([
      loadFixQueue(db, pid, { limit: countsOnly ? 1 : limit, countsOnly }),
      countsOnly ? Promise.resolve(null) : loadFixSupervision(db, pid).catch(() => null),
      countsOnly ? Promise.resolve(null) : loadOpenStopsByCause(db, pid).catch(() => null),
      countsOnly ? Promise.resolve(null) : loadHeldByCheck(db, pid).catch(() => null),
    ])
    return c.json({ ok: true, data: { projectId: pid, ...queue, ...(countsOnly ? {} : { supervision, stops, held }) } })
  })

  // Aggregate KPIs for the Fixes page header — last 30 days.
  // MUST be registered before /v1/admin/fixes/:id so Hono doesn't match
  // the literal "summary" segment as a fix id.
  app.get('/v1/admin/fixes/summary', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const projectIds = await scopedOwnedProjectIds(c, db, userId);
    if (projectIds.length === 0) {
      return c.json({
        ok: true,
        data: {
          total: 0,
          completed: 0,
          failed: 0,
          retryable: 0,
          inProgress: 0,
          prsOpen: 0,
          prsCiPassing: 0,
          prsMerged: 0,
          specWarnings: 0,
          failureBreakdown: [],
          days: [],
        },
      });
    }
    const since = new Date();
    since.setUTCDate(since.getUTCDate() - 29);
    since.setUTCHours(0, 0, 0, 0);

    const { data: rows } = await db
      .from('fix_attempts')
      .select(
        'id, report_id, agent, status, pr_url, pr_number, pr_state, merged_at, check_run_conclusion, ci_infra, started_at, completed_at, created_at, spec_validation_warnings, failure_category',
      )
      .in('project_id', projectIds)
      .gte('created_at', since.toISOString())
      .order('created_at', { ascending: true })
      .limit(500);

    const list = (rows ?? []).filter(isBugFix);
    // Headline counts are per REPORT from its current state, the same rule
    // as /fixes/stats (fix-report-truth.ts). The per-day series below stays
    // per attempt: it is the history of runs, not the current state.
    const { truths } = await loadRecentFixTruths(db as unknown as Parameters<typeof loadRecentFixTruths>[0], projectIds);
    const truth = summarizeFixTruths(truths.values());
    const completed = truth.fixed;
    const failed = truth.failed;
    const inProgress = truth.inFlight;
    const prsOpen = truth.prOpen;
    const prsCiPassing = list.filter((r) => r.check_run_conclusion === 'success').length;
    // Loop-closure: count fix_attempts whose validateAgainstSpec gate raised
    // at least one soft warning over the trailing 30d. Surfaced as a tile
    // on the Fixes summary so operators can spot a trend ("12 fixes this
    // week skipped the spec gate — investigate the inventory contract")
    // before the warnings degrade into actual regressions.
    const specWarnings = list.filter((r) => {
      const w = r.spec_validation_warnings as unknown;
      return Array.isArray(w) && w.length > 0;
    }).length;

    // Why the still-unfixed reports failed, by the cause of their latest
    // attempt, most common first.
    const failureBreakdown = truth.failureBreakdown;

    const days: { day: string; total: number; completed: number; failed: number }[] = [];
    for (let i = 0; i < 30; i++) {
      const d = new Date(since);
      d.setUTCDate(since.getUTCDate() + i);
      days.push({ day: d.toISOString().slice(0, 10), total: 0, completed: 0, failed: 0 });
    }
    const byDay = new Map(days.map((d) => [d.day, d]));
    for (const r of list) {
      const k = String(r.created_at).slice(0, 10);
      const bucket = byDay.get(k);
      if (!bucket) continue;
      bucket.total++;
      if (isFixCountedFailed(r)) bucket.failed++;
      else if (r.status === 'completed') bucket.completed++;
    }

    return c.json({
      ok: true,
      data: {
        total: list.length,
        completed,
        failed,
        retryable: truth.retryable,
        inProgress,
        prsOpen,
        prsCiPassing,
        // Deprecated alias so a stale admin FE deployed before this rename
        // doesn't blank-out the tile. Drop after one release cycle.
        prsMerged: prsCiPassing,
        specWarnings,
        failureBreakdown,
        days,
      },
    });
  });

  app.get('/v1/admin/fixes/:id', jwtAuth, async (c) => {
    const fixId = c.req.param('id')!;
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const projectIds = await callerReachableProjectIds(c, db, userId);
    const { data } = await db
      .from('fix_attempts')
      .select(
        'id, report_id, project_id, agent, branch, pr_url, commit_sha, status, files_changed, lines_changed, summary, review_passed, review_reasoning, error, started_at, completed_at, created_at',
      )
      .eq('id', fixId)
      .in('project_id', projectIds)
      .single();
    if (!data)
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Fix not found' } }, 404);
    return c.json({ ok: true, data });
  });

  // ---------------------------------------------------------------------------
  // Manual CI sync. Webhooks can drop (App not subscribed, webhook URL not
  // registered, GitHub flaky), and without a refresh the PDCA "Check" stage
  // stays null forever. This endpoint lets the user pull the latest
  // check-run conclusion on demand; the `mushi-ci-sync-10m` pg_cron runs the
  // same sync periodically for every completed attempt.
  // ---------------------------------------------------------------------------
  app.post('/v1/admin/fixes/:id/refresh-ci', adminOrApiKey({ scope: 'mcp:write' }), async (c) => {
    const fixId = c.req.param('id')!;
    const userId = c.get('userId') as string;
    const db = getServiceClient();

    const { data: attempt } = await db
      .from('fix_attempts')
      .select('id, project_id')
      .eq('id', fixId)
      .maybeSingle();
    if (!attempt) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Not found, or not yours to see.' } }, 404);

    const access = await callerCanAccessProject(c, db, userId, attempt.project_id);
    if (!access.allowed) return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'You do not have access to this.' } }, 403);

    // "It shipped in PR #N" (F1): a person in the console says so; ci-sync checks #N names the fix.
    const req = (await c.req.json().catch(() => ({}))) as { shippedIn?: unknown };
    const shippedIn = req.shippedIn === undefined ? null : Number(req.shippedIn);
    if (shippedIn !== null) {
      if (!Number.isSafeInteger(shippedIn) || shippedIn <= 0) return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'shippedIn must be a PR number' } }, 400);
      if (c.get('authMethod') !== 'jwt' || access.role === 'viewer') return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'You do not have access to this.' } }, 403);
    }
    // A contributor's fork PR: only an owner or admin may vouch that it shipped the fix (R11, lead 2026-12-07).
    const allowFork = access.role === 'owner' || access.role === 'admin';

    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const internalSecret =
      Deno.env.get('MUSHI_INTERNAL_CALLER_SECRET') ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!supabaseUrl || !internalSecret) {
      return c.json({ ok: false, error: { code: 'SERVER_MISCONFIGURED', message: 'This server is not fully set up.' } }, 500);
    }

    try {
      const res = await fetch(`${supabaseUrl}/functions/v1/ci-sync`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${internalSecret}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ fix_attempt_id: fixId, ...(shippedIn !== null ? { shipped_in: shippedIn, allow_fork: allowFork } : {}) }),
        signal: AbortSignal.timeout(shippedIn !== null ? 25_000 : 15_000),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        return c.json(
          {
            ok: false,
            error: {
              code: 'CI_SYNC_FAILED',
              message: body?.error?.message ?? `ci-sync ${res.status}`,
            },
          },
          502,
        );
      }

      const { data: refreshed } = await db
        .from('fix_attempts')
        .select('check_run_status, check_run_conclusion, check_run_updated_at, pr_state, merged_at, shipped_at, merged_via_pr_number, ci_infra')
        .eq('id', fixId)
        .maybeSingle();

      const shipped = body?.data?.shipped ?? null;
      if (shipped?.linked) {
        await logAudit(db, attempt.project_id, userId, 'fix.merge', 'fix_attempt', fixId, { shippedIn: shippedIn, evidence: 'confirmed', fromFork: shipped.fromFork === true, role: access.role });
      }
      return c.json({ ok: true, data: { ...(refreshed ?? body?.data ?? {}), ...(shippedIn !== null ? { shipped } : {}) } });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return c.json({ ok: false, error: { code: 'CI_SYNC_TIMEOUT', message: msg } }, 504);
    }
  });

  // ---------------------------------------------------------------------------
  // Merge a fix's PR — POST /v1/admin/fixes/:id/merge (fix-merge-run.ts)
  //
  // A console session merges through every gate (ADR 0030, 0088); an owner or
  // admin may merge past a failed gate with a reason. An API key (CLI, MCP)
  // needs fixes:merge and only ASKS: the merge waits for a person's OK in the
  // console (409 APPROVAL_REQUIRED), unless the hosted MCP server signed that
  // the person accepted an MCP elicitation for exactly this fix and key.
  // ---------------------------------------------------------------------------
  app.post('/v1/admin/fixes/:id/merge', adminOrApiKey({ scope: 'fixes:merge' }), async (c) => {
    const db0 = getServiceClient();
    // A combined fix's other reports (ADR 0111) merge through the lead, which owns the PR and its review.
    const fixId = await leadAttemptId(db0, c.req.param('id')!);
    const userId = c.get('userId') as string;
    const authMethod = c.get('authMethod') as string | undefined;
    const db = getServiceClient();

    let body: { mergeMethod?: unknown; override?: unknown; overrideReason?: unknown; confirmPendingReview?: unknown; automated?: unknown; personProof?: unknown; personProofId?: unknown } = {};
    try {
      body = await c.req.json();
    } catch {
      // empty body ok
    }
    const overrideReason =
      typeof body.overrideReason === 'string' ? body.overrideReason.trim().slice(0, 500) || null : null;

    let mode: 'act' | 'ask' = 'act';
    let confirmedVia: 'mcp_elicitation' | null = null;
    if (authMethod !== 'jwt') {
      const keyId = (c.get('apiKeyId') as string | undefined) ?? null;
      const confirmed = await verifyPersonConfirmation(c.req.header(PERSON_CONFIRMED_HEADER), { action: 'fix_merge', target: fixId, keyId });
      if (confirmed) confirmedVia = 'mcp_elicitation';
      else mode = 'ask';
    }
    const answer = await runFixMerge(c, db, {
      fixId,
      userId,
      authMethod,
      mergeMethod: mergeMethodOf(body.mergeMethod),
      // A key never overrides; gated-merge refuses it anyway.
      override: authMethod === 'jwt' && body.override === true,
      overrideReason,
      confirmedVia,
      mode,
      consoleSignals: consoleSignalsOf(body, c.req.header('User-Agent')),
      // R4-2: the console's "Verify it's you" for this merge (Merge anyway, or a high-risk fix's merge),
      // or one item of a batch the person proved once ("Merge now" on several fixes).
      proof: authMethod !== 'jwt'
        ? null
        : wantsProof(body)
          ? await claimPersonProof(c, db, { purpose: body.override === true ? 'merge_override' : 'merge', items: [fixId] })
          : body.personProofId !== undefined
            ? await useProofItem(c, db, body.personProofId, c.req.param('id')!, 'merge_batch')
            : null,
      key: {
        id: (c.get('apiKeyId') as string | undefined) ?? null,
        prefix: (c.get('apiKeyPrefix') as string | undefined) ?? null,
        via: c.req.header('X-Mushi-Client') ?? null,
      },
    });
    return c.json(answer.body, answer.status);
  });

  // ---------------------------------------------------------------------------
  // Re-run the agent PR review — POST /v1/admin/fixes/:id/review (ADR 0030)
  //
  // Queues a fresh AI review of the attempt's PR and asks agent-pr-review to
  // run it now. The last completed verdict stays in force until the new
  // review completes: a re-run never clears a hold. Billed to the project's
  // Anthropic key, so viewers cannot start one, a review already queued or
  // running is a 409, and each fix is limited to 3 re-runs an hour.
  // P2-14 (ADR 0030 amendment 2026-12-09): a re-run of the head the review
  // already read, with the same CI verdict, returns that review (200,
  // `reused: true`) unless the body says `{ "force": true }`. A re-run is a
  // person's request, so the automatic round cap never stops it.
  // ---------------------------------------------------------------------------
  app.post('/v1/admin/fixes/:id/review', adminOrApiKey({ scope: ['mcp:write', 'worker:run'] }), async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    // A combined fix (ADR 0111) is reviewed once, on its lead.
    const fixId = await leadAttemptId(db, c.req.param('id')!);
    const force = ((await c.req.json().catch(() => null)) as { force?: unknown } | null)?.force === true;

    const { data: attempt, error: fetchErr } = await db
      .from('fix_attempts')
      .select('id, project_id, report_id, pr_url, pr_state, merged_at, repo_id, check_run_status, check_run_conclusion, ci_infra')
      .eq('id', fixId)
      .maybeSingle();
    if (fetchErr) return dbError(c, fetchErr);
    if (!attempt) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Fix not found' } }, 404);

    const access = await callerCanAccessProject(c, db, userId, attempt.project_id);
    if (!access.allowed) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Not a member of this project' } }, 403);
    }
    const unclaimed = await workerClaimDenial(c, db, attempt.report_id);
    if (unclaimed) return unclaimed;
    if (!attempt.pr_url) {
      return c.json({ ok: false, error: { code: 'NO_PR', message: 'This fix has no pull request to review' } }, 409);
    }
    if (attempt.merged_at || attempt.pr_state === 'merged' || attempt.pr_state === 'closed') {
      return c.json(
        { ok: false, error: { code: 'PR_NOT_OPEN', message: 'The pull request is already merged or closed' } },
        409,
      );
    }
    if (access.role === 'viewer') {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Viewers cannot start a review.' } }, 403);
    }

    const current = await loadFixReviewRow(db, attempt.id);
    if (current.error) {
      return c.json({ ok: false, error: { code: 'REVIEW_UNAVAILABLE', message: 'Could not read the current review. Try again in a minute.' } }, 503);
    }
    // A hold on the commit it reviewed is re-reviewed only at a person's
    // request: an API key re-running until the verdict flips would be a way
    // around the hold. New commits re-queue the review on their own (the
    // pull_request.synchronize webhook), so an agent never needs this.
    // The head is read LIVE from GitHub (C2): fix_attempts.commit_sha is a
    // cache a caller could once write. If GitHub cannot be read, assume the
    // hold is still on the current head.
    // Any verdict: the head also decides whether the stored review already answers this re-run.
    let headNow: string | null = null;
    let draftNow = false;
    if (current.row?.verdict) {
      const prRef = parsePrRepoRef(attempt.pr_url);
      const prNumber = parsePullRequestUrl(canonicalPrUrl(attempt.pr_url) ?? '')?.number ?? null;
      if (prRef && prNumber) {
        const installationId = await installationIdForAttempt(db, attempt);
        const token = await resolveProjectGithubToken(db, attempt.project_id, installationId);
        if (token) {
          const live = await fetchPullRequest(token, prRef, prNumber).catch(() => null);
          headNow = live?.headSha ?? null;
          draftNow = live?.draft === true;
        }
      }
    }
    const holdOnHead = current.row?.verdict === 'hold' && (!headNow || headNow === current.row.head_sha);
    if (holdOnHead && c.get('authMethod') !== 'jwt') {
      return c.json(
        {
          ok: false,
          error: {
            code: 'RERUN_NEEDS_CONSOLE',
            message: 'The AI review says hold for this commit. Only a person can ask for it again: open the fix in the Mushi Mushi console. New commits are reviewed automatically.',
          },
        },
        403,
      );
    }
    const startedMs = current.row?.started_at ? Date.parse(current.row.started_at) : NaN;
    const runningFresh = current.row?.status === 'running' && Number.isFinite(startedMs) && Date.now() - startedMs < REVIEW_RUN_STALE_MS;
    if (current.row?.status === 'queued' || runningFresh) {
      return c.json(
        {
          ok: false,
          error: { code: 'REVIEW_IN_PROGRESS', message: 'A review of this pull request is already queued or running.' },
          // ADR 0131: with its experience findings, read apart from the gate's columns.
          data: { review: toPublicReview(await withReviewExperience(db, current.row)) },
        },
        409,
      );
    }
    // The same head and the same CI verdict: the review already read exactly this. Free, so it
    // comes before the rate limit; `force` asks for a new paid review anyway.
    const ciNow = describeCi(attempt.check_run_conclusion, attempt.check_run_status, attempt.ci_infra, draftNow);
    if (!force && current.row?.verdict && headNow && headNow === current.row.head_sha && ciTextFailed(current.row.ci_state) === ciNow.failed) {
      return c.json({
        ok: true,
        data: {
          review: toPublicReview(await withReviewExperience(db, current.row), headNow),
          reused: true,
          message: 'Mushi Mushi already reviewed this commit, and nothing the review reads has changed since, so it kept that review. Ask again with "Review it again anyway" to pay for a new one.',
        },
      }, 200);
    }
    const rate = await claimTenantRateLimit(db, `fix:${attempt.id}:pr_review_rerun`, REVIEW_RERUNS_PER_HOUR, 3600);
    if (!rate.allowed) {
      return c.json(
        {
          ok: false,
          error: {
            code: 'RATE_LIMITED',
            message: `This fix was reviewed ${REVIEW_RERUNS_PER_HOUR} times in the last hour. Try again later.`,
          },
        },
        429,
        rate.retryAfterSec ? { 'Retry-After': String(rate.retryAfterSec) } : undefined,
      );
    }

    const queued = await enqueueFixReview(
      db,
      { fixAttemptId: attempt.id, projectId: attempt.project_id, reportId: attempt.report_id, prUrl: attempt.pr_url },
      // A person's request: past the round cap; `fresh` reads the whole pull request again.
      { force: true, person: true, fresh: force, headSha: headNow },
    );
    if (!queued.queued) {
      return c.json({ ok: false, error: { code: 'REVIEW_NOT_QUEUED', message: queued.error ?? 'Could not queue the review' } }, 500);
    }

    // Fire and forget: the cron drains the queue anyway if this call is lost.
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const internalSecret =
      Deno.env.get('MUSHI_INTERNAL_CALLER_SECRET') ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (supabaseUrl && internalSecret) {
      runInBackground(
        fetch(`${supabaseUrl}/functions/v1/agent-pr-review`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${internalSecret}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ fixAttemptId: attempt.id, trigger: 'manual' }),
        }),
        'agent-pr-review re-run',
      );
    }

    await logAudit(db, attempt.project_id, userId, 'fix.reviewed', 'fix_attempt', attempt.id, {
      report_id: attempt.report_id,
      requested: 'agent_pr_review_rerun',
    }).catch(() => null);

    return c.json({ ok: true, data: { review: await loadFixReview(db, attempt.id) } }, 202);
  });

  // PDCA timeline for a single fix attempt — merges fix_dispatch_jobs +
  // fix_attempts + check-run signals into an ordered event stream so the UI
  // can render a real branch graph.
  app.get('/v1/admin/fixes/:id/timeline', adminOrApiKey(), async (c) => {
    const fixId = c.req.param('id')!;
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const projectIds = await callerReachableProjectIds(c, db, userId);
    if (projectIds.length === 0)
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Fix not found' } }, 404);

    const FIX_ATTEMPT_COLUMNS =
      'id, report_id, project_id, repo_id, agent, branch, pr_url, pr_number, pr_state, merged_at, commit_sha, status, lines_changed, files_changed, llm_model, started_at, completed_at, created_at, check_run_status, check_run_conclusion, ci_infra, check_run_updated_at, error';
    let { data: fix } = await db
      .from('fix_attempts')
      .select(FIX_ATTEMPT_COLUMNS)
      .eq('id', fixId)
      .in('project_id', projectIds)
      .maybeSingle();
    // `dispatch_fix` hands MCP clients the dispatch-job id (the fix_attempt
    // row is created by the worker seconds later), so accept either id here.
    // A queued job with no attempt yet gets a synthesised one-event timeline
    // instead of a 404 — polling right after dispatch must never dead-end.
    let dispatchByJobId: {
      id: string;
      status: string;
      created_at: string;
      started_at: string | null;
      finished_at: string | null;
      error: string | null;
    } | null = null;
    if (!fix) {
      const { data: job } = await db
        .from('fix_dispatch_jobs')
        .select('id, fix_attempt_id, project_id, status, created_at, started_at, finished_at, error')
        .eq('id', fixId)
        .in('project_id', projectIds)
        .maybeSingle();
      if (!job)
        return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Fix not found' } }, 404);
      dispatchByJobId = job;
      if (job.fix_attempt_id) {
        ({ data: fix } = await db
          .from('fix_attempts')
          .select(FIX_ATTEMPT_COLUMNS)
          .eq('id', job.fix_attempt_id)
          .maybeSingle());
      }
      if (!fix) {
        const events = pendingDispatchEvents(job);
        return c.json({ ok: true, data: { fix: null, dispatch: job, events, review: toPublicReview(null), verification: null, source: 'synthesized' } });
      }
    }

    const { data: dispatch } = dispatchByJobId
      ? { data: dispatchByJobId }
      : await db
          .from('fix_dispatch_jobs')
          .select('id, status, created_at, started_at, finished_at, error')
          .eq('fix_attempt_id', fix.id)
          .maybeSingle();

    // Preferred source: the append-only `fix_events` stream written by the
    // GitHub webhook handler (push / pull_request / check_run) and ci-sync.
    // Stored rows win per kind; stages they lack are filled from the attempt
    // columns (see _shared/fix-timeline.ts).
    // A combined fix's other reports (ADR 0111) show the lead's events, review and checks: one PR.
    const prAttemptId = await leadAttemptId(db, fix.id);
    const { data: storedEvents } = await db
      .from('fix_events')
      .select('kind, status, label, detail, at')
      .eq('fix_attempt_id', prAttemptId)
      .order('at', { ascending: true })
      .limit(200);

    // The graph's base lane: the repo the attempt targeted, else the
    // project's primary repo. Never a hard-coded 'main' — this repo is 'master'.
    const repoQuery = db.from('project_repos').select('default_branch');
    const { data: repoRow } = fix.repo_id
      ? await repoQuery.eq('id', fix.repo_id).maybeSingle()
      : await repoQuery.eq('project_id', fix.project_id).eq('is_primary', true).limit(1).maybeSingle();
    const baseBranch = (repoRow?.default_branch as string | null | undefined) ?? null;
    // ADR 0030: the AI review verdict (or "not reviewed") rides on the timeline.
    // fix_attempts.commit_sha follows the PR head on push (webhooks-github-indexer),
    // so a verdict about an older commit shows as stale here.
    // ADR 0035: the merge gates for the current head, the automatic-merge
    // outcome and any regression after a Mushi merge.
    // ADR 0132: whether this change needs a person to read its diff before it merges, and whether one did.
    const readOnly = await viewerOnly(db, userId, [fix.project_id as string]);
    const [review, verification, diff_read, merge_override] = await Promise.all([
      loadFixReview(db, prAttemptId, (fix.commit_sha as string | null) ?? null),
      loadFixVerification(db, prAttemptId, (fix.commit_sha as string | null) ?? null),
      loadDiffReadView(db, {
        projectId: fix.project_id as string,
        attemptIds: [...new Set([fix.id as string, prAttemptId])],
        headSha: (fix.commit_sha as string | null) ?? null,
        // GitHub's reviews only for a person in the console (an MCP client polls this route), never via the platform token.
        // Finding one is stored and frees the merge queue's row, so not for who only reads the app.
        readOnly,
        github: c.get('authMethod') === 'jwt' && !readOnly ? async () => {
          const pr = parsePullRequestUrl(canonicalPrUrl(fix.pr_url as string | null) ?? '');
          if (!pr) return null;
          const token = await resolveProjectGithubToken(db, fix.project_id as string, await installationIdForAttempt(db, fix as never), {
            scope: githubJobScope('read', `${pr.owner}/${pr.repo}`),
            allowEnvFallback: false,
          });
          return token ? { token, repo: `${pr.owner}/${pr.repo}`, prNumber: pr.number } : null;
        } : undefined,
      }).catch(() => null),
      // "Merged over a hold by …": the reason is only in the audit log, so only its readers see it.
      fix.merged_at
        ? loadMergeOverride(db, { projectId: fix.project_id as string, attemptIds: [fix.id as string, prAttemptId], mergedAt: fix.merged_at as string }, await auditReaderOf(c, db, userId, fix.project_id as string)).catch(() => null)
        : null,
    ]);

    if (storedEvents && storedEvents.length > 0) {
      const events = mergeStoredFixTimeline(
        dispatch ?? null,
        fix,
        storedEvents.map((e) => ({
          kind: e.kind as FixTimelineEvent['kind'],
          at: e.at,
          label: e.label,
          detail: e.detail ?? undefined,
          status: (e.status ?? undefined) as FixTimelineEvent['status'],
        })),
      );
      return c.json({ ok: true, data: { fix, dispatch, events: withMergeOverride(events, merge_override), review, verification, diff_read, merge_override, base_branch: baseBranch, source: 'fix_events' } });
    }

    const events = synthesizeFixTimeline(dispatch ?? null, fix);
    return c.json({ ok: true, data: { fix, dispatch, events: withMergeOverride(events, merge_override), review, verification, diff_read, merge_override, base_branch: baseBranch, source: 'synthesized' } });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Repo-wide branch & PR graph endpoints
  //
  // These power the `/repo` admin page (V5.3 §2.18 — visualise the PR pipeline
  // at repo level, not just per-report). Auth model mirrors `/v1/admin/fixes`:
  // scoped to the current user's projects via `ownedProjectIds`. The caller
  // passes `project_id` so multi-project owners can toggle between repos
  // without us guessing.
  // ─────────────────────────────────────────────────────────────────────────

  // GET /v1/admin/repo/stats — RepoStatusBanner posture data.
  app.get('/v1/admin/repo/stats', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const db = getServiceClient()

    const empty = {
      hasAnyProject: false,
      projectId: null as string | null,
      projectName: null as string | null,
      projectCount: 0,
      hasRepo: false,
      repoUrl: null as string | null,
      defaultBranch: null as string | null,
      hasGithubApp: false,
      indexingEnabled: false,
      lastIndexedAt: null as string | null,
      indexedFiles: 0,
      totalBranches: 0,
      prOpen: 0,
      ciPassing: 0,
      ciFailed: 0,
      merged: 0,
      failedToOpen: 0,
      topPriority: 'no_project' as
        | 'no_project' | 'no_repo' | 'no_github_app' | 'ci_failing'
        | 'stuck' | 'waiting' | 'healthy',
      topPriorityLabel: null as string | null,
      topPriorityTo: null as string | null,
    }

    const projectIds = await callerProjectIds(c, db, userId)
    if (projectIds.length === 0) return c.json({ ok: true, data: empty })

    const resolvedProject = await resolveOwnedProject(c, db, userId, {
      noProjectResponse: () =>
        c.json({ ok: true, data: { ...empty, hasAnyProject: true, projectCount: projectIds.length } }),
    })
    if ('response' in resolvedProject) return resolvedProject.response
    const activeProject = resolvedProject.project
    const pid = activeProject.id

    const [integrationRes, attemptsRes, codebaseRes, reposRes, settingsRes] = await Promise.all([
      // Columns are integration_type / is_active (one row per type per project).
      db.from('project_integrations')
        .select('integration_type, is_active, config')
        .eq('project_id', pid)
        .eq('integration_type', 'github')
        .maybeSingle(),
      // Same window and rule as /repo/overview (repo-branch-counts.ts), so the
      // snapshot tiles and the header chips cannot disagree (console QA #243).
      db.from('fix_attempts')
        .select('id, report_id, branch, status, pr_url, pr_state, merged_at, check_run_conclusion, ci_infra, created_at')
        .eq('project_id', pid)
        .order('created_at', { ascending: false })
        .limit(REPO_BRANCH_WINDOW),
      db.from('project_codebase_files')
        .select('id, updated_at', { count: 'exact', head: false })
        .eq('project_id', pid)
        .order('updated_at', { ascending: false })
        .limit(1),
      // Check project_repos table (multi-repo path, authoritative)
      db.from('project_repos')
        .select('repo_url, github_app_installation_id')
        .eq('project_id', pid)
        .limit(10),
      // Legacy fallback: project_settings.github_repo_url
      db.from('project_settings')
        .select('github_repo_url')
        .eq('project_id', pid)
        .maybeSingle(),
    ])

    const integration = integrationRes.data
    const repoRows = reposRes.data ?? []
    const primaryRepo = repoRows.find((r) => r.repo_url) ?? repoRows[0] ?? null

    // hasRepo: check project_repos first (multi-repo), then legacy integration config,
    // then project_settings. This matches the /repo/overview logic so the banner
    // and the repo card agree on whether a repo is configured.
    const hasRepo = Boolean(
      primaryRepo?.repo_url ||
      (integration?.config as Record<string, unknown> | null)?.repo_url ||
      settingsRes.data?.github_repo_url,
    )
    const repoUrl =
      primaryRepo?.repo_url ??
      ((integration?.config as Record<string, unknown> | null)?.repo_url as string | null) ??
      settingsRes.data?.github_repo_url ??
      null
    // hasGithubApp: GitHub App installation on any linked repo OR the legacy enabled flag
    const hasGithubApp = repoRows.some((r) => r.github_app_installation_id) || !!(integration?.is_active)
    const indexedFiles = codebaseRes.count ?? 0
    const lastIndexedAt = codebaseRes.data?.[0]?.updated_at ?? null

    const { totalBranches, prOpen, ciPassing, ciFailed, merged, failedToOpen } = countRepoBranches(
      attemptsRes.data ?? [],
    )

    let topPriority: typeof empty.topPriority = 'healthy'
    let topPriorityLabel: string | null = null
    let topPriorityTo: string | null = null

    if (!hasRepo) {
      topPriority = 'no_repo'
      topPriorityLabel = 'Fixes arrive as pull requests in your GitHub repo. Connect it once.'
      topPriorityTo = '/integrations/config'
    } else if (!hasGithubApp) {
      topPriority = 'no_github_app'
      topPriorityLabel = 'GitHub integration is disconnected — re-enable it to restore PR dispatch.'
      topPriorityTo = '/integrations/config'
    } else if (ciFailed > 0) {
      topPriority = 'ci_failing'
      topPriorityLabel = `${ciFailed} open PR${ciFailed === 1 ? ' has' : 's have'} failing CI — review before merging.`
      // /repo has no "prs" tab: open the branch list on its CI-failing filter (QA #99).
      topPriorityTo = '/repo?tab=branches&status=ci_failed'
    } else if (failedToOpen > 0) {
      topPriority = 'stuck'
      topPriorityLabel = `${failedToOpen} fix${failedToOpen === 1 ? '' : 'es'} failed to open a PR — retry from Fixes.`
      topPriorityTo = '/fixes?tab=attempts&status=failed'
    } else if (prOpen > 0) {
      topPriority = 'waiting'
      topPriorityLabel = `${prOpen} PR${prOpen === 1 ? '' : 's'} open and awaiting review.`
      topPriorityTo = '/repo?tab=branches&status=open'
    } else {
      topPriorityLabel = `${ciPassing} PR${ciPassing === 1 ? '' : 's'} passing CI.`
      topPriorityTo = '/repo'
    }

    return c.json({
      ok: true,
      data: {
        hasAnyProject: true,
        projectId: pid,
        projectName: activeProject.name ?? null,
        projectCount: projectIds.length,
        hasRepo,
        repoUrl,
        defaultBranch: null,
        hasGithubApp,
        indexingEnabled: indexedFiles > 0,
        lastIndexedAt,
        indexedFiles,
        totalBranches,
        prOpen,
        ciPassing,
        ciFailed,
        merged,
        failedToOpen,
        topPriority,
        topPriorityLabel,
        topPriorityTo,
      },
    })
  })

  app.get('/v1/admin/repo/overview', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const projectId = c.req.query('project_id');
    if (!projectId) {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: 'project_id is required' } },
        400,
      );
    }

    // Authz: owner OR org-member OR project-member — single helper covers
    // all three (Teams v1 collaborators don't always have project_members
    // rows because membership is granted at the org level).
    const access = await callerCanAccessProject(c, db, userId, projectId);
    if (!access.allowed) {
      return c.json(
        { ok: false, error: { code: 'FORBIDDEN', message: 'Not a member of this project' } },
        403,
      );
    }

    const [{ data: primaryRepo }, { data: settings }, { data: fixes }] = await Promise.all([
      db
        .from('project_repos')
        // Coverage (gap 16a): a capped repo never sets last_indexed_at, so the
        // Repo page reads the last sweep of either kind.
        .select(
          'repo_url, default_branch, github_app_installation_id, last_indexed_at, indexing_enabled, index_swept_at, index_coverage_state, index_files_indexed, index_files_eligible',
        )
        .eq('project_id', projectId)
        .eq('is_primary', true)
        .maybeSingle(),
      db
        .from('project_settings')
        .select('github_repo_url, codebase_repo_url')
        .eq('project_id', projectId)
        .maybeSingle(),
      db
        .from('fix_attempts')
        .select(
          'id, report_id, branch, pr_url, pr_number, commit_sha, pr_state, merged_at, agent, llm_model, status, check_run_status, check_run_conclusion, ci_infra, files_changed, lines_changed, started_at, completed_at, created_at, summary',
        )
        .eq('project_id', projectId)
        .order('created_at', { ascending: false })
        .limit(REPO_BRANCH_WINDOW),
    ]);

    // Pull the human-readable summary off the linked reports in one batch
    // rather than joining per-row. Makes the branch list scannable without
    // making the client do another round-trip for each card.
    type ReportLite = { id: string; summary: string | null; user_category: string | null };
    let reportById: Map<string, ReportLite> = new Map();
    if (fixes && fixes.length > 0) {
      const reportIds = Array.from(new Set(fixes.map((f) => f.report_id).filter(Boolean)));
      if (reportIds.length > 0) {
        const { data: reports } = await db
          .from('reports')
          .select('id, summary, user_category')
          .in('id', reportIds);
        reportById = new Map((reports ?? []).map((r) => [r.id, r as ReportLite]));
      }
    }

    const branches = markSupersededFailures(fixes ?? []).map((f) => {
      const r = reportById.get(f.report_id);
      return {
        id: f.id,
        report_id: f.report_id,
        branch: f.branch,
        pr_url: f.pr_url,
        pr_number: f.pr_number,
        commit_sha: f.commit_sha,
        pr_state: f.pr_state,
        merged_at: f.merged_at ?? null,
        // The page filters on this, so its tabs use the same rule as the counts.
        bucket: classifyRepoBranch(f),
        agent: f.agent,
        llm_model: f.llm_model,
        status: f.status,
        check_run_status: f.check_run_status,
        check_run_conclusion: f.check_run_conclusion,
        ci_infra: f.ci_infra ?? null,
        files_changed: f.files_changed ?? null,
        lines_changed: f.lines_changed,
        started_at: f.started_at,
        completed_at: f.completed_at,
        created_at: f.created_at,
        report_summary: r?.summary ?? null,
        report_category: r?.user_category ?? null,
        summary: f.summary ?? null,
      };
    });

    // One rule with /repo/stats (repo-branch-counts.ts), so the header chips,
    // the snapshot tiles and the branch filter never disagree.
    const tally = countRepoBranches(branches);

    const repoUrl =
      primaryRepo?.repo_url ?? settings?.github_repo_url ?? settings?.codebase_repo_url ?? null;

    return c.json({
      ok: true,
      data: {
        repo: {
          repo_url: repoUrl,
          default_branch: primaryRepo?.default_branch ?? null,
          github_app_installation_id: primaryRepo?.github_app_installation_id ?? null,
          last_indexed_at: primaryRepo?.last_indexed_at ?? null,
          indexing_enabled: primaryRepo?.indexing_enabled ?? null,
          index_swept_at: primaryRepo?.index_swept_at ?? null,
          index_coverage_state: primaryRepo?.index_coverage_state ?? null,
          index_files_indexed: primaryRepo?.index_files_indexed ?? null,
          index_files_eligible: primaryRepo?.index_files_eligible ?? null,
        },
        counts: {
          open: tally.prOpen,
          ci_passing: tally.ciPassing,
          ci_failed: tally.ciFailed,
          merged: tally.merged,
          failed_to_open: tally.failedToOpen,
          total: tally.total,
          branches: tally.totalBranches,
        },
        branches,
      },
    });
  });

  app.get('/v1/admin/repo/activity', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const projectId = c.req.query('project_id');
    const limit = Math.min(Number(c.req.query('limit')) || 100, 200);
    if (!projectId) {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: 'project_id is required' } },
        400,
      );
    }
    // Authz: owner OR org-member OR project-member.
    const access = await callerCanAccessProject(c, db, userId, projectId);
    if (!access.allowed) {
      return c.json(
        { ok: false, error: { code: 'FORBIDDEN', message: 'Not a member of this project' } },
        403,
      );
    }

    // Repo-wide stream: events synthesized from the timestamps stamped on
    // `fix_attempts`, merged with the append-only `fix_events` rows the
    // GitHub webhook handler and ci-sync write. A stored row wins per kind
    // for its attempt (the per-fix timeline's mergeStoredFixTimeline rule),
    // so nothing appears twice and stages without a stored row still show.
    // Cap on attempt count + per-row synthesis keeps the response fast.
    const { data: fixes } = await db
      .from('fix_attempts')
      .select(
        'id, report_id, branch, pr_url, pr_number, status, check_run_status, check_run_conclusion, ci_infra, commit_sha, started_at, completed_at, created_at, check_run_updated_at',
      )
      .eq('project_id', projectId)
      .order('created_at', { ascending: false })
      .limit(limit);

    interface RepoActivityEvent {
      at: string;
      kind:
        | 'dispatched'
        | 'started'
        | 'branch'
        | 'commit'
        | 'pr_opened'
        | 'ci_started'
        | 'ci_resolved'
        | 'pr_state_changed'
        | 'reviewed'
        | 'followup'
        | 'completed'
        | 'failed';
      fix_attempt_id: string;
      report_id: string;
      /** The report's human title, so the Activity drawer never names a fix by its branch. */
      report_title: string | null;
      branch: string | null;
      pr_url: string | null;
      pr_number: number | null;
      label: string;
      detail?: string | null;
      status?: 'ok' | 'fail' | 'pending';
    }

    type StoredEvent = Pick<RepoActivityEvent, 'kind' | 'at' | 'label' | 'detail' | 'status'>;
    const storedByFix = new Map<string, StoredEvent[]>();
    const fixIds = (fixes ?? []).map((f) => f.id as string);
    if (fixIds.length > 0) {
      const storedResult = await readRows('fix_events', (count) => db
        .from('fix_events')
        .select('fix_attempt_id, kind, status, label, detail, at', { count })
        .eq('project_id', projectId)
        .in('fix_attempt_id', fixIds)
        .order('at', { ascending: false }));
      // A gateway 525 with an empty body is `{ message: '' }` plus the HTTP status on the result:
      // pass the result so dbError answers 503, not a reported 500 DbError.
      if (storedResult.error) return dbError(c, storedResult.error, storedResult);
      const stored = storedResult.data;
      for (const e of stored ?? []) {
        const list = storedByFix.get(e.fix_attempt_id) ?? [];
        list.push({
          kind: e.kind as RepoActivityEvent['kind'],
          at: e.at,
          label: e.label,
          detail: e.detail ?? null,
          status: (e.status ?? undefined) as RepoActivityEvent['status'],
        });
        storedByFix.set(e.fix_attempt_id, list);
      }
    }

    // One read for every report's title (owner 2026-12-06: a fix reads as its bug, not
    // "bugfix/MUSHI-<uuid>"). A failed read only costs the titles; the feed still loads.
    const titleByReport = new Map<string, string | null>();
    const reportIds = [...new Set((fixes ?? []).map((f) => f.report_id as string).filter(Boolean))];
    if (reportIds.length > 0) {
      const { data: reportRows } = await db.from('reports').select('id, title, summary, description').in('id', reportIds);
      for (const r of reportRows ?? []) titleByReport.set(r.id as string, reportTitle(r));
    }

    const events: RepoActivityEvent[] = [];
    for (const f of fixes ?? []) {
      const firstOfAttempt = events.length;
      const base = {
        fix_attempt_id: f.id,
        report_id: f.report_id,
        report_title: titleByReport.get(f.report_id as string) ?? null,
        branch: f.branch,
        pr_url: f.pr_url,
        pr_number: f.pr_number,
      };
      events.push({
        ...base,
        at: f.created_at,
        kind: 'dispatched',
        label: 'Fix started',
        status: 'pending',
      });
      if (f.branch && f.started_at) {
        events.push({
          ...base,
          at: f.started_at,
          kind: 'branch',
          label: `Branch ${f.branch}`,
          detail: f.branch,
          status: 'ok',
        });
      }
      if (f.commit_sha) {
        events.push({
          ...base,
          at: f.completed_at ?? f.started_at ?? f.created_at,
          kind: 'commit',
          label: `Commit ${f.commit_sha.slice(0, 7)}`,
          detail: f.commit_sha,
          status: 'ok',
        });
      }
      if (f.pr_url) {
        events.push({
          ...base,
          at: f.completed_at ?? f.started_at ?? f.created_at,
          kind: 'pr_opened',
          label: `PR #${f.pr_number ?? '—'} opened`,
          detail: f.pr_url,
          status: 'ok',
        });
      }
      if (f.check_run_conclusion) {
        events.push({
          ...base,
          ...ciCheckEvent(f.check_run_conclusion),
          at: f.check_run_updated_at ?? f.completed_at ?? f.created_at,
        });
      }
      if (f.status === 'completed') {
        events.push({
          ...base,
          at: f.completed_at ?? f.created_at,
          kind: 'completed',
          label: 'Fix completed',
          status: 'ok',
        });
      } else if (f.status === 'failed') {
        events.push({
          ...base,
          at: f.completed_at ?? f.created_at,
          kind: 'failed',
          label: 'Fix failed',
          status: 'fail',
        });
      }

      const stored = storedByFix.get(f.id);
      if (stored) {
        const storedKinds = new Set(stored.map((e) => e.kind));
        const synthesized = events.splice(firstOfAttempt).filter((e) => !storedKinds.has(e.kind));
        events.push(...synthesized, ...stored.map((e) => ({ ...base, ...e })));
      }
    }

    events.sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());

    return c.json({ ok: true, data: { events: events.slice(0, limit) } });
  });

  app.patch('/v1/admin/fixes/:id', adminOrApiKey({ scope: ['mcp:write', 'worker:run'] }), async (c) => {
    const fixId = c.req.param('id')!;
    const userId = c.get('userId') as string;
    const body = await c.req.json();
    const db = getServiceClient();
    const projectIds = await callerReachableProjectIds(c, db, userId);
    // No app the caller may change (a viewer's apps leave the list in a changing request): not found.
    if (!projectIds.length) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Fix not found' } }, 404);
    if (isWorkerOnlyKey(c)) {
      const { data: target } = await db.from('fix_attempts').select('report_id').eq('id', fixId).in('project_id', projectIds).maybeSingle();
      const unclaimed = await workerClaimDenial(c, db, (target as { report_id?: string | null } | null)?.report_id);
      if (unclaimed) return unclaimed;
    }

    const allowed: Record<string, boolean> = {
      status: true,
      branch: true,
      pr_url: true,
      commit_sha: true,
      files_changed: true,
      lines_changed: true,
      summary: true,
      review_passed: true,
      review_reasoning: true,
      error: true,
      completed_at: true,
    };
    const updates: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(body)) {
      if (allowed[key]) updates[key] = value;
    }
    // A no-PR verdict, declared (`verdict`, MCP submit_fix_result since ADR
    // 0076) or read from the `error` line `mushi work` sends (2026-10-29).
    // The server writes the line itself, so every client says it the same way.
    const declared = parseDeclaredVerdict(body);
    if (!declared.ok) {
      return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: declared.message } }, 400);
    }
    if (declared.verdict) {
      updates.status = 'failed';
      updates.error = noPrErrorText({ category: declared.verdict, reason: declared.reason, request: declared.request });
      updates.failure_category = declared.verdict;
      updates.completed_at ??= new Date().toISOString();
    } else if (updates.status === 'failed') {
      const category = noPrCategoryFromError(updates.error);
      if (category) updates.failure_category = category;
    }

    // ADR 0030: one spelling per PR. A trailing slash, query or odd casing
    // used to dodge uq_fix_attempts_pr_url and point a second attempt (in
    // any project) at a PR that already has one.
    if ('pr_url' in updates && updates.pr_url !== null) {
      const canonical = canonicalPrUrl(updates.pr_url);
      if (!canonical) {
        return c.json(
          {
            ok: false,
            error: {
              code: 'INVALID_PR_URL',
              message: 'pr_url must be a GitHub pull request URL: https://github.com/<owner>/<repo>/pull/<number>.',
            },
          },
          400,
        );
      }
      updates.pr_url = canonical;
      updates.pr_number = parsePullRequestUrl(canonical)!.number;
    }

    // ADR 0030: once a PR is attached, its link is fixed. Retargeting or
    // clearing pr_url / commit_sha would unlink the fix from its AI review
    // and slip a held PR past the merge gate. Setting them while unset (an
    // external agent reporting its PR, submit_fix_result) still works.
    if ('pr_url' in updates || 'commit_sha' in updates) {
      const { data: current, error: currentErr } = await db
        .from('fix_attempts')
        .select('pr_url, commit_sha')
        .eq('id', fixId)
        .in('project_id', projectIds)
        .maybeSingle();
      if (currentErr) return dbError(c, currentErr);
      const row = current as { pr_url: string | null; commit_sha: string | null } | null;
      if (row?.pr_url) {
        const prChanged = 'pr_url' in updates && updates.pr_url !== (canonicalPrUrl(row.pr_url) ?? row.pr_url);
        // The head the review gate compares against comes from GitHub, but
        // nothing legitimate writes commit_sha with a key once the PR is
        // attached (the push webhook does, as the service role): refuse it.
        const shaChanged =
          'commit_sha' in updates &&
          updates.commit_sha !== row.commit_sha &&
          (row.commit_sha != null || c.get('authMethod') !== 'jwt');
        if (prChanged || shaChanged) {
          return c.json(
            {
              ok: false,
              error: {
                code: 'PR_LINK_LOCKED',
                message: 'This fix already has a pull request; its PR URL and commit cannot be changed. Dispatch a new fix for a different PR.',
              },
            },
            409,
          );
        }
      }
    }

    const { error } = await db
      .from('fix_attempts')
      .update(updates)
      .eq('id', fixId)
      .in('project_id', projectIds);
    if (error) {
      // ADR 0030: one fix per PR. Another attempt (perhaps in another
      // project) already holds this pr_url, so this is the caller's conflict,
      // not a server fault (MUSHI-MUSHI-SERVER-4G). Nothing about the other
      // attempt is looked up or returned.
      if ('pr_url' in updates && error.code === '23505' && (error.message ?? '').includes('uq_fix_attempts_pr_url')) {
        return c.json(
          {
            ok: false,
            error: {
              code: 'PR_ALREADY_LINKED',
              message: 'That pull request is already linked to another fix. Report the PR this fix opened, or mark the fix failed if it opened none.',
            },
          },
          409,
        );
      }
      return dbError(c, error);
    }

    if (updates.status === 'completed' && updates.pr_url) {
      const { data: fix } = await db
        .from('fix_attempts')
        .select('report_id, project_id, agent, branch, pr_url, commit_sha')
        .eq('id', fixId)
        .in('project_id', projectIds)
        .single();
      if (fix) {
        await db
          .from('reports')
          .update({
            fix_branch: updates.branch as string,
            fix_pr_url: updates.pr_url as string,
            fix_commit_sha: updates.commit_sha as string,
          })
          .eq('id', fix.report_id)
          .in('project_id', projectIds);
        // A PR is open for it: the report is being fixed, as the cloud paths
        // set it (fix-worker, agent-adapters). Only from an open status, so a
        // late PATCH never moves a fixed or dismissed report back.
        await db
          .from('reports')
          .update({ status: 'fixing', processing_error: null })
          .eq('id', fix.report_id)
          .in('project_id', projectIds)
          .in('status', OPEN_FOR_FIXING);
        // A combined fix (ADR 0111): every report it fixes goes to Fixing with the PR.
        await moveCombinedReportsToFixing(db, fixId, { url: updates.pr_url as string, branch: (updates.branch as string | undefined) ?? fix.branch }, async () => undefined);
        try {
          dispatchPluginEventDetached(db, fix.project_id, 'fix.applied', {
            report: { id: fix.report_id },
            fix: {
              id: fixId,
              agent: fix.agent,
              branch: updates.branch ?? fix.branch,
              prUrl: updates.pr_url ?? fix.pr_url,
              commitSha: updates.commit_sha ?? fix.commit_sha,
            },
          }).catch((e) =>
            log.warn('Plugin dispatch failed', { event: 'fix.applied', err: errorForLog(e) }),
          );
        } catch (e) {
          log.warn('Plugin dispatch failed (sync)', { event: 'fix.applied', err: errorForLog(e) });
        }
      }
    } else if (updates.status === 'failed') {
      const { data: fix } = await db
        .from('fix_attempts')
        .select('report_id, project_id, agent, error')
        .eq('id', fixId)
        .in('project_id', projectIds)
        .single();
      if (fix) {
        try {
          dispatchPluginEventDetached(db, fix.project_id, 'fix.failed', {
            report: { id: fix.report_id },
            fix: { id: fixId, agent: fix.agent, error: updates.error ?? fix.error },
          }).catch((e) =>
            log.warn('Plugin dispatch failed', { event: 'fix.failed', err: errorForLog(e) }),
          );
        } catch (e) {
          log.warn('Plugin dispatch failed (sync)', { event: 'fix.failed', err: errorForLog(e) });
        }
        // `mushi work` and MCP runs (agent `mcp`) reach the same verdict
        // handling as cloud agents (ADR 0076): resolve on already_fixed,
        // archive / comment / route the Sentry issue otherwise.
        const category = updates.failure_category as NoPrCategory | undefined;
        if (category) {
          const { applyNoPrVerdict } = await import('../../_shared/no-pr-verdict.ts');
          const errorText = typeof updates.error === 'string' ? updates.error : '';
          await applyNoPrVerdict(
            db,
            { attemptId: fixId, reportId: fix.report_id as string, projectId: fix.project_id as string, agent: (fix.agent as string | null) ?? 'mcp' },
            { category, reason: errorText.slice(errorText.indexOf(':') + 1).trim() || null },
          );
        }
      }
    } else if (updates.status === 'proposed') {
      const { data: fix } = await db
        .from('fix_attempts')
        .select('report_id, project_id, agent, branch, pr_url')
        .eq('id', fixId)
        .in('project_id', projectIds)
        .single();
      if (fix) {
        try {
          dispatchPluginEventDetached(db, fix.project_id, 'fix.proposed', {
            report: { id: fix.report_id },
            fix: {
              id: fixId,
              agent: fix.agent,
              branch: updates.branch ?? fix.branch,
              prUrl: updates.pr_url ?? fix.pr_url,
            },
          }).catch((e) =>
            log.warn('Plugin dispatch failed', { event: 'fix.proposed', err: errorForLog(e) }),
          );
        } catch (e) {
          log.warn('Plugin dispatch failed (sync)', { event: 'fix.proposed', err: errorForLog(e) });
        }
      }
    }

    return c.json({ ok: true });
  });

  // ── Multi-repo CRUD (/v1/admin/repo/repos) ─────────────────────────────────
  // GET  — list all project_repos for the active project
  // POST — add a new repo (role + path_globs + repo_url)
  // PUT  — update an existing repo by id
  // DELETE — remove a repo by id
  //
  // GET also takes an API key (mcp:read): `mushi fix --repo owner/name`
  // resolves the name to a project_repos.id here. A project-bound key only
  // reads its own project (callerCanAccessProject).

  app.get('/v1/admin/repo/repos', adminOrApiKey(), async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const projectId = c.req.query('project_id');
    if (!projectId) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'project_id required' } }, 400);
    }
    const access = await callerCanAccessProject(c, db, userId, projectId);
    if (!access.allowed) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Not a member' } }, 403);
    }
    const { data, error } = await db
      .from('project_repos')
      .select('id, repo_url, default_branch, github_app_installation_id, indexing_enabled, last_indexed_at, index_swept_at, index_coverage_state, index_files_indexed, index_files_eligible, role, path_globs, is_primary, created_at, updated_at, former_names, renamed_at, reconnect_needed_at')
      .eq('project_id', projectId)
      .order('is_primary', { ascending: false })
      .order('created_at', { ascending: true });
    if (error) return dbError(c, error);
    return c.json({ ok: true, data: data ?? [] });
  });

  app.post('/v1/admin/repo/repos', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const body = (await c.req.json().catch(() => ({}))) as {
      projectId?: string;
      repoUrl?: string;
      role?: string;
      pathGlobs?: string[];
      defaultBranch?: string;
      isPrimary?: boolean;
    };
    if (!body.projectId || !body.repoUrl) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'projectId and repoUrl required' } }, 400);
    }
    const access = await callerCanAccessProject(c, db, userId, body.projectId);
    if (!access.allowed) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Not a member' } }, 403);
    }
    // Normalize repo URL (strip trailing .git, trailing slash)
    const repoUrl = body.repoUrl.trim().replace(/\.git$/, '').replace(/\/$/, '');
    // The roles the project_repos CHECK allows; anything else is refused
    // instead of saved as "monorepo" without a word (console QA #97).
    if (body.role !== undefined && !isProjectRepoRole(body.role)) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: repoRoleMessage(body.role) } }, 400);
    }
    const role = body.role ?? 'monorepo';
    // The repo form pre-fills "main"; store the branch GitHub really has.
    const parsedRepo = parseGithubRepoUrl(repoUrl);
    const { branch: defaultBranch } = parsedRepo
      ? await resolveBranchForConnect({
          token: await resolveProjectGithubToken(db, body.projectId),
          owner: parsedRepo.owner,
          repo: parsedRepo.repo,
          requested: body.defaultBranch,
        })
      : { branch: body.defaultBranch?.trim() || 'main' };
    // Insert as non-primary, then move "primary" only once the row exists, so
    // a duplicate URL never costs the project its current primary (QA #20).
    const { data, error } = await db
      .from('project_repos')
      .insert({
        project_id: body.projectId,
        repo_url: repoUrl,
        role,
        path_globs: body.pathGlobs ?? [],
        default_branch: defaultBranch,
        is_primary: false,
        indexing_enabled: true,
      })
      .select('id, repo_url, role, path_globs, default_branch, is_primary, created_at')
      .single();
    if (error) {
      if (error.code === '23505') {
        return c.json(
          { ok: false, error: { code: 'DUPLICATE', message: 'That repo is already linked to this project.' } },
          409,
        );
      }
      return dbError(c, error);
    }
    if (body.isPrimary && data) {
      const moved = await movePrimaryRepo(db, body.projectId, data.id as string);
      if (moved) return dbError(c, moved);
      return c.json({ ok: true, data: { ...data, is_primary: true } });
    }
    return c.json({ ok: true, data });
  });

  app.put('/v1/admin/repo/repos/:repoId', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const repoId = c.req.param('repoId')!;
    const db = getServiceClient();
    const body = (await c.req.json().catch(() => ({}))) as {
      projectId?: string;
      repoUrl?: string;
      role?: string;
      pathGlobs?: string[];
      defaultBranch?: string;
      isPrimary?: boolean;
      indexingEnabled?: boolean;
    };
    if (!body.projectId) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'projectId required' } }, 400);
    }
    const access = await callerCanAccessProject(c, db, userId, body.projectId);
    if (!access.allowed) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Not a member' } }, 403);
    }
    if (body.role !== undefined && !isProjectRepoRole(body.role)) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: repoRoleMessage(body.role) } }, 400);
    }
    const updates: Record<string, unknown> = {};
    if (body.repoUrl !== undefined) updates.repo_url = body.repoUrl.trim().replace(/\.git$/, '').replace(/\/$/, '');
    if (updates.repo_url !== undefined) {
      const { data: before, error: beforeErr } = await db.from('project_repos').select('repo_url').eq('id', repoId).eq('project_id', body.projectId).maybeSingle();
      if (beforeErr) return dbError(c, beforeErr);
      // Another repository by hand: what GitHub said about the old one no longer counts (ADR 0165). The form
      // sends the address every time, so an unchanged one keeps it.
      if (before && before.repo_url !== updates.repo_url) Object.assign(updates, { github_repo_id: null, former_names: null, renamed_at: null, reconnect_needed_at: null });
    }
    if (body.role !== undefined) updates.role = body.role;
    if (body.pathGlobs !== undefined) updates.path_globs = body.pathGlobs;
    if (body.defaultBranch !== undefined) {
      const { data: current, error: readErr } = await db.from('project_repos').select('repo_url, default_branch').eq('id', repoId).eq('project_id', body.projectId).maybeSingle();
      if (readErr) return dbError(c, readErr);
      const wanted = body.defaultBranch.trim();
      updates.default_branch = wanted;
      const url = (updates.repo_url ?? current?.repo_url ?? '') as string;
      const repo = parseGithubRepoUrl(url);
      // The form sends every field: only a new branch, or the same one in another repo, is asked for.
      if (wanted !== (current?.default_branch ?? '') || url !== current?.repo_url) {
        const branch = repo
          ? (await resolveBranchForConnect({ token: await resolveProjectGithubToken(db, body.projectId), owner: repo.owner, repo: repo.repo, requested: wanted })).branch
          : wanted || 'main';
        if (repo && wanted && branch !== wanted) {
          return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: `GitHub has no branch "${wanted}" in ${repo.owner}/${repo.repo}. Its default branch is "${branch}".` } }, 400);
        }
        updates.default_branch = branch;
      }
    }
    // Turning "primary" ON is applied after the update succeeds (movePrimaryRepo).
    if (body.isPrimary === false) updates.is_primary = false;
    if (body.indexingEnabled !== undefined) updates.indexing_enabled = body.indexingEnabled;
    const { data, error } = await db
      .from('project_repos')
      .update(updates)
      .eq('id', repoId)
      .eq('project_id', body.projectId)
      .select('id, repo_url, role, path_globs, default_branch, is_primary, indexing_enabled, updated_at')
      .single();
    if (error) return dbError(c, error);
    if (!data) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'That repo is no longer linked to this project.' } }, 404);
    }
    if (body.isPrimary === true && !data.is_primary) {
      const moved = await movePrimaryRepo(db, body.projectId, repoId);
      if (moved) return dbError(c, moved);
      return c.json({ ok: true, data: { ...data, is_primary: true } });
    }
    return c.json({ ok: true, data });
  });

  app.delete('/v1/admin/repo/repos/:repoId', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const repoId = c.req.param('repoId')!;
    const db = getServiceClient();
    const projectId = c.req.query('project_id');
    if (!projectId) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'project_id required' } }, 400);
    }
    const access = await callerCanAccessProject(c, db, userId, projectId);
    if (!access.allowed) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Not a member' } }, 403);
    }
    const { error } = await db
      .from('project_repos')
      .delete()
      .eq('id', repoId)
      .eq('project_id', projectId);
    if (error) return dbError(c, error);
    return c.json({ ok: true });
  });
}
