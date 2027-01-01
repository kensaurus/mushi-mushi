import type { Hono } from 'npm:hono@4';
import type { Variables } from '../types.ts';
import { getServiceClient } from '../../_shared/db.ts';
import { jwtAuth, adminOrApiKey } from '../../_shared/auth.ts';
import { resolveLlmKey } from '../../_shared/byok.ts';
import { loadFixAgentCheck } from '../../_shared/agent-credits-load.ts';
import { dbError, callerCanAccessProject } from '../shared.ts';
import { ingestReport, triggerClassification } from '../helpers.ts';
import { emitFunnelEvent } from '../../_shared/setup-funnel.ts';
import { emitProductEvent } from '../../_shared/product-events.ts';
import { emitFunnelStep, funnelStepMemo, setupStepWasEarlier } from '../../_shared/funnel-steps.ts';
import { runInBackground } from '../../_shared/background.ts';
import { getDemoReportFixture, materializeDemoReport, precomputedClassification } from '../../_shared/demo-report-fixtures.ts';
import { checkIngestQuota } from '../../_shared/quota.ts';
import { log } from '../../_shared/logger.ts';
import { codeIsRead, loadCodeIndexUse } from '../../_shared/code-index-use.ts';
import { registerAutofixRoutes } from './autofix.ts';
import { classifyIngestRateLimitError } from './ingest-rate-limit.ts';
// Pure readiness → dry-run shaping lives in its own import-free module so it
// can be unit-tested under CI's permission-less `deno test`.
import { buildDryRunResult, type DispatchReadiness } from './dispatch-dry-run.ts';
import { loadIntegrationSignals } from '../../_shared/setup-signals.ts';
import { sdkLiveVerdict, type SdkOriginRow } from '../../_shared/sdk-live.ts';
import { clientIpOf } from '../../_shared/edge-proxy.ts';

/**
 * Console test reports per user per hour. Each one runs the real Stage-1
 * fast-filter LLM call, and the route is one click in the console, so without
 * a cap any signed-in user could turn the button into free LLM spend. Ten is
 * far above what onboarding needs (one, maybe a retry).
 */
export const TEST_REPORTS_PER_USER_PER_HOUR = 10;

/**
 * One query set behind both GET /preflight and POST /fixes/dry-run, so the
 * two routes cannot drift apart on what "ready" means.
 */
export async function loadDispatchReadiness(
  db: ReturnType<typeof getServiceClient>,
  projectId: string,
): Promise<DispatchReadiness> {
  const [settingsRes, reposRes, anthropicKey, embeddingKey] = await Promise.all([
    db
      .from('project_settings')
      .select(
        'github_repo_url, byok_anthropic_key_ref, codebase_index_enabled, autofix_enabled, codebase_repo_url, autofix_agent',
      )
      .eq('project_id', projectId)
      .maybeSingle(),
    db.from('project_repos').select('repo_url').eq('project_id', projectId).limit(1),
    resolveLlmKey(db, projectId, 'anthropic', { purpose: 'probe' }),
    resolveLlmKey(db, projectId, 'openai', { purpose: 'probe' }),
  ]);

  const settings = settingsRes.data;
  const repos = reposRes.data ?? [];
  const repoUrl =
    settings?.github_repo_url ??
    settings?.codebase_repo_url ??
    (repos.length > 0 ? (repos[0] as { repo_url?: string | null }).repo_url ?? null : null);
  // Same agent line as GET /preflight; a failed read keeps the old Anthropic rule.
  const agent = await loadFixAgentCheck(
    db,
    projectId,
    (settings as { autofix_agent?: string | null } | null)?.autofix_agent ?? null,
    new Date(),
  ).catch(() => null);

  const codeIndexUse = await loadCodeIndexUse(db, projectId, settings?.codebase_index_enabled ?? null);
  return {
    repoUrl,
    agent: agent ? { ready: agent.ready, label: agent.label, hint: agent.hint } : null,
    hasGithub: Boolean(settings?.github_repo_url) || repos.length > 0,
    hasAnthropic: Boolean(anthropicKey),
    anthropicSource: anthropicKey?.source ?? null,
    hasCodebase: codeIsRead(codeIndexUse),
    codeIndexUse,
    hasAutofix: Boolean(settings?.autofix_enabled),
    hasEmbedding: Boolean(embeddingKey),
    embeddingSource: embeddingKey?.source ?? null,
  };
}

