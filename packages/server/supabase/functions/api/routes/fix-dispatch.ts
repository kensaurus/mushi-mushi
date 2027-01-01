import type { Hono, Context } from 'npm:hono@4';
import type { Variables } from '../types.ts'
import { streamSSE } from 'npm:hono@4/streaming';

import { toSseEvent, sanitizeSseString, sseHeartbeat } from '../../_shared/sse.ts';
import { AguiEmitter } from '../../_shared/agui.ts';
import { getServiceClient } from '../../_shared/db.ts';
import { parseCursorModelSpec } from '../../_shared/cursor-cloud.ts';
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
import { extractInboundTraceparent } from '../../_shared/trace.ts';
import { reportHasActiveWorkClaim } from '../../_shared/work-claims.ts';
import { safetyCheck, safetyStopFromDbError } from '../../_shared/safety-stops.ts';
import { emitFirstFixDispatched } from '../../_shared/funnel-steps.ts';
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
import { driftConfirmBlocks } from '../../_shared/security-check/drift-confirm.ts';
import { UPKEEP_NO_CHANGES } from '../../_shared/upkeep-link.ts';
import { upkeepReports } from '../../_shared/upkeep-link-db.ts';
import { logAudit } from '../../_shared/audit.ts';
import { createExternalIssue } from '../../_shared/integrations.ts';
import { getActivePlugins, dispatchPluginEvent } from '../../_shared/plugins.ts';
import { cancelCloudAgentAttempt, validateAgentOverride } from '../../_shared/cloud-agent-stop.ts';
import { checkAutofixBudget } from '../../_shared/autofix-budget.ts';
import { getAvailableTags } from '../../_shared/ontology.ts';
import { executeNaturalLanguageQuery } from '../../_shared/nl-query.ts';
import { withIdempotency } from '../../_shared/idempotency.ts';
import { getPlan, listPlans } from '../../_shared/plans.ts';
import { ANTHROPIC_SONNET } from '../../_shared/models.ts';
import { parseUuidParam, dbErrorAs, dbError, ownedProjectIds, callerProjectIds, callerCanAccessProject, stillHasAccess, STREAM_ACCESS_RECHECK_MS } from '../shared.ts';
import { fixActorAccess, VIEWER_CANNOT_FIX } from '../fix-actor.ts';
import { featureRequestDispatchBlock } from '../../_shared/report-category.ts';
import { signalDispatchBlock } from '../../_shared/report-signal.ts';
import { fixDispatchResolvedBlock } from '../../_shared/fix-report-truth.ts';
import { ApprovalsUnavailable, approvalPagePath, approvalRequiredBody, requestApproval } from '../../_shared/approvals.ts';
import { notifyApprovalInSlack } from '../../_shared/slack-approval.ts';
import { sendBotMessage } from '../../_shared/slack.ts';
import { runInBackground } from '../../_shared/background.ts';
import { consolePageUrl } from '../../_shared/console-page-url.ts';
import { PERSON_CONFIRMED_HEADER, verifyPersonConfirmation } from '../../_shared/person-confirmation.ts';
import { parsePersonAnswer, PERSON_NOTE_MAX } from '../../_shared/person-answer.ts';
import { parseCursorKeyChoice } from '../../_shared/cursor-payer.ts';
import { consoleAutomationOf, consoleSignalsOf, deciderFromConsoleSignals, isAgentAccount, type Decider } from '../../_shared/fix-decisions.ts';
import {
  canManageProjectSdkConfig,
  coerceSdkConfigUpdate,
  ingestReport,
  invokeFixWorker,
  normalizeSdkConfig,
  triggerClassification,
  type SdkConfigRow,
} from '../helpers.ts';
import { isRestricted, RESTRICTED_REASON } from '../../_shared/restricted-reports.ts';
import { agentDispatchWait, consoleDispatchTrigger } from '../../_shared/agent-dispatch-gate.ts';
import { clearAttentionWait } from '../../_shared/attention-gate.ts';

/** POST /v1/admin/fixes/dispatch body. */
export interface FixDispatchBody {
  reportId?: string;
  projectId?: string;
  /** MCP servers send the override as `agent`; console sends `agentOverride`. */
  agent?: string;
  // Spec-traceability (whitepaper §2.10): MCP / A2A callers that
  // already know the inventory Action they want repaired can pass
  // it explicitly. When absent, the fix-worker walks the
  // `reports_against` graph edge and recovers it on its own. The
  // override skips one round-trip on the hot path AND lets a
  // calling agent fix an action that hasn't yet been auto-linked
  // by classify-report (e.g. a freshly ingested inventory).
  inventoryActionNodeId?: string;
  // Agent override: allow callers to specify which agent to use
  // (e.g. 'claude_code', 'cursor_cloud', 'github_cloud_agent').
  // Validated against ALLOWED_AGENT_OVERRIDES; unknown values are a
  // 400 UNSUPPORTED_AGENT, 'auto' means the project default.
  agentOverride?: string;
  // Which linked repo (project_repos.id) the fix goes to. Omitted or
  // null => fix-worker picks the project's primary repo, as before.
  // Path-glob routing cannot tell two repos apart when both own
  // `src/**`, or when a bundled backend's frames are `dist/*.mjs`.
  targetRepoId?: string | null;
  // Cursor model spec for this one dispatch (`id?param=value&…`, the
  // same shape as project_settings.cursor_default_model). `mushi fix
  // --model` has sent it since the CLI gained the flag; until
  // 2026-10-20 the route dropped it and the project default won.
  cursorModel?: string | null;
  // false = branch-only for this one Cursor dispatch: the agent pushes
  // a branch and opens no pull request. `mushi fix --no-auto-pr` has
  // sent it since the CLI gained the flag; until 2026-12-02 the route
  // dropped it and every Cursor run opened a PR. Absent = the app's
  // cursor_auto_create_pr setting.
  cursorAutoCreatePR?: boolean | null;
  // "Answer and try again" on a "Your decision" row: the person's answer to
  // the agent's question, kept in dispatch_metadata.person_answer and put in
  // the retry's prompt (person-answer.ts). Console sessions only.
  answer?: string | null;
  // "Start a fix" instructions: a person's note for the agent (person-answer.ts kind 'note').
  instructions?: string | null;
  /** Who pays: a saved Cursor account id, or omitted / "auto" so Mushi picks. */
  cursorKeyId?: string | null;
}

