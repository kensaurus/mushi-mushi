import type { Hono, Context } from 'npm:hono@4';
import type { Variables } from '../types.ts'
import { streamSSE } from 'npm:hono@4/streaming';

import { toSseEvent, sanitizeSseString, sseHeartbeat } from '../../_shared/sse.ts';
import { AguiEmitter } from '../../_shared/agui.ts';
import { getServiceClient } from '../../_shared/db.ts';
import { log } from '../../_shared/logger.ts';
import { reportError } from '../../_shared/sentry.ts';
import { apiKeyAuth, jwtAuth, adminOrApiKey } from '../../_shared/auth.ts';
import {
  requireFeature,
  resolveActiveEntitlement,
  GATED_ROUTES,
  INVENTORY_V2_DOGFOOD_EMAILS,
  type FeatureFlag,
} from '../../_shared/entitlements.ts';
import { entitlementForSelectedTeam } from '../../_shared/selected-team-plan.ts';
import { requireSuperAdmin } from '../../_shared/super-admin.ts';
import { isOperatorUser } from '../../_shared/operator-gate.ts';
import { accountCloseOpen } from '../../_shared/account-close-flag.ts';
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
import { denyViewerWrite } from '../viewer-gate.ts';
import {
  buildFindingReport,
  buildGroupReport,
  classifyBump,
  FIXED_REPORT_STATUSES,
  isGroupableBump,
  repoLabel,
  selectMinorGroup,
  shadowedByGroup,
  type ModernizationFindingRow,
} from '../../_shared/modernization-dispatch.ts';
import { FINDING_COLUMNS, fileModernizationReport, reconcileFixedFindings } from '../../_shared/modernization-dispatch-db.ts';
import { createExternalIssue } from '../../_shared/integrations.ts';
import { getActivePlugins, dispatchPluginEvent } from '../../_shared/plugins.ts';
import {
  historyHttpStatus,
  probeIntegration,
  ALL_INTEGRATION_KINDS,
  type IntegrationKind,
} from '../../_shared/integration-probes.ts';
import { getAvailableTags } from '../../_shared/ontology.ts';
import { executeNaturalLanguageQuery } from '../../_shared/nl-query.ts';
import { getPlan, listPlans } from '../../_shared/plans.ts';
import { ANTHROPIC_SONNET } from '../../_shared/models.ts';
import { dbError, ownedProjectIds, callerProjectIds, scopedOwnedProjectIds, resolveOwnedProject, callerCanAccessProject } from '../shared.ts';
import {
  canManageProjectSdkConfig,
  coerceSdkConfigUpdate,
  ingestReport,
  invokeFixWorker,
  normalizeSdkConfig,
  triggerClassification,
  type SdkConfigRow,
} from '../helpers.ts';

/** `owner/repo` of the finding's repo, for the report text. */
async function findingRepoLabel(db: ReturnType<typeof getServiceClient>, repoId: string | null): Promise<string> {
  if (!repoId) return 'this repository';
  const { data } = await db.from('project_repos').select('repo_url').eq('id', repoId).maybeSingle();
  return repoLabel((data as { repo_url?: string | null } | null)?.repo_url ?? null);
}