export function registerProjectIntegrationsRoutes(app: Hono<{ Variables: Variables }>): void {
  // Lenient UUID matcher (mirrors projects-crud.ts; see note there).
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  // ---------------------------------------------------------------------------
  // Dispatch preflight — GET /v1/admin/projects/:id/preflight
  //
  // Returns a consolidated "is this project ready to dispatch an auto-fix?"
  // summary consumed by:
  //   - DispatchFixPreflight popover on every report row (ReportsPage)
  //   - DispatchPreflightBanner at the top of ReportsPage
  //   - The GitHub integration card's Autofix toggle (IntegrationsPage)
  //
  // Checks: github (repo configured) | codebase (index enabled) |
  //         anthropic (BYOK key present) | autofix (feature flag on)
  //
  // Auth: adminOrApiKey({ scope: 'mcp:read' }) — JWT admins and mcp:read API
  // keys. A project-bound key reads only its own project; an org-scoped key
  // reads any project its owner can access (callerCanAccessProject).
  // ---------------------------------------------------------------------------
  app.get('/v1/admin/projects/:id/preflight', adminOrApiKey({ scope: 'mcp:read' }), async (c) => {
    const projectId = c.req.param('id')!;
    const userId = c.get('userId') as string;
    const db = getServiceClient();

    if (!UUID_RE.test(projectId)) {
      return c.json(
        { ok: false, error: { code: 'INVALID_PROJECT_ID', message: 'Project id must be a UUID' } },
        400,
      );
    }

    const access = await callerCanAccessProject(c, db, userId, projectId);
    if (!access.allowed) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found' } }, 404);
    }

    const [settingsRes, reposRes, integrationSignals] = await Promise.all([
      db
        .from('project_settings')
        .select(
          'github_repo_url, codebase_index_enabled, autofix_enabled, codebase_repo_url, autofix_agent',
        )
        .eq('project_id', projectId)
        .maybeSingle(),
      // Primary repo first: its default_branch is the base the fix PR targets,
      // shown in the console's dispatch confirm.
      db
        .from('project_repos')
        .select('repo_url, default_branch')
        .eq('project_id', projectId)
        .order('is_primary', { ascending: false })
        .limit(1),
      loadIntegrationSignals(db, [projectId]),
    ]);

    const settings = settingsRes.data;
    // The agent that runs the fix (autofix_agent) and its key: the line used
    // to demand an Anthropic key for every app, also for a team on OpenAI,
    // where no Claude key is ever handed out (console audit 2026-11-11).
    const agentCheck = await loadFixAgentCheck(
      db,
      projectId,
      (settings as { autofix_agent?: string | null } | null)?.autofix_agent ?? null,
      new Date(),
    );
    const repos = reposRes.data ?? [];
    const baseBranch = (repos[0] as { default_branch?: string | null } | undefined)?.default_branch ?? null;

    const repoUrl =
      settings?.github_repo_url ??
      settings?.codebase_repo_url ??
      (repos.length > 0 ? (repos[0] as { repo_url?: string | null }).repo_url ?? null : null);

    // Same rule as the setup checklist: a repo to patch AND a credential
    // (project, org default, GitHub App install, or platform token).
    const hasGithub = integrationSignals.get(projectId)?.hasGithub ?? false;
    const codeIndexUse = await loadCodeIndexUse(db, projectId, settings?.codebase_index_enabled ?? null);
    const hasCodebase = codeIsRead(codeIndexUse);
    const hasAutofix = Boolean(settings?.autofix_enabled);

    type Check = {
      key: 'github' | 'codebase' | 'agent' | 'autofix';
      ready: boolean;
      label: string;
      hint: string;
      fixHref: string;
    };

    const checks: Check[] = [
      {
        key: 'github',
        ready: hasGithub,
        label: 'GitHub repo connected',
        hint: repoUrl
          ? 'The repo is set, but Mushi Mushi has no GitHub token or App install to open pull requests with. Install the GitHub App or add a token.'
          : 'Connect a GitHub repository so the fix worker can open pull requests.',
        fixHref: '/integrations/config#platform-card-github',
      },
      {
        key: 'codebase',
        ready: hasCodebase,
        label: 'Codebase indexed',
        hint: codeIndexUse === 'unknown'
          ? 'Mushi Mushi could not check the code index just now. Try again in a minute.'
          : codeIndexUse === 'off'
            ? 'Code indexing is switched off for the app\'s repo. Turn it on so the AI can read your source files.'
            : 'Enable codebase indexing, or run `mushi index .` in the app\'s folder, so the AI can read your source files.',
        fixHref: '/integrations/config#integrations-codebase',
      },
      {
        key: 'agent',
        ready: agentCheck.ready,
        label: agentCheck.label,
        hint: agentCheck.hint,
        fixHref: agentCheck.fixHref,
      },
      {
        key: 'autofix',
        ready: hasAutofix,
        // The dial's "Diagnose only" (ADR 0075 §5): fixes a person asks for, not automatic ones (F29).
        label: 'Fixes allowed when you ask',
        hint: 'This app is set to "Diagnose only". Choose "Draft a fix when I ask" in Settings → General; Mushi Mushi still starts no fix on its own.',
        fixHref: '/settings?tab=general#autofix-mode',
      },
    ];

    const ready = checks.every((c) => c.ready);

    return c.json({ ok: true, data: { ready, checks, repoUrl, baseBranch } });
  });

  // ---------------------------------------------------------------------------
  // Dispatch dry-run — POST /v1/admin/projects/:id/fixes/dry-run
  //
  // Consumed by DryRunPanel ("Validate pipeline") on /integrations. Simulates
  // the auto-fix pipeline WITHOUT calling the LLM or opening a PR: the first
  // three steps are real checks on the same signals as /preflight (plus the
  // embedding key, which preflight does not check and which is what actually
  // sank a live dispatch on 2026-09-23), the last two are always `simulated`.
  // The panel has POSTed here since it shipped; the route never existed, so
  // "Run dry-run" got a plain-text 404 and the advertised way to validate the
  // pipeline before spending a dispatch never worked. Same auth as /preflight:
  // JWT admins and mcp:read API keys, same owner-wide project access check.
  // ---------------------------------------------------------------------------
  app.post(
    '/v1/admin/projects/:id/fixes/dry-run',
    adminOrApiKey({ scope: 'mcp:read' }),
    async (c) => {
      const projectId = c.req.param('id')!;
      const userId = c.get('userId') as string;
      const db = getServiceClient();

      if (!UUID_RE.test(projectId)) {
        return c.json(
          { ok: false, error: { code: 'INVALID_PROJECT_ID', message: 'Project id must be a UUID' } },
          400,
        );
      }

      const access = await callerCanAccessProject(c, db, userId, projectId);
      if (!access.allowed) {
        return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found' } }, 404);
      }

      const readiness = await loadDispatchReadiness(db, projectId);
      return c.json({ ok: true, data: buildDryRunResult(readiness) });
    },
  );

  // Autofix flag (GET /autofix, POST /autofix/toggle): see ./autofix.ts.
  registerAutofixRoutes(app);

  // One-click test report. Exists so the admin console's "Send test report"
  // buttons (onboarding S2, DashboardPage.GettingStartedEmpty,
  // SettingsPage.QuickTestSection) can produce a real diagnosis without
  // copy-pasting an API key — the admin is already JWT-authenticated and owns
  // the project. Goes through ingestReport() so it really exercises schema
  // validation, queue insert, circuit breaker, and classification trigger.
  //
  // The payload is the iPad-Safari login fixture from
  // _shared/demo-report-fixtures.json (breadcrumbs, a 401 on /api/session,
  // a real user agent) so the first diagnosis a new user sees is an aha, not
  // "Admin pipeline test". metadata.source = 'admin_test_report' keeps it out
  // of activation (first_report_received) and the growth funnel; the console
  // inbox filters on the same tag.
  //
  // Metered like SDK ingest (2026-09-21): a per-user hourly claim
  // (scoped_rate_limit_claim, scope 'test_report') and the project's monthly
  // report quota (checkIngestQuota), so the button cannot bypass either.
  app.post('/v1/admin/projects/:id/test-report', jwtAuth, async (c) => {
    const projectId = c.req.param('id')!;
    const userId = c.get('userId') as string;
    const db = getServiceClient();

    // Test reports verify the ingest path — anyone with project access can
    // do this (matches what an end-user reporter could do anyway).
    const access = await callerCanAccessProject(c, db, userId, projectId);
    if (!access.allowed) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found' } }, 404);
    }
    const { data: project } = await db
      .from('projects')
      .select('id, name')
      .eq('id', projectId)
      .single();
    if (!project)
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found' } }, 404);

    // Per-user hourly cap. Same outcome classification as SDK ingest: a
    // breach is a 429, a missing claim function (migration window) fails
    // open, and any other RPC error fails closed.
    const { error: rateErr } = await db.rpc('scoped_rate_limit_claim', {
      p_user_id: userId,
      p_scope: 'test_report',
      p_max_per_window: TEST_REPORTS_PER_USER_PER_HOUR,
      p_window: '1 hour',
    });
    const rateOutcome = classifyIngestRateLimitError(rateErr);
    if (rateOutcome === 'breach' || rateOutcome === 'fail-closed') {
      if (rateOutcome === 'fail-closed') {
        log.error('test-report: rate-limit claim failed — failing closed', { err: rateErr?.message });
      }
      c.header('Retry-After', rateOutcome === 'breach' ? '3600' : '30');
      return c.json(
        {
          ok: false,
          error: {
            code: 'RATE_LIMITED',
            message:
              rateOutcome === 'breach'
                ? `Test report limit reached (${TEST_REPORTS_PER_USER_PER_HOUR} per hour). Try again later.`
                : 'Test reports are temporarily throttled. Retry in 30 seconds.',
          },
        },
        429,
      );
    }

    // A test report is a stored report: it counts against the plan like one.
    const quota = await checkIngestQuota(db, projectId);
    if (!quota.allowed) {
      c.header('Retry-After', String(quota.retryAfterSeconds ?? 3600));
      return c.json(
        {
          ok: false,
          error: {
            code: 'QUOTA_EXCEEDED',
            message: `${quota.plan.display_name} plan quota of ${quota.limit?.toLocaleString() ?? 'n/a'} reports/month exceeded. Upgrade or wait until ${quota.periodResetsAt}.`,
            used: quota.used,
            limit: quota.limit,
            plan: quota.plan,
            reason: quota.reason,
            periodResetsAt: quota.periodResetsAt,
          },
        },
        402,
      );
    }

    // Cloudflare's header, else the rightmost hop: never the hop the caller wrote.
    const ipAddress = clientIpOf((n) => c.req.header(n)) ?? undefined;
    const userAgent = c.req.header('user-agent') ?? 'mushi-admin';

    // projectId in the body is schema-required; ingestReport actually uses the
    // auth-context projectId. The reporter token is per-admin so repeated test
    // reports from the same person group under one reporter.
    const fixture = getDemoReportFixture();
    const syntheticBody = materializeDemoReport(fixture, {
      projectId,
      reporterToken: `admin-test-${userId}`,
      metadata: { source: 'admin_test_report', userId },
    });

    // The report is synthetic, so its diagnosis is written with the fixture
    // rather than bought from the LLM pipeline: no Stage-1 call on the
    // project's budget, and the first diagnosis appears on the next poll.
    const precomputed = precomputedClassification(fixture);
    const result = await ingestReport(db, projectId, syntheticBody, {
      ipAddress,
      userAgent,
      skipClassification: precomputed !== null,
      // A console user's own test, from their browser: not a reporter to police.
      skipAntiGaming: true,
    });
    if (!result.ok) {
      if (result.retry) return c.json({ ok: false, error: { code: 'DB_ERROR', message: 'The test report could not be stored right now. Try again in a moment.' } }, 503);
      return c.json({ ok: false, error: { code: 'INGEST_ERROR', message: result.error } }, 400);
    }
    if (precomputed && result.reportId) {
      const { error: classifyErr } = await db.from('reports').update(precomputed).eq('id', result.reportId);
      if (classifyErr) {
        log.warn('test-report: precomputed diagnosis write failed — running the pipeline', {
          reportId: result.reportId,
          err: classifyErr.message,
        });
        triggerClassification(result.reportId, projectId);
      }
    }

    // Activation funnel (setup_funnel_events) + product_events, both
    // background writes and idempotent on their dedup keys. A deduplicated
    // ingest returns the existing reportId, so a double click cannot
    // double-count.
    const reportId = result.reportId ?? 'unknown';
    void emitFunnelEvent(db, {
      userId,
      projectId,
      eventName: 'test_report_sent',
      dedupKey: `${projectId}:${reportId}`,
      source: 'console',
    });
    void emitProductEvent(db, {
      userId,
      eventName: 'test_report_sent',
      surface: 'console',
      properties: { project_id: projectId },
      dedupKey: `test_report_sent:${reportId}`,
    });

    return c.json(
      {
        ok: true,
        data: { reportId: result.reportId, projectName: project.name },
      },
      201,
    );
  });

  // "Is it live?" (onboarding): where this app's SDK keys have checked in, as
  // one verdict (_shared/sdk-live.ts). One indexed read of at most 50 rows; the
  // console asks on load and on "Check again", never on a timer.
  app.get('/v1/admin/projects/:id/sdk-live', jwtAuth, async (c) => {
    const projectId = c.req.param('id')!;
    const userId = c.get('userId') as string;
    if (!UUID_RE.test(projectId)) {
      return c.json({ ok: false, error: { code: 'INVALID_PROJECT_ID', message: 'Project id must be a UUID' } }, 400);
    }
    const db = getServiceClient();
    const access = await callerCanAccessProject(c, db, userId, projectId);
    if (!access.allowed) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found' } }, 404);
    }
    const { data, error } = await db
      .from('project_api_key_origins')
      .select('origin_kind, origin_sample, last_seen_at')
      .eq('project_id', projectId)
      .order('last_seen_at', { ascending: false })
      .limit(50);
    if (error) return dbError(c, error);
    return c.json({ ok: true, data: sdkLiveVerdict((data ?? []) as SdkOriginRow[]) });
  });

  // Activation funnel step `diagnosis_viewed`: the console's first-diagnosis
  // screen calls this once the classified test report renders. The
  // setup_funnel_events CHECK (20260921000002) and FunnelEventName allowed the
  // step from the start, but nothing wrote it — the console has no API key
  // for POST /v1/cli/funnel. JWT + project access like the test-report route
  // above; one row per project (dedup_key = project id), so a refresh or a
  // second diagnosis never adds another.
  app.post('/v1/admin/projects/:id/setup-funnel/diagnosis-viewed', jwtAuth, async (c) => {
    const projectId = c.req.param('id')!;
    const userId = c.get('userId') as string;

    if (!UUID_RE.test(projectId)) {
      return c.json(
        { ok: false, error: { code: 'INVALID_PROJECT_ID', message: 'Project id must be a UUID' } },
        400,
      );
    }

    const db = getServiceClient();
    const access = await callerCanAccessProject(c, db, userId, projectId);
    if (!access.allowed) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found' } }, 404);
    }

    // Optional `{ reportId }`, kept as metadata when it is a UUID.
    let reportId: string | null = null;
    try {
      const body: unknown = await c.req.json();
      const raw = body && typeof body === 'object' ? (body as { reportId?: unknown }).reportId : undefined;
      if (typeof raw === 'string' && UUID_RE.test(raw)) reportId = raw;
    } catch {
      /* no body */
    }

    void emitFunnelEvent(db, {
      userId,
      projectId,
      eventName: 'diagnosis_viewed',
      dedupKey: projectId,
      source: 'console',
      metadata: reportId ? { report_id: reportId } : {},
    });

    // New-user path step `first_diagnosis_viewed` (funnel-steps.ts), actor =
    // this user. Same trigger as the setup step above: today the console
    // sends it for the first-run sample diagnosis (diagnosisViewed.ts keeps
    // real-report views out, so existing apps are not stamped). A project
    // whose setup row predates this request saw its first diagnosis earlier.
    if (funnelStepMemo.claim('first_diagnosis_viewed', projectId)) {
      const viewedAt = Date.now();
      runInBackground((async () => {
        const { data: prior, error: priorErr } = await db
          .from('setup_funnel_events')
          .select('created_at')
          .eq('event_name', 'diagnosis_viewed')
          .eq('dedup_key', projectId)
          .maybeSingle();
        if (priorErr) {
          funnelStepMemo.release('first_diagnosis_viewed', projectId);
          throw new Error(`first_diagnosis_viewed lookup failed: ${priorErr.message}`);
        }
        if (setupStepWasEarlier((prior as { created_at?: string } | null)?.created_at, viewedAt)) return;
        await emitFunnelStep(db, {
          step: 'first_diagnosis_viewed',
          projectId,
          actorUserId: userId,
          properties: reportId ? { report_id: reportId } : {},
        });
      })(), 'first_diagnosis_viewed');
    }

    return c.json({ ok: true }, 202);
  });
}