export interface FixDispatchRequest {
  /** The person (or the key's owner) the fix is started for. */
  userId: string;
  body: FixDispatchBody;
  mode: 'act' | 'ask';
  /** For 'ask': the key that asked. */
  key?: { id: string | null; prefix: string | null; via: string | null };
  /** The approval this dispatch runs for (kept on the job). */
  approvalId?: string | null;
  /** How a person confirmed a key's dispatch without the console. */
  confirmedVia?: 'mcp_elicitation' | null;
  /**
   * A console session's decider (fix-decisions.ts deciderFromConsoleSignals, r9): kept on the job
   * when it is not a person (declared automation, or a headless or driver browser).
   */
  consoleDecider?: Decider | null;
}

/**
 * Start a fix agent on a report (POST /v1/admin/fixes/dispatch), shared by the
 * route and by an approved approval (approvals.ts, ADR 0088). `mode: 'ask'`
 * runs every check, then stores an approval and answers 409
 * APPROVAL_REQUIRED instead of queueing the job.
 */
export async function runFixDispatch(c: Context, req: FixDispatchRequest): Promise<Response> {
  const { userId, body } = req;
  if (!body.reportId || !body.projectId) {
    return c.json(
      {
        ok: false,
        error: { code: 'MISSING_FIELDS', message: 'reportId and projectId required' },
      },
      400,
    );
  }
  // Defensive: reject ids that aren't UUID-shaped before they hit
  // pg's UUID type (else pg returns 22P02 + we waste a round-trip).
  // Mirrors the UUID_RE in _shared/auth.ts but inlined to avoid
  // dragging the helper into yet another route module.
  if (
    body.inventoryActionNodeId !== undefined &&
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      body.inventoryActionNodeId,
    )
  ) {
    return c.json(
      {
        ok: false,
        error: {
          code: 'INVALID_INVENTORY_ACTION_ID',
          message: 'inventoryActionNodeId must be a UUID',
        },
      },
      400,
    );
  }
  // A person's answer is their decision for this fix: a console session sends it.
  // A key only asks for a fix (ADR 0088); it never answers for a person.
  const answer = parsePersonAnswer(body.answer);
  if (!answer.ok) return c.json({ ok: false, error: { code: 'INVALID_ANSWER', message: answer.message } }, 400);
  const note = parsePersonAnswer(body.instructions, PERSON_NOTE_MAX);
  if (!note.ok) return c.json({ ok: false, error: { code: 'INVALID_INSTRUCTIONS', message: note.message } }, 400);
  if ((answer.text || note.text) && c.get('authMethod') !== 'jwt') {
    return c.json({ ok: false, error: { code: 'ANSWER_CONSOLE_ONLY', message: 'Answer the agent in the Mushi Mushi console. A key cannot answer for a person.' } }, 403);
  }
  const targetRepoId = body.targetRepoId ?? null;
  if (
    targetRepoId !== null &&
    (typeof targetRepoId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(targetRepoId))
  ) {
    return c.json(
      {
        ok: false,
        error: { code: 'INVALID_TARGET_REPO_ID', message: 'targetRepoId must be a UUID' },
      },
      400,
    );
  }

  const cursorModel =
    typeof body.cursorModel === 'string' && body.cursorModel.trim() !== '' ? body.cursorModel.trim() : null;
  if (body.cursorModel != null && (cursorModel === null || !parseCursorModelSpec(cursorModel))) {
    return c.json(
      {
        ok: false,
        error: {
          code: 'INVALID_CURSOR_MODEL',
          message: 'cursorModel must be a Cursor model id, optionally with ?param=value pairs',
        },
      },
      400,
    );
  }

  if (body.cursorAutoCreatePR != null && typeof body.cursorAutoCreatePR !== 'boolean') {
    return c.json(
      {
        ok: false,
        error: { code: 'INVALID_AUTO_CREATE_PR', message: 'cursorAutoCreatePR must be true or false' },
      },
      400,
    );
  }
  const autoCreatePr = typeof body.cursorAutoCreatePR === 'boolean' ? body.cursorAutoCreatePR : null;
  const cursorKeyChoice = parseCursorKeyChoice(body.cursorKeyId);
  if (!cursorKeyChoice.ok) {
    return c.json({ ok: false, error: { code: 'INVALID_CURSOR_KEY', message: cursorKeyChoice.message } }, 400);
  }
  // Choosing whose account is billed is a person's call, made in the console.
  if (cursorKeyChoice.id && c.get('authMethod') !== 'jwt') {
    return c.json({ ok: false, error: { code: 'CONSOLE_ONLY', message: 'Choose who pays in the console. Leave cursorKeyId out and Mushi Mushi picks.' } }, 403);
  }

  const db = getServiceClient();

  // Authorisation chain (Teams v1):
  //   1. Direct project owner.
  //   2. Team membership above viewer.
  //   3. Per-project membership (legacy multi-collaborator projects).
  // A viewer may not start a fix (lead, 2026-12-18), as MCP and Slack.
  // Centralised in fixActorAccess so we don't drift from the cancel routes;
  // a project-bound API key is also held to its own project there.
  const actor = await fixActorAccess(c, db, userId, body.projectId);
  if (actor !== 'ok') {
    return c.json(
      { ok: false, error: { code: 'FORBIDDEN', message: actor === 'viewer' ? VIEWER_CANNOT_FIX : 'Not a member of this project' } },
      403,
    );
  }

  // The report must belong to the project being dispatched for. Without
  // this, a member of one project could queue a fix for another tenant's
  // report: fix-worker loads the report by id and would feed its contents
  // into a PR on the caller's repo and flip its status.
  const { data: ownReport, error: reportErr } = await db
    .from('reports')
    .select('id, status, reopened_at, user_category, user_intent, category, category_confirmed_at, stage1_classification, stage2_analysis, lane, description, restricted_at')
    .eq('id', body.reportId)
    .eq('project_id', body.projectId)
    .maybeSingle();
  if (reportErr) return dbError(c, reportErr);
  if (!ownReport) {
    return c.json(
      { ok: false, error: { code: 'REPORT_NOT_FOUND', message: 'Report not found in this project' } },
      404,
    );
  }

  if (isRestricted(ownReport)) {
    return c.json({ ok: false, error: { code: 'RESTRICTED', message: RESTRICTED_REASON } }, 409);
  }

  // A drift finding's saved removals start a fix only once a person confirmed them on Security.
  const driftBlock = (await driftConfirmBlocks(db, [body.reportId])).get(body.reportId);
  if (driftBlock) {
    return c.json({ ok: false, error: { code: 'DRIFT_CONFIRM_FIRST', message: driftBlock } }, 409);
  }

  if ((await upkeepReports(db, [body.reportId])).size) {
    return c.json({ ok: false, error: { code: 'UPKEEP_FIX', message: UPKEEP_NO_CHANGES } }, 409);
  }

  // A machine guess has no Fix until a person promotes it (ADR 0075 §7).
  const signalBlock = signalDispatchBlock(ownReport as { lane?: string | null; description?: string | null });
  if (signalBlock) {
    return c.json({ ok: false, error: { code: 'SIGNAL_NOT_PROMOTED', message: signalBlock } }, 409);
  }

  // The reporter filed a feature request: no auto-fix until a human
  // re-categorizes it as a bug (featureRequestDispatchBlock).
  const featureBlock = featureRequestDispatchBlock(ownReport);
  if (featureBlock) {
    return c.json({ ok: false, error: { code: 'FEATURE_REQUEST', message: featureBlock } }, 409);
  }

  // Never re-dispatch a report a merged PR already fixed, or one a human
  // dismissed: the console's bulk "Retry failed" posts here once per
  // report, so this one check guards every retry path (glot.it
  // 2026-10-04 would have re-run 4 fixed bugs).
  const { data: mergedAttempts, error: mergedErr } = await db
    .from('fix_attempts')
    .select('id, report_id, pr_number, pr_state, merged_at, shipped_at, merged_via_pr_number, regressed_at, created_at, combined_into')
    .eq('report_id', body.reportId)
    .limit(50);
  if (mergedErr) return dbError(c, mergedErr);
  const resolvedBlock = fixDispatchResolvedBlock(ownReport, mergedAttempts ?? []);
  if (resolvedBlock) {
    return c.json({ ok: false, error: resolvedBlock }, 409);
  }
  // Its open PR fixes other reports too (ADR 0111): a fix of this one alone would fight it.
  const livePrs = ((mergedAttempts ?? []) as Array<{ id: string; pr_number: number | null; pr_state: string | null; merged_at: string | null; combined_into?: string | null }>)
    .filter((a) => !a.merged_at && (a.pr_state === 'open' || a.pr_state === 'draft'));
  if (livePrs.length) {
    const child = livePrs.find((a) => a.combined_into);
    const { data: kids } = child ? { data: null } : await db.from('fix_attempts').select('combined_into').in('combined_into', livePrs.map((a) => a.id)).limit(1);
    const lead = kids?.length ? livePrs.find((a) => a.id === (kids[0] as { combined_into: string }).combined_into) : undefined;
    const pr = child?.pr_number ?? lead?.pr_number;
    if (child || lead) {
      return c.json({ ok: false, error: { code: 'IN_COMBINED_FIX', message: `This bug is being fixed together with other reports${pr ? ` in PR #${pr}` : ''}. Close that pull request first to fix it on its own.` } }, 409);
    }
  }

  const { data: settings, error: settingsErr } = await db
    .from('project_settings')
    .select('autofix_enabled')
    .eq('project_id', body.projectId)
    .maybeSingle();
  if (settingsErr) return dbError(c, settingsErr);
  if (!settings?.autofix_enabled) {
    return c.json(
      {
        ok: false,
        error: {
          code: 'AUTOFIX_DISABLED',
          message: 'This app is set to "Diagnose only", so Mushi Mushi drafts no fix, not even one you ask for. Choose "Draft a fix when I ask" in Settings → General; Mushi Mushi still starts no fix on its own.',
        },
      },
      400,
    );
  }

  // Safety stops and kill switches (ADR 0092). 423: the app is locked
  // until an owner or admin resets the stop or turns the switch back on.
  const safety = await safetyCheck(db, body.projectId, 'dispatch', { log });
  if (!safety.allowed) {
    return c.json({ ok: false, error: { code: safety.code, message: safety.reason } }, safety.code === 'SAFETY_UNAVAILABLE' ? 503 : 423);
  }
  // "Pause: Coding agents" stops the fix itself (fix_paused), not new
  // dispatches. The fix worker would skip this job a second later while the
  // console said "Fix started", so refuse it now with the same reason.
  const fixGate = await safetyCheck(db, body.projectId, 'fix', { log, readOnly: true });
  if (!fixGate.allowed) {
    return c.json({ ok: false, error: { code: fixGate.code, message: fixGate.reason } }, fixGate.code === 'SAFETY_UNAVAILABLE' ? 503 : 423);
  }

  // Scope the in-flight check to (project_id, report_id). Reports are
  // project-scoped, so two different projects must be allowed to dispatch
  // jobs concurrently even if their report_id values happen to coincide.
  const { data: existing } = await db
    .from('fix_dispatch_jobs')
    .select('id, status')
    .eq('project_id', body.projectId)
    .eq('report_id', body.reportId)
    .in('status', ['queued', 'running'])
    .limit(1);
  // Or it is one of the other reports of a combined fix (ADR 0111): dispatch_metadata.together.report_ids.
  const { data: running } = existing?.length
    ? { data: null }
    : await db
        .from('fix_dispatch_jobs')
        .select('id, status, dispatch_metadata')
        .eq('project_id', body.projectId)
        .in('status', ['queued', 'running'])
        .limit(200);
  const together = ((running ?? []) as Array<{ id: string; status: string; dispatch_metadata?: { together?: { report_ids?: unknown } } | null }>)
    .filter((j) => Array.isArray(j.dispatch_metadata?.together?.report_ids) && (j.dispatch_metadata!.together!.report_ids as unknown[]).includes(body.reportId));
  const inFlight = existing?.length ? existing : together;
  if (inFlight?.length) {
    return c.json(
      {
        ok: false,
        error: {
          code: 'ALREADY_DISPATCHED',
          message: existing?.length
            ? 'A fix dispatch is already in progress for this report'
            : 'This report is part of a fix running for several reports together. It gets the same pull request.',
          dispatchId: inFlight[0].id,
        },
      },
      409,
    );
  }
  // A local worker holds it (ADR 0048): its agent is on the report now.
  if ((await reportHasActiveWorkClaim(db, body.reportId)) !== false) {
    return c.json(
      { ok: false, error: { code: 'ALREADY_DISPATCHED', message: 'An agent is working on this report right now (a local worker, or changes a person asked for), or Mushi Mushi could not check. Try again later.' } },
      409,
    );
  }

  // Validate the agent override against the shared allow-list
  // (_shared/cloud-agent-stop.ts ALLOWED_AGENT_OVERRIDES). Accept BOTH body
  // keys: the MCP servers send `agent`, the console sends `agentOverride`
  // — reading only the latter silently dropped every MCP agent selection
  // (2026-08-16 audit P1-1). Unknown values are now a 400
  // UNSUPPORTED_AGENT instead of a silent null: the old coercion
  // downgraded `mushi fix --agent cursor_cloud` to the project default
  // without a word (2026-09-12 audit row 34). 'auto' still means "project
  // default"; runnable cloud agents (cursor_cloud, github_cloud_agent)
  // are dispatched by fix-worker through _shared/agent-adapters.ts.
  const rawAgent =
    (typeof body.agentOverride === 'string' && body.agentOverride) ||
    (typeof body.agent === 'string' && body.agent) ||
    null;
  const agentValidation = validateAgentOverride(rawAgent);
  if (!agentValidation.ok) {
    return c.json(
      { ok: false, error: { code: agentValidation.code, message: agentValidation.message } },
      400,
    );
  }
  const agentOverride = agentValidation.agent;

  // The chosen repo must be linked to this project. Checked after the
  // membership gate so a non-member cannot probe other projects' repo
  // ids. fix-worker re-checks project_id when it resolves the repo.
  let targetRepo: { id: string; repo_url: string } | null = null;
  if (targetRepoId) {
    const { data: repoRow, error: repoErr } = await db
      .from('project_repos')
      .select('id, repo_url')
      .eq('id', targetRepoId)
      .eq('project_id', body.projectId)
      .maybeSingle();
    if (repoErr) return dbError(c, repoErr);
    if (!repoRow) {
      return c.json(
        {
          ok: false,
          error: {
            code: 'TARGET_REPO_NOT_IN_PROJECT',
            message: 'targetRepoId is not a repo linked to this project',
          },
        },
        400,
      );
    }
    targetRepo = repoRow as { id: string; repo_url: string };
  }

  // ADR 0088: an API key (MCP, the CLI, a script) only ASKS to start a fix
  // agent. The request waits for a person's OK in the console; approving it
  // runs this function again as that person, with every check above.
  if (req.mode === 'ask') {
    try {
      const { approval, created } = await requestApproval(db, {
        projectId: body.projectId,
        kind: 'fix_dispatch',
        target: {
          reportId: body.reportId,
          agent: agentOverride ?? null,
          targetRepoId: targetRepo?.id ?? null,
          cursorModel,
          ...(autoCreatePr !== null ? { cursorAutoCreatePR: autoCreatePr } : {}),
          inventoryActionNodeId: body.inventoryActionNodeId ?? null,
        },
        summary: `Start a fix agent on report ${body.reportId.slice(0, 8)}${agentOverride ? ` (${agentOverride})` : ''}`,
        keyId: req.key?.id ?? null,
        keyPrefix: req.key?.prefix ?? null,
        userId,
        via: req.key?.via ?? null,
      });
      if (created) {
        runInBackground(notifyApprovalInSlack(db, approval, { send: sendBotMessage, adminBaseUrl: Deno.env.get('ADMIN_BASE_URL') }), 'approval-slack-card');
      }
      return c.json(
        approvalRequiredBody(approval, consolePageUrl(approvalPagePath(approval.id)), 'start a fix agent on this report'),
        409,
      );
    } catch (err) {
      if (err instanceof ApprovalsUnavailable) {
        return c.json(
          {
            ok: false,
            error: {
              code: 'APPROVALS_UNAVAILABLE',
              message: 'Mushi Mushi could not store the request for approval, so it did not start a fix. Try again in a minute.',
            },
          },
          503,
        );
      }
      throw err;
    }
  }

  // An agent account is never a person (ADR 0124): its fix is an automatic one, held by the same brakes.
  const trigger = consoleDispatchTrigger(userId);
  const wait = await agentDispatchWait(db, userId, body.projectId, [body.reportId]);
  if (wait) return c.json({ ok: false, error: { code: wait.code, message: wait.message } }, 409);

  const { data: job, error: insertErr } = await db
    .from('fix_dispatch_jobs')
    .insert({
      project_id: body.projectId,
      report_id: body.reportId,
      requested_by: userId,
      status: 'queued',
      // Spec-traceability: persist the caller's anchor when supplied,
      // so the worker doesn't need to walk the graph for it. NULL =>
      // worker derives from `reports_against`.
      inventory_action_node_id: body.inventoryActionNodeId ?? null,
      // Agent override persisted into dispatch_metadata so the worker
      // can honour the caller's preference without a separate round-trip.
      // A person asked for this fix (console, CLI, MCP), so the auto-fix
      // caps do not block it; an agent account's is capped. fix-worker reads `trigger`.
      // `target_repo_id` is the key fix-worker's resolveRepo() reads.
      dispatch_metadata: {
        trigger,
        ...(req.approvalId ? { approval_id: req.approvalId } : {}),
        ...(req.confirmedVia ? { confirmed_via: req.confirmedVia } : {}),
        ...(agentOverride ? { agent_override: agentOverride } : {}),
        ...(cursorModel ? { model_override: cursorModel } : {}),
        ...(autoCreatePr !== null ? { auto_create_pr: autoCreatePr } : {}),
        ...(cursorKeyChoice.id ? { cursor_key_id: cursorKeyChoice.id } : {}),
        ...(targetRepo
          ? { target_repo_id: targetRepo.id, target_repo_url: targetRepo.repo_url }
          : {}),
        ...(answer.text
          ? { person_answer: { text: answer.text, at: new Date().toISOString(), by: userId } }
          : note.text ? { person_answer: { text: note.text, at: new Date().toISOString(), by: userId, kind: 'note' } } : {}),
        // r9: a Fix it from an automated console is never recorded as a person's.
        ...(req.consoleDecider && req.consoleDecider.kind !== 'person' ? { decided_by: { kind: req.consoleDecider.kind, evidence: req.consoleDecider.evidence } } : {}),
      },
    })
    .select('id, status, created_at')
    .single();
  if (insertErr || !job) {
    const stopped = safetyStopFromDbError(insertErr);
    if (stopped) return c.json({ ok: false, error: { code: stopped.code, message: stopped.reason } }, 423);
    return dbErrorAs(c, insertErr, 'DISPATCH_FAILED', 'Could not start the fix. Try again in a moment.');
  }

  // Fire-and-forget invoke of the fix-worker Edge Function. We deliberately
  // do not await — the SSE stream above is the channel the UI uses to track
  // progress. EdgeRuntime.waitUntil keeps the worker alive after the
  // dispatch response returns. If the worker invocation fails, the dispatch
  // row sits in 'queued' until fix_dispatch_sweeper() (pg_cron, every
  // minute) re-invokes it after a 2-minute grace window — see migration
  // 20260724000001_fix_dispatch_sweeper_requeue_primaries.
  invokeFixWorker(job.id, c.get('requestId') as string | undefined).catch((err) => {
    log.warn('fix-dispatch worker invocation failed', {
      dispatchId: job.id,
      err: errorForLog(err),
    });
  });

  if (trigger === 'automatic') void clearAttentionWait(db, body.projectId, body.reportId);

  // The answer is kept with the job; the audit row says who answered, never the text.
  if (answer.text) {
    void logAudit(db, body.projectId, userId, 'fix.answered_and_retried', 'report', body.reportId, { dispatch_id: job.id, answer_chars: answer.text.length });
  }

  // New-user path step (funnel-steps.ts); the person who asked is the actor.
  emitFirstFixDispatched(db, {
    projectId: body.projectId,
    reportId: body.reportId,
    dispatchId: job.id,
    actorUserId: userId ?? null,
  });

  // Show the person what auto-fix has spent: a manual dispatch runs past
  // the caps, so the caller should see the 30-day spend and whether a cap
  // is already reached. A failed read is reported, not shown as $0.
  let budget: Record<string, unknown>;
  try {
    const { data: capSettings, error: capErr } = await db
      .from('project_settings')
      .select('autofix_max_spend_usd, autofix_max_dispatches_per_day, autofix_approval_cost_threshold_usd')
      .eq('project_id', body.projectId)
      .maybeSingle();
    if (capErr) throw new Error(capErr.message);
    const check = await checkAutofixBudget(
      db,
      body.projectId,
      {
        autofix_max_spend_usd: (capSettings?.autofix_max_spend_usd as number | null) ?? null,
        autofix_max_dispatches_per_day: (capSettings?.autofix_max_dispatches_per_day as number | null) ?? null,
        autofix_approval_cost_threshold_usd:
          (capSettings?.autofix_approval_cost_threshold_usd as number | null) ?? null,
      },
      { trigger, excludeDispatchId: job.id },
    );
    budget = {
      spendUsd30d: Math.round(check.spendUsd30d * 10_000) / 10_000,
      maxSpendUsd: check.maxSpendUsd,
      dispatchesToday: check.dispatchesToday,
      maxDispatchesPerDay: check.maxDispatchesPerDay,
      capExceeded: check.capExceeded,
    };
  } catch (err) {
    log.warn('fix-dispatch budget summary unavailable', { err: errorForLog(err) });
    budget = { error: 'Auto-fix spend could not be read' };
  }

  return c.json({
    ok: true,
    data: {
      dispatchId: job.id,
      status: job.status,
      createdAt: job.created_at,
      targetRepoId: targetRepo?.id ?? null,
      budget,
    },
  });
}

export function registerFixDispatchRoutes(app: Hono<{ Variables: Variables }>): void {
  // ============================================================
  // FIX DISPATCH (V5.3 §2.10) — admin-triggered, queue-based
  // ============================================================

  app.post('/v1/admin/fixes/dispatch', adminOrApiKey({ scope: 'fixes:dispatch' }), async (c) => {
    return withIdempotency(c, async () => {
    try {
      const userId = c.get('userId') as string;
      const body = (await c.req.json().catch(() => ({}))) as FixDispatchBody;
      // ADR 0088: a console session starts the fix. An API key needs
      // fixes:dispatch and only asks (a person approves in the console),
      // unless the hosted MCP server signed that the person accepted an MCP
      // elicitation for exactly this report and key.
      let mode: 'act' | 'ask' = 'act';
      let confirmedVia: 'mcp_elicitation' | null = null;
      const keyId = (c.get('apiKeyId') as string | undefined) ?? null;
      if (c.get('authMethod') !== 'jwt') {
        const confirmed = typeof body.reportId === 'string' &&
          (await verifyPersonConfirmation(c.req.header(PERSON_CONFIRMED_HEADER), { action: 'fix_dispatch', target: body.reportId, keyId }));
        if (confirmed) confirmedVia = 'mcp_elicitation';
        else mode = 'ask';
      }
      return await runFixDispatch(c, {
        userId,
        body,
        mode,
        confirmedVia,
        key: { id: keyId, prefix: (c.get('apiKeyPrefix') as string | undefined) ?? null, via: c.req.header('X-Mushi-Client') ?? null },
        // r9: kept on the job only when the browser reports automation. A plain console's Fix it is
        // not a fix decision (ADR 0124 records those at merge or close), so no proof is asked (R4-2).
        consoleDecider: c.get('authMethod') === 'jwt' && (consoleAutomationOf(consoleSignalsOf(body, c.req.header('User-Agent'))) !== null || isAgentAccount(userId))
          ? deciderFromConsoleSignals(userId, consoleSignalsOf(body, c.req.header('User-Agent')))
          : null,
      });
    } catch (err) {
      // Temporary: the dispatch endpoint was returning 500 via the Hono
      // onError path with no captured Sentry event (likely because the
      // error was a deep Deno primitive that didn't serialise). Log the
      // full message+stack here so we can see it in Supabase function
      // logs while we nail down the root cause, then bubble so the
      // standard Sentry handler still fires.
      const stack = err instanceof Error ? err.stack : null;
      log.error('[fix-dispatch] unhandled error', { message: errorForLog(err), stack });
      throw err;
    }
    }) // withIdempotency
  });

  app.get('/v1/admin/fixes/dispatches', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    // Teams v1: include org-member projects (the previous project_members-only
    // filter showed "0 dispatches" to invited team members).
    const projectIds = await callerProjectIds(c, db, userId);
    if (projectIds.length === 0) return c.json({ ok: true, data: { dispatches: [] } });
    const { data: dispatches } = await db
      .from('fix_dispatch_jobs')
      .select('*')
      .in('project_id', projectIds)
      .order('created_at', { ascending: false })
      .limit(50);
    return c.json({ ok: true, data: { dispatches: dispatches ?? [] } });
  });

  app.get('/v1/admin/fixes/dispatch/:id', adminOrApiKey({ scope: 'mcp:read' }), async (c) => {
    const userId = c.get('userId') as string;
    const idParam = parseUuidParam(c);
    if (!idParam.ok) return idParam.error;
    const dispatchId = idParam.value;
    const db = getServiceClient();
    const { data: job } = await db
      .from('fix_dispatch_jobs')
      .select('*, project:project_id(id, name)')
      .eq('id', dispatchId)
      .single();
    if (!job) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Not found, or not yours to see.' } }, 404);
    // Teams v1: owner / org-member / project-member can all read & cancel.
    const access = await callerCanAccessProject(c, db, userId, job.project_id);
    if (!access.allowed) return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'You do not have access to this.' } }, 403);
    return c.json({ ok: true, data: job });
  });

  // Wave S (2026-04-23): the admin UI has had a "Cancel" button on inflight
  // dispatches since the PDCA drawer shipped, but the corresponding endpoint
  // was missing — the button 404'd every time. We now expose a safe
  // transition: only queued or running jobs can be cancelled, and the
  // caller must be a member of the owning project. The fix-worker polls on
  // `status = 'queued'` so a cancelled job will never be picked up; a
  // running job is allowed to flip to cancelled on a best-effort basis — the
  // worker's own CAS update (`status='running' -> 'completed'`) will race
  // against this flip, but since we write `status = 'cancelled'` at the end
  // of the job only when the worker sees the change, the realized end state
  // is always "cancelled wins if we got there first".
  app.post('/v1/admin/fixes/dispatches/:id/cancel', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const userEmail = (c.get('userEmail') as string | undefined) ?? null;
    const idParam = parseUuidParam(c);
    if (!idParam.ok) return idParam.error;
    const dispatchId = idParam.value;
    const db = getServiceClient();

    const { data: job } = await db
      .from('fix_dispatch_jobs')
      .select('id, project_id, status, fix_attempt_id, dispatch_metadata')
      .eq('id', dispatchId)
      .single();
    if (!job) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Not found, or not yours to see.' } }, 404);

    // Owner and members cancel; a viewer reads only (lead, 2026-12-18).
    const actor = await fixActorAccess(c, db, userId, job.project_id);
    if (actor === 'viewer') return c.json({ ok: false, error: { code: 'FORBIDDEN', message: VIEWER_CANNOT_FIX } }, 403);
    if (actor !== 'ok') return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'You do not have access to this.' } }, 403);

    // Terminal states can't be cancelled — return 409 so the UI can show a
    // precise message instead of hiding the button state-dependently.
    if (job.status !== 'queued' && job.status !== 'running') {
      return c.json(
        {
          ok: false,
          error: {
            code: 'INVALID_STATE',
            message: `Dispatch is already ${job.status}; cannot cancel.`,
          },
        },
        409,
      );
    }

    // CAS update — the worker does the inverse transition (queued -> running
    // -> completed/failed), so this guarded write prevents us from clobbering
    // a terminal state that landed between the read and the write.
    const { data: updated, error: updErr } = await db
      .from('fix_dispatch_jobs')
      .update({
        status: 'cancelled',
        finished_at: new Date().toISOString(),
        error:
          job.status === 'running'
            ? 'Cancelled by operator while running — worker may have partially completed work before noticing.'
            : 'Cancelled by operator before worker pickup.',
      })
      .eq('id', dispatchId)
      .in('status', ['queued', 'running'])
      .select('id, status, fix_attempt_id')
      .single();

    if (updErr || !updated) {
      // Re-read so the client gets the realized state — usually 'completed'
      // or 'failed' because the worker raced us to the finish line.
      const { data: reread } = await db
        .from('fix_dispatch_jobs')
        .select('status')
        .eq('id', dispatchId)
        .single();
      return c.json(
        {
          ok: false,
          error: {
            code: 'INVALID_STATE',
            message: `Dispatch finished before we could cancel (current: ${reread?.status ?? 'unknown'}).`,
          },
        },
        409,
      );
    }

    // Cloud agents (cursor_cloud / github_cloud_agent): the job row above is
    // what stops the poller from re-opening it, but the vendor run keeps
    // going unless we say otherwise. Best-effort vendor cancel + close the
    // attempt (no team notification — the operator asked for this). Awaited, so
    // the page that reloads next reads the attempt as cancelled, and is told
    // when the agent could not be stopped.
    let message = 'Stopped. The fix worker checks before it opens a pull request.';
    const cloudAgent = (
      (job as { dispatch_metadata?: Record<string, unknown> | null }).dispatch_metadata?.cloud_agent ?? null
    ) as { kind?: string; externalAgentId?: string; externalRunId?: string | null } | null;
    if (cloudAgent?.kind && updated.fix_attempt_id) {
      const stopped = await cancelCloudAgentAttempt(db, {
        attemptId: updated.fix_attempt_id as string,
        projectId: job.project_id,
        kind: cloudAgent.kind,
        externalAgentId: cloudAgent.externalAgentId ?? null,
        externalRunId: cloudAgent.externalRunId ?? null,
      }).catch((err) => {
        log.warn('cloud agent cancel failed (non-fatal)', { dispatchId, err: errorForLog(err) });
        return { vendorCancelled: false };
      });
      message = stopped.vendorCancelled
        ? 'Stopped. The bug stays open.'
        : 'Stopped in Mushi Mushi, but the cloud agent did not confirm. Close any pull request it still opens.';
    } else if (updated.fix_attempt_id) {
      // Mushi Mushi's own fix worker: its attempt kept reading as running, so the bug stayed "Drafting".
      const { error: attErr } = await db
        .from('fix_attempts')
        .update({ status: 'cancelled', error: 'Cancelled by operator.', completed_at: new Date().toISOString() })
        .eq('id', updated.fix_attempt_id as string)
        .in('status', ['queued', 'pending', 'dispatched', 'running']);
      if (attErr) log.warn('cancelled fix attempt not closed', { dispatchId, err: errorForLog(attErr) });
    }

    // Best-effort audit log. Failures here don't abort the cancel — the user
    // needs their cancel confirmed even if audit pipeline is having a bad day.
    void logAudit(
      db,
      job.project_id,
      userId,
      'fix_dispatch.cancelled',
      'fix_dispatch_job',
      dispatchId,
      {
        previous_status: job.status,
        fix_attempt_id: job.fix_attempt_id,
      },
      { email: userEmail ?? undefined },
    );

    return c.json({ ok: true, data: { id: updated.id, status: updated.status, message } });
  });

  // ------------------------------------------------------------
  // V5.3 §2.10 (M8): live status stream for a fix-dispatch job.
  // Uses Hono's streamSSE with deferred Bearer auth (the browser cannot send
  // Authorization on EventSource, so the client uses fetch + ReadableStream).
  // All payloads are JSON-encoded via toSseEvent so untrusted strings cannot
  // inject "event:"/"id:"/"data:"/"retry:" frames (CVE-2026-29085).
  //
  // Auth: AG-UI v0.4 stream is reachable by either a logged-in admin JWT
  // OR a project API key with the `mcp:read` scope. The legacy JWT-only
  // gate locked out third-party orchestrators (LangGraph, OpenAI Agents,
  // CrewAI) that have a valid API key but no Supabase session — see the
  // 2026-05-09 spec-traceability audit. The API-key path still hits
  // callerCanAccessProject below, so a key holder cannot subscribe to a
  // dispatch outside the key's project.
  // ------------------------------------------------------------
  app.get('/v1/admin/fixes/dispatch/:id/stream', adminOrApiKey({ scope: 'mcp:read' }), async (c) => {
    const userId = c.get('userId') as string;
    const idParam = parseUuidParam(c);
    if (!idParam.ok) return idParam.error;
    const dispatchId = idParam.value;
    const db = getServiceClient();

    const { data: job } = await db
      .from('fix_dispatch_jobs')
      .select('id, project_id, status, fix_attempt_id, pr_url, error')
      .eq('id', dispatchId)
      .single();
    if (!job) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Not found, or not yours to see.' } }, 404);

    // Teams v1: owner / org-member / project-member can all read & cancel.
    const access = await callerCanAccessProject(c, db, userId, job.project_id);
    if (!access.allowed) return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'You do not have access to this.' } }, 403);

    // RFC 7231 / WHATWG EventSource: the browser sends `Last-Event-ID` (note
    // capital-D) but Hono normalises header names to lower-case on Edge.
    const lastEventId = c.req.header('last-event-id') ?? c.req.header('Last-Event-ID') ?? undefined;

    // V5.3.2 §2.14, B3: AG-UI streaming protocol envelope.
    // The legacy `event: status` frame is still emitted for back-compat; new
    // clients should subscribe to the AG-UI event types (`run.*`).
    return streamSSE(c, async (stream) => {
      const agui = new AguiEmitter({
        runId: dispatchId,
        write: (frame: string): Promise<void> => stream.write(frame) as unknown as Promise<void>,
        traceparent: extractInboundTraceparent(c.req.header('traceparent')) ?? undefined,
      });

      // ---------------------------------------------------------------
      // Last-Event-Id replay: if the client reconnected after a drop,
      // stream any fix_events that were stored since the last seen event.
      // Events are keyed as `{dispatchId}:fix:{fix_event_uuid}` so they're
      // unambiguous from the live status frames keyed `{dispatchId}:{ts}`.
      // ---------------------------------------------------------------
      if (lastEventId && job.fix_attempt_id) {
        const lastEventPrefix = `${dispatchId}:fix:`
        const lastFixEventId = lastEventId.startsWith(lastEventPrefix)
          ? lastEventId.slice(lastEventPrefix.length)
          : null

        // Query stored fix_events since the last-seen fix event UUID.
        // We order by `at` ascending and replay in chronological order.
        let fixEventsQuery = db
          .from('fix_events')
          .select('id, kind, status, label, detail, at')
          .eq('fix_attempt_id', job.fix_attempt_id)
          .order('at', { ascending: true })
          .limit(100)

        if (lastFixEventId) {
          // Get the `at` timestamp of the last seen event, then replay
          // events after it (exclusive).
          // Only an event of this fix places the replay; any other id replays from the start.
          const { data: lastSeen } = await db
            .from('fix_events')
            .select('at')
            .eq('id', lastFixEventId)
            .eq('fix_attempt_id', job.fix_attempt_id)
            .maybeSingle()
          if (lastSeen?.at) {
            fixEventsQuery = fixEventsQuery.gt('at', lastSeen.at)
          }
        }

        const { data: missedEvents } = await fixEventsQuery
        if (missedEvents && missedEvents.length > 0) {
          for (const ev of missedEvents) {
            await stream.write(
              toSseEvent(
                { kind: ev.kind, status: ev.status, label: ev.label, detail: ev.detail, at: ev.at },
                { event: 'fix.event', id: `${dispatchId}:fix:${ev.id}` },
              ),
            )
          }
        }
      }

      let lastStatus = '';
      let elapsed = 0;
      const HEARTBEAT_EVERY_MS = 15_000;
      const POLL_EVERY_MS = 1_500;
      const MAX_DURATION_MS = 10 * 60_000;
      // Track the `at` timestamp of the last streamed fix_event so we only
      // emit new ones each poll cycle.
      let lastFixEventAt: string | null = null;

      await agui.started({
        resource: 'fix_dispatch',
        resourceId: dispatchId,
        attributes: { projectId: job.project_id },
      });

      while (elapsed < MAX_DURATION_MS && !stream.aborted) {
        // MB-106: someone removed from the team, or a revoked key, stops watching within a minute.
        if (elapsed > 0 && elapsed % STREAM_ACCESS_RECHECK_MS < POLL_EVERY_MS) {
          const still = await stillHasAccess(c, db, userId, job.project_id).catch(() => null);
          if (still !== true) {
            const code = still === null ? 'ACCESS_CHECK_FAILED' : 'ACCESS_ENDED';
            await agui.failed({ code, message: still === null ? 'Reconnect to keep watching' : 'You no longer have access to this app', retryable: still === null });
            await stream.write(toSseEvent({ code }, { event: 'error' }));
            break;
          }
        }
        const { data: latest } = await db
          .from('fix_dispatch_jobs')
          .select('status, fix_attempt_id, pr_url, error, started_at, finished_at')
          .eq('id', dispatchId)
          .single();
        if (!latest) {
          await agui.failed({ code: 'NOT_FOUND', message: 'Job disappeared' });
          await stream.write(toSseEvent({ code: 'NOT_FOUND' }, { event: 'error' }));
          break;
        }

        if (latest.status !== lastStatus) {
          lastStatus = latest.status;
          const sanitized = latest.error ? sanitizeForLog(latest.error) : null;

          await agui.status({
            status: latest.status,
            detail: sanitized ?? undefined,
          });

          await stream.write(
            toSseEvent(
              {
                status: latest.status,
                fixAttemptId: latest.fix_attempt_id,
                prUrl: latest.pr_url,
                startedAt: latest.started_at,
                finishedAt: latest.finished_at,
                error: sanitized,
              },
              { event: 'status', id: `${dispatchId}:${Date.now()}` },
            ),
          );
        }

        // Stream any new fix_events since the last poll cycle.
        if (latest.fix_attempt_id) {
          let fixQuery = db
            .from('fix_events')
            .select('id, kind, status, label, detail, at')
            .eq('fix_attempt_id', latest.fix_attempt_id)
            .order('at', { ascending: true })
            .limit(20)
          if (lastFixEventAt) {
            fixQuery = fixQuery.gt('at', lastFixEventAt)
          }
          const { data: newFixEvents } = await fixQuery
          if (newFixEvents && newFixEvents.length > 0) {
            for (const ev of newFixEvents) {
              await stream.write(
                toSseEvent(
                  { kind: ev.kind, status: ev.status, label: ev.label, detail: ev.detail, at: ev.at },
                  { event: 'fix.event', id: `${dispatchId}:fix:${ev.id}` },
                ),
              )
              lastFixEventAt = ev.at
            }
          }
        }

        if (
          latest.status === 'completed' ||
          latest.status === 'failed' ||
          latest.status === 'cancelled'
        ) {
          if (latest.status === 'completed') {
            await agui.completed({
              output: { prUrl: latest.pr_url, fixAttemptId: latest.fix_attempt_id },
            });
          } else {
            await agui.failed({
              code: latest.status === 'cancelled' ? 'CANCELLED' : 'FIX_FAILED',
              message: latest.error ? sanitizeForLog(latest.error) : latest.status,
            });
          }
          await stream.write(toSseEvent({ done: true }, { event: 'done' }));
          break;
        }

        if (elapsed % HEARTBEAT_EVERY_MS < POLL_EVERY_MS) {
          await agui.heartbeat();
          await stream.write(sseHeartbeat());
        }

        await stream.sleep(POLL_EVERY_MS);
        elapsed += POLL_EVERY_MS;
      }

      if (elapsed >= MAX_DURATION_MS) {
        await agui.failed({
          code: 'STREAM_TIMEOUT',
          message: 'Reconnect to keep watching',
          retryable: true,
        });
        await stream.write(
          toSseEvent(
            { code: 'STREAM_TIMEOUT', message: 'Reconnect to keep watching' },
            { event: 'error' },
          ),
        );
      }
    }) as unknown as Promise<void>;
  });

  function sanitizeForLog(s: string): string {
    // sanitizeSseString is for raw `data:` frames; for embedded JSON we just
    // strip control chars so the LLM/agent can't smuggle ANSI escapes.
    return sanitizeSseString(s)
      .replace(/^data:\s?/gm, '')
      .replace(/\n+$/, '')
      .slice(0, 500);
  }
}