export function registerModernizationHealthSuperRoutes(app: Hono<{ Variables: Variables }>): void {
  // ============================================================
  // LIBRARY MODERNIZATION
  // ============================================================
  //
  // Read-only listing + dispatch/dismiss for findings produced by the weekly
  // library-modernizer cron. "Dispatch" simply forwards the synthetic report
  // (created at finding-time for major/security/deprecated severities) into
  // the existing fix_dispatch_jobs queue, so the entire fix pipeline stays
  // on one code path.

  app.get('/v1/admin/modernization', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const status = c.req.query('status') ?? 'pending';
    const db = getServiceClient();

    // Teams v1: include org-member projects so invited teammates see the
    // workspace's modernization findings (was project_members-only before).
    const projectIds = await scopedOwnedProjectIds(c, db, userId);
    if (projectIds.length === 0) return c.json({ ok: true, data: { findings: [] } });

    // A finding whose report was fixed is done: mark it resolved before the
    // list is read, so it stops showing as pending. Idempotent; a failure
    // (e.g. before migration 20261022100100) only leaves the list as it was.
    const reconciled = await reconcileFixedFindings(db, projectIds);
    if (reconciled.error) {
      log.warn('modernization reconcile failed (non-fatal)', { scope: 'modernization', err: reconciled.error });
    }

    let q = db
      .from('modernization_findings')
      .select(FINDING_COLUMNS)
      .in('project_id', projectIds)
      .order('detected_at', { ascending: false })
      .limit(100);
    if (status !== 'all') q = q.eq('status', status);

    const { data, error } = await q;
    if (error) return dbError(c, error);
    return c.json({ ok: true, data: { findings: data ?? [] } });
  });

  /**
   * Send a finding to the fix pipeline. A finding without a report gets one
   * first (source library_modernizer; package, from → to, changelog, and
   * "build + typecheck + tests pass" as the acceptance check). With
   * `{ group: 'minor' }`, every pending minor / patch finding of the same
   * repo goes as ONE report ("Bump N minor dependencies in <repo>"); major
   * bumps never join a group. Then one fix_dispatch_jobs row, as before.
   */
  app.post('/v1/admin/modernization/:id/dispatch', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const findingId = c.req.param('id')!;
    const db = getServiceClient();
    const body = (await c.req.json().catch(() => ({}))) as { group?: unknown };
    if (body?.group !== undefined && body.group !== 'minor') {
      return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: "group must be 'minor' when given." } }, 400);
    }
    const groupMinor = body?.group === 'minor';

    const { data: findingData } = await db
      .from('modernization_findings')
      .select(FINDING_COLUMNS)
      .eq('id', findingId)
      .maybeSingle();
    let finding = findingData as ModernizationFindingRow | null;
    if (!finding) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'That finding no longer exists. Refresh the page.' } }, 404);

    // Teams v1: owner / org-member / project-member can act on findings.
    const access = await callerCanAccessProject(c, db, userId, finding.project_id);
    if (!access.allowed) return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'This finding belongs to a project you cannot access.' } }, 403);
    // A dispatch starts a paid agent (and may file a report): viewers read only.
    const viewerDenied = denyViewerWrite(c, access.role, 'dispatch fixes');
    if (viewerDenied) return viewerDenied;

    if (finding.status === 'dismissed' || finding.status === 'resolved') {
      return c.json({ ok: false, error: { code: 'FINDING_CLOSED', message: `This finding is ${finding.status}.` } }, 409);
    }

    const { data: settings } = await db
      .from('project_settings')
      .select('autofix_enabled')
      .eq('project_id', finding.project_id)
      .maybeSingle();
    if (!settings?.autofix_enabled) {
      return c.json(
        {
          ok: false,
          error: { code: 'AUTOFIX_DISABLED', message: 'Enable Autofix in project settings first' },
        },
        400,
      );
    }

    // A linked report that is already fixed: nothing to dispatch.
    if (finding.related_report_id) {
      const { data: linked } = await db.from('reports').select('id, status').eq('id', finding.related_report_id).maybeSingle();
      const linkedStatus = (linked as { status?: string } | null)?.status ?? '';
      if (FIXED_REPORT_STATUSES.includes(linkedStatus)) {
        await reconcileFixedFindings(db, [finding.project_id]);
        return c.json({ ok: false, error: { code: 'ALREADY_FIXED', message: 'The report for this finding is already fixed.' } }, 409);
      }
    }

    let groupedFindingIds: string[] = [];
    if (groupMinor) {
      const kind = classifyBump(finding.current_version, finding.suggested_version);
      if (!isGroupableBump(kind)) {
        return c.json({
          ok: false,
          error: { code: 'NOT_MINOR', message: `Only minor and patch bumps are grouped; ${finding.dep_name} is ${kind === 'major' ? 'a major bump' : 'not a verified upgrade'}.` },
        }, 400);
      }
      let candQ = db
        .from('modernization_findings')
        .select(FINDING_COLUMNS)
        .eq('project_id', finding.project_id)
        .eq('status', 'pending')
        .is('related_report_id', null)
        .limit(500);
      candQ = finding.repo_id ? candQ.eq('repo_id', finding.repo_id) : candQ.is('repo_id', null);
      const { data: cands, error: candErr } = await candQ;
      if (candErr) return dbError(c, candErr);
      const candidates = (cands ?? []) as ModernizationFindingRow[];
      const group = selectMinorGroup(finding, candidates);
      if (group.length === 0) {
        if (!finding.related_report_id) {
          return c.json({ ok: false, error: { code: 'NOTHING_TO_GROUP', message: 'No pending minor or patch bumps without a report in this repo.' } }, 400);
        }
      } else {
        const repo = await findingRepoLabel(db, finding.repo_id);
        const filed = await fileModernizationReport(db, {
          projectId: finding.project_id,
          draft: buildGroupReport(group, repo),
          findingIds: [...group.map((f) => f.id), ...shadowedByGroup(group, candidates)],
        });
        if (filed.error && !filed.reportId) {
          return c.json({ ok: false, error: { code: 'REPORT_FAILED', message: filed.error } }, 500);
        }
        if (!filed.reportId) {
          return c.json({ ok: false, error: { code: 'CONFLICT', message: 'Another dispatch took these findings. Refresh the page.' } }, 409);
        }
        groupedFindingIds = filed.linked;
        // The dispatch below goes to the group's report.
        finding = { ...finding, related_report_id: filed.reportId };
      }
    } else if (!finding.related_report_id) {
      const kind = classifyBump(finding.current_version, finding.suggested_version);
      if (kind === 'unknown' || kind === 'not_upgrade') {
        return c.json({
          ok: false,
          error: {
            code: 'VERSION_UNVERIFIED',
            message: `${finding.dep_name}: "${finding.current_version ?? ''}" → "${finding.suggested_version ?? ''}" is not a verifiable upgrade. Dismiss it; the next scan re-checks it against npm.`,
          },
        }, 400);
      }
      const repo = await findingRepoLabel(db, finding.repo_id);
      const filed = await fileModernizationReport(db, {
        projectId: finding.project_id,
        draft: buildFindingReport(finding, repo),
        findingIds: [finding.id],
      });
      if (filed.reportId) {
        finding = { ...finding, related_report_id: filed.reportId };
      } else if (filed.error) {
        return c.json({ ok: false, error: { code: 'REPORT_FAILED', message: filed.error } }, 500);
      } else {
        // Another dispatch linked a report first: use that one.
        const { data: again } = await db.from('modernization_findings').select(FINDING_COLUMNS).eq('id', finding.id).maybeSingle();
        finding = (again as ModernizationFindingRow | null) ?? finding;
        if (!finding.related_report_id) {
          return c.json({ ok: false, error: { code: 'CONFLICT', message: 'The finding changed while dispatching. Refresh the page.' } }, 409);
        }
      }
    }
    const reportId = finding.related_report_id as string;

    const { data: existing } = await db
      .from('fix_dispatch_jobs')
      .select('id, status')
      .eq('project_id', finding.project_id)
      .eq('report_id', reportId)
      .in('status', ['queued', 'running'])
      .limit(1);
    if (existing?.length) {
      return c.json({
        ok: true,
        data: { dispatchId: existing[0].id, status: existing[0].status, deduplicated: true, reportId },
      });
    }

    const { data: job, error: insertErr } = await db
      .from('fix_dispatch_jobs')
      .insert({
        project_id: finding.project_id,
        report_id: reportId,
        requested_by: userId,
        status: 'queued',
        // A person pressed "Dispatch fix" on the finding.
        dispatch_metadata: { trigger: 'manual', ...(groupMinor ? { group: 'minor', findings: groupedFindingIds.length } : {}) },
      })
      .select('id, status, created_at')
      .single();
    if (insertErr || !job) {
      return c.json(
        {
          ok: false,
          error: { code: 'DISPATCH_FAILED', message: insertErr?.message ?? 'enqueue failed' },
        },
        500,
      );
    }

    const dispatchedIds = groupMinor && groupedFindingIds.length > 0 ? groupedFindingIds : [finding.id];
    await db.from('modernization_findings').update({ status: 'dispatched' }).in('id', dispatchedIds);

    invokeFixWorker(job.id).catch((err) => {
      log.warn('worker invocation failed', {
        scope: 'modernization',
        dispatchId: job.id,
        err: String(err),
      });
    });

    await logAudit(
      db,
      finding.project_id,
      userId,
      'fix.attempted',
      'modernization_finding',
      finding.id,
      {
        dep: finding.dep_name,
        dispatchId: job.id,
        reportId,
        source: 'modernization',
        ...(groupMinor ? { group: 'minor', findingIds: dispatchedIds } : {}),
      },
    ).catch(() => {});
    return c.json({
      ok: true,
      data: { dispatchId: job.id, status: job.status, createdAt: job.created_at, reportId, findingIds: dispatchedIds },
    });
  });

  app.post('/v1/admin/modernization/:id/dismiss', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const findingId = c.req.param('id')!;
    const db = getServiceClient();

    const { data: finding } = await db
      .from('modernization_findings')
      .select('project_id, dep_name')
      .eq('id', findingId)
      .maybeSingle();
    if (!finding) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'That finding no longer exists. Refresh the page.' } }, 404);

    // Teams v1: owner / org-member / project-member can act on findings.
    const access = await callerCanAccessProject(c, db, userId, finding.project_id);
    if (!access.allowed) return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'This finding belongs to a project you cannot access.' } }, 403);

    const { error } = await db
      .from('modernization_findings')
      .update({ status: 'dismissed' })
      .eq('id', findingId);
    if (error) return dbError(c, error);

    await logAudit(
      db,
      finding.project_id,
      userId,
      'report.triaged',
      'modernization_finding',
      findingId,
      { dep: finding.dep_name, action: 'dismissed' },
    ).catch(() => {});
    return c.json({ ok: true });
  });

  // ============================================================
  // INTEGRATION HEALTH (V5.3 §2.18) — admin probe + history
  // ============================================================
  //
  // One endpoint per non-LLM integration. Each test does the smallest possible
  // authenticated request against the provider, records the result in
  // integration_health_history, and returns a structured payload for the UI.
  //
  // Why per-provider rather than a generic /v1/admin/health/:kind: every
  // provider has a different "is alive" call (Sentry needs the org slug,
  // Langfuse needs the public key as a basic-auth header, GitHub needs a
  // bearer token + repo). Generic adapters end up as a giant switch
  // statement anyway — keeping them named makes the code grep-friendly.

  app.post('/v1/admin/health/integration/:kind', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const kind = c.req.param('kind')! as IntegrationKind;
    if (!ALL_INTEGRATION_KINDS.includes(kind)) {
      return c.json(
        { ok: false, error: { code: 'BAD_KIND', message: `Mushi cannot test "${kind}" connections yet.` } },
        400,
      );
    }

    const db = getServiceClient();
    // Any member can probe an integration of a project they can read. The
    // credentials are per project, so probe the one the console names: the
    // first accessible project tested someone else's keys and wrote the
    // health row there. With no project named, only a caller with exactly
    // one project gets a default; accessibleIds has no stable order.
    const accessibleIds = await callerProjectIds(c, db, userId);
    if (accessibleIds.length === 0) return c.json({ ok: false, error: { code: 'NO_PROJECT' } }, 404);
    const requested = (c.req.query('project_id') ?? c.req.header('X-Mushi-Project-Id') ?? '').trim();
    if (requested && !accessibleIds.includes(requested)) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'You do not have access to that project.' } }, 403);
    }
    if (!requested && accessibleIds.length > 1) {
      return c.json(
        { ok: false, error: { code: 'PROJECT_REQUIRED', message: 'Choose a project first: send project_id.' } },
        400,
      );
    }
    const projectId = requested || accessibleIds[0];

    const { data: settings } = await db
      .from('project_settings')
      .select(
        'sentry_org_slug, sentry_auth_token_ref, langfuse_host, langfuse_public_key_ref, langfuse_secret_key_ref, github_repo_url, github_installation_token_ref, cursor_api_key_ref, cursor_default_model, claude_api_key_ref, linear_access_token_ref, linear_api_key_ref, slack_bot_token_ref, slack_channel_id',
      )
      .eq('project_id', projectId)
      .single();

    // For routing-provider probes, load the stored config from project_integrations.
    // Map kind → integration_type (github_issues is stored as 'github' in project_integrations).
    // A paused row is still tested: "Test" on a paused card checks the saved
    // credentials (filtering on is_active probed an empty config instead).
    const routingType = kind === 'github_issues' ? 'github' : kind;
    const { data: routingRow } = await db
      .from('project_integrations')
      .select('config')
      .eq('project_id', projectId)
      .eq('integration_type', routingType)
      .maybeSingle();
    const routingConfig = (routingRow?.config ?? {}) as Record<string, unknown>;

    const probe = await probeIntegration(kind, db, settings ?? {}, routingConfig, projectId);

    const { error: historyErr } = await db.from('integration_health_history').insert({
      project_id: projectId,
      kind,
      status: probe.status,
      latency_ms: probe.latencyMs,
      message: probe.detail || (probe.httpStatus ? `HTTP ${probe.httpStatus}` : null),
      source: 'manual',
      http_status: historyHttpStatus(probe),
    });
    // The probe result is still returned, but a check that was not stored must be visible.
    if (historyErr) log.error('integration_health_history insert failed', { projectId, kind, err: historyErr.message });

    return c.json({
      ok: true,
      data: { kind, status: probe.status, httpStatus: probe.httpStatus, latencyMs: probe.latencyMs, detail: probe.detail },
    });
  });

  app.get('/v1/admin/health/history', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const resolvedProject = await resolveOwnedProject(c, db, userId, {
      noProjectResponse: () => c.json({ ok: true, data: { history: [] } }),
    });
    if ('response' in resolvedProject) return resolvedProject.response;
    const projectId = resolvedProject.project.id;

    const { data } = await db
      .from('integration_health_history')
      .select('id, kind, status, latency_ms, message, source, checked_at')
      .eq('project_id', projectId)
      .order('checked_at', { ascending: false })
      .limit(200);

    return c.json({ ok: true, data: { history: data ?? [] } });
  });

  // Single source of truth for "what can this caller do?". Used by every
  // admin-frontend gate so the UI stays in lockstep with the server-side
  // `requireFeature` middleware. Cheaper than `/v1/admin/billing` (no
  // Stripe round-trip), so the admin app fetches it on every page load
  // and uses it to render `UpgradePrompt` + show the super-admin nav.
  //
  // Shape:
  //   { planId: 'hobby'|'starter'|'pro'|'enterprise', planName: string,
  //     featureFlags: { sso, byok, plugins, intelligence_reports, ... },
  //     gatedRoutes: [{ prefix, flag, allowed }],
  //     isSuperAdmin: boolean }
  //
  // Returns 200 even for hobby callers — this endpoint is *introspection*
  // and must never 402. The 402 happens on the gated route itself.
  app.get('/v1/admin/entitlements', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const userEmail = c.get('userEmail') as string | undefined;
    const db = getServiceClient();

    // Header and Team pages name the team in X-Mushi-Org-Id. A header that
    // does not name a team this caller belongs to keeps the project read.
    // requireFeature does not use this path.
    const selected = await entitlementForSelectedTeam(c, db);
    const entitlement = selected
      ? {
          projectId: selected.projectId,
          organizationId: selected.organizationId,
          plan: selected.plan,
          hasFeature: (flag: FeatureFlag) => selected.plan.feature_flags?.[flag] === true,
        }
      : await resolveActiveEntitlement(c);

    // No team and no app yet → a hobby-shaped empty state. A selected team
    // with no app still has a plan, and hasProject stays false.
    if (!entitlement) {
      return c.json({
        ok: true,
        data: {
          planId: 'hobby',
          planName: 'Hobby',
          featureFlags: {} as Record<FeatureFlag, boolean>,
          gatedRoutes: GATED_ROUTES.map((r) => ({ ...r, allowed: false })),
          isSuperAdmin: false,
          operator: isOperatorUser(userId),
          // Release flag self_close_account: whether Settings shows "Close account".
          closeAccount: await accountCloseOpen(db, userId),
          hasProject: false,
        },
      });
    }

    // The two lookups below are independent, so they run together.
    const [{ isSuperAdmin, appMetadata }, projectRole] = await Promise.all([
      // Super-admin lookup. We piggyback on `auth.users.raw_app_meta_data.role`
      // because Supabase exposes that as a JWT claim — promoted by the
      // 20260427_super_admin_role.sql migration. Read fresh from GoTrue (not
      // the token) so a demotion applies at once. Fail closed on any read
      // error so a transient outage can't accidentally elevate a caller.
      (async (): Promise<{ isSuperAdmin: boolean; appMetadata: Record<string, unknown> | null }> => {
        try {
          const { data: userRow } = await db.auth.admin.getUserById(userId);
          const appMetadata = (userRow?.user?.app_metadata as Record<string, unknown> | null) ?? null;
          return { isSuperAdmin: appMetadata?.role === 'super_admin', appMetadata };
        } catch (err) {
          log.warn('entitlements_super_admin_lookup_failed', {
            userId,
            err: err instanceof Error ? err.message : String(err),
          });
          return { isSuperAdmin: false, appMetadata: null };
        }
      })(),
      // The caller's role on the active project, so the console can hide or
      // disable write controls the API refuses for viewers. Null = unknown
      // (lookup failed); the UI then leaves controls on and the API decides.
      (async (): Promise<string | null> => {
        if (!entitlement.projectId) return null;
        try {
          const access = await callerCanAccessProject(c, db, userId, entitlement.projectId);
          return access.role;
        } catch (err) {
          log.warn('entitlements_project_role_lookup_failed', {
            userId,
            err: err instanceof Error ? err.message : String(err),
          });
          return null;
        }
      })(),
    ]);

    const flags = { ...(entitlement.plan.feature_flags ?? {}) } as Record<string, unknown>;
    const em = (userEmail ?? '').toLowerCase();
    if (em && INVENTORY_V2_DOGFOOD_EMAILS.has(em)) {
      flags.inventory_v2 = true;
    }

    return c.json({
      ok: true,
      data: {
        planId: entitlement.plan.id,
        planName: entitlement.plan.display_name,
        projectId: entitlement.projectId,
        organizationId: entitlement.organizationId,
        featureFlags: flags,
        gatedRoutes: GATED_ROUTES.map((r) => ({
          ...r,
          allowed: flags[r.flag] === true,
        })),
        isSuperAdmin,
        projectRole,
        // Founder/operator flag (secret MUSHI_OPERATOR_USER_IDS) — drives the
        // /growth nav item; the route itself re-checks via requireOperator.
        operator: isOperatorUser(userId),
        // Release flag self_close_account, from the user row read above (no extra read).
        closeAccount: await accountCloseOpen(db, userId, appMetadata),
        hasProject: Boolean(entitlement.projectId),
        userEmail: userEmail ?? null,
      },
    });
  });

  // ============================================================
  // /v1/super-admin/* — operator-only directory + metrics.
  //
  // These endpoints expose cross-tenant rollups (every signup, every
  // active subscription, total MRR). The `requireSuperAdmin` middleware
  // gates on `auth.users.raw_app_meta_data.role === 'super_admin'` and
  // returns an opaque 404 to anyone else — including authenticated
  // non-operator users — so probing the surface looks the same as
  // hitting an unknown route.
  //
  // Reads come from the `super_admin_user_directory` and
  // `super_admin_metrics` views, which are owned by `service_role` and
  // REVOKE'd from `anon`/`authenticated`. The view does the joins so
  // we don't have to thread Postgres semantics into TypeScript.
  // ============================================================

  interface SuperAdminUserRow {
    user_id: string;
    email: string | null;
    signed_up_at: string;
    last_sign_in_at: string | null;
    signup_plan: string | null;
    role: string | null;
    project_count: number | null;
    current_plan: string | null;
    reports_last_30d: number | null;
    last_report_at: string | null;
  }

  // List signups with optional search + plan filter. Cursor-paginated by
  // `signed_up_at DESC` so we never miss new rows during paging — the
  // directory grows monotonically by signup time.
  app.get('/v1/super-admin/users', jwtAuth, requireSuperAdmin, async (c) => {
    const db = getServiceClient();
    const limit = Math.min(parseInt(c.req.query('limit') ?? '50', 10) || 50, 200);
    const search = (c.req.query('search') ?? '').trim().toLowerCase();
    const planFilter = (c.req.query('plan') ?? '').trim();
    const cursor = c.req.query('cursor') ?? null;

    let query = db
      .from('super_admin_user_directory')
      .select(
        'user_id, email, signed_up_at, last_sign_in_at, signup_plan, role, project_count, current_plan, reports_last_30d, last_report_at',
      )
      .order('signed_up_at', { ascending: false })
      .limit(limit + 1);

    if (search) {
      query = query.ilike('email', `%${search}%`);
    }
    if (planFilter) {
      if (planFilter === 'paid') {
        query = query.not('current_plan', 'is', null).neq('current_plan', 'hobby');
      } else if (planFilter === 'hobby') {
        // Hobby = no active paid sub. The view stores `null` in that case.
        query = query.is('current_plan', null);
      } else {
        query = query.eq('current_plan', planFilter);
      }
    }
    if (cursor) {
      query = query.lt('signed_up_at', cursor);
    }

    const { data, error } = await query;
    if (error) {
      log.error('super_admin_users_list_failed', { err: error.message });
      return c.json(
        { ok: false, error: { code: 'INTERNAL', message: 'Failed to list users' } },
        500,
      );
    }

    const rows = (data ?? []) as SuperAdminUserRow[];
    const hasMore = rows.length > limit;
    const trimmed = hasMore ? rows.slice(0, limit) : rows;
    const nextCursor = hasMore ? trimmed[trimmed.length - 1].signed_up_at : null;

    return c.json({
      ok: true,
      data: {
        users: trimmed,
        next_cursor: nextCursor,
        limit,
      },
    });
  });

  // Detail view for one signup: their projects + active subscriptions +
  // recent reports. Used by the row-click drawer in /admin/users.
  app.get('/v1/super-admin/users/:id', jwtAuth, requireSuperAdmin, async (c) => {
    const db = getServiceClient();
    const userId = c.req.param('id')!;

    const { data: directory, error: dirErr } = await db
      .from('super_admin_user_directory')
      .select(
        'user_id, email, signed_up_at, last_sign_in_at, signup_plan, role, project_count, current_plan, reports_last_30d, last_report_at',
      )
      .eq('user_id', userId)
      .maybeSingle();

    if (dirErr || !directory) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Not found.' } }, 404);
    }

    const [
      { data: projects, error: projectsErr },
      { data: subs, error: subsErr },
      { data: recentReports, error: reportsErr },
    ] = await Promise.all([
      db
        .from('projects')
        // data_region was dropped (20260527070000); selecting it failed the
        // whole query and the drawer showed every customer with 0 projects.
        .select('id, name, slug, created_at, plan_tier, data_residency_region')
        .eq('owner_id', userId)
        .order('created_at', { ascending: false }),
      db
        .from('billing_subscriptions')
        .select(
          'id, project_id, plan_id, status, current_period_end, cancel_at_period_end, created_at',
        )
        .in(
          'project_id',
          // Subselect via inner SQL would be cheaper but the JS client
          // forces a 2-call pattern. Acceptable here — operator endpoint
          // hit at most a few times per day.
          (await db.from('projects').select('id').eq('owner_id', userId)).data?.map(
            (p: { id: string }) => p.id,
          ) ?? [],
        )
        .order('created_at', { ascending: false }),
      db
        .from('reports')
        .select('id, project_id, category, severity, status, created_at')
        .in(
          'project_id',
          (await db.from('projects').select('id').eq('owner_id', userId)).data?.map(
            (p: { id: string }) => p.id,
          ) ?? [],
        )
        .order('created_at', { ascending: false })
        .limit(20),
    ]);

    // A failed read must never render as "No projects yet".
    const detailErr = projectsErr ?? subsErr ?? reportsErr;
    if (detailErr) {
      log.error('super_admin_user_detail_failed', { err: detailErr.message });
      return c.json(
        { ok: false, error: { code: 'INTERNAL', message: "This user's projects could not be loaded. Retry in a moment." } },
        500,
      );
    }

    return c.json({
      ok: true,
      data: {
        user: directory,
        projects: projects ?? [],
        subscriptions: subs ?? [],
        recent_reports: recentReports ?? [],
      },
    });
  });

  // One-row aggregate of MRR + signup velocity + churn. Pulled from the
  // `super_admin_metrics` view so the SQL stays in one place.
  app.get('/v1/super-admin/metrics', jwtAuth, requireSuperAdmin, async (c) => {
    const db = getServiceClient();
    const { data, error } = await db.from('super_admin_metrics').select('*').maybeSingle();
    // A gateway blip (Cloudflare 502/522/524) puts an HTML page in
    // error.message. dbError classifies that as transient and returns JSON
    // without forwarding the page to Sentry.
    if (error) return dbError(c, error);
    return c.json({
      ok: true,
      data: data ?? {
        total_users: 0,
        paid_users: 0,
        mrr_usd: 0,
        signups_last_7d: 0,
        signups_last_30d: 0,
        churn_last_30d: 0,
      },
    });
  });

  // Projects admin endpoints
  // Per-project billing summary for the admin /billing page.
  // Returns the resolved tier, current-period usage, included quota, overage
  // rate, and Stripe customer/subscription state — everything the BillingPage
  // + PdcaCockpit + QuotaBanner read from one call.
}
