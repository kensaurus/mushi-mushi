/**
 * FILE: packages/server/supabase/functions/fix-worker/index.ts
 *
 * V5.3 §2.10 — the LLM Fix Agent (the "brain" of the PDCA cycle).
 *
 * Why an Edge Function and not @mushi-mushi/agents:
 *   - Octokit, sandbox SDKs, and Node-only deps don't run in Deno.
 *   - The whitepaper explicitly allows multiple adapter shapes — this is the
 *     "in-Edge-Function LLM adapter," consistent with the existing fast-filter
 *     and classify-report functions which already use the Vercel AI SDK +
 *     BYOK + Langfuse for structured generation.
 *   - GitHub PR creation is one REST POST per file + one for the PR; no SDK
 *     needed.
 *
 * Flow:
 *   1. Edge Function is invoked with a `dispatchId` (from the dispatch
 *      endpoint) — fire-and-forget via EdgeRuntime.waitUntil().
 *   2. Marks the dispatch row as 'running'.
 *   3. Loads report + project_settings + RAG context (relevant code).
 *   4. Calls the LLM (Anthropic primary, OpenAI/OpenRouter fallback) with a
 *      Zod-typed structured output describing one branch + N file edits +
 *      summary + rationale.
 *   5. Validates scope/circuit breaker.
 *   6. Resolves the GitHub repo (project_repos primary, falls back to
 *      project_settings.github_repo_url).
 *   7. Creates a draft PR via direct GitHub REST API. It stays a draft, so
 *      the host's CI does not run (ADR 0047): agent-pr-review marks it ready
 *      once the AI review says "merge" on its head (or, when no review can
 *      run, when the model's own check passed). Nothing auto-merges here.
 *   8. Updates fix_attempts and fix_dispatch_jobs with the result, and
 *      queues the AI review (ADR 0030).
 *
 * Security:
 *   - JWT-verified at the edge (verify_jwt=false because the dispatch
 *     endpoint already validated membership; the worker only receives a
 *     dispatchId from a trusted invoker. We re-validate the dispatch row
 *     exists to defend against ID guessing).
 *   - GitHub token comes from project_settings.github_repo_url + the
 *     project owner's vault-stored installation token (or env GITHUB_TOKEN
 *     for self-hosted/dev).
 *   - The LLM is sandboxed by structured output: it can only emit file
 *     paths + find/replace edits (or a new file's contents) + rationale,
 *     never tool calls or shell commands.
 *
 * Context (2026-10-03): the model sees whole files read from the target
 * repo at the commit the PR branches from (_shared/fix-context.ts), found
 * via report literals, stack frames and RAG; its edits are applied to those
 * same bytes (_shared/fix-edits.ts).
 *
 * Cost guard:
 *   - circuit_breaker: aborts if any single file's diff (changed lines)
 *     would exceed project_settings.autofix_max_lines (default 200).
 *   - token cap: passes maxTokens to limit blast radius even if the model
 *     misbehaves.
 *   - At most two fix generations per dispatch: one, plus one retry with
 *     the exact error when its edits do not apply. No agentic loop.
 */

import { generateObject, NoObjectGeneratedError } from 'npm:ai@4';
import { openAiProvider } from '../_shared/openai-compat.ts';
import { z } from 'npm:zod@3';
import { getServiceClient } from '../_shared/db.ts';
import { reportError, withSentry, tagLangfuseTrace } from '../_shared/sentry.ts';
import { safeErrorResponse } from '../_shared/safe-error.ts';
import { resolveLlmKey } from '../_shared/byok.ts';
import { withAnthropicOrOpenAi, LlmBudgetExceededError, LlmFailoverError } from '../_shared/llm-failover.ts';
import {
  getRelevantCodeWithReason,
  formatCodeContext,
  type CodeContext,
  type RagSkipReason,
} from '../_shared/rag.ts';
import {
  commitFixToBranch,
  fetchBaseFileState,
  formatFixCommitMessage,
  generateFixBranchName,
  openPullRequestForBranch,
  readOpenPullHead,
  resolveBaseBranch,
  searchRepoCode,
  refreshOpenPullRequest,
} from '../_shared/github-pr.ts';
import {
  assessFixFiles,
  diffLineCount,
  fixDiffLineCount,
  fixReviewPassed,
  reportRequestsRewrite,
  type BaseFileState,
  type ProposedFile,
} from '../_shared/fix-file-guard.ts';
import {
  attributeIndexPath,
  buildFullFileContext,
  extractReportLiterals,
  isLocaleFile,
  literalSearchTerms,
  localeKeysForText,
  nativeConfigPath,
  pinContextCandidate,
  rankContextCandidates,
  scanFlaggedPath,
  dependencyFilePins,
  dependencyFilesNote,
  fixPathInScope,
  unpinnedPackage,
  underRepoGlobs,
  FULL_CONTEXT_LIMITS,
  type FullFileContext,
  type LinkedRepoScope,
} from '../_shared/fix-context.ts';
import {
  loadRepoGraph,
  loadSignatures,
  rankRepoMap,
  renderRepoMap,
  withRepoMapNeighbours,
  REPO_MAP_LIMITS,
  type RepoMapDb,
} from '../_shared/repo-map.ts';
import {
  editRetryPrompt,
  introducedText,
  isCommentOnlyFix,
  materializeFixFiles,
} from '../_shared/fix-edits.ts';
import { matchFramePathsToTree } from '../_shared/sentry-frames.ts';
import { canonicalPrUrl } from '../_shared/pr-substance.ts';
import { enqueueFixReview } from '../_shared/fix-review-db.ts';
import { featureRequestDispatchBlock } from '../_shared/report-category.ts';
import { signalDispatchBlock } from '../_shared/report-signal.ts';
import { projectOrgRow } from '../_shared/project-org.ts';

function ragSkipReasonMessage(reason: RagSkipReason | 'ok', detail: string | undefined): string {
  switch (reason) {
    case 'disabled':
      return 'Codebase indexing is disabled. Enable it in Settings → Integrations → GitHub and re-run the fix.';
    case 'empty_query':
      return 'Report lacks a summary/intent/component — cannot build a RAG query. Re-classify the report and retry.';
    case 'embedding_failed':
      return `RAG embedding call failed (${detail ?? 'unknown'}). Check BYOK OpenAI key / base URL or set OPENAI_API_KEY as an env fallback, then retry.`;
    case 'rpc_failed':
      return `match_codebase_files RPC failed (${detail ?? 'unknown'}). Re-run the latest migrations, then retry.`;
    case 'no_matches':
      return 'Codebase is indexed but no file matched this report. Re-index the repo or broaden the report summary, then retry.';
    default:
      return 'Codebase not indexed. Enable in Settings → Integrations → GitHub, or increase MUSHI_FIX_MIN_RAG_CHUNKS if you want to proceed with less context.';
  }
}
import { firecrawlSearch, type FirecrawlSearchResult } from '../_shared/firecrawl.ts';
import { knownIssueQuery, knownIssuesSearchEnabled } from '../_shared/known-issues.ts';
import { createTrace } from '../_shared/observability.ts';
import { log as rootLog, type Logger } from '../_shared/logger.ts';
import { requireServiceRoleAuth } from '../_shared/auth.ts';
import { FIX_EFFORT, FIX_FALLBACK } from '../_shared/models.ts';
import { fixModelFor } from '../_shared/project-models.ts';
import { claudeGenerateObject } from '../_shared/claude-messages.ts';
import { getPromptForStage } from '../_shared/prompt-ab.ts'
import { budgetSnapshot, checkAutofixBudget, dispatchTrigger, fixCostReserve, isSiblingDispatch } from '../_shared/autofix-budget.ts';
import { type AnthropicCacheUsage, extractCacheUsage, logLlmInvocation } from '../_shared/telemetry.ts';
import { siblingDispatchRow } from '../_shared/sibling-dispatch.ts';
import { dispatchPluginEventDetached } from '../_shared/plugins.ts';
import { publicFetch } from '../_shared/safe-fetch.ts';

/** npm's latest published version of a package, or null (SSRF-checked, 4 s). */
async function npmLatestVersion(pkg: string): Promise<string | null> {
  // Only a real npm package name reaches the registry URL (one optional @scope/).
  if (!/^(@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/i.test(pkg) || pkg.length > 214) return null;
  try {
    const r = await publicFetch(`https://registry.npmjs.org/${pkg.replaceAll('/', '%2F')}/latest`, { timeoutMs: 4000, maxBytes: 512 * 1024, accept: 'application/json' });
    if (r.status !== 200) return null;
    const v = (JSON.parse(r.text) as { version?: unknown }).version;
    return typeof v === 'string' && /^\d+\.\d+\.\d+([-+][\w.-]+)?$/.test(v) ? v : null;
  } catch {
    return null;
  }
}
import { notifyTeamFixEvent } from '../_shared/team-notify.ts';
import { notifyReportStatusTransition } from '../_shared/report-status-notify.ts';
import {
  applyCloudAgentOutcome,
  buildCloudAgentPrompt,
  cloudAgentBranchName,
  getCloudAgentAdapter,
  isDispatchableCloudAgent,
  cursorPayerOfError,
  cursorReachBlock,
  pinnedCursorKeyIdFromDispatch,
  recordCloudAgentDispatched,
} from '../_shared/agent-adapters.ts';
import { isChosenAccountRefusal } from '../_shared/cursor-payer.ts';
import { cursorAutoCreatePrForDispatch, cursorModelForDispatch } from '../_shared/cursor-cloud.ts';
import { confirmBaseRef, fetchRepoTreeWithBranchFallback } from '../_shared/github-branch.ts';
import { driftDraftOf, driftFixOutput, driftMigrationTargets, driftConfirmRefusal, driftOwnershipRefusal, driftRetryBlock, driftSharedDbRefusal, migrationCountEdits, migrationFileCount, readmePaths } from '../_shared/security-check/drift-fix.ts';
import { installationIdForRepo, platformGithubTokenFor, resolveProjectGithubToken } from '../_shared/github.ts';
import { githubJobScope } from '../_shared/github-job-scope.ts';
import { isCursorKeyLimitError, isSpendDownPinnedKeyUnavailable } from '../_shared/spend-down.ts';

// ----------------------------------------------------------------------------
// Structured fix output lives in `_shared/fix-schema.ts` so the regression
// tests can import the schema without dragging in the Edge runtime's `npm:`
// specifiers. See that file for the MUSHI-MUSHI-SERVER-J/8 placeholder-rejection
// rationale.
// ----------------------------------------------------------------------------

import { FIX_OUTPUT_CONTRACT, fixSchema, isEditEntry, type FixOutput } from '../_shared/fix-schema.ts';
import { fixPrBody } from '../_shared/fix-agent-contract.ts';
import { nativePlaybookForReport } from '../_shared/native-config-db.ts';
import { withPlainWriting } from '../_shared/plain-writing.ts';
import { guardProse } from '../_shared/prose-guard.ts';
import { noPrErrorText } from '../_shared/cloud-agent-no-pr.ts';
import { applyNoPrVerdict } from '../_shared/agent-verdict.ts';
import { sentryFixesTrailers, sentryShortIdsForReport } from '../_shared/sentry-resolve-back.ts';
import { validateEdgeSpec } from '../_shared/spec-validation.ts';
import { buildUserPrompt } from '../_shared/fix-worker-prompt.ts';
import { reportForModel } from '../_shared/report-for-model.ts';
import { withAiGeneratedLabel, withAiGeneratedLine, withAiGeneratedTrailer } from '../_shared/ai-disclosure.ts';
import { loadFixRecipeBlock } from '../_shared/fix-recipe-block.ts';
import { PRIOR_ATTEMPTS_MAX, priorAttemptsBlock } from '../_shared/prior-attempts.ts';
import type { FollowupFinding } from '../_shared/review-followup.ts';
import { sanitizeForLLM } from '../_shared/sanitize.ts';
import { localWorkClaims, reportHasActiveWorkClaim } from '../_shared/work-claims.ts';
import { askForDispatch, finishAsk } from '../_shared/person-changes-db.ts';
import { safetyCheck } from '../_shared/safety-stops.ts';
import { releaseFlagOn } from '../_shared/rollout.ts';
import { loadFixOutcomeStrata } from '../_shared/fix-outcome-strata-db.ts';
import { createHealthGate, pauseReason } from '../_shared/health-gate.ts';
import { countOpenFixPrs, decideAutomaticFixGate, decideBaseBranchRed, decideOpenPrCap, prTriggeredWorkflowPaths, type BrakeVerdict, type CiRunRow, type DiagnosisReportRow, type OpenFixPrRow, type PriorFixAttemptRow } from '../_shared/autofix-brakes.ts';
import { storeAutoPause } from '../_shared/report-auto-budget-db.ts';
import { effectiveAutofixMode } from '../_shared/autofix-mode.ts';
import { decideFixSize } from '../_shared/fix-size-guard.ts';
import { pickReusableFixPr, shortFixBranchName, transferFixPr, type FixPrTransferDb } from '../_shared/fix-pr-reuse.ts';
import { loadReportFixPrs, supersedeOlderFixPrs } from '../_shared/fix-supersede.ts';
import { personAnswerBlock } from '../_shared/person-answer.ts';
import { interleaveTogetherFiles, mushiReportLines, togetherMaxFiles, togetherRagQuery, togetherReportIdsOf, togetherReportView } from '../_shared/fix-together.ts';
import { moveCombinedReportsToFixing } from '../_shared/fix-together-fanout.ts';
import { codeMapGapReason } from '../_shared/code-map-status.ts';
import { resolveRequestedAgent } from '../_shared/fix-agent-choice.ts';
import { restatesReport, type ReportWords } from '../_shared/no-change-reason.ts';

/** The report columns the fix reads (one report, or each report of a combined fix). */
const REPORT_FIX_COLUMNS =
  'id, source, description, summary, category, category_confirmed_at, severity, component, confidence, user_intent, user_category, status, reporter_token_hash, ' +
  'stage1_classification, stage2_analysis, reproduction_steps, environment, console_logs, network_logs, ' +
  'judge_score, custom_metadata, lane';

const SYSTEM_PROMPT = `You are a senior staff engineer fixing one specific bug report.

Your output becomes a pull request. An AI review and the repo's CI check it, and a person can read every line before it merges.

Rules:
1. Find the cause first, then make the smallest change that removes it. Do not refactor unrelated code.
2. Keep the existing file's style, imports and formatting.
3. When the repo has tests for this code, add or update one that fails without your fix and passes with it, in the same change. When no test is possible (no test setup here, or the bug only shows on a device), say so in the rationale.
4. Only emit files you actually changed.
5. Never invent file paths. Use only paths that appear in "Relevant code".
6. Never include secrets, credentials or API keys.
7. Stay within the configured scope directory unless adding tests.

When you are not sure:
- You found the cause but are not confident in the change: set needsHumanReview=true and say why in the rationale. The change opens as a draft pull request labelled needs-review for a person to judge.
- You cannot find the cause in the code shown: return files: [] with needsHumanReview=true, and name in the rationale the file and symbol you would need. No pull request is opened; the report waits for a person.
- Never add a guard, a try/catch or a log line just to have a change. A change that hides the symptom is worse than no change.

Never emit placeholder text ("placeholder", "TODO", "lorem ipsum", "FIXME", "...") as the summary, rationale, an edit, a file or a reason. The schema rejects it.`;

interface FixRequestBody {
  dispatchId: string;
}

interface ResolvedRepo {
  owner: string;
  repo: string;
  defaultBranch: string;
  scopeDirectory?: string;
  /** All of the repo's project_repos.path_globs; null = the whole repo. */
  pathGlobs: string[] | null;
}

/**
 * Inventory anchor recovered from the bidirectional graph at dispatch time.
 * The Edge fix-worker's twin of `FixContext.inventoryAction` in
 * `@mushi-mushi/agents` — kept structurally compatible so the docs / admin
 * UI / future Node-side judge can treat them as one shape.
 *
 * `expected_outcome` is the customer's machine-readable success contract
 * (whitepaper §2.10 spec-traceability). When present, the LLM prompt
 * embeds every assertion verbatim so the draft fix has an explicit target,
 * not just "an absence of the bug."
 */
interface InventoryAnchor {
  actionNodeId: string;
  actionLabel: string;
  actionDescription?: string;
  pagePath?: string;
  pageId?: string;
  storyId?: string;
  storyTitle?: string;
  expectedOutcome?: Record<string, unknown> | null;
}

Deno.serve(
  withSentry('fix-worker', async (req) => {
    // SEC-1: Internal-only — invoked by the `api` function after a user
    // dispatches a fix. `verify_jwt = false` in config.toml; we require the
    // service-role key that `api` already sends. Without this guard an
    // attacker could trigger arbitrary fix-worker runs (PR creation, LLM
    // calls billed to the project).
    const unauthorized = requireServiceRoleAuth(req);
    if (unauthorized) return unauthorized;

    const log = rootLog.child('fix-worker');
    const requestId = req.headers.get('x-request-id')?.trim();
    let body: FixRequestBody;
    try {
      const raw: unknown = await req.json();
      if (
        !raw ||
        typeof raw !== 'object' ||
        typeof (raw as { dispatchId?: unknown }).dispatchId !== 'string'
      ) {
        return new Response(JSON.stringify({ ok: false, error: 'dispatchId required' }), {
          status: 400,
        });
      }
      body = { dispatchId: (raw as { dispatchId: string }).dispatchId };
    } catch {
      return new Response(JSON.stringify({ ok: false, error: 'Body must be JSON' }), {
        status: 400,
      });
    }

    log.info('job.start', { dispatchId: body.dispatchId, requestId });

    const db = getServiceClient();

    // ---- 1. Mark dispatch as running -----------------------------------------
    const { data: dispatch, error: dispatchErr } = await db
      .from('fix_dispatch_jobs')
      .update({ status: 'running', started_at: new Date().toISOString() })
      .eq('id', body.dispatchId)
      .eq('status', 'queued')
      .select(
        'id, project_id, report_id, requested_by, inventory_action_node_id, coordination_id, dispatch_metadata',
      )
      .single();

    if (dispatchErr || !dispatch) {
      log.warn('Dispatch not found or not in queued state', {
        dispatchId: body.dispatchId,
        err: dispatchErr?.message,
      });
      return new Response(JSON.stringify({ ok: false, error: 'Dispatch not in queued state' }), {
        status: 409,
      });
    }

    const trace = createTrace('fix-worker', {
      dispatchId: dispatch.id,
      projectId: dispatch.project_id,
      reportId: dispatch.report_id,
    });
    tagLangfuseTrace(trace.id);

    // ---- 1b. A local worker holds the report (ADR 0048) ----------------------
    // dispatchFixForReport and spend-down already skip a claimed report; this
    // is the last check before an agent starts, for a claim taken between
    // the dispatch and now. An unreadable lease counts as held.
    // A job for what a person asked to change (MB-007): its own ask holds the report, so only a local
    // worker's claim stops it; an ask that ended meanwhile does not run.
    const asked = await askForDispatch(db, dispatch);
    const ask = asked?.ok ? asked.ask : null;
    const held = ask ? await hasLocalClaim(db, dispatch.report_id) : await reportHasActiveWorkClaim(db, dispatch.report_id);
    if (held !== false || asked?.ok === false) {
      const reason = asked?.ok === false
        ? asked.reason
        : held
        ? 'Skipped: an agent is working on this report right now (a local worker, or changes a person asked for).'
        : 'Skipped: could not read the local worker lease; the next dispatch tries again.';
      await db
        .from('fix_dispatch_jobs')
        .update({ status: 'skipped', error: reason, finished_at: new Date().toISOString() })
        .eq('id', dispatch.id);
      log.info('job.skipped_local_claim', { dispatchId: dispatch.id, reportId: dispatch.report_id, held });
      await trace.end();
      return new Response(JSON.stringify({ ok: true, skipped: true, reason }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // ---- 1b'. Safety stops and kill switches (ADR 0092) ---------------------
    // Every dispatch, a person's included: a job queued before a stop opened
    // (or before a switch was turned off) does not start. Fails closed.
    const safety = await safetyCheck(db, dispatch.project_id, 'fix', { log });
    if (!safety.allowed && safety.code === 'SAFETY_UNAVAILABLE') {
      // The check could not be read: do not start, but do not drop the job
      // either. Back to queued; the dispatch sweeper sends it again.
      await db
        .from('fix_dispatch_jobs')
        .update({ status: 'queued', started_at: null })
        .eq('id', dispatch.id)
        .eq('status', 'running');
      log.warn('job.safety_unavailable_requeued', { dispatchId: dispatch.id, projectId: dispatch.project_id });
      await trace.end();
      return new Response(JSON.stringify({ ok: false, retry: true, error: safety.reason }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (!safety.allowed) {
      const reason = `Skipped: ${safety.reason}`.slice(0, 500);
      await db
        .from('fix_dispatch_jobs')
        .update({ status: 'skipped', error: reason, finished_at: new Date().toISOString() })
        .eq('id', dispatch.id);
      log.info('job.skipped_safety_stop', { dispatchId: dispatch.id, projectId: dispatch.project_id, code: safety.code });
      await trace.end();
      return new Response(JSON.stringify({ ok: true, skipped: true, reason }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // ---- 1c. Stop the line (health gate, ADR 0054 Proposed) -----------------
    // An automatic dispatch only: a person's dispatch (console, CLI, MCP) runs
    // as before. Off unless mushi_runtime_config.health_gate_mode says
    // otherwise; in observe it only records; in enforce a Health check that
    // stops auto-fix for this app skips the job before an agent starts, the
    // same way as a held report above. Spend-down dispatches arrive here too,
    // so observe mode counts them in both places.
    if (dispatchTrigger(dispatch.dispatch_metadata) === 'automatic') {
      const gate = await createHealthGate(db, 'fix-worker');
      const health = await gate.check(dispatch.project_id, 'autofix');
      if (health.withhold) {
        const reason = `Skipped: ${pauseReason(health)}`.slice(0, 500);
        await db
          .from('fix_dispatch_jobs')
          .update({ status: 'skipped', error: reason, finished_at: new Date().toISOString() })
          .eq('id', dispatch.id);
        log.info('job.skipped_health_gate', { dispatchId: dispatch.id, projectId: dispatch.project_id, checks: health.pausing.map((c) => c.key) });
        await trace.end();
        return new Response(JSON.stringify({ ok: true, skipped: true, reason }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      // ---- 1d. Auto-fix brakes (_shared/autofix-brakes.ts) -----------------
      // Too many Mushi PRs already wait for review, or the default branch is
      // red so no fix PR can go green: an automatic dispatch waits. Before
      // the fix_attempts insert and the cloud-agent hand-off, so neither path
      // opens a PR. A person's dispatch never reaches this block.
      // The dial and the certified-kind rules come first (ADR 0075 §5, §6;
      // ADR 0134): only "Draft fixes for confident diagnoses" starts fixes on
      // its own, only for a kind of report whose fixes usually ship, and an
      // uncertified one whose first fix failed is never retried on its own
      // (the report says "Needs you").
      // A sibling repo's job continues a fix that already passed the gate
      // (cross-repo fan-out), so only the brakes below apply to it.
      const dial: BrakeVerdict = isSiblingDispatch(dispatch)
        ? { allowed: true }
        : await automaticFixGateVerdict(db, dispatch.project_id, dispatch.report_id, log);
      const brake = dial.allowed ? await autofixBrakeVerdict(db, dispatch.project_id, log) : dial;
      if (!brake.allowed) {
        const reason = brake.reason.slice(0, 500);
        await db
          .from('fix_dispatch_jobs')
          .update({ status: 'skipped', error: reason, finished_at: new Date().toISOString() })
          .eq('id', dispatch.id);
        await stampReportAutofixBlocked(db, dispatch.report_id, reason);
        // Review r3 P1-2: the per-report budget is spent (or a review thinks it may be fixed): the
        // bug says "Your decision" with the counts, and every other automatic path reads the stop.
        if (!brake.allowed && brake.pause) await storeAutoPause(db, { reportId: dispatch.report_id, projectId: dispatch.project_id, why: brake.pause });
        log.info('job.skipped_autofix_brake', { dispatchId: dispatch.id, projectId: dispatch.project_id, brake: brake.brake });
        await trace.end();
        return new Response(JSON.stringify({ ok: true, skipped: true, reason }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
    }

    // ---- 2. Resolve requested agent + insert fix_attempts row ----------------
    // V5.3 §2.10: the fix-worker is the REST/LLM dispatch path (one of the
    // three agent shapes the orchestrator knows about). Historically this
    // row was hardcoded `agent:'llm'`, which meant the Fixes page and the
    // judge both lost track of what the user *asked* for vs. what ran.
    // Thread settings.autofix_agent through so the receipt is honest.
    const { data: requestedSettings } = await db
      .from('project_settings')
      .select('autofix_agent')
      .eq('project_id', dispatch.project_id)
      .single();
    // Per-dispatch override wins over the project default. The dispatch
    // route persisted `dispatch_metadata.agent_override` since 20260521 but
    // no consumer ever read it (2026-08-16 audit P1-1) — every MCP/console
    // agent selection was silently ignored. 'auto' and legacy 'rest_worker'
    // normalize onto the runnable set below.
    const rawOverride = ((dispatch.dispatch_metadata as Record<string, unknown> | null) ?? {})
      .agent_override;
    // The app's choice is set in the console (fix-agent.ts); one rule for both (fix-agent-choice.ts).
    const requestedAgent = resolveRequestedAgent(rawOverride, requestedSettings?.autofix_agent);

    // Agents the fix-worker can actually execute today. 'claude_code' is the
    // migration default and maps to the LLM path (Anthropic primary, OpenAI
    // fallback) — the MCP-hosted Claude Code shell lives in @mushi-mushi/agents
    // and isn't reachable from Deno edge yet. 'rest_fix_worker' is the
    // explicit opt-in for this same path. 'cursor_cloud' and
    // 'github_cloud_agent' hand the report to a vendor-hosted repo agent via
    // _shared/agent-adapters.ts (step 2b below) and finish asynchronously.
    // Anything else is the Node-only orchestrator territory and must be
    // rejected rather than silently falling through.
    const SUPPORTED_AGENTS = new Set([
      'claude_code',
      'rest_fix_worker',
      'llm',
      'cursor_cloud',
      'github_cloud_agent',
    ]);

    // Spec-traceability (whitepaper §2.10): recover the inventory anchor.
    // classify-report writes a `reports_against` graph edge from the report
    // to its picked Action node. The dispatch row may already carry a hint
    // (caller-supplied override) — prefer that when present, otherwise walk
    // the graph. Soft fail: legacy reports / projects without v2 just get
    // an undefined anchor and the legacy fix prompt runs unchanged.
    const inventoryAnchor = await loadInventoryAnchor(
      db,
      dispatch.project_id,
      dispatch.report_id,
      dispatch.inventory_action_node_id ?? null,
    );
    if (inventoryAnchor && !dispatch.inventory_action_node_id) {
      // Mirror the recovered id back onto the dispatch row so admin queries
      // ("show me dispatches for this Action") work without a graph walk.
      await db
        .from('fix_dispatch_jobs')
        .update({ inventory_action_node_id: inventoryAnchor.actionNodeId })
        .eq('id', dispatch.id)
        .then(
          () => undefined,
          () => undefined,
        );
    }

    // A Cursor fix needs a key whose Cursor account reaches the repo (cursor-repo-reach.ts). When no
    // key can, say so on the dispatch and the report, before any fix attempt or Cursor agent exists.
    if (requestedAgent === 'cursor_cloud') {
      const { data: reachSettings } = await db.from('project_settings').select('github_repo_url, codebase_repo_url, github_default_branch').eq('project_id', dispatch.project_id).maybeSingle();
      const meta = (dispatch.dispatch_metadata as Record<string, unknown> | null) ?? {};
      const reachRepo = await resolveRepo(db, dispatch.project_id, (reachSettings ?? null) as Record<string, unknown> | null, typeof meta.target_repo_id === 'string' ? meta.target_repo_id : null).catch(() => null);
      const block = reachRepo ? await cursorReachBlock(db, dispatch.project_id, `https://github.com/${reachRepo.owner}/${reachRepo.repo}`).catch(() => null) : null;
      if (block) {
        log.info('Cursor fix not started: no key reaches the repo', { dispatchId: dispatch.id, repo: `${reachRepo!.owner}/${reachRepo!.repo}` });
        await failDispatch(db, dispatch.id, block, dispatch.report_id);
        return new Response(JSON.stringify({ ok: false, skipped: 'cursor_no_repo_reach', error: block }), { status: 200 });
      }
    }

    const { data: attempt, error: attemptErr } = await db
      .from('fix_attempts')
      .insert({
        report_id: dispatch.report_id,
        project_id: dispatch.project_id,
        agent: requestedAgent,
        status: 'running',
        langfuse_trace_id: trace.id,
        // Spec-traceability: stamp the anchor on the attempt at insert time
        // so the admin "Fixes for this Action" filter is a single index hit
        // instead of a graph walk per page render.
        inventory_action_node_id: inventoryAnchor?.actionNodeId ?? null,
      })
      .select('id')
      .single();

    if (attemptErr || !attempt) {
      await failDispatch(db, dispatch.id, `fix_attempts insert failed: ${attemptErr?.message}`, dispatch.report_id);
      return new Response(JSON.stringify({ ok: false, error: attemptErr?.message }), {
        status: 500,
      });
    }
    const fixAttemptId = attempt.id;

    await db
      .from('fix_dispatch_jobs')
      .update({ fix_attempt_id: fixAttemptId })
      .eq('id', dispatch.id);

    // Fix selected together (ADR 0111): each other report gets its own attempt
    // under this one now, so no other fix takes it while this one runs. The
    // database copies this attempt's state (PR, CI, merge) onto them.
    const togetherIds = togetherReportIdsOf(dispatch.dispatch_metadata, dispatch.report_id);
    const togetherSummaries = new Map<string, string | null>();
    if (togetherIds.length) {
      const { error: kidsErr } = await db
        .from('fix_attempts')
        .insert(togetherIds.map((reportId) => ({ report_id: reportId, project_id: dispatch.project_id, agent: requestedAgent, status: 'running', combined_into: fixAttemptId })));
      if (kidsErr) log.error('combined fix: the other reports\' attempts were not stored', { fixAttemptId, err: kidsErr.message });
    }

    try {
      // ---- 3. Load report, settings, RAG context -----------------------------
      // Wave S (2026-04-23, PERF): narrow `select('*')` to the columns we
      // actually touch. `reports` carries a fat `stage2_analysis` jsonb,
      // dozens of attribute columns, embedding vectors, and audit fields —
      // pulling all of them over the wire cost ~50 KB per dispatch. Same
      // for `project_settings` (BYOK blobs, Slack tokens, PR template).
      // The explicit column list doubles as documentation of what the
      // fix-worker actually depends on — drift between handler code and
      // schema becomes a type error instead of a silent correctness risk.
      const ctxSpan = trace.span('context.assemble');
      const [{ data: _reportRaw }, { data: _settingsRaw }, { data: project }] = await Promise.all([
        db
          .from('reports')
          .select(REPORT_FIX_COLUMNS)
          .eq('id', dispatch.report_id)
          // Defence in depth: the dispatch route checks this too.
          .eq('project_id', dispatch.project_id)
          // Restricted while an erasure waits for a legal hold: reads as not found, so no agent gets it.
          .is('restricted_at', null)
          .single(),
        db
          .from('project_settings')
          .select(
            'project_id, autofix_agent, autofix_max_lines, sandbox_provider, ' +
              'github_repo_url, github_default_branch, codebase_repo_url, fix_branch_template, ' +
              'autofix_max_spend_usd, autofix_max_dispatches_per_day, autofix_approval_cost_threshold_usd, cursor_auto_create_pr, ' +
              'cursor_default_model, claude_default_model',
          )
          .eq('project_id', dispatch.project_id)
          .single(),
        db.from('projects').select('id, name, owner_id').eq('id', dispatch.project_id).single(),
      ]);
      // Scrubbed once here: every prompt, agent task body and quote below reads this copy.
      const leadReport = reportForModel(_reportRaw as unknown as Record<string, unknown> | null);
      // A combined fix (ADR 0111): the model reads every report, numbered, in one report.
      let others: Array<Record<string, unknown>> = [];
      if (togetherIds.length && leadReport) {
        const { data: otherRows } = await db.from('reports').select(REPORT_FIX_COLUMNS).in('id', togetherIds).is('restricted_at', null).eq('project_id', dispatch.project_id);
        others = ((otherRows ?? []) as unknown as Array<Record<string, unknown>>)
          .map((r) => reportForModel(r))
          .filter((r): r is Record<string, unknown> => !!r);
        for (const r of others) togetherSummaries.set(String(r.id), (r.summary as string | null) ?? null);
      }
      const report = leadReport && others.length ? togetherReportView(leadReport, others) : leadReport;
      const settings = _settingsRaw as unknown as Record<string, unknown> | null;

      if (!report) throw new Error(`Report ${dispatch.report_id} not found`);
      if (!project) throw new Error(`Project ${dispatch.project_id} not found`);

      // Defence in depth for every dispatch path: a reporter's feature
      // request never reaches the LLM or GitHub until a human re-categorizes
      // it (report 469f6962 was a feature request and became PR 424).
      const featureBlock = featureRequestDispatchBlock(report);
      if (featureBlock) {
        return await blockFixAttempt(db, trace, dispatch, fixAttemptId, featureBlock, { files_changed: [] });
      }
      // Nor does a machine guess no person promoted (ADR 0075 §7).
      const signalBlock = signalDispatchBlock(report as { lane?: string | null });
      if (signalBlock) {
        return await blockFixAttempt(db, trace, dispatch, fixAttemptId, signalBlock, { files_changed: [] });
      }

      // The caps bound what Mushi spends on its own. A manual dispatch (console,
      // CLI, MCP, Slack, voice, Linear delegation) proceeds past them, and the
      // 30-day spend is stamped on the dispatch row so the timeline shows it.
      // A failed budget read throws into the catch below (attempt + job fail
      // with the reason) instead of being read as "$0 spent".
      // The estimate is the p95 of what fix attempts actually cost over 30
      // days (floor $0.25 until 20 attempts), not a fixed guess.
      const reserve = await fixCostReserve(db);
      const budget = await checkAutofixBudget(db, dispatch.project_id, {
        autofix_max_spend_usd: (settings?.autofix_max_spend_usd as number | null) ?? null,
        autofix_max_dispatches_per_day: (settings?.autofix_max_dispatches_per_day as number | null) ?? null,
        autofix_approval_cost_threshold_usd:
          (settings?.autofix_approval_cost_threshold_usd as number | null) ?? null,
      }, {
        severity: report.severity as string | null,
        estimatedCostUsd: reserve.usd,
        trigger: dispatchTrigger(dispatch.dispatch_metadata),
        excludeDispatchId: dispatch.id,
      });
      {
        const { error: snapErr } = await db
          .from('fix_dispatch_jobs')
          .update({
            dispatch_metadata: {
              ...((dispatch.dispatch_metadata as Record<string, unknown> | null) ?? {}),
              autofix_budget: { ...budgetSnapshot(budget), estimated_cost_usd: reserve.usd, estimate_source: reserve.source, estimate_samples: reserve.samples },
            },
          })
          .eq('id', dispatch.id);
        if (snapErr) log.warn('autofix budget snapshot not stored', { dispatchId: dispatch.id, err: snapErr.message });
      }

      if (!budget.allowed) {
        await completeAttempt(db, fixAttemptId, {
          status: 'failed',
          error: budget.reason ?? 'Auto-fix budget exceeded',
          files_changed: [],
        });
        await db.from('fix_dispatch_jobs').update({
          status: 'skipped',
          error: budget.reason,
          finished_at: new Date().toISOString(),
        }).eq('id', dispatch.id);
        await stampReportAutofixBlocked(db, dispatch.report_id, budget.reason ?? 'Auto-fix budget exceeded');
        await trace.end();
        return new Response(JSON.stringify({ ok: true, skipped: true, reason: budget.reason }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      // `fix_dispatch_jobs` has no `approved` column — the approval signal is
      // stored in the `dispatch_metadata` JSONB (set by the console approve action).
      const dispatchApproved =
        ((dispatch.dispatch_metadata as Record<string, unknown> | null) ?? {}).approved === true;
      if (budget.requiresApproval && !dispatchApproved) {
        const approvalReason =
          budget.approvalReason ??
          'Estimated dispatch cost exceeds approval threshold — approve in console before PR creation.';
        // Close the fix_attempt too — leaving it 'running' orphaned it
        // forever and the dispatch route's ALREADY_DISPATCHED guard then
        // blocked every redispatch (2026-08-16 audit P0-2).
        await completeAttempt(db, fixAttemptId, {
          status: 'skipped_awaiting_approval',
          error: approvalReason,
          files_changed: [],
        });
        await db.from('fix_dispatch_jobs').update({
          status: 'skipped',
          error: approvalReason,
          finished_at: new Date().toISOString(),
        }).eq('id', dispatch.id);
        await stampReportAutofixBlocked(db, dispatch.report_id, approvalReason);
        await trace.end();
        return new Response(JSON.stringify({ ok: true, skipped: true, awaiting_approval: true, reason: approvalReason }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      // ---- 2b. Cloud agent hand-off (cursor_cloud / github_cloud_agent) ------
      // Repo-level agents run in the vendor's sandbox against the full
      // checkout, so the local sandbox policy, the RAG context floor and the
      // structured-output LLM call below do not apply. We build the SAME user
      // prompt the LLM path gets (report, inventory anchor, whatever RAG
      // context exists), hand it to the adapter, stamp the vendor ids on the
      // attempt and return. The dispatch row stays 'running' — the sweeper
      // only re-queues 'queued' rows — until cursor-webhook,
      // agent-status-poll or webhooks-github-indexer closes it through
      // applyCloudAgentOutcome. Failures throw into the catch below, which
      // already fails the attempt + job and notifies the team.
      // A "made outside your migrations" finding is fixed with Mushi's own draft (drift-fix.ts),
      // never handed to an agent, and needs no code context: see step 5.
      const driftDraft = togetherIds.length === 0 ? driftDraftOf(report) : null;
      if (isDispatchableCloudAgent(requestedAgent) && !driftDraft) {
        const cloudResponse = await dispatchToCloudAgent(db, log, {
          dispatch,
          settings,
          report,
          requestedAgent,
          fixAttemptId,
          inventoryAnchor,
          trace,
        });
        await trace.end();
        return cloudResponse;
      }

      // Agent pre-flight: fix-worker can only run the LLM path today. Any
      // other autofix_agent (mcp, generic_mcp, codex) needs the Node-side
      // orchestrator — fail fast with an actionable error instead of
      // silently running the LLM and mislabeling the receipt.
      if (!SUPPORTED_AGENTS.has(requestedAgent)) {
        const reason =
          `autofix_agent='${requestedAgent}' isn't supported by the edge fix-worker yet. ` +
          `Change Settings → Integrations → Auto-fix agent to 'claude_code' (default), ` +
          `or run the Node-side orchestrator in @mushi-mushi/agents.`;
        log.warn('Fix skipped: unsupported agent', {
          reportId: dispatch.report_id,
          requestedAgent,
        });
        await completeAttempt(db, fixAttemptId, {
          status: 'skipped_unsupported_agent',
          error: reason,
          files_changed: [],
        });
        const { error: skipUpdateErr } = await db
          .from('fix_dispatch_jobs')
          .update({
            status: 'skipped',
            error: reason,
            finished_at: new Date().toISOString(),
          })
          .eq('id', dispatch.id);
        if (skipUpdateErr) {
          // The dispatch was claimed (status='running') in step 1. If we
          // can't transition it to 'skipped', it will be stuck for the next
          // poller. Fall back to failDispatch so the row is at least moved
          // out of 'running'.
          log.error('Failed to persist skipped dispatch — falling back to failDispatch', {
            dispatchId: dispatch.id,
            updateErr: skipUpdateErr.message,
          });
          await failDispatch(db, dispatch.id, `skip persist failed: ${skipUpdateErr.message}`, dispatch.report_id);
          await trace.end();
          return new Response(
            JSON.stringify({ ok: false, error: 'Failed to persist skipped state' }),
            { status: 500, headers: { 'Content-Type': 'application/json' } },
          );
        }
        await stampReportAutofixBlocked(db, dispatch.report_id, reason);
        await trace.end();
        return new Response(JSON.stringify({ ok: true, skipped: true, reason, fixAttemptId }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      // Sandbox pre-flight (V5.3 §2.10): the orchestrator gate lives in
      // packages/agents but the fix-worker is a parallel code path that
      // ships today. Mirror the policy here so production dispatches never
      // land on a no-op sandbox by accident. Non-production and explicit
      // opt-in (MUSHI_ALLOW_LOCAL_SANDBOX=1) both bypass the gate.
      const sandboxProvider = (settings?.sandbox_provider as string | null) ?? 'local-noop';
      const denoEnv = Deno.env.get('SUPABASE_ENV') ?? Deno.env.get('DENO_ENV') ?? 'production';
      const allowLocalSandbox = Deno.env.get('MUSHI_ALLOW_LOCAL_SANDBOX') === '1';
      if (sandboxProvider === 'local-noop' && denoEnv === 'production' && !allowLocalSandbox) {
        const reason =
          'Sandbox provider is set to local-noop which is not allowed in ' +
          'production. Switch Settings → Integrations → Sandbox to e2b/modal/' +
          'cloudflare, or set MUSHI_ALLOW_LOCAL_SANDBOX=1 for CI/dry-run.';
        log.warn('Fix skipped: sandbox policy violation', {
          reportId: dispatch.report_id,
          sandboxProvider,
          env: denoEnv,
        });
        await completeAttempt(db, fixAttemptId, {
          status: 'skipped_no_sandbox',
          error: reason,
          files_changed: [],
        });
        await db
          .from('fix_dispatch_jobs')
          .update({
            status: 'skipped',
            error: reason,
            finished_at: new Date().toISOString(),
          })
          .eq('id', dispatch.id);
        await stampReportAutofixBlocked(db, dispatch.report_id, reason);
        await trace.end();
        return new Response(JSON.stringify({ ok: true, skipped: true, reason, fixAttemptId }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      // Multi-repo: when this dispatch was fanned out by a sibling
      // attempt's `markCrossRepoSpan()` it carries a target_repo_id
      // hint in `dispatch_metadata`. Honor it so we run the fix against
      // the matching repo's URL + scope, not the project primary.
      const dispatchMeta = (dispatch.dispatch_metadata as Record<string, unknown> | null) ?? {};
      const targetRepoId = typeof dispatchMeta.target_repo_id === 'string' ? dispatchMeta.target_repo_id : null;
      const repo = await resolveRepo(db, dispatch.project_id, settings, targetRepoId);
      if (!repo) {
        throw new Error(
          'No GitHub repo configured for this project. Set Settings → Integrations → GitHub repo.',
        );
      }

      const ragSpan = trace.span('context.rag');
      const ragResult = await getRelevantCodeWithReason(db, dispatch.project_id, {
        symptom: (report.summary as string | undefined) ?? (report.description as string | undefined)?.slice(0, 200) ?? '',
        action: (report.user_intent as string | undefined) ?? '',
        component: (report.component as string | undefined) ?? '',
      });
      let codeFiles = ragResult.files;
      // A combined fix (ADR 0111): each report searches with its own words and page; the files take turns.
      if (others.length && leadReport) {
        const perReport = await Promise.all(
          [leadReport, ...others].map((r) =>
            getRelevantCodeWithReason(db, dispatch.project_id, togetherRagQuery(r)).then((x) => x.files).catch(() => [] as typeof codeFiles),
          ),
        );
        codeFiles = interleaveTogetherFiles(perReport);
      }
      ragSpan.end({
        fileCount: codeFiles.length,
        reason: ragResult.reason,
        detail: ragResult.detail ?? null,
        reports: others.length + 1,
      });

      const MIN_RAG_CHUNKS = Math.max(
        0,
        Number(Deno.env.get('MUSHI_FIX_MIN_RAG_CHUNKS') ?? '1') | 0,
      );
      if (codeFiles.length < MIN_RAG_CHUNKS) {
        log.warn('RAG context below minimum threshold', {
          reportId: dispatch.report_id,
          codeFiles: codeFiles.length,
          threshold: MIN_RAG_CHUNKS,
        });
      }

      // ---- 3a. Full-file context ---------------------------------------------
      // The GitHub token and the base commit are resolved BEFORE the model
      // runs: the model sees whole files read at that commit, the edits are
      // applied to those same bytes, and the PR branches from that commit.
      const ghToken = await resolveGithubToken(db, project.owner_id ?? null, dispatch.project_id, repo);
      let base: { branch: string; sha: string } | null = null;
      if (ghToken) {
        try {
          base = await resolveBaseBranch(ghToken, repo.owner, repo.repo, repo.defaultBranch, {
            info: (msg, ctx) => log.info(msg, ctx as Record<string, unknown>),
            warn: (msg, ctx) => log.warn(msg, ctx as Record<string, unknown>),
          });
        } catch (err) {
          throw new Error(
            `GitHub base branch for ${repo.owner}/${repo.repo} could not be resolved: ${err instanceof Error ? err.message : String(err)}`.slice(0, 400),
          );
        }
      }
      // One PR per bug (ADR 0075 §6, _shared/fix-pr-reuse.ts): a retry for a report whose PR is still
      // open builds on that PR's head, so what it already holds stays (MB-007). `base.branch` is
      // still the branch the PR merges into. An unreadable list is not "no pull request".
      const pickOpenPr = async () => {
        const rows = await loadReportFixPrs(db, dispatch.project_id, dispatch.report_id);
        if (rows === null) throw new Error("This report's pull requests could not be read. Nothing was pushed; try again.");
        return pickReusableFixPr(rows, { owner: repo.owner, repo: repo.repo, excludeAttemptId: fixAttemptId });
      };
      const pickedPr = await pickOpenPr();
      let reuse: typeof pickedPr = null;
      let prFilesBefore: string[] = [];
      if (ghToken && base && pickedPr) {
        const head = await readOpenPullHead(ghToken, { owner: repo.owner, repo: repo.repo }, pickedPr.prNumber);
        if (head.open) {
          reuse = { ...pickedPr, branch: head.headRef };
          base = { branch: base.branch, sha: head.headSha };
          const { data: before } = await db.from('fix_attempts').select('files_changed').eq('id', pickedPr.attemptId).maybeSingle();
          const listed = (before as { files_changed?: unknown } | null)?.files_changed;
          prFilesBefore = Array.isArray(listed) ? listed.filter((p): p is string => typeof p === 'string') : [];
        }
      }
      if (ask && reuse?.prUrl.toLowerCase() !== ask.pr_url) {
        throw new Error('The pull request the changes were asked for is no longer this fix\'s open pull request. Nothing was pushed.');
      }
      const fullSpan = trace.span('context.full-files');
      // The known native error playbook (ADR 0086) comes out of the same
      // context budget as the files, at most a tenth, like the repo map.
      const fullContext = await assembleFullFileContext(db, log, {
        projectId: dispatch.project_id,
        report,
        repo,
        ghToken,
        baseSha: base?.sha ?? null,
        ragFiles: codeFiles,
        prFiles: prFilesBefore,
        maxFiles: others.length ? togetherMaxFiles(others.length + 1) : undefined,
        nativePlaybook: await nativePlaybookForReport(db, report, { quoteEvidence: true }),
      });
      // A retry on the bug's open pull request (MB-007): the files below are read at that pull request's head.
      const codeContext = reuse
        ? `Pull request #${reuse.prNumber} is open with an earlier try at this fix${prFilesBefore.length ? ` (${prFilesBefore.slice(0, 20).join(', ')})` : ''}. The files below are as that pull request has them, and your edits go on top. Keep what is right and undo what is wrong.\n\n${fullContext.text}`
        : fullContext.text;
      fullSpan.end({
        literals: fullContext.literals,
        shown: fullContext.outcomes.map((o) => `${o.shown}:${o.path}${o.reason ? ` (${o.reason})` : ''}`).slice(0, 20),
      });

      // Loop-closure: pull "past similar merged fixes" via the fix_corpus
      // RPC. This is the second retrieval signal — `match_codebase_files`
      // tells us "where in the code the bug probably lives", and
      // `match_fix_corpus` tells us "what diffs have worked for similar
      // bugs in this project's past". The latter is gold for in-context
      // learning: the model sees a real, validated diff for a real,
      // validated bug instead of having to reason from first principles.
      //
      // Best-effort: a failed corpus call must NOT block the fix. We
      // swallow + log; the model still gets the source-chunk context.
      const pastFixesSpan = trace.span('context.past-fixes');
      let pastFixesContext = '';
      try {
        const queryText = [
          report.summary as string | undefined,
          (report.user_intent as string | undefined) ?? undefined,
          (report.component as string | undefined) ?? undefined,
        ]
          .filter((s) => typeof s === 'string' && s.trim().length > 0)
          .join(' ');
        if (queryText.trim().length > 0) {
          const { createEmbedding } = await import('../_shared/embeddings.ts');
          const queryEmbedding = await createEmbedding(queryText, {
            projectId: dispatch.project_id,
            functionName: 'fix-worker',
            reportId: dispatch.report_id,
          });
          const { data: pastFixes } = await db.rpc('match_fix_corpus', {
            query_embedding: queryEmbedding,
            match_project: dispatch.project_id,
            match_count: 3,
          });
          const matched = (pastFixes ?? []) as Array<{
            id: string;
            bug_summary: string;
            fix_summary: string;
            rationale: string | null;
            files_changed: string[] | null;
            similarity: number;
          }>;
          // Floor at 0.55 — anything below is effectively unrelated and
          // the model treats it as noise, often anchoring on the wrong
          // file. Tuned against glot.it's first 30 indexed fixes.
          const relevant = matched.filter((m) => m.similarity >= 0.55);
          if (relevant.length > 0) {
            pastFixesContext = relevant
              .map(
                (m, i) =>
                  `### Past fix ${i + 1} (similarity ${m.similarity.toFixed(2)})
- Bug: ${m.bug_summary}
- Fix: ${m.fix_summary}
${m.rationale ? `- Rationale: ${m.rationale.slice(0, 600)}` : ''}
${
  Array.isArray(m.files_changed) && m.files_changed.length > 0
    ? `- Files touched: ${m.files_changed.slice(0, 10).join(', ')}`
    : ''
}`,
              )
              .join('\n\n');
          }
          pastFixesSpan.end({ matched: matched.length, used: relevant.length });
        } else {
          pastFixesSpan.end({ matched: 0, used: 0, reason: 'empty_query' });
        }
      } catch (err) {
        log.warn('fix_corpus retrieval failed (non-fatal)', {
          reportId: dispatch.report_id,
          err: err instanceof Error ? err.message : String(err),
        });
        pastFixesSpan.end({ error: String(err).slice(0, 200) });
      }

      ctxSpan.end({
        codeFileCount: codeFiles.length,
        contextFilesShown: fullContext.shownCount,
        repo: `${repo.owner}/${repo.repo}`,
      });

      // ---- 3b. Firecrawl auto-augment when local RAG is sparse OR
      //          the report has a poor prior judge score (a "stubborn" report).
      //          The whole block is best-effort: if Firecrawl is missing the key,
      //          rate-limited, or otherwise unhappy, the worker proceeds with
      //          local-only context. We persist the trace id + URLs onto
      //          fix_attempts so the Fixes page shows what the agent saw.
      const judgeScore = typeof report.judge_score === 'number' ? report.judge_score : null;
      const augmentReason: 'rag_sparse' | 'low_judge_score' | null =
        fullContext.shownCount < 3
          ? 'rag_sparse'
          : judgeScore !== null && judgeScore < 0.6
            ? 'low_judge_score'
            : null;

      let webSnippets: FirecrawlSearchResult[] = [];
      let augmentTraceId: string | null = null;
      // True when a web search would have helped but the project has not
      // opted in: the skip reason below then says how to turn it on.
      let webSearchOff = false;
      if (augmentReason) {
        try {
          // Only the report's error message, with URLs, IDs and long numbers
          // removed, goes to Firecrawl: never its summary or description
          // (ADR 0096). A report with no such error gets no web search. And
          // only on projects that opted in (known_issues_search_enabled).
          const symptom =
            knownIssueQuery({
              description: (report.description as string | null | undefined) ?? null,
              customMetadata: (report.custom_metadata as Record<string, unknown> | null | undefined) ?? null,
              consoleLogs: report.console_logs,
            }) ?? '';
          const searchEnabled = symptom.length > 0 && (await knownIssuesSearchEnabled(db, dispatch.project_id));
          webSearchOff = symptom.length > 0 && !searchEnabled;
          if (searchEnabled) {
            const augSpan = trace.span('fix.augment.firecrawl');
            webSnippets = await firecrawlSearch(db, dispatch.project_id, symptom, { limit: 3 });
            augSpan.end({ resultCount: webSnippets.length });
            if (webSnippets.length > 0) {
              augmentTraceId = trace.id;
              await db
                .from('fix_attempts')
                .update({
                  augment_trace_id: augmentTraceId,
                  augment_sources: webSnippets.map((s) => ({
                    url: s.url,
                    title: s.title,
                    snippet: s.snippet.slice(0, 240),
                  })),
                  augment_reason: augmentReason,
                })
                .eq('id', fixAttemptId);
            }
          }
        } catch (err) {
          // FIRECRAWL_NOT_CONFIGURED is expected on most projects — silent.
          // Other errors get logged but never fail the fix.
          const msg = err instanceof Error ? err.message : String(err);
          if (msg !== 'FIRECRAWL_NOT_CONFIGURED') {
            log.warn('Firecrawl augment failed (non-fatal)', {
              reportId: dispatch.report_id,
              reason: augmentReason,
              error: msg,
            });
          }
        }
      }

      // ---- 3c. Context floor gate -------------------------------------------
      // If BOTH the codebase RAG and the Firecrawl augment produced nothing,
      // we have no grounding for the LLM — calling it anyway produces a
      // "INVESTIGATION_NEEDED.md" stub PR (exactly what landed on glot.it
      // PRs #3/#4/#5). Short-circuit instead of burning a model call, and
      // surface the reason on the PDCA receipt so the user can act.
      // Gate on the files the model would actually see: a Sentry report whose
      // literal search found the emitting file is grounded even when RAG
      // returned nothing (indexing off, embedding key revoked).
      if (!driftDraft && fullContext.shownCount < MIN_RAG_CHUNKS && webSnippets.length === 0) {
        const codeReason =
          codeFiles.length > 0
            ? `None of the ${codeFiles.length} indexed file(s) matching this report could be read from ${repo.owner}/${repo.repo}` +
              `${base ? `@${base.branch}` : ''} (${fullContext.outcomes.map((o) => `${o.path}: ${o.reason ?? o.shown}`).join('; ').slice(0, 240)}). Re-index the repo, then retry.`
            : ragSkipReasonMessage(ragResult.reason, ragResult.detail);
        // Since #474 the web search is opt-in; say so instead of failing
        // silently where it used to fill the gap.
        const reason = webSearchOff ? `${codeReason} ${WEB_SEARCH_OFF_HINT}` : codeReason;
        // UW-IDX: when the index covers only part of the repository, say so; that is usually why.
        const gap = await codeMapGapFor(db, dispatch.project_id);
        const stored = gap ? `${reason} ${gap}` : reason;
        log.warn('Fix skipped: no grounding context available', {
          reportId: dispatch.report_id,
          codeFiles: codeFiles.length,
          contextFilesShown: fullContext.shownCount,
          webSnippets: webSnippets.length,
          minRagChunks: MIN_RAG_CHUNKS,
          ragReason: ragResult.reason,
          ragDetail: ragResult.detail ?? null,
        });
        // `embedding_failed` / `rpc_failed` are pipeline faults — a revoked
        // BYOK key, a missing migration — not "the codebase had nothing
        // relevant". Filing them as no_relevant_code (an EXPECTED category,
        // see EXPECTED_FAILURE_CATEGORIES) also kept them out of Sentry:
        // glot.it's embedding key 401'd for two months and every dispatch was
        // silently skipped with "couldn't find relevant code". The console
        // already renders context_assembly_failed as a retrieval-pipeline
        // error (deriveRecommendation.ts, dispatch-prerequisites.mdx).
        const failureCategory =
          ragResult.reason === 'embedding_failed' || ragResult.reason === 'rpc_failed'
            ? 'context_assembly_failed'
            : 'no_relevant_code';
        await completeAttempt(db, fixAttemptId, {
          status: 'skipped_no_context',
          error: stored,
          files_changed: [],
          failure_category: failureCategory,
        });
        await db
          .from('fix_dispatch_jobs')
          .update({
            status: 'skipped',
            error: stored,
            finished_at: new Date().toISOString(),
          })
          .eq('id', dispatch.id);
        await stampReportAutofixBlocked(db, dispatch.report_id, stored);
        await trace.end();
        return new Response(JSON.stringify({ ok: true, skipped: true, reason, fixAttemptId }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      // ---- 4. Resolve LLM key (BYOK first with multi-key failover) ----------
      // withAnthropicOrOpenAi tries the full Anthropic key pool first, then
      // falls back to the OpenAI pool. Quota/auth failures mark the exhausted
      // key and advance to the next one automatically (Phase 0 multi-key pool).

      // An unpinned MCP package (ADR 0101): the model cannot look a version up and
      // asked a person for one, so it gets npm's latest as a fact to pin.
      const pinPkg = unpinnedPackage(report);
      const pinTo = pinPkg ? await npmLatestVersion(pinPkg) : null;
      const pinnedReport = pinPkg && pinTo
        ? { ...report, description: `${(report.description as string | null | undefined) ?? ''}\n\nVersion to pin: npm's latest published version of ${pinPkg} is ${pinTo} (registry.npmjs.org, ${new Date().toISOString().slice(0, 10)}). Pin exactly this version.` }
        : report;
      // "Answer and try again": the person's answer to the last try's question (person-answer.ts).
      // An ask's words live on the ask, never on the job: put them where the prompt reads a person's text.
      if (ask) dispatch.dispatch_metadata = { ...(dispatch.dispatch_metadata as Record<string, unknown> | null), person_answer: { text: ask.body, at: '', by: '', kind: 'changes', continues: true, replaces: ask.pr_url } };
      const answerBlock = personAnswerBlock(dispatch.dispatch_metadata);
      const promptReport = answerBlock
        ? { ...pinnedReport, description: `${(pinnedReport.description as string | null | undefined) ?? ''}\n\n${answerBlock}` }
        : pinnedReport;
      const userPrompt = buildUserPrompt(
        promptReport,
        settings,
        codeContext,
        repo,
        webSnippets,
        inventoryAnchor,
        pastFixesContext,
        // Tokens plus the fixer context: tables the stack trace names, the
        // last fix's deploy state and open radar findings (≤ 4 KB in all).
        await loadFixRecipeBlock(db, dispatch.project_id, report),
        base ? { branch: base.branch, sha: base.sha } : null,
        fullContext.playbook,
      );

      // Resolve the fix-worker system prompt from `prompt_versions` (stage='fix').
      // Falls back to the hardcoded SYSTEM_PROMPT when no global or project row
      // exists (first boot before migration 20260422110000 runs, or when the
      // operator has deleted every fix-stage row). Wired here so operators can
      // A/B rewrite the senior-engineer rubric without redeploying. The output
      // contract (find/replace edits) belongs to the worker, not the A/B
      // prompt, so it is appended to whichever prompt is active.
      const fixPromptSelection = await getPromptForStage(db, dispatch.project_id, 'fix');
      // The shared writing rules (ADR 0084) on the prompt, a managed or
      // auto-tuned row included, so no prompt edit drops them; then the strict
      // output format, which stays the last instruction.
      const activeFixSystemPrompt = `${withPlainWriting(fixPromptSelection.promptTemplate ?? SYSTEM_PROMPT)}\n\n${FIX_OUTPUT_CONTRACT}`;
      const fixPromptVersion = fixPromptSelection.promptVersion;

      // ---- 5. Call LLM with structured output (multi-key failover) ----------
      const llmSpan = trace.span('llm.fix');
      const llmStart = Date.now();
      let usedModel = '';
      let inputTokens = 0;
      let outputTokens = 0;
      let usedKeySource: 'byok' | 'env' | null = null;

      // The Claude Code agent card's "Default model" (claude_default_model).
      // Retired ids (the column default claude-opus-4-1 included) resolve to
      // FIX_MODEL, so only a project that picked a current model changes;
      // a non-Claude id is ignored, the Anthropic call is first.
      const DEFAULT_ANTHROPIC_MODEL = fixModelFor(settings?.claude_default_model);
      const DEFAULT_OPENAI_MODEL = `openai/${FIX_FALLBACK}`;
      const MAX_OUTPUT_RETRIES = 2;

      /**
       * One structured fix generation, with the schema-violation retries.
       * `followUp` continues the conversation (the previous output as the
       * assistant turn, the feedback as a new user turn): the one retry after
       * edits failed to apply. Returns a Response when the attempt was blocked.
       * Tokens accumulate across calls and every successful call is logged, so
       * the auto-fix spend cap sees the retry too.
       */
      const generateFix = async (
        followUp: { previous: FixOutput; feedback: string } | null,
      ): Promise<FixOutput | Response> => {
        const turns: Array<{ role: 'user' | 'assistant'; content: string }> = [
          { role: 'user', content: userPrompt },
          ...(followUp
            ? [
                { role: 'assistant' as const, content: JSON.stringify(followUp.previous) },
                { role: 'user' as const, content: followUp.feedback },
              ]
            : []),
        ];
        let lastLlmErr: unknown = null;
        for (let attempt = 0; attempt <= MAX_OUTPUT_RETRIES; attempt++) {
          const callStart = Date.now();
          let callInputTokens = 0;
          let callOutputTokens = 0;
          // Prompt-cache reads and writes: the system prompt carries a cache
          // marker, so its write (1.25x) and later reads (0.1x) are real spend.
          let callCache: AnthropicCacheUsage = { cacheCreationInputTokens: null, cacheReadInputTokens: null };
          try {
            const { result, usedProvider, fallbackUsed: routeFallback } = await withAnthropicOrOpenAi(
              db,
              dispatch.project_id,
              async (anthropicResolved) => {
                usedModel = anthropicResolved.model ?? DEFAULT_ANTHROPIC_MODEL;
                usedKeySource = anthropicResolved.source;
                const { object, usage, providerMetadata } = await claudeGenerateObject({
                  apiKey: anthropicResolved.key,
                  model: usedModel,
                  schema: fixSchema,
                  effort: FIX_EFFORT,
                  // Whole files in, edits out; at medium effort a long
                  // generation needs more than the default per-call timeout.
                  timeoutMs: 300_000,
                  messages: [
                    {
                      role: 'system',
                      content: activeFixSystemPrompt,
                      experimental_providerMetadata: {
                        anthropic: { cacheControl: { type: 'ephemeral' } },
                      },
                    },
                    ...turns,
                  ],
                  // 8K of fix output plus room for adaptive thinking, which
                  // counts toward max_tokens on Sonnet 5.5.
                  maxTokens: 16_000,
                });
                callInputTokens = usage?.promptTokens ?? 0;
                callOutputTokens = usage?.completionTokens ?? 0;
                callCache = extractCacheUsage(providerMetadata);
                return object;
              },
              async (openaiResolved) => {
                const openaiKey = openaiResolved.key;
                const openaiBaseUrl = openaiResolved.baseUrl;
                const isOpenRouter = openaiBaseUrl?.includes('openrouter.ai') ?? false;
                usedModel = openaiResolved.model ?? (isOpenRouter ? DEFAULT_OPENAI_MODEL : FIX_FALLBACK);
                usedKeySource = openaiResolved.source;
                const openai = openAiProvider({
                  apiKey: openaiKey,
                  ...(openaiBaseUrl ? { baseURL: openaiBaseUrl } : {}),
                });
                const { object, usage, experimental_providerMetadata } = await generateObject({
                  model: openai(usedModel),
                  schema: fixSchema,
                  temperature: 0,
                  system: activeFixSystemPrompt,
                  messages: turns,
                  maxTokens: 8_000,
                });
                callInputTokens = usage?.promptTokens ?? 0;
                callOutputTokens = usage?.completionTokens ?? 0;
                // OpenAI / OpenRouter cached prompt tokens (inside promptTokens).
                callCache = extractCacheUsage(experimental_providerMetadata);
                return object;
              },
              { feature: 'fix-worker', tier: 'premium' },
            );
            inputTokens += callInputTokens;
            outputTokens += callOutputTokens;
            // The auto-fix spend cap sums llm_invocations rows for fix-worker.
            void logLlmInvocation(db, {
              projectId: dispatch.project_id,
              reportId: dispatch.report_id,
              functionName: 'fix-worker',
              stage: 'fix',
              primaryModel: DEFAULT_ANTHROPIC_MODEL,
              usedModel,
              fallbackUsed: routeFallback,
              fallbackReason: routeFallback ? `primary_unavailable (answered on ${usedProvider})` : null,
              status: 'success',
              latencyMs: Date.now() - callStart,
              inputTokens: callInputTokens,
              outputTokens: callOutputTokens,
              cacheCreationInputTokens: callCache.cacheCreationInputTokens,
              cacheReadInputTokens: callCache.cacheReadInputTokens,
              promptVersion: fixPromptVersion ?? null,
              keySource: usedKeySource,
              langfuseTraceId: trace.id,
            });
            return result;
          } catch (llmErr) {
            lastLlmErr = llmErr;
            if (NoObjectGeneratedError.isInstance(llmErr) && attempt < MAX_OUTPUT_RETRIES) {
              log.warn('Fix worker output validation failed — retrying', { attempt: attempt + 1 });
              continue;
            }
            // Over the monthly LLM budget: a state the owner set, not a crash.
            // Block the attempt with the reason (report shows autofix_blocked)
            // instead of the failure path that notifies the team.
            if (llmErr instanceof LlmBudgetExceededError) {
              llmSpan.end({ error: 'llm_budget_exceeded' });
              return await blockFixAttempt(db, trace, dispatch, fixAttemptId, llmErr.message, { files_changed: [] });
            }
            if (llmErr instanceof LlmFailoverError) {
              llmSpan.end({ error: llmErr.message });
              throw new Error(`LLM call failed: ${llmErr.message}`);
            }
            if (NoObjectGeneratedError.isInstance(llmErr)) {
              const cause = llmErr.cause as
                | { issues?: Array<{ path: (string | number)[]; message: string; code?: string }> }
                | undefined;
              log.warn('Fix worker structured-output schema violation', {
                dispatchId: dispatch.id,
                model: usedModel,
                modelResponse: (llmErr as { text?: string }).text?.slice(0, 800) ?? null,
                zodIssues:
                  cause?.issues?.slice(0, 5).map((i) => ({
                    path: i.path.join('.'),
                    code: i.code,
                    message: i.message,
                  })) ?? null,
              });
            }
            llmSpan.end({ error: String(llmErr).slice(0, 500) });
            throw new Error(`LLM call failed: ${String(llmErr).slice(0, 300)}`);
          }
        }
        throw new Error(
          `LLM call failed after ${MAX_OUTPUT_RETRIES + 1} attempts: ${String(lastLlmErr).slice(0, 200)}`,
        );
      };

      // A drift finding's fix is its draft, written unchanged: no model call (drift-fix.ts).
      const driftReads = new Map<string, BaseFileState>();
      const driftFix = async (): Promise<FixOutput | Response> => {
        usedModel = 'none (Mushi draft)';
        const stop = (why: string) => {
          llmSpan.end({ model: usedModel, inputTokens: 0, outputTokens: 0, latencyMs: Date.now() - llmStart });
          return blockFixAttempt(db, trace, dispatch, fixAttemptId, why.slice(0, 450), { files_changed: [], llm_model: usedModel });
        };
        // First: a removal plan no person confirmed on the Security page never starts.
        const unconfirmed = driftConfirmRefusal(report);
        if (unconfirmed) return await stop(unconfirmed);
        const sharedDb = await driftSharedDbRefusal(db, dispatch.project_id);
        if (sharedDb) return await stop(sharedDb);
        const notOwned = driftOwnershipRefusal(driftDraft!);
        if (notOwned) return await stop(notOwned);
        if (!ghToken || !base) return await stop('Mushi could not read the repo to place the migration file. Reconnect GitHub (Connect, GitHub), then press Fix it again.');
        const { data: prior } = await db.from('fix_attempts').select('summary, pr_state, pr_number').eq('report_id', dispatch.report_id).not('pr_number', 'is', null);
        const again = driftRetryBlock(driftDraft!, (prior ?? []) as Array<{ summary: string | null; pr_state: string | null; pr_number: number | null }>);
        if (again) return await stop(again);
        // Its migration file gets a new timestamp each time: on top of the open PR it would be there twice.
        if (reuse) return await stop(`Pull request #${reuse.prNumber} already holds a draft for this finding. Merge it, or close it and press Fix it again for a new draft.`);
        const { tree } = await fetchRepoTreeWithBranchFallback({ token: ghToken, owner: repo.owner, repo: repo.repo, branch: base.sha });
        if (tree.truncated) return await stop(`${repo.owner}/${repo.repo} is too large for GitHub to list in one read, so Mushi could not find its migrations folder. Add the draft from the Security page as a migration by hand.`);
        const blobs = (tree.tree ?? []).filter((e) => e.type === 'blob').map((e) => e.path);
        const targets = driftMigrationTargets(blobs, new Date());
        if (!targets) return await stop(`No migrations folder with versioned SQL files (like 20260101000000_name.sql) in ${repo.owner}/${repo.repo}. Add the draft from the Security page as a migration by hand.`);
        // READMEs that state the migration count (docs-stats style checks): read at the base, bump the ones that match.
        const readmes: Array<{ path: string; text: string }> = [];
        for (const path of readmePaths(blobs)) {
          const state = await fetchBaseFileState(ghToken, repo.owner, repo.repo, base.sha, path);
          driftReads.set(path, state);
          if (state.kind === 'exists') readmes.push({ path, text: state.contents });
        }
        const from = migrationFileCount(blobs, targets.primary);
        return driftFixOutput(driftDraft!, targets, { ...migrationCountEdits(readmes, from), from });
      };
      const firstFix = driftDraft ? await driftFix() : await generateFix(null);
      if (firstFix instanceof Response) return firstFix;
      let fix: FixOutput = firstFix;
      // The model found nothing to change (files: []): an honest "needs a
      // person", recorded as that verdict, never padded into a guard.
      const noChange = (f: FixOutput) =>
        recordNoChangeVerdict(db, trace, dispatch, fixAttemptId, requestedAgent, f, {
          llm_model: usedModel,
          llm_input_tokens: inputTokens,
          llm_output_tokens: outputTokens,
        }, report as ReportWords);
      if (fix.files.length === 0) {
        llmSpan.end({ model: usedModel, inputTokens, outputTokens, latencyMs: Date.now() - llmStart });
        return await noChange(fix);
      }

      // ---- 6. Validate scope + secrets, then the review gate -----------------
      // Scope and the token scan read what the model proposed; the secret scan
      // covers only text the model wrote (replace strings, new files), so a
      // token-shaped string already in a file never blocks an unrelated fix.
      validateFixProposal(fix, repo.pathGlobs, ownFixPaths(report));

      // The model flags its own low-confidence output with needsHumanReview.
      // PR #424 was a blind whole-file rewrite opened anyway. Fixes are now
      // find/replace edits anchored to the real file, so a flagged fix whose
      // edits apply cleanly opens as a DRAFT PR (never marked ready, labelled
      // needs-review, banner in the body) for a person to judge. A flagged fix
      // that cannot be applied to the real files is still stopped here.
      const reviewBlock = (f: FixOutput, reason: string) =>
        blockFixAttempt(db, trace, dispatch, fixAttemptId, reason.slice(0, 450), {
          files_changed: f.files.map((x) => x.path),
          lines_changed: proposalLineCount(f),
          summary: f.summary,
          rationale: f.rationale,
          llm_model: usedModel,
          llm_input_tokens: inputTokens,
          llm_output_tokens: outputTokens,
          review_passed: false,
        });
      const reviewFailedReason = (f: FixOutput) =>
        `review_failed: the fix model flagged its own change for human review. ${f.rationale}`;
      if (!fixReviewPassed(fix) && !(ghToken && base)) {
        llmSpan.end({ model: usedModel, inputTokens, outputTokens, latencyMs: Date.now() - llmStart });
        return await reviewBlock(fix, reviewFailedReason(fix));
      }

      // ---- 6a. Apply the edits to the files read at the base commit --------
      // Every path the fix touches is read at `base.sha` (context files were
      // already read there). Edits that do not match exactly once go back to
      // the model once with the precise error; a second failure stops the
      // attempt. A guess is never written.
      const baseStates = new Map<string, BaseFileState>([...fullContext.states, ...driftReads]);
      let materialized: ProposedFile[] | null = null;
      if (ghToken && base) {
        const readMissing = async (f: FixOutput) => {
          for (const entry of f.files) {
            if (!baseStates.has(entry.path)) {
              baseStates.set(entry.path, await fetchBaseFileState(ghToken, repo.owner, repo.repo, base.sha, entry.path));
            }
          }
        };
        await readMissing(fix);
        let applied = materializeFixFiles(fix.files, baseStates);
        if (applied.errors.length > 0) {
          log.warn('Fix edits did not apply — retrying once with the errors', {
            dispatchId: dispatch.id,
            errors: applied.errors.slice(0, 5),
          });
          const retried = await generateFix({ previous: fix, feedback: editRetryPrompt(applied.errors) });
          if (retried instanceof Response) return retried;
          fix = retried;
          validateFixProposal(fix, repo.pathGlobs, ownFixPaths(report));
          await readMissing(fix);
          applied = materializeFixFiles(fix.files, baseStates);
          if (applied.errors.length > 0) {
            llmSpan.end({ model: usedModel, inputTokens, outputTokens, latencyMs: Date.now() - llmStart });
            return await reviewBlock(
              fix,
              `review_failed: the fix's edits could not be applied to ${repo.owner}/${repo.repo}@${base.sha.slice(0, 7)} after one retry: ${applied.errors.join('; ')}`,
            );
          }
        }
        materialized = applied.files;
      }
      llmSpan.end({ model: usedModel, inputTokens, outputTokens, latencyMs: Date.now() - llmStart });

      // The retry may answer "nothing to change" too.
      if (fix.files.length === 0) return await noChange(fix);
      // The rationale becomes the PR's "what changed" and the commit body:
      // strip chat residue and count its AI tells (ADR 0084). Measure only:
      // no rewrite call, and it never throws.
      fix = { ...fix, rationale: (await guardProse(fix.rationale, { surface: 'fix_rationale', model: usedModel, promptVersion: fixPromptVersion, trace })).text };
      // A comment is not a fix: stop any proposal whose every changed line is
      // a comment or blank, flagged or not, before anything reaches GitHub.
      if (isCommentOnlyFix(fix.files)) {
        return await reviewBlock(
          fix,
          `review_failed: the proposed change only adds or removes comments, which is not a fix. ${fix.rationale}`,
        );
      }

      // ---- 6b. Circuit breaker on changed lines ----------------------------
      // Counted on the diff, not the file length: a two-line fix in a
      // 600-line file is two lines. Without a base (no GitHub access) the
      // proposal's own size stands in.
      const maxLines = (settings?.autofix_max_lines as number | undefined) ?? 200;
      const perFileLines = materialized
        ? materialized.map((f) => {
            const before = baseStates.get(f.path);
            return { path: f.path, lines: diffLineCount(before?.kind === 'exists' ? before.contents : null, f.contents) };
          })
        : fix.files.map((f) => ({ path: f.path, lines: entryLineCount(f) }));
      const totalLines = perFileLines.reduce((n, f) => n + f.lines, 0);
      const overCap = perFileLines.filter((f) => f.lines > maxLines);
      if (overCap.length > 0) {
        throw new Error(
          `Validation failed: ${overCap.map((f) => `${f.path}: ${f.lines} changed lines exceeds circuit breaker (${maxLines}).`).join(' ')}`,
        );
      }

      // ---- 6c. Spec-traceability gate (pre-PR) --------------------------------
      // Run the deterministic inventory contract checks before we open a PR.
      // Hard violations (JSON path deletion, etc.) surface as errors on the
      // fix_attempt so reviewers see them inline — they do NOT abort the PR
      // unless the diff is objectively regressive (errors[] non-empty).
      // Soft warnings land in spec_validation_warnings and render as the
      // amber "Spec N" badge in FixCard.
      let specValidationWarnings: Array<{ code: string; message: string; hint?: string }> = [];
      if (inventoryAnchor) {
        const specFiles = materialized ?? fix.files.map((f) => ({ path: f.path, contents: introducedText(f) }));
        const diffText: string | undefined = undefined; // edge runtime: no diff yet at this stage
        const specResult = validateEdgeSpec(inventoryAnchor as unknown as Parameters<typeof validateEdgeSpec>[0], specFiles, diffText);
        if (specResult.errors.length > 0) {
          // Hard violations — the generated fix demonstrably regresses the contract.
          // Persist them as warnings with an ERR_ prefix so reviewers know these
          // are gate failures that MUST be resolved before merging.
          for (const e of specResult.errors) {
            specValidationWarnings.push({ code: `ERR_${e.code}`, message: e.message, hint: e.hint });
          }
        }
        for (const w of specResult.warnings) {
          specValidationWarnings.push(w);
        }
        if (specValidationWarnings.length > 0) {
          await db
            .from('fix_attempts')
            .update({ spec_validation_warnings: specValidationWarnings })
            .eq('id', fixAttemptId)
            .then(() => undefined, () => undefined);
        }
      }

      // ---- 7. No GitHub access: keep the proposal, open nothing ------------
      if (!ghToken || !base || !materialized) {
        // Still record the LLM output so the user can copy/paste even without GH.
        const branch = generateFixBranchName(
          dispatch.report_id,
          (settings as Record<string, unknown> | null)?.fix_branch_template as string | null,
          (report as Record<string, unknown> | null)?.category as string | null,
        );
        await completeAttempt(db, fixAttemptId, {
          status: 'completed',
          branch,
          files_changed: fix.files.map((f) => f.path),
          lines_changed: totalLines,
          summary: fix.summary,
          rationale: fix.rationale,
          llm_model: usedModel,
          llm_input_tokens: inputTokens,
          llm_output_tokens: outputTokens,
          review_passed: fixReviewPassed(fix),
        });
        await db
          .from('fix_dispatch_jobs')
          .update({
            // Use a distinct terminal status so the UI can distinguish "fix
            // generated but blocked by missing GitHub App" from a genuine
            // success. The frontend maps this to an amber "setup required"
            // state rather than a green check.
            status: 'completed_no_pr',
            finished_at: new Date().toISOString(),
            error:
              'No GitHub App installed — fix generated but not pushed. Install the GitHub App in Repo → Connect repo to enable auto-PRs.',
          })
          .eq('id', dispatch.id);
        await stampReportAutofixBlocked(
          db,
          dispatch.report_id,
          'Fix generated but not pushed — no GitHub App installed. Connect the repo to enable auto-PRs.',
        );
        await trace.end();
        return new Response(JSON.stringify({ ok: true, fixAttemptId, prUrl: null, blockedSetup: true }), {
          status: 200,
        });
      }

      // ---- 7b. Blind-write guard ---------------------------------------------
      // The patched files are full contents built from what the base commit
      // holds. A file we could not read never got this far; a patch that
      // deletes most of a file is still a rewrite and is dropped unless the
      // report asked for one.
      const fileAssessment = assessFixFiles(materialized, baseStates, {
        allowRewrite: reportRequestsRewrite([
          report.description as string | undefined,
          report.summary as string | undefined,
          report.user_intent as string | undefined,
        ]),
      });
      if (fileAssessment.blockReason) {
        return await blockFixAttempt(db, trace, dispatch, fixAttemptId, fileAssessment.blockReason, {
          files_changed: fix.files.map((f) => f.path),
          lines_changed: totalLines,
          summary: fix.summary,
          rationale: fix.rationale,
          llm_model: usedModel,
          llm_input_tokens: inputTokens,
          llm_output_tokens: outputTokens,
          review_passed: fixReviewPassed(fix),
        });
      }
      const prFiles = fileAssessment.kept;
      // Real diff size (+added −deleted) against the base we just read, not the
      // new file's length — matches the "+a −d" GitHub shows on the PR.
      const prLines = fixDiffLineCount(prFiles, baseStates);
      for (const d of fileAssessment.dropped) {
        specValidationWarnings.push({
          code: 'FILE_DROPPED',
          message: `${d.path} was not written: ${d.reason}.`,
        });
      }

      // ---- 7c. Size guard (ADR 0075 §6) ------------------------------------
      // A draft over the bar (_shared/fix-size-guard.ts) opens no PR: the
      // attempt fails with a plan to split it, kept in its error.
      const sizeVerdict = decideFixSize(
        prFiles.map((f) => {
          const before = baseStates.get(f.path);
          return { path: f.path, lines: diffLineCount(before?.kind === 'exists' ? before.contents : null, f.contents) };
        }),
      );
      if (!sizeVerdict.ok) {
        return await blockFixAttempt(db, trace, dispatch, fixAttemptId, sizeVerdict.error.slice(0, 2000), {
          files_changed: prFiles.map((f) => f.path),
          lines_changed: prLines,
          summary: fix.summary,
          rationale: fix.rationale,
          llm_model: usedModel,
          llm_input_tokens: inputTokens,
          llm_output_tokens: outputTokens,
          review_passed: fixReviewPassed(fix),
        });
      }

      // ---- 7d. One PR per bug (ADR 0075 §6, _shared/fix-pr-reuse.ts) --------
      // A retry for a report whose PR is still open pushes a new commit to
      // that PR's branch (old long names included) instead of opening
      // another. Otherwise the branch is the short `mushi/fix-<6>`.
      const prSpan = trace.span('github.pr');
      // The edits were written on the PR found before the model ran: if that changed, they do not fit.
      if ((await pickOpenPr())?.prUrl !== pickedPr?.prUrl) {
        throw new Error("This report's pull request was opened or closed while Mushi was writing this fix. Nothing was pushed; try again.");
      }
      const prBranch =
        reuse?.branch ??
        generateFixBranchName(
          dispatch.report_id,
          (settings as Record<string, unknown> | null)?.fix_branch_template as string | null,
          (report as Record<string, unknown> | null)?.category as string | null,
          null,
          await fixBranchesOfOtherReports(db, dispatch.project_id, dispatch.report_id),
        );
      const prTitle = fix.summary;
      // Marked AI-generated (EU AI Act Art. 50): a first line here, a label and a commit trailer below.
      const prBody = withAiGeneratedLine(buildPrBody({ ...fix, files: prFiles }, dispatch.report_id, ((leadReport as Record<string, unknown> | null)?.summary as string | null) ?? null, togetherIds.map((id) => ({ id, summary: togetherSummaries.get(id) ?? null }))));
      // One commit with every file, its tree built from the commit the edits
      // were applied to: the open PR's head, or the base branch.
      const commit = await commitFixToBranch({
        token: ghToken,
        owner: repo.owner,
        repo: repo.repo,
        branch: prBranch,
        baseSha: base.sha,
        message: withAiGeneratedTrailer(
          formatFixCommitMessage(
            fix.summary,
            dispatch.report_id,
            (report as Record<string, unknown> | null)?.category as string | null,
            // `Fixes <SHORT-ID>` for Sentry-linked reports (sentry-resolve-back.ts).
            sentryFixesTrailers(await sentryShortIdsForReport(db, dispatch.project_id, dispatch.report_id)),
            fix.rationale,
          ),
          usedModel,
        ),
        files: prFiles,
        continues: reuse !== null,
      });
      const labels = withAiGeneratedLabel(fixReviewPassed(fix) ? ['mushi-autofix'] : ['mushi-autofix', 'needs-review']);
      // A retry updates the bug's PR by number (no POST /pulls, so a PR a
      // person's token opened is reused too). When that PR closed meanwhile,
      // or for a first try, the branch gets a PR the usual way.
      const refreshed = reuse
        ? await refreshOpenPullRequest(ghToken, { owner: repo.owner, repo: repo.repo }, reuse.prNumber, {
            append: `### Added by a Mushi retry (AI-generated)\n\n${fix.summary}\n\n${prFiles.map((f) => `- \`${f.path}\``).join('\n')}`,
            labels,
          })
        : ({ open: false } as const);
      const opened = refreshed.open
        ? { url: refreshed.url, number: refreshed.number }
        : await openPullRequestForBranch(
            {
              token: ghToken,
              owner: repo.owner,
              repo: repo.repo,
              base: base.branch,
              branch: prBranch,
              title: prTitle,
              body: prBody,
              labels,
              // Always a draft: host CI runs only once the AI review says
              // "merge" (agent-pr-review readies it; ADR 0047). A fix the model
              // flagged stays a draft even then: CI and merge wait for a person.
              markReady: false,
              // An already-open PR for this branch is reused when its head is
              // the commit just pushed.
              headSha: commit.commitSha,
            },
            {
              info: (msg, ctx) => log.info(msg, ctx as Record<string, unknown>),
              warn: (msg, ctx) => log.warn(msg, ctx as Record<string, unknown>),
            },
          );
      const prResult = { url: opened.url, number: opened.number, branch: prBranch, commitSha: commit.commitSha };
      prSpan.end({ prUrl: prResult.url, reused: refreshed.open });
      // ADR 0030: one spelling per PR. GitHub's html_url keeps the owner and
      // repo's case; stored as is it would dodge uq_fix_attempts_pr_url and
      // the review gate's lookups.
      const prUrl = canonicalPrUrl(prResult.url) ?? prResult.url;
      const reusedPr =
        reuse && (canonicalPrUrl(reuse.prUrl) ?? reuse.prUrl).toLowerCase() === prUrl.toLowerCase() ? reuse : null;
      if (reusedPr) {
        // This attempt owns the PR now: the older row lets go of pr_url
        // first (it is unique).
        const moved = await transferFixPr(db as unknown as FixPrTransferDb, {
          fromAttemptId: reusedPr.attemptId,
          toAttemptId: fixAttemptId,
          now: new Date(),
        });
        if (!moved.ok) {
          throw new Error(`The new commit is on PR #${prResult.number}, but the PR could not be moved to this attempt: ${moved.error}`);
        }
        log.info('fix retry pushed to the open PR of the same bug', { fixAttemptId, prUrl, from: reusedPr.attemptId });
      }

      // ---- 8. Persist + cleanup --------------------------------------------
      await completeAttempt(db, fixAttemptId, {
        status: 'completed',
        branch: prResult.branch,
        pr_url: prUrl,
        pr_number: prResult.number,
        commit_sha: prResult.commitSha,
        files_changed: [...new Set([...prFilesBefore, ...prFiles.map((f) => f.path)])],
        lines_changed: prLines,
        summary: fix.summary,
        rationale: fix.rationale,
        llm_model: usedModel,
        llm_input_tokens: inputTokens,
        llm_output_tokens: outputTokens,
        review_passed: fixReviewPassed(fix),
        ...(specValidationWarnings.length > 0
          ? { spec_validation_warnings: specValidationWarnings }
          : {}),
      });
      if (ask) await finishAsk(db, ask.id, { fixAttemptId, headSha: prResult.commitSha });
      // Any other open PR of this bug in the same repo is closed with a link
      // to this one (one PR per bug). Never throws.
      await supersedeOlderFixPrs(db, {
        token: ghToken,
        projectId: dispatch.project_id,
        reportId: dispatch.report_id,
        keep: { attemptId: fixAttemptId, prUrl, prNumber: prResult.number },
      });
      // The draft waits for this review before its CI runs (ADR 0047).
      // Never throws; a failed enqueue leaves a draft a person can ready.
      const reviewQueued = await enqueueFixReview(db, {
        fixAttemptId,
        projectId: dispatch.project_id,
        reportId: dispatch.report_id,
        prUrl,
      });
      if (!reviewQueued.queued) {
        log.warn('AI review not queued for the fix PR (non-fatal)', { fixAttemptId, err: reviewQueued.error });
      }

      await db
        .from('fix_dispatch_jobs')
        .update({
          status: 'completed',
          pr_url: prUrl,
          finished_at: new Date().toISOString(),
        })
        .eq('id', dispatch.id);

      await db
        .from('reports')
        .update({
          fix_branch: prResult.branch,
          fix_pr_url: prUrl,
          status: 'fixing',
          // Clear any stale autofix_blocked stamp from a prior skipped/failed
          // attempt — this attempt made it through.
          processing_error: null,
        })
        .eq('id', dispatch.report_id)
        .eq('project_id', dispatch.project_id);

      const previousReportStatus =
        typeof (report as Record<string, unknown> | null)?.status === 'string'
          ? ((report as Record<string, unknown>).status as string)
          : null;
      const reporterTokenHash =
        typeof (report as Record<string, unknown> | null)?.reporter_token_hash === 'string'
          ? ((report as Record<string, unknown>).reporter_token_hash as string)
          : null;

      if (reporterTokenHash) {
        void notifyReportStatusTransition(db, {
          projectId: dispatch.project_id,
          reportId: dispatch.report_id,
          reporterTokenHash,
          previousStatus: previousReportStatus,
          newStatus: 'fixing',
        }).catch((e) =>
          log.warn('Reporter notification failed', { reportId: dispatch.report_id, err: String(e) }),
        );
      }
      // A combined fix (ADR 0111): every other report goes to Fixing with this PR, and its reporter hears it.
      if (togetherIds.length) {
        await moveCombinedReportsToFixing(db, fixAttemptId, { url: prUrl, branch: prResult.branch }, (n) =>
          notifyReportStatusTransition(db, n).catch((e) => log.warn('Reporter notification failed', { reportId: n.reportId, err: String(e) })),
        );
      }

      // Loop-closure: fan out `fix.proposed` to every project plugin so the
      // outbound bridges (plugin-jira, plugin-linear, plugin-github-issues,
      // plugin-slack, etc.) can post the draft PR link back to whatever
      // tracker raised the original ticket. Without this dispatch, the only
      // call site of `fix.proposed` is the manual `PATCH /v1/admin/fixes/:id`
      // endpoint — which the admin UI never invokes — so plugins receive
      // nothing for auto-worker fixes (the 99% path).
      dispatchPluginEventDetached(db, dispatch.project_id, 'fix.proposed', {
        report: { id: dispatch.report_id },
        fix: {
          id: fixAttemptId,
          agent: 'mushi-fix-worker',
          branch: prResult.branch,
          prUrl,
          commitSha: prResult.commitSha,
          summary: fix.summary,
        },
      }).catch((e) =>
        log.warn('Plugin dispatch failed', { event: 'fix.proposed', err: String(e) }),
      );

      // Team channels (Slack thread / Discord / Teams): the draft-PR link,
      // threaded onto the report's original Slack card when one exists.
      void notifyTeamFixEvent(db, dispatch.project_id, dispatch.report_id, 'fix_pr_opened', {
        prUrl,
        prNumber: prResult.number,
        branch: prResult.branch,
      }).catch((e) =>
        log.warn('Team fix notification failed', { event: 'fix_pr_opened', err: String(e) }),
      );

      // Loop-closure (deferred-6): multi-repo coordination. If the project
      // has >1 repos AND the RAG retrieval pulled in code from outside the
      // primary repo's path globs, the fix we just opened is almost
      // certainly incomplete — a frontend-only PR for a bug that also
      // needs a backend change is going to fail CI and confuse the
      // reviewer. We attach a `coordination_id` to this attempt and post
      // a cross-link comment on the PR pointing at the sibling repos that
      // probably need parallel changes. The actual fan-out (one
      // FixOrchestrator per repo) lives in `@mushi-mushi/agents`'s
      // MultiRepoFixOrchestrator and is the next-cluster work; the
      // groundwork here makes that fan-out a *new fix_dispatch_jobs row
      // per matched repo* away. Best-effort — never blocks the success
      // path.
      // Only a primary dispatch fans out. A sibling job (it carries the
      // parent's coordination_id) fanning out again would queue a job for
      // the original repo, which fans out again — an endless ping-pong.
      try {
        if (isSiblingDispatch(dispatch)) {
          log.info('sibling dispatch: cross-repo fan-out skipped', { dispatchId: dispatch.id });
        } else await markCrossRepoSpan(db, ghToken, log, {
          projectId: dispatch.project_id,
          reportId: dispatch.report_id,
          fixAttemptId,
          primaryRepo: repo,
          codeFiles,
          prUrl,
          prNumber: prResult.number,
        });
      } catch (err) {
        log.warn('cross-repo span check failed (non-fatal)', {
          fixAttemptId,
          err: err instanceof Error ? err.message : String(err),
        });
      }

      // Spec-traceability: enqueue a targeted post-PR synthetic probe
      // against the action this fix was meant to repair. We write a marker
      // `synthetic_runs` row with status='skipped' so the synthetic-monitor
      // cron picks it up on the next tick and re-runs the full assertion
      // chain against the inventory's expected_outcome contract. Without
      // this, the only verification path is the 15-minute reconciler — far
      // too slow to catch a regression before reviewers merge the PR.
      if (inventoryAnchor?.actionNodeId) {
        await db
          .from('synthetic_runs')
          .insert({
            project_id: dispatch.project_id,
            action_node_id: inventoryAnchor.actionNodeId,
            status: 'skipped',
            error_message: 'queued_post_pr',
            step_results: {
              trigger: 'post_pr',
              fix_attempt_id: fixAttemptId,
              report_id: dispatch.report_id,
              pr_url: prUrl,
              queued_at: new Date().toISOString(),
            },
          })
          .then(
            () => undefined,
            (err: unknown) => {
              log.warn('post_pr synthetic_runs insert failed (non-fatal)', {
                fixAttemptId,
                err: String(err),
              });
            },
          );
      }

      // Bill the project for the fix attempt — one usage_event per draft PR
      // we successfully open. The aggregator pushes these to Stripe Meter
      // Events on the next 5-min cron tick. We never block the response on
      // a usage-log failure — billing is best-effort vs. user-facing latency.
      {
        const { error: usageErr } = await db.from('usage_events').insert({
          project_id: dispatch.project_id,
          event_name: 'fixes_attempted',
          quantity: 1,
          metadata: {
            fix_attempt_id: fixAttemptId,
            report_id: dispatch.report_id,
            pr_url: prUrl,
            pr_number: prResult.number,
          },
        });
        if (usageErr) {
          log.warn('usage_events fixes_attempted insert failed (non-fatal)', {
            err: usageErr.message,
            projectId: dispatch.project_id,
          });
        }
      }

      await trace.end();

      return new Response(
        JSON.stringify({
          ok: true,
          fixAttemptId,
          prUrl,
          branch: prResult.branch,
          langfuseTraceId: trace.id,
        }),
        { status: 200 },
      );
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      const failureCategory = categorizeFailure(err, errMsg);
      // MUSHI-MUSHI-SERVER-8: expected guardrail outcomes (the agent produced
      // something we deliberately rejected — out-of-scope file, oversized diff,
      // token-shaped string — or hit a transient quota) are NOT server bugs.
      // They are the PDCA loop working as designed and are already recorded on
      // the fix_attempt + dispatch row and surfaced on the admin Fixes page +
      // the `fix.failed` plugin event below. Logging them via `log.error`
      // re-emits them to Sentry (logger.ts forwards error/fatal), which pages
      // on-call for "Fix worker failed" on every scope_blocked. Log these at
      // `warn` so they stay in structured logs without tripping the Sentry
      // error pipeline; genuine infra failures (GitHub/sandbox/LLM/unknown)
      // still escalate as errors.
      const logFields = {
        dispatchId: dispatch.id,
        err: errMsg,
        failureCategory,
      };
      if (EXPECTED_FAILURE_CATEGORIES.has(failureCategory)) {
        log.warn('Fix worker stopped by guardrail', logFields);
      } else if (failureCategory === 'cursor_api_error' && isCursorKeyLimitError(errMsg)) {
        // The Cursor account ran out of usage: an account state, shown on the
        // fix and the spend-down card and retried on another key by
        // spend-down, not a server bug. 47 of the 59 "Fix worker failed"
        // events by 2026-10-23 (MUSHI-MUSHI-SERVER-28).
        log.warn('Fix worker stopped: Cursor account out of usage', logFields);
      } else if (isChosenAccountRefusal(errMsg)) {
        // The account a person chose cannot pay: shown on the fix, and they choose again.
        log.warn('Fix worker stopped: the chosen Cursor account cannot pay', logFields);
      } else if (failureCategory === 'cursor_api_error' && isSpendDownPinnedKeyUnavailable(errMsg)) {
        // The key spend-down pinned was already unusable. The next tick pins
        // another key and sends this report again. Not a server bug.
        log.warn('Fix worker stopped: spend-down key is not usable', logFields);
      } else {
        log.error('Fix worker failed', logFields);
      }

      // A Cursor dispatch that failed still names the key Cursor answered for,
      // so "who paid" reads back on failed attempts too.
      const cloudPayer = cursorPayerOfError(err);
      await db
        .from('fix_attempts')
        .update({
          status: 'failed',
          error: errMsg.slice(0, 1000),
          failure_category: failureCategory,
          completed_at: new Date().toISOString(),
          ...(cloudPayer ? { external_agent_ref: { kind: 'cursor_cloud', ...cloudPayer } } : {}),
        })
        .eq('id', fixAttemptId);

      await failDispatch(db, dispatch.id, errMsg, dispatch.report_id);

      // Loop-closure: notify plugins so triagers see "agent tried and gave
      // up" in Slack/Jira/Sentry rather than the report sitting silently in
      // 'classified' forever. Same rationale as the success-path
      // fix.proposed dispatch above.
      dispatchPluginEventDetached(db, dispatch.project_id, 'fix.failed', {
        report: { id: dispatch.report_id },
        fix: {
          id: fixAttemptId,
          agent: 'mushi-fix-worker',
          error: errMsg.slice(0, 500),
          failureCategory,
        },
      }).catch((e) => log.warn('Plugin dispatch failed', { event: 'fix.failed', err: String(e) }));

      void notifyTeamFixEvent(db, dispatch.project_id, dispatch.report_id, 'fix_failed', {
        error: errMsg.slice(0, 500),
        failureCategory,
      }).catch((e) =>
        log.warn('Team fix notification failed', { event: 'fix_failed', err: String(e) }),
      );

      await trace.end();

      return safeErrorResponse({ status: 500 });
    }
  }),
);

// ============================================================================
// Helpers
// ============================================================================

/**
 * Failure categories that represent an EXPECTED, recoverable outcome of the
 * PDCA loop rather than a server bug:
 *
 *   - scope_blocked       — the LLM proposed a file outside the repo's
 *                           configured scope; the validation gate caught it.
 *   - validation_rejected — a single file exceeded the circuit-breaker line cap.
 *   - spec_violation      — token-shaped string / inventory-contract violation.
 *   - no_relevant_code    — RAG + Firecrawl produced no grounding context.
 *   - llm_rate_limit      — transient provider quota / 429.
 *
 * Each is already persisted on `fix_attempts.failure_category`, surfaced on the
 * admin Fixes page, and fanned out via the `fix.failed` plugin event. They must
 * NOT be re-emitted as Sentry errors (see the catch block + logger.ts), or the
 * fix-worker pages on-call every time a guardrail does its job
 * (MUSHI-MUSHI-SERVER-8). Anything NOT in this set (github_*, sandbox_*,
 * llm_other_error, context_assembly_failed, unknown, …) is treated as a real
 * failure and still logged at `error` → Sentry.
 */
const EXPECTED_FAILURE_CATEGORIES = new Set<string>([
  'scope_blocked',
  'validation_rejected',
  'spec_violation',
  'no_relevant_code',
  'llm_rate_limit',
  'branch_naming',
  // Model returned unparseable JSON or failed Zod validation (e.g. literal
  // "placeholder" stubs). Guardrail working as designed — not a server bug.
  'llm_no_object',
  'llm_invalid_json',
]);

/**
 * Best-effort mapping from a thrown error to one of the
 * fix_attempts.failure_category enum values. NULL is returned only when no
 * pattern matches — `unknown` is reserved for "we tried and the categorizer
 * didn't recognise it" so the operator can grep for "unknown" in the
 * FixSummaryRow tile and decide whether to expand this list.
 *
 * Pattern order matters: more-specific HTTP / vendor codes are checked
 * before generic substrings ("Validation failed:" before "failed").
 */
function categorizeFailure(err: unknown, msg: string): string {
  const m = (msg || '').toLowerCase();
  // Pinned spend-down key was already unusable. Same retry as a usage limit
  // (reportsToRetryAfterKeyLimit), and not a Sentry error.
  if (isSpendDownPinnedKeyUnavailable(msg)) return 'cursor_api_error';
  if (isChosenAccountRefusal(msg)) return 'cursor_api_error';
  // AI-SDK structured-output failures — we throw `LLM call failed: …` and
  // the inner error name is in the message.
  if (m.includes('noobjectgeneratederror') || m.includes('no_object')) return 'llm_no_object';
  if (m.includes('aijsonparseerror') || m.includes('jsonparseerror')) return 'llm_invalid_json';
  if (m.includes('rate limit') || m.includes('rate_limit') || m.includes('429')) return 'llm_rate_limit';
  // Validation gates — thrown by us, not the model.
  if (m.startsWith('validation failed:')) {
    if (m.includes('outside scope')) return 'scope_blocked';
    if (m.includes('exceeds circuit breaker')) return 'validation_rejected';
    if (m.includes('token-shaped')) return 'spec_violation';
    return 'validation_rejected';
  }
  if (m.includes('does not match required pattern') && m.includes('branch name')) {
    return 'branch_naming';
  }
  // Spec/inventory checker (validateAgainstSpec).
  if (m.includes('spec violation') || m.includes('inventory contract')) return 'spec_violation';
  // Sandbox lifecycle — these can come from agents/sandbox or claude code adapters.
  if (m.includes('sandbox') && m.includes('timeout')) return 'sandbox_timeout';
  if (m.includes('sandbox')) return 'sandbox_error';
  // Cursor Cloud (agent-adapters.ts / cursor-cloud.ts). CursorApiError
  // messages start with "Cursor API <status> <code>:"; the key-missing
  // pre-flight says "Cursor API key not configured".
  if (m.includes('cursor api') || m.includes('cursor run') || m.includes('cursor agent')) {
    if (m.includes('invalid_model') || m.includes('invalid model')) return 'cursor_invalid_model';
    if (m.includes('validation_error')) return 'cursor_validation_error';
    return 'cursor_api_error';
  }
  // GitHub REST surface — every PR-creation path goes through Octokit and
  // throws a `Request failed with status code 4xx` Error.
  if (m.includes('github') || m.includes('octokit') || m.includes('pull_request')) {
    if (m.includes('403')) return 'github_403';
    if (m.includes('404')) return 'github_404';
    if (m.includes('422')) return 'github_422';
    return 'github_other_error';
  }
  // Context-floor gate / RAG.
  if (m.includes('skipped_no_context') || m.includes('no grounding context')) return 'no_relevant_code';
  if (m.includes('context assembly') || m.includes('rag failed')) return 'context_assembly_failed';
  // LLM call failed but we couldn't pattern-match the kind.
  if (m.startsWith('llm call failed') || m.includes('anthropic') || m.includes('openai')) {
    return 'llm_other_error';
  }
  return 'unknown';
}

/**
 * Loop-closure (deferred-6): when a project has multiple repos, detect
 * which OTHER repos the RAG-retrieved code lives in and:
 *
 *   1. Create (or attach to) a `fix_coordinations` row so the admin UI
 *      and the agents-package multi-repo orchestrator can group sibling
 *      attempts.
 *   2. Post a cross-link comment on the PR we just opened with a list
 *      of the sibling repos that probably need parallel changes.
 *   3. Insert a child `fix_dispatch_jobs` row per matched sibling repo
 *      so the worker re-fires for that repo on the next sweeper tick.
 *      The child carries `coordination_id` + a `target_repo_id` hint so
 *      the worker can constrain its scopeDirectory accordingly.
 *
 * Idempotency: skip if the parent attempt already has a `coordination_id`
 * (re-runs of the same dispatch don't multiply child jobs).
 */
async function markCrossRepoSpan(
  db: ReturnType<typeof getServiceClient>,
  ghToken: string,
  log: Logger,
  args: {
    projectId: string;
    reportId: string;
    fixAttemptId: string;
    primaryRepo: ResolvedRepo;
    codeFiles: Array<{ filePath: string }>;
    prUrl: string;
    prNumber: number;
  },
): Promise<void> {
  const { projectId, reportId, fixAttemptId, primaryRepo, codeFiles, prUrl, prNumber } = args;
  if (codeFiles.length === 0) return;

  // Pull every project repo. Single-repo projects bail immediately.
  const { data: allRepos } = await db
    .from('project_repos')
    .select('id, repo_url, default_branch, path_globs, is_primary')
    .eq('project_id', projectId);
  const repos = (allRepos ?? []) as Array<{
    id: string;
    repo_url: string;
    default_branch: string | null;
    path_globs: string[] | null;
    is_primary: boolean;
  }>;
  if (repos.length <= 1) return;

  // Match each RAG file against each repo's path_globs. A file matches a
  // repo when ANY of its globs is a prefix of the file path (we use the
  // simple prefix match the existing scopeDirectory check uses, which
  // matches what the indexer writes).
  const fileMatchByRepo = new Map<string, Set<string>>();
  for (const r of repos) {
    fileMatchByRepo.set(r.id, new Set());
  }
  for (const f of codeFiles) {
    const path = f.filePath.replace(/\\/g, '/');
    for (const r of repos) {
      const globs = r.path_globs ?? [];
      if (globs.length === 0) {
        // No globs configured → treat as "matches everything" only for
        // the primary, otherwise we'd lump every file into every repo.
        if (r.is_primary) fileMatchByRepo.get(r.id)!.add(path);
        continue;
      }
      for (const g of globs) {
        const root = g.replace(/\/\*\*?$/, '').replace(/^\.?\//, '');
        if (root.length === 0 || path.startsWith(root)) {
          fileMatchByRepo.get(r.id)!.add(path);
          break;
        }
      }
    }
  }

  const primaryRepoRow = repos.find((r) => {
    const parsed = parseGithubUrl(r.repo_url);
    return parsed?.owner === primaryRepo.owner && parsed?.repo === primaryRepo.repo;
  });
  const siblings = repos.filter(
    (r) =>
      r.id !== primaryRepoRow?.id &&
      (fileMatchByRepo.get(r.id)?.size ?? 0) > 0,
  );

  if (siblings.length === 0) return;

  // Bail if this attempt is already coordinated (idempotency under
  // webhook re-deliveries / manual retriggers).
  const { data: existingAttempt } = await db
    .from('fix_attempts')
    .select('coordination_id')
    .eq('id', fixAttemptId)
    .maybeSingle();
  if (existingAttempt?.coordination_id) return;

  // Create (or fetch) the coordination row.
  const { data: coord, error: coordErr } = await db
    .from('fix_coordinations')
    .insert({
      project_id: projectId,
      report_id: reportId,
      status: 'in_progress',
      plan: {
        primary_repo_id: primaryRepoRow?.id ?? null,
        primary_pr_url: prUrl,
        sibling_repo_ids: siblings.map((s) => s.id),
        sibling_repo_urls: siblings.map((s) => s.repo_url),
        rag_files_seen: codeFiles.map((f) => f.filePath).slice(0, 50),
      },
    })
    .select('id')
    .single();
  if (coordErr || !coord) {
    log.warn('fix_coordinations insert failed (non-fatal)', {
      fixAttemptId,
      err: coordErr?.message,
    });
    return;
  }

  await db
    .from('fix_attempts')
    .update({ coordination_id: coord.id })
    .eq('id', fixAttemptId);

  // Fan out a child fix_dispatch_jobs per sibling. Each carries the
  // coordination_id so the multi-repo worker (or a future fan-out
  // sweeper) groups them; `target_repo_id` is a metadata hint stored
  // in `dispatch_metadata` JSONB so the column doesn't need to exist.
  // `skill` used to be 'fix', which fix_dispatch_jobs_skill_check rejects: no
  // sibling dispatch was ever created, and the failure was logged as
  // non-fatal. Sibling dispatches are started by Mushi, not a person, so they
  // carry no 'manual' trigger and stay under the auto-fix caps.
  const siblingFailures: string[] = [];
  for (const sib of siblings) {
    const { error: dispatchErr } = await db.from('fix_dispatch_jobs').insert(
      siblingDispatchRow({
        projectId,
        reportId,
        coordinationId: coord.id,
        sibling: sib,
        prUrl,
        siblingCount: siblings.length,
      }),
    );
    if (dispatchErr) {
      siblingFailures.push(`${sib.repo_url}: ${dispatchErr.message}`);
      log.error('sibling dispatch insert failed', {
        siblingRepoId: sib.id,
        err: dispatchErr.message,
      });
    }
  }
  if (siblingFailures.length > 0) {
    reportError(new Error(`cross-repo sibling dispatch failed: ${siblingFailures.join('; ')}`), {
      tags: { function: 'fix-worker', stage: 'sibling_dispatch' },
    });
  }

  // Post a cross-link comment on the primary PR — the reviewer needs to
  // know "this is half the change". GitHub Issues API works for PRs.
  if (primaryRepoRow) {
    const body = [
      `**Mushi: cross-repo coordination**`,
      ``,
      `This bug appears to span multiple repos in this project. Sibling fixes have been queued for:`,
      ``,
      ...siblings.map(
        (s) =>
          `- \`${s.repo_url}\` (${fileMatchByRepo.get(s.id)?.size ?? 0} matched file${fileMatchByRepo.get(s.id)?.size === 1 ? '' : 's'})`,
      ),
      ``,
      `Coordination id: \`${coord.id}\` — track sibling PRs on the [Repo page](/repo).`,
      ``,
      `_Generated by mushi-mushi/fix-worker. Sibling fixes will appear as separate PRs on the linked repos within a few minutes; do not merge this PR until they're ready (or merge as a coordinated batch)._`,
    ].join('\n');
    try {
      await fetch(
        `https://api.github.com/repos/${primaryRepo.owner}/${primaryRepo.repo}/issues/${prNumber}/comments`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${ghToken}`,
            'Content-Type': 'application/json',
            Accept: 'application/vnd.github+json',
          },
          body: JSON.stringify({ body }),
          signal: AbortSignal.timeout(8_000),
        },
      );
    } catch (err) {
      log.warn('cross-repo PR comment failed (non-fatal)', {
        prUrl,
        err: err instanceof Error ? err.message : String(err),
      });
    }
  }

  log.info('cross-repo coordination created', {
    fixAttemptId,
    coordinationId: coord.id,
    siblingCount: siblings.length,
    primaryRepoId: primaryRepoRow?.id ?? null,
  });
}

interface CloudDispatchContext {
  dispatch: {
    id: string;
    project_id: string;
    report_id: string;
    dispatch_metadata: unknown;
  };
  settings: Record<string, unknown> | null;
  report: Record<string, unknown>;
  requestedAgent: 'cursor_cloud' | 'github_cloud_agent';
  fixAttemptId: string;
  inventoryAnchor: InventoryAnchor | null;
  trace: ReturnType<typeof createTrace>;
}

/**
 * Step 2b: hand the report to a vendor-hosted repo agent (Cursor Cloud v1 or
 * GitHub Copilot Agent Tasks) through `_shared/agent-adapters.ts` and return
 * immediately. Writes, in order:
 *   1. fix_attempts.branch_name (BEFORE the vendor call, so a pull_request
 *      webhook that beats our own bookkeeping can still be matched by head
 *      ref in webhooks-github-indexer);
 *   2. the vendor ids (cursor_agent_id / cursor_run_id or github_task_id /
 *      github_task_url) + external_agent_ref on the attempt, status 'running';
 *   3. a `dispatched` fix_events breadcrumb;
 *   4. the `fix.requested` plugin event (carries externalAgentId so the Cursor
 *      marketplace plugin does not start a second agent);
 *   5. the team 'fix_dispatched' card for dispatches that did NOT come through
 *      dispatchFixForReport (those already posted one).
 * Any thrown error lands in the caller's catch, which fails the attempt +
 * job, stamps the report and notifies — same as the LLM path.
 */
async function dispatchToCloudAgent(
  db: ReturnType<typeof getServiceClient>,
  log: Logger,
  ctx: CloudDispatchContext,
): Promise<Response> {
  const { dispatch, settings, report, requestedAgent, fixAttemptId, inventoryAnchor, trace } = ctx;
  const dispatchMeta = (dispatch.dispatch_metadata as Record<string, unknown> | null) ?? {};
  // Never Cursor's account default: it may be a cheaper model than anyone chose,
  // and the fix would carry no model record (ADR 0102). Refused before any call.
  if (requestedAgent === 'cursor_cloud' && !cursorModelForDispatch(requestedAgent, dispatchMeta, settings?.cursor_default_model)) {
    throw new Error(
      'No Cursor model is chosen for this app, and Mushi never lets Cursor pick one. Choose one in Integrations → Cursor Cloud, then try again.',
    );
  }
  const targetRepoId = typeof dispatchMeta.target_repo_id === 'string' ? dispatchMeta.target_repo_id : null;
  const repo = await resolveRepo(db, dispatch.project_id, settings, targetRepoId);
  if (!repo) {
    throw new Error(
      'No GitHub repo configured for this project. Set Settings → Integrations → GitHub repo.',
    );
  }

  const base = await confirmBaseRef({
    token: await resolveGithubToken(db, null, dispatch.project_id),
    owner: repo.owner,
    repo: repo.repo,
    branch: repo.defaultBranch,
  });
  if (base.correctedFrom) {
    log.warn('Stored base branch not on GitHub; using the repo default for the cloud agent', {
      repo: `${repo.owner}/${repo.repo}`,
      storedBranch: base.correctedFrom,
      branch: base.branch,
    });
  }
  const baseRef = base.branch;

  // RAG is a hint for a repo-level agent, never a gate — it has the whole
  // checkout. Best-effort, and an indexing failure must not block dispatch.
  let codeContext = '';
  try {
    const ragSpan = trace.span('context.rag');
    const ragResult = await getRelevantCodeWithReason(db, dispatch.project_id, {
      symptom:
        (report.summary as string | undefined) ??
        (report.description as string | undefined)?.slice(0, 200) ??
        '',
      action: (report.user_intent as string | undefined) ?? '',
      component: (report.component as string | undefined) ?? '',
    });
    // The index is project-wide: hint only files attributable to the
    // target repo (a sibling repo's preview would point the agent astray).
    const scope = await loadLinkedRepoScope(db, dispatch.project_id, repo);
    const ownFiles = ragResult.files.filter((f) => attributeIndexPath(f.filePath, scope) === 'target');
    codeContext = formatCodeContext(ownFiles);
    ragSpan.end({ fileCount: ownFiles.length, droppedOtherRepo: ragResult.files.length - ownFiles.length, reason: ragResult.reason });
  } catch (err) {
    log.warn('RAG context unavailable for cloud agent (non-fatal)', {
      reportId: dispatch.report_id,
      err: err instanceof Error ? err.message : String(err),
    });
  }
  // A dependency advisory: name its manifests and lockfiles, which no RAG hit finds (F31).
  const depNote = dependencyFilesNote(report);
  if (depNote) codeContext = codeContext ? `${depNote}\n\n${codeContext}` : depNote;

  // One PR per bug (ADR 0075 §6): a retry whose bug still has an open PR in
  // this repo asks the agent to push to that PR's branch. If it opens a new
  // PR anyway, applyCloudAgentOutcome closes the older one with a link.
  const reusable = pickReusableFixPr((await loadReportFixPrs(db, dispatch.project_id, dispatch.report_id)) ?? [], {
    owner: repo.owner,
    repo: repo.repo,
    excludeAttemptId: fixAttemptId,
  });
  const branchName =
    reusable?.branch ??
    cloudAgentBranchName(
      requestedAgent,
      dispatch.report_id,
      (report.category as string | null | undefined) ?? null,
    );
  const basePrompt = buildUserPrompt(
    report,
    settings,
    codeContext,
    { ...repo, defaultBranch: baseRef },
    [],
    inventoryAnchor,
    '',
    '',
    null,
    await nativePlaybookForReport(db, report, { quoteEvidence: true }),
  );
  const earlier = await loadPriorAttemptsBlock(db, log, dispatch.report_id, fixAttemptId);
  // A combined fix (ADR 0111): one pull request whose description lists every report.
  const together = togetherReportIdsOf(dispatch.dispatch_metadata, dispatch.report_id);
  const togetherNote = together.length
    ? `## One pull request for ${together.length + 1} reports\nThe report above numbers them. Fix each one. The pull request description starts with these lines, one per report:\n${mushiReportLines([dispatch.report_id, ...together])}`
    : '';
  // Branch-only (`mushi fix --no-auto-pr`, or the app's cursor_auto_create_pr
  // off): the request wins, then the setting. The prompt and Cursor both hear it.
  const autoCreatePR = cursorAutoCreatePrForDispatch(requestedAgent, dispatchMeta, settings?.cursor_auto_create_pr);
  const withPrior = earlier ? `${basePrompt.trimEnd()}\n\n${earlier}` : basePrompt;
  // "Answer and try again": the person's answer follows the earlier tries it answers (person-answer.ts).
  const answerBlock = personAnswerBlock(dispatch.dispatch_metadata);
  const withEarlier = answerBlock ? `${withPrior.trimEnd()}\n\n${answerBlock}` : withPrior;
  const prompt = buildCloudAgentPrompt(togetherNote ? `${withEarlier.trimEnd()}\n\n${togetherNote}` : withEarlier, {
    reportId: dispatch.report_id,
    repoOwner: repo.owner,
    repoName: repo.repo,
    baseRef,
    branchName,
    kind: requestedAgent,
    existingPr: reusable ? { number: reusable.prNumber, url: reusable.prUrl, branch: reusable.branch } : null,
    autoCreatePR,
  });
  const repoUrl = `https://github.com/${repo.owner}/${repo.repo}`;
  // A per-dispatch model (CLI --model, spend-down) wins over the project default.
  const model = cursorModelForDispatch(requestedAgent, dispatchMeta, settings?.cursor_default_model);
  const now = new Date().toISOString();

  await db
    .from('fix_attempts')
    .update({ branch_name: branchName, started_at: now })
    .eq('id', fixAttemptId);

  const adapter = getCloudAgentAdapter(requestedAgent);
  const dispatchSpan = trace.span('cloud.dispatch');
  // Spend-down stored the key it is billing. Pin it so the Cursor call does
  // not resolve the pool again and land on a quota-held key.
  const pinnedCursorKeyId = pinnedCursorKeyIdFromDispatch(dispatchMeta);
  // "Who pays" (#1417): the account the person chose. The adapter checks it and never swaps it.
  const chosenCursorKeyId = typeof dispatchMeta.cursor_key_id === 'string' ? dispatchMeta.cursor_key_id : null;
  const result = await adapter.dispatch({
    db,
    projectId: dispatch.project_id,
    reportId: dispatch.report_id,
    dispatchId: dispatch.id,
    attemptId: fixAttemptId,
    repoUrl,
    baseRef,
    prompt,
    branchName,
    model,
    name: `Mushi fix ${dispatch.report_id.slice(0, 8)}`,
    autoCreatePR,
    ...(pinnedCursorKeyId ? { pinnedCursorKeyId } : {}),
    ...(chosenCursorKeyId ? { chosenCursorKeyId } : {}),
  });
  dispatchSpan.end({
    agent: requestedAgent,
    externalAgentId: result.externalAgentId,
    externalRunId: result.externalRunId ?? null,
  });

  const attemptUpdate: Record<string, unknown> = {
    status: 'running',
    branch_name: branchName,
    external_agent_ref: {
      ...(result.ref ?? {}),
      kind: requestedAgent,
      external_agent_id: result.externalAgentId,
      external_run_id: result.externalRunId ?? null,
      status_url: result.statusUrl ?? null,
      branch_name: branchName,
      dispatched_at: now,
    },
  };
  // The model the agent was asked to run (Cursor model id plus params), so
  // the Fix card says what ran instead of leaving it blank.
  // GitHub's agent picks its own model: name the agent, so the record never reads as blank.
  if (model) attemptUpdate.llm_model = model.slice(0, 200);
  else if (requestedAgent === 'github_cloud_agent') attemptUpdate.llm_model = 'github-copilot-agent';
  if (requestedAgent === 'cursor_cloud') {
    attemptUpdate.cursor_agent_id = result.externalAgentId;
    if (result.externalRunId) attemptUpdate.cursor_run_id = result.externalRunId;
  } else {
    attemptUpdate.github_task_id = result.externalAgentId;
    attemptUpdate.github_task_url = result.statusUrl ?? null;
  }
  const { error: attemptUpdateErr } = await db
    .from('fix_attempts')
    .update(attemptUpdate)
    .eq('id', fixAttemptId);
  if (attemptUpdateErr) {
    // The vendor agent is already running; losing its id would orphan it.
    throw new Error(`Cloud agent dispatched (${result.externalAgentId}) but fix_attempts update failed: ${attemptUpdateErr.message}`);
  }

  // Keep the job 'running' (sweeper-safe) and expose the vendor pointer to
  // the console / A2A GET without a join.
  await db
    .from('fix_dispatch_jobs')
    .update({
      dispatch_metadata: {
        ...dispatchMeta,
        cloud_agent: {
          kind: requestedAgent,
          externalAgentId: result.externalAgentId,
          externalRunId: result.externalRunId ?? null,
          statusUrl: result.statusUrl ?? null,
          branchName,
          // Which key paid (Cursor): its byok_keys id, or null for the Integrations / env key.
          ...(result.ref && 'key_source' in result.ref
            ? { keyId: result.ref.key_id ?? null, keySource: result.ref.key_source }
            : {}),
        },
      },
    })
    .eq('id', dispatch.id);

  const target = {
    attemptId: fixAttemptId,
    projectId: dispatch.project_id,
    reportId: dispatch.report_id,
    agent: requestedAgent,
  };
  await recordCloudAgentDispatched(db, target, result);

  dispatchPluginEventDetached(db, dispatch.project_id, 'fix.requested', {
    report: {
      id: dispatch.report_id,
      status: typeof report.status === 'string' ? report.status : 'classified',
    },
    fix: {
      id: fixAttemptId,
      status: 'requested',
      agent: requestedAgent,
      externalAgentId: result.externalAgentId,
      externalRunId: result.externalRunId ?? null,
      statusUrl: result.statusUrl ?? null,
      branch: branchName,
      pullRequestUrl: result.prUrl ?? undefined,
    },
    reportId: dispatch.report_id,
    dispatchId: dispatch.id,
    attemptId: fixAttemptId,
    agent: requestedAgent,
    externalAgentId: result.externalAgentId,
    prUrl: result.prUrl ?? null,
  }).catch((e) => log.warn('Plugin dispatch failed', { event: 'fix.requested', err: String(e) }));

  if (typeof dispatchMeta.source !== 'string') {
    void notifyTeamFixEvent(db, dispatch.project_id, dispatch.report_id, 'fix_dispatched', {
      branch: branchName,
    }).catch((e) =>
      log.warn('Team fix notification failed', { event: 'fix_dispatched', err: String(e) }),
    );
  }

  // Rare: the vendor already reports a PR (an agent_id_conflict reuse of a
  // run that finished between invokes). Close the loop right away.
  if (result.prUrl) {
    await applyCloudAgentOutcome(db, target, { kind: 'pr_opened', prUrl: result.prUrl, branch: branchName });
  }

  log.info('cloud.dispatched', {
    dispatchId: dispatch.id,
    fixAttemptId,
    agent: requestedAgent,
    externalAgentId: result.externalAgentId,
    externalRunId: result.externalRunId ?? null,
    branchName,
  });

  return new Response(
    JSON.stringify({
      ok: true,
      dispatched: true,
      agent: requestedAgent,
      fixAttemptId,
      externalAgentId: result.externalAgentId,
      externalRunId: result.externalRunId ?? null,
      statusUrl: result.statusUrl ?? null,
      prUrl: result.prUrl ?? null,
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

/**
 * What earlier attempts on this report did (their AI reviews, or why the
 * agent stopped), so a re-dispatch does not repeat a rejected theory.
 * Best-effort: a read failure dispatches without it.
 */
async function loadPriorAttemptsBlock(db: ReturnType<typeof getServiceClient>, log: Logger, reportId: string, currentAttemptId: string): Promise<string> {
  try {
    const { data: attempts } = await db
      .from('fix_attempts')
      .select('id, created_at, status, pr_url, merged_at, error')
      .eq('report_id', reportId)
      .neq('id', currentAttemptId)
      .order('created_at', { ascending: false })
      .limit(PRIOR_ATTEMPTS_MAX);
    const rows = (attempts ?? []) as Array<{ id: string; created_at: string; status: string | null; pr_url: string | null; merged_at: string | null; error: string | null }>;
    if (!rows.length) return '';
    const { data: reviews } = await db
      .from('fix_reviews')
      .select('fix_attempt_id, verdict, summary, fixes_report, findings, completed_at')
      .in('fix_attempt_id', rows.map((r) => r.id))
      .eq('status', 'completed')
      .order('completed_at', { ascending: false });
    const latest = new Map<string, Record<string, unknown>>();
    for (const r of (reviews ?? []) as Array<Record<string, unknown>>) {
      if (!latest.has(r.fix_attempt_id as string)) latest.set(r.fix_attempt_id as string, r);
    }
    return priorAttemptsBlock(
      rows.map((a) => {
        const r = latest.get(a.id);
        return {
          createdAt: a.created_at,
          status: a.status,
          prUrl: a.pr_url,
          mergedAt: a.merged_at,
          note: a.error,
          review: r
            ? {
                verdict: (r.verdict as string | null) ?? null,
                summary: (r.summary as string | null) ?? null,
                fixesReport: (r.fixes_report as boolean | null) ?? null,
                findings: Array.isArray(r.findings) ? (r.findings as FollowupFinding[]) : [],
              }
            : null,
        };
      }),
      (t) => sanitizeForLLM(t).text,
    );
  } catch (err) {
    log.warn('earlier attempts unavailable for the agent prompt (non-fatal)', { reportId, err: err instanceof Error ? err.message : String(err) });
    return '';
  }
}

async function failDispatch(
  db: ReturnType<typeof getServiceClient>,
  dispatchId: string,
  error: string,
  reportId?: string | null,
): Promise<void> {
  await db
    .from('fix_dispatch_jobs')
    .update({
      status: 'failed',
      error: error.slice(0, 500),
      finished_at: new Date().toISOString(),
    })
    .eq('id', dispatchId);
  if (reportId) await stampReportAutofixBlocked(db, reportId, error);
}

/**
 * Make a blocked/failed auto-fix visible in triage (2026-08-16 audit P0-2).
 *
 * Every skip/fail branch used to write only fix_dispatch_jobs /
 * fix_attempts — never the report — so a dispatched-and-skipped report was
 * indistinguishable from one nobody touched, and triage_issue recommended
 * dispatch_fix in an infinite loop. reports.status stays untouched (the
 * 14-value CHECK has no "blocked" state and widening it ripples through six
 * surfaces); the structured `processing_error` column carries the reason
 * instead. Consumers: triage_issue (MCP) and the console report views.
 * The success path clears it.
 */
async function stampReportAutofixBlocked(
  db: ReturnType<typeof getServiceClient>,
  reportId: string,
  reason: string,
): Promise<void> {
  const { error } = await db
    .from('reports')
    .update({ processing_error: `autofix_blocked: ${reason}`.slice(0, 500) })
    .eq('id', reportId);
  if (error) {
    rootLog.child('fix-worker').warn('Failed to stamp autofix_blocked on report', {
      reportId,
      error: error.message,
    });
  }
}

/**
 * Short fix branches (`mushi/fix-…`) other reports in the project already
 * recorded, so a new report never takes one (fix-pr-reuse.ts
 * pickShortFixBranchName). When the read fails the shorter names count as
 * taken, so the branch carries the whole report id and cannot be another
 * report's.
 */
async function fixBranchesOfOtherReports(
  db: ReturnType<typeof getServiceClient>,
  projectId: string,
  reportId: string,
): Promise<Set<string>> {
  const { data, error } = await db
    .from('fix_attempts')
    .select('branch')
    .eq('project_id', projectId)
    .neq('report_id', reportId)
    .like('branch', 'mushi/fix-%')
    .limit(2000);
  if (error) return new Set([6, 8, 12].map((n) => shortFixBranchName(reportId, n)));
  return new Set(((data ?? []) as Array<{ branch: string | null }>).map((r) => r.branch ?? '').filter(Boolean));
}

/**
 * The dial and the low-confidence rules for an automatic dispatch
 * (decideAutomaticFixGate in _shared/autofix-brakes.ts). Any read that fails
 * skips this dispatch: a failed read is never "allowed"; the next one tries
 * again. Before migration 20261130181500 the mode comes from autofix_enabled.
 */
async function automaticFixGateVerdict(
  db: ReturnType<typeof getServiceClient>,
  projectId: string,
  reportId: string,
  log: Logger,
): Promise<BrakeVerdict> {
  const unread = (what: string, err: string): BrakeVerdict => {
    log.warn('autofix gate: read failed, skipping', { projectId, reportId, what, err });
    return { allowed: false, brake: 'autonomy', reason: `Skipped: could not read ${what}; the next dispatch tries again.` };
  };
  let settings: Record<string, unknown> | null;
  {
    const first = await db.from('project_settings').select('autofix_mode, autofix_enabled').eq('project_id', projectId).maybeSingle();
    const err = first.error as { code?: string; message: string } | null;
    if (err && (err.code === '42703' || err.code === 'PGRST204' || /autofix_mode/.test(err.message))) {
      const legacy = await db.from('project_settings').select('autofix_enabled').eq('project_id', projectId).maybeSingle();
      if (legacy.error) return unread('the autofix setting', legacy.error.message);
      settings = (legacy.data as Record<string, unknown> | null) ?? null;
    } else if (err) {
      return unread('the autofix setting', err.message);
    } else {
      settings = (first.data as Record<string, unknown> | null) ?? null;
    }
  }
  const mode = effectiveAutofixMode(settings);

  const { data: reportRow, error: reportErr } = await db
    .from('reports')
    .select('source, proactive_trigger, confidence, custom_metadata, reopened_at, summary, title, description, stage1_model, stage2_model, stage2_confidence:stage2_analysis->confidence, stage2_content_claim:stage2_analysis->>contentClaim, env_platform:environment->>platform')
    .eq('id', reportId)
    .eq('project_id', projectId)
    .maybeSingle();
  if (reportErr) return unread('the report', reportErr.message);
  const r = (reportRow ?? {}) as Record<string, unknown>;
  const report: DiagnosisReportRow = {
    source: (r.source as string | null) ?? null,
    platform: typeof r.env_platform === 'string' ? r.env_platform : null,
    proactive_trigger: (r.proactive_trigger as string | null) ?? null,
    confidence: typeof r.confidence === 'number' ? r.confidence : null,
    custom_metadata: (r.custom_metadata as Record<string, unknown> | null) ?? null,
    reopened_at: typeof r.reopened_at === 'string' ? r.reopened_at : null,
    stage2_analysis: { confidence: r.stage2_confidence, contentClaim: r.stage2_content_claim },
    summary: (r.summary as string | null) ?? null,
    title: (r.title as string | null) ?? null,
    description: (r.description as string | null) ?? null,
    stage1_model: typeof r.stage1_model === 'string' ? r.stage1_model : null,
    stage2_model: typeof r.stage2_model === 'string' ? r.stage2_model : null,
  };

  const { data: attempts, error: attemptsErr } = await db
    .from('fix_attempts')
    .select('status, failure_category, error, pr_url, pr_state, merged_at, shipped_at, created_at')
    .eq('project_id', projectId)
    .eq('report_id', reportId)
    .order('created_at', { ascending: false })
    .limit(50);
  if (attemptsErr) return unread("the report's earlier fixes", attemptsErr.message);

  // ADR 0075 amendment (2026-12-06): public reports wait for the team, ring 0 first (ADR 0122).
  const publicReportsWait = await releaseFlagOn(db, projectId, 'public_reports_wait');
  // ADR 0134: only a kind of report whose fixes provably ship more often than not starts on its own.
  const strata = await loadFixOutcomeStrata(db);
  return decideAutomaticFixGate({ mode, report, attempts: (attempts ?? []) as unknown as PriorFixAttemptRow[], publicReportsWait, strata });
}

/** Newest default-branch CI runs read for the red-branch brake (all workflows). */
const BRAKE_CI_RUNS_READ = 300;

/**
 * The two auto-fix brakes for an automatic dispatch (_shared/autofix-brakes.ts).
 *   - Open-PR cap: an unreadable count skips this dispatch (a failed read is
 *     never "0 open"); the next dispatch tries again.
 *   - Red default branch: no CI rows, or an unreadable CI table, never blocks.
 */
async function autofixBrakeVerdict(
  db: ReturnType<typeof getServiceClient>,
  projectId: string,
  log: Logger,
): Promise<BrakeVerdict> {
  // Before migration 20261130090000 the cap column does not exist: default cap.
  let cap: number | null | undefined;
  let settings: Record<string, unknown> | null = null;
  {
    const first = await db
      .from('project_settings')
      .select('autofix_max_open_prs, github_default_branch')
      .eq('project_id', projectId)
      .maybeSingle();
    const err = first.error as { code?: string; message: string } | null;
    if (err && (err.code === '42703' || err.code === 'PGRST204' || /autofix_max_open_prs/.test(err.message))) {
      const legacy = await db.from('project_settings').select('github_default_branch').eq('project_id', projectId).maybeSingle();
      settings = (legacy.data as Record<string, unknown> | null) ?? null;
      cap = undefined;
    } else {
      settings = (first.data as Record<string, unknown> | null) ?? null;
      const raw = settings?.autofix_max_open_prs;
      cap = raw === undefined ? undefined : typeof raw === 'number' ? raw : null;
    }
  }

  const { data: openRows, error: openErr } = await db
    .from('fix_attempts')
    .select('pr_url, pr_number, pr_state, merged_at, status')
    .eq('project_id', projectId)
    .not('pr_url', 'is', null)
    .is('merged_at', null)
    .or('pr_state.in.(open,draft),pr_state.is.null')
    .limit(1000);
  if (openErr) {
    log.warn('autofix brake: open fix PRs not counted', { projectId, err: openErr.message });
    return {
      allowed: false,
      brake: 'open_pr_cap',
      reason: 'Skipped: could not count the Mushi fixes waiting for review; the next dispatch tries again.',
    };
  }
  const openPrs = countOpenFixPrs((openRows ?? []) as unknown as OpenFixPrRow[]);
  const capVerdict = decideOpenPrCap(openPrs, cap);
  if (!capVerdict.allowed) return capVerdict;

  // The connected repo's branch, then the branch saved on the GitHub card,
  // then main: the same order resolveRepo uses for the PR base.
  const { data: primary } = await db
    .from('project_repos')
    .select('default_branch')
    .eq('project_id', projectId)
    .eq('is_primary', true)
    .maybeSingle();
  const defaultBranch =
    ((primary as { default_branch?: string | null } | null)?.default_branch || savedBranch(settings) || 'main');

  const { data: runs, error: runsErr } = await db
    .from('ci_workflow_runs')
    .select('repo, name, workflow_path, event, head_branch, status, conclusion, started_at, completed_at')
    .eq('project_id', projectId)
    .eq('status', 'completed')
    .order('started_at', { ascending: false, nullsFirst: false })
    .limit(BRAKE_CI_RUNS_READ);
  if (runsErr) {
    log.warn('autofix brake: CI runs not read, not pausing', { projectId, err: runsErr.message });
    return { allowed: true };
  }
  if (!runs || runs.length === 0) return { allowed: true };
  // Which workflows run on PRs, from the GitHub connector's workflow files.
  // Unreadable or absent: every workflow counts.
  const { data: snap } = await db
    .from('connector_snapshots')
    .select('workflow_files:snapshot->facts->workflowFiles')
    .eq('project_id', projectId)
    .eq('kind', 'github')
    .eq('is_current', true)
    .eq('ok', true)
    .limit(1)
    .maybeSingle();
  const prWorkflowPaths = prTriggeredWorkflowPaths((snap as unknown as { workflow_files?: unknown } | null)?.workflow_files);
  return decideBaseBranchRed(runs as unknown as CiRunRow[], defaultBranch, { prWorkflowPaths });
}

/**
 * Stop an attempt at a pre-PR guard (review gate, blind-write guard). Same
 * shape as the context-floor gate: the attempt keeps what the model proposed
 * so a human can read it, the dispatch and report say why, nothing touches
 * GitHub, and the response is a 200 because the guard did its job.
 * `validation_rejected` is in the fix_attempts.failure_category CHECK and in
 * EXPECTED_FAILURE_CATEGORIES, so this never pages Sentry.
 */
/** A local worker's own claim on the report, an active ask for changes left out; null when unreadable. */
async function hasLocalClaim(db: ReturnType<typeof getServiceClient>, reportId: string): Promise<boolean | null> {
  const res = await localWorkClaims(db, [reportId]);
  return 'error' in res ? null : res.ids.has(reportId);
}

async function blockFixAttempt(
  db: ReturnType<typeof getServiceClient>,
  trace: { end: () => Promise<unknown> },
  dispatch: { id: string; report_id: string },
  fixAttemptId: string,
  reason: string,
  fields: Record<string, unknown>,
): Promise<Response> {
  rootLog.child('fix-worker').warn('Fix blocked before PR', { dispatchId: dispatch.id, reason });
  await completeAttempt(db, fixAttemptId, {
    ...fields,
    status: 'failed',
    error: reason,
    failure_category: 'validation_rejected',
  });
  await db
    .from('fix_dispatch_jobs')
    .update({ status: 'failed', error: reason.slice(0, 500), finished_at: new Date().toISOString() })
    .eq('id', dispatch.id);
  await stampReportAutofixBlocked(db, dispatch.report_id, reason);
  await trace.end();
  return new Response(JSON.stringify({ ok: true, blocked: true, reason, fixAttemptId }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * The code map gap for a project's primary repository (code-map-status.ts), or null when it is
 * covered, unmeasured or unreadable. One indexed single-row read; never throws.
 */
async function codeMapGapFor(db: ReturnType<typeof getServiceClient>, projectId: string): Promise<string | null> {
  try {
    const { data } = await db
      .from('project_repos')
      .select('index_files_indexed, index_files_eligible, index_coverage_state')
      .eq('project_id', projectId)
      .eq('is_primary', true)
      .maybeSingle();
    const row = data as { index_files_indexed: number | null; index_files_eligible: number | null; index_coverage_state: string | null } | null;
    if (!row || row.index_files_indexed == null || row.index_files_eligible == null || !row.index_coverage_state) return null;
    return codeMapGapReason({ indexed_files: row.index_files_indexed, eligible_files: row.index_files_eligible, state: row.index_coverage_state }, null);
  } catch {
    return null;
  }
}

/**
 * The fix model returned no files: it could not find the cause in the code it
 * was shown. That is a `needs_human` verdict like a cloud agent's (ADR 0076),
 * not a failure: no PR, the report waits for a person, and the verdict
 * reaches the linked Sentry issue. Before 2026-12-02 the prompt forced a
 * "smallest defensive null-guard" here instead, which hid symptoms.
 */
/** @internal Exported so the no-change test can run this path and read the attempt row. */
export async function recordNoChangeVerdict(
  db: ReturnType<typeof getServiceClient>,
  trace: { end: () => Promise<unknown> },
  dispatch: { id: string; report_id: string; project_id: string },
  fixAttemptId: string,
  agent: string,
  fix: FixOutput,
  fields: Record<string, unknown>,
  report: ReportWords,
): Promise<Response> {
  // An echo of the report is not the reason stored for the owner (818d37be).
  const kept = fix.rationale.replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s+(?=[A-Z0-9"'(\[])/).map((s) => s.trim()).filter((s) => s && !restatesReport(s, report, false))
  const reason = (kept.join(' ') || 'Its answer only repeated the report.').slice(0, 400);
  // UW-IDX: a model that found nothing to change in a partly indexed repository says how much it saw.
  const gap = await codeMapGapFor(db, dispatch.project_id);
  const error = noPrErrorText({ category: 'needs_human', reason: gap ? `${reason} ${gap}` : reason });
  await completeAttempt(db, fixAttemptId, {
    ...fields,
    status: 'failed',
    error,
    failure_category: 'needs_human',
    summary: fix.summary,
    rationale: fix.rationale,
    files_changed: [],
    lines_changed: 0,
  });
  await db
    .from('fix_dispatch_jobs')
    .update({ status: 'skipped', error: error.slice(0, 500), finished_at: new Date().toISOString() })
    .eq('id', dispatch.id);
  await applyNoPrVerdict(db as never, { attemptId: fixAttemptId, reportId: dispatch.report_id, projectId: dispatch.project_id, agent }, { category: 'needs_human', reason });
  await trace.end();
  return new Response(JSON.stringify({ ok: true, verdict: 'needs_human', reason, fixAttemptId }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function completeAttempt(
  db: ReturnType<typeof getServiceClient>,
  fixAttemptId: string,
  fields: Record<string, unknown>,
): Promise<void> {
  await db
    .from('fix_attempts')
    .update({
      ...fields,
      completed_at: new Date().toISOString(),
    })
    .eq('id', fixAttemptId);
}

async function resolveRepo(
  db: ReturnType<typeof getServiceClient>,
  projectId: string,
  settings: Record<string, unknown> | null,
  targetRepoId: string | null = null,
): Promise<ResolvedRepo | null> {
  // Multi-repo (deferred-6): when the dispatch carries a target_repo_id
  // hint, prefer that exact row over the project primary. This lets
  // sibling dispatches fanned out by `markCrossRepoSpan` target the
  // intended repo even though they share project_id with the primary.
  let primaryRepo: { repo_url: string; default_branch: string | null; path_globs: string[] | null } | null = null;
  if (targetRepoId) {
    const { data: targeted } = await db
      .from('project_repos')
      .select('repo_url, default_branch, path_globs')
      .eq('id', targetRepoId)
      .eq('project_id', projectId) // belt-and-suspenders against forged hints
      .maybeSingle();
    primaryRepo = targeted ?? null;
  }

  if (!primaryRepo) {
    // Prefer the multi-repo primary entry; fall back to legacy single-URL field.
    const { data: primary } = await db
      .from('project_repos')
      .select('repo_url, default_branch, path_globs')
      .eq('project_id', projectId)
      .eq('is_primary', true)
      .maybeSingle();
    primaryRepo = primary ?? null;
  }

  const url =
    primaryRepo?.repo_url ??
    (settings?.github_repo_url as string | undefined) ??
    (settings?.codebase_repo_url as string | undefined) ??
    '';
  if (!url) return null;

  const parsed = parseGithubUrl(url);
  if (!parsed) return null;

  // path_globs from project_repos can constrain which files the worker is
  // allowed to write. Empty/null means no restriction.
  const globs = (primaryRepo?.path_globs as string[] | null) ?? null;
  const scopeDirectory =
    globs && globs.length > 0 && typeof globs[0] === 'string'
      ? globs[0].replace(/\/\*\*?$/, '').replace(/^\.?\//, '')
      : undefined;

  return {
    owner: parsed.owner,
    repo: parsed.repo,
    // The connected repo's branch, then the branch saved on the GitHub card,
    // then main. The card's branch used to be saved but never read.
    defaultBranch: primaryRepo?.default_branch || savedBranch(settings) || 'main',
    scopeDirectory,
    pathGlobs: globs && globs.length > 0 ? globs.filter((g) => typeof g === 'string') : null,
  };
}

/** project_settings.github_default_branch when it is a plausible ref name. */
export function savedBranch(settings: Record<string, unknown> | null): string | null {
  const b = settings?.github_default_branch
  if (typeof b !== 'string') return null
  const t = b.trim()
  return t && /^[A-Za-z0-9._/-]{1,200}$/.test(t) && !t.includes('..') ? t : null
}

function parseGithubUrl(url: string): { owner: string; repo: string } | null {
  const cleaned = url.replace(/\.git$/, '').replace(/^git@github\.com:/, 'https://github.com/');
  const match = cleaned.match(/github\.com\/([^/]+)\/([^/]+)/);
  if (!match) return null;
  return { owner: match[1], repo: match[2] };
}


// Belt-and-suspenders secret detector. The LLM has been instructed not to emit
// secrets; this catches accidents.
const SECRET_PATTERNS = [
  /sk-(ant-|or-|proj-|live-)?[a-zA-Z0-9_-]{20,}/,
  /ghp_[a-zA-Z0-9]{36}/,
  /AIza[a-zA-Z0-9_-]{35}/,
  /AKIA[A-Z0-9]{16}/,
];
function containsObviousSecret(content: string): boolean {
  return SECRET_PATTERNS.some((p) => p.test(content));
}

/**
 * Added to a "not enough code context" skip when the web search would have
 * run but the project has not opted in. The console matches the setting's
 * name to offer a link to it (deriveRecommendation.ts), so keep the quoted
 * name in step with KnownIssuesSearchCard.
 */
const WEB_SEARCH_OFF_HINT =
  'Turning on "Search the web for known fixes" in Settings → Web tools can help: the agent then also reads how others fixed this error.';

/**
 * Scope and secret checks on what the model proposed. Throws
 * `Validation failed: …` (categorized as scope_blocked / spec_violation).
 * The secret scan reads only text the model wrote: `replace` strings and new
 * files. Scanning whole patched files would block a fix for a token-shaped
 * string (e.g. a long kebab-case class name) that was already in the file.
 */
/** Files the report itself names, which a fix may write whatever the path globs say: a scan finding's file, an advisory's manifests and lockfiles (F31). */
function ownFixPaths(report: Record<string, unknown>): string[] {
  const scan = scanFlaggedPath(report);
  return [...(scan ? [scan] : []), ...dependencyFilePins(report).map((p) => p.path)];
}

function validateFixProposal(fix: FixOutput, pathGlobs: readonly string[] | null, scanPath: string | readonly string[] | null = null): void {
  const errors: string[] = [];
  for (const f of fix.files) {
    // fixPathInScope (fix-context.ts): the repo's globs; an AI and agents scan finding's own file also passes.
    if (!fixPathInScope(f.path, pathGlobs, scanPath)) {
      errors.push(`${f.path}: outside scope ${(pathGlobs ?? []).join(', ')}.`);
    }
    if (containsObviousSecret(introducedText(f))) {
      errors.push(`${f.path}: contains a token-shaped string. Refusing to commit.`);
    }
  }
  if (errors.length > 0) throw new Error(`Validation failed: ${errors.join(' ')}`);
}

const lineCount = (s: string): number => (s.length === 0 ? 0 : s.split('\n').length);

/** Lines one proposed entry touches before it is applied: removed + added for edits. */
function entryLineCount(entry: FixOutput['files'][number]): number {
  return isEditEntry(entry)
    ? entry.edits.reduce((n, e) => n + lineCount(e.find) + lineCount(e.replace), 0)
    : lineCount(entry.contents);
}

function proposalLineCount(fix: FixOutput): number {
  return fix.files.reduce((n, f) => n + entryLineCount(f), 0);
}

/** GitHub code-search calls per dispatch (the endpoint allows ~10 a minute). */
const MAX_CODE_SEARCH_CALLS = 6;
/** A literal found in more files than this is not distinctive; its hits are ignored. */
const MAX_LITERAL_FILES = 15;
/** Files kept per literal. */
const FILES_PER_LITERAL = 5;

/** Escape LIKE wildcards (`%`, `_`) and the escape character itself. */
function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/**
 * Index fallback for the literal search: files whose indexed text contains
 * the literal. Index previews are partial, so a miss proves nothing; a hit
 * is re-checked against the full file once it is read.
 */
async function indexFilesContaining(
  db: ReturnType<typeof getServiceClient>,
  projectId: string,
  literal: string,
): Promise<string[]> {
  const { data, error } = await db
    .from('project_codebase_files')
    .select('file_path')
    .eq('project_id', projectId)
    .is('tombstoned_at', null)
    .ilike('content_preview', `%${escapeLike(literal)}%`)
    .limit(60);
  if (error || !data) return [];
  const paths = [...new Set((data as Array<{ file_path: string }>).map((r) => r.file_path))];
  return paths.length > MAX_LITERAL_FILES ? [] : paths;
}

/** Index paths matching stack-frame paths by whole-segment suffix. */
async function indexPathsForFrames(
  db: ReturnType<typeof getServiceClient>,
  projectId: string,
  framePaths: readonly string[],
): Promise<string[]> {
  const out: string[] = [];
  for (const frame of framePaths.slice(0, 5)) {
    const { data, error } = await db
      .from('project_codebase_files')
      .select('file_path')
      .eq('project_id', projectId)
      .is('tombstoned_at', null)
      .ilike('file_path', `%${escapeLike(frame)}`)
      .limit(20);
    if (error || !data) continue;
    const paths = [...new Set((data as Array<{ file_path: string }>).map((r) => r.file_path))];
    for (const p of matchFramePathsToTree([frame], paths)) if (!out.includes(p)) out.push(p);
  }
  return out;
}

/**
 * The target repo's path globs and every other linked repo's, for
 * attributing project-wide index paths (see attributeIndexPath). The target
 * is the repo resolveRepo picked (target_repo_id hint, else the primary).
 * If project_repos cannot be read, every index path is treated as possibly
 * another repo's: it is used only after a read from the target repo finds
 * it, and its index preview is never shown.
 */
async function loadLinkedRepoScope(
  db: ReturnType<typeof getServiceClient>,
  projectId: string,
  repo: ResolvedRepo,
): Promise<LinkedRepoScope> {
  const { data, error } = await db
    .from('project_repos')
    .select('repo_url, path_globs')
    .eq('project_id', projectId);
  if (error || !data) return { targetGlobs: repo.pathGlobs, otherRepoGlobs: [null] };
  const isTarget = (url: string) => {
    const parsed = parseGithubUrl(url);
    return (
      parsed?.owner.toLowerCase() === repo.owner.toLowerCase() &&
      parsed?.repo.toLowerCase() === repo.repo.toLowerCase()
    );
  };
  const others = (data as Array<{ repo_url: string; path_globs: string[] | null }>)
    .filter((r) => !isTarget(r.repo_url))
    .map((r) => (r.path_globs && r.path_globs.length > 0 ? r.path_globs : null));
  return { targetGlobs: repo.pathGlobs, otherRepoGlobs: others };
}

/**
 * Step 3a: pick the files the model sees and read them whole at the base
 * commit. Candidates, strongest first: files containing a distinctive literal
 * from the report (GitHub code search, else the index), stack-frame files,
 * then RAG hits. See _shared/fix-context.ts for the caps and labels.
 */
async function assembleFullFileContext(
  db: ReturnType<typeof getServiceClient>,
  log: Logger,
  args: {
    projectId: string;
    report: Record<string, unknown>;
    repo: ResolvedRepo;
    ghToken: string | null;
    baseSha: string | null;
    ragFiles: CodeContext[];
    /** Files the open pull request this fix continues already changed: shown first. */
    prFiles?: readonly string[];
    /** nativePlaybookForReport's section ('' when none); fitted into the budget. */
    nativePlaybook?: string;
    /** A combined fix reads more files (togetherMaxFiles); the byte budget stays the same. */
    maxFiles?: number;
  },
): Promise<FullFileContext & { literals: string[] }> {
  const { projectId, report, repo, ghToken, baseSha, ragFiles } = args;
  const { literals, framePaths } = extractReportLiterals(report);

  // The index is project-wide; in a multi-repo project its paths may belong
  // to a sibling repo (frontend and backend both owning `src/**`). Only the
  // target repo's files may be read or edited.
  const scope = await loadLinkedRepoScope(db, projectId, repo);
  const attribute = (path: string) => attributeIndexPath(path, scope);

  const literalHits = new Map<string, string[]>(); // code search on the target repo
  const indexLiteralHits = new Map<string, string[]>(); // project-wide index
  const addHit = (into: Map<string, string[]>, path: string, literal: string) => {
    const hits = into.get(path) ?? [];
    if (!hits.includes(literal)) hits.push(literal);
    into.set(path, hits);
  };
  let searchCalls = 0;
  let codeSearchUsable = Boolean(ghToken);
  // Each literal is tried as-is, then as stems for runtime-built strings
  // (`ota:manifest-504` → `manifest-`); the first term that finds files wins
  // and is the one verified against the full text.
  for (const literal of literals) {
    for (const term of literalSearchTerms(literal)) {
      let searched: string[] | null = null;
      if (ghToken && codeSearchUsable && searchCalls < MAX_CODE_SEARCH_CALLS) {
        searchCalls++;
        const found = await searchRepoCode(ghToken, repo.owner, repo.repo, term);
        if (found === null) codeSearchUsable = false; // rate limited / no access: stop asking
        else searched = found.totalCount > MAX_LITERAL_FILES ? [] : found.paths;
      }
      if (searched && searched.length > 0) {
        for (const p of searched.slice(0, FILES_PER_LITERAL)) addHit(literalHits, p, term);
        break;
      }
      let indexed: string[] = [];
      try {
        indexed = await indexFilesContaining(db, projectId, term);
      } catch {
        indexed = [];
      }
      if (indexed.length > 0) {
        for (const p of indexed.slice(0, FILES_PER_LITERAL)) addHit(indexLiteralHits, p, term);
        break;
      }
    }
  }

  // i18n hop: a literal found only in a translation file names a key; the
  // code that renders it uses the key, not the text (AppNudge.tsx says
  // t("readOnApp"), en/common.json holds "Read on the app").
  const localeHits = [...literalHits.entries(), ...indexLiteralHits.entries()]
    .filter(([path]) => isLocaleFile(path))
    .slice(0, 2);
  const keysSearched: string[] = [];
  if (ghToken && baseSha) {
    for (const [path, lits] of localeHits) {
      const state = await fetchBaseFileState(ghToken, repo.owner, repo.repo, baseSha, path);
      if (state.kind !== 'exists') continue;
      for (const lit of lits.slice(0, 2)) {
        for (const key of localeKeysForText(state.contents, lit, 2)) {
          if (keysSearched.includes(key)) continue;
          keysSearched.push(key);
          let users: string[] = [];
          if (codeSearchUsable && searchCalls < MAX_CODE_SEARCH_CALLS) {
            searchCalls++;
            const found = await searchRepoCode(ghToken, repo.owner, repo.repo, key);
            if (found === null) codeSearchUsable = false;
            else users = found.totalCount > MAX_LITERAL_FILES ? [] : found.paths;
          }
          if (users.length === 0) {
            try {
              users = await indexFilesContaining(db, projectId, key);
            } catch {
              users = [];
            }
          }
          for (const p of users.filter((u) => !isLocaleFile(u)).slice(0, FILES_PER_LITERAL)) {
            addHit(literalHits, p, key);
          }
        }
      }
    }
  }

  let frameRepoPaths: string[] = [];
  try {
    frameRepoPaths = await indexPathsForFrames(db, projectId, framePaths);
  } catch {
    frameRepoPaths = [];
  }
  // A frame path the index does not know may still be the repo path as-is
  // (bundlers that keep source paths); a guess that is absent is dropped.
  const unmatchedFrames = framePaths
    .filter((fp) => !frameRepoPaths.some((p) => p === fp || p.endsWith(`/${fp}`)))
    .filter((fp) => fp.includes('/'))
    .slice(0, 3);

  // A Mushi Mushi config check (ADR 0086): the fix is in the config file the
  // check read, which nothing above finds. It seeds the repo map, so the code
  // that imports it ranks near it, and is pinned first again after the map.
  // An AI and agents scan finding (ADR 0101) names its file the same way.
  const scanPath = scanFlaggedPath(report);
  const configPath = nativeConfigPath(report) ?? scanPath;
  // A dependency advisory's manifests and lockfiles (F31): nothing else points the model at them.
  const dependencyPins = dependencyFilePins(report);
  const configWhy = report.source === 'ai_scan' ? 'the file the AI and agents scan flagged' : 'the config file the Mushi Mushi check flagged';
  const evidence = rankContextCandidates({
    literalHits,
    indexLiteralHits,
    framePaths: unmatchedFrames.filter((p) => underRepoGlobs(p, scope.targetGlobs)),
    indexFramePaths: frameRepoPaths,
    rag: ragFiles,
    attribute,
    pinnedPaths: configPath ? [{ path: configPath, why: configWhy, anyScope: configPath === scanPath }] : [],
  });

  // Repo map (_shared/repo-map.ts): files the evidence files import, or are
  // imported by, join the candidates; the next ones are listed with their
  // signatures. Needs the stored file graph (analyze worker, graph 1.1.0+).
  let candidates = evidence;
  let repoMap: ((exclude: ReadonlySet<string>, maxBytes: number) => string) | undefined;
  let repoMapNote = 'no stored file graph';
  try {
    const graph = await loadRepoGraph(db as unknown as RepoMapDb, projectId);
    if (graph) {
      const ranking = rankRepoMap(graph, evidence, attribute);
      candidates = withRepoMapNeighbours(evidence, ranking);
      const listed = ranking.ranked.slice(0, REPO_MAP_LIMITS.maxMapFiles + REPO_MAP_LIMITS.maxAddedCandidates).map((r) => r.path);
      const signatures = await loadSignatures(db as unknown as RepoMapDb, projectId, listed);
      repoMap = (exclude, maxBytes) => renderRepoMap(ranking, signatures, exclude, maxBytes);
      repoMapNote = `${ranking.ranked.length} connected files; added ${candidates.length - evidence.length}`;
    }
  } catch (err) {
    repoMapNote = `repo map skipped: ${String(err).slice(0, 120)}`;
  }
  // The files the open pull request this fix continues already changes go to the front, so the model
  // reads them as the pull request has them (MB-007); the config file still goes first.
  for (const path of [...(args.prFiles ?? [])].slice(0, 6).reverse()) {
    if (path !== configPath && attribute(path) !== 'other') candidates = pinContextCandidate(candidates, path, 'the open pull request already changes it');
  }
  // The repo map re-sorts by score; an advisory's files, then the config file, go back to the front.
  for (const pin of [...dependencyPins].reverse()) candidates = pinContextCandidate(candidates, pin.path, pin.why, pin.literals);
  if (configPath && (configPath === scanPath || attribute(configPath) !== 'other')) {
    candidates = pinContextCandidate(candidates, configPath, configWhy);
  }
  const otherRepoPaths = [
    ...new Set([...ragFiles.map((f) => f.filePath), ...indexLiteralHits.keys(), ...frameRepoPaths]),
  ].filter((p) => attribute(p) === 'other');
  const readFile =
    ghToken && baseSha
      ? (path: string) => fetchBaseFileState(ghToken, repo.owner, repo.repo, baseSha, path)
      : null;
  const built = await buildFullFileContext(candidates, readFile, {
    ...FULL_CONTEXT_LIMITS,
    maxFiles: args.maxFiles ?? FULL_CONTEXT_LIMITS.maxFiles,
    repoMap,
    playbook: args.nativePlaybook ?? '',
  });

  log.info('fix context assembled', {
    literals,
    localeKeys: keysSearched,
    framePaths,
    codeSearchCalls: searchCalls,
    codeSearchUsable,
    candidates: candidates.length,
    repoMap: repoMapNote,
    repoMapBytes: built.repoMapBytes,
    playbookBytes: built.playbookBytes,
    linkedRepos: scope.otherRepoGlobs.length + 1,
    otherRepoPathsDropped: otherRepoPaths.slice(0, 10),
    shown: built.outcomes.filter((o) => o.shown === 'full').length,
    partial: built.outcomes.filter((o) => o.shown === 'preview' || o.shown === 'excerpt').length,
    omitted: built.outcomes.filter((o) => o.shown === 'omitted').map((o) => `${o.path}: ${o.reason}`).slice(0, 10),
  });
  return { ...built, literals };
}

async function resolveGithubToken(
  db: ReturnType<typeof getServiceClient>,
  ownerUserId: string | null,
  projectId: string,
  /**
   * The repo the fix writes to. When it has a GitHub App installation, the
   * token is minted for that repo only, with Contents and Pull requests write
   * (github-job-scope.ts, ADR 0088); a mint the installation cannot grant
   * throws rather than using a stored token. Without an installation, the
   * stored token below (a personal access token cannot be narrowed per call).
   */
  repo?: { owner: string; repo: string },
): Promise<string | null> {
  if (repo) {
    const fullName = `${repo.owner}/${repo.repo}`;
    const installationId = await installationIdForRepo(db, projectId, fullName);
    if (installationId) {
      return resolveProjectGithubToken(db, projectId, installationId, { scope: githubJobScope('fix_worker', fullName) });
    }
  }
  // Resolution order: project-level vault ref → org-default vault ref →
  // raw value in either column → env fallback (self-host / founder dogfood).
  // Never log the token.
  void ownerUserId;

  // Step 1: project-level setting.
  const { data, error } = await db
    .from('project_settings')
    .select('github_installation_token_ref')
    .eq('project_id', projectId)
    .maybeSingle();

  const resolveRef = async (ref: string): Promise<string | null> => {
    if (ref.startsWith('vault://')) {
      const id = ref.slice('vault://'.length);
      const { data: secret, error: vaultErr } = await db.rpc('vault_get_secret', { secret_id: id });
      return !vaultErr && typeof secret === 'string' && secret.length > 0 ? secret : null;
    }
    return ref.length > 0 ? ref : null;
  };

  if (!error && data?.github_installation_token_ref) {
    const resolved = await resolveRef(String(data.github_installation_token_ref));
    if (resolved) return resolved;
  }

  // Step 2: org-level default.
  const { data: projectRow } = await projectOrgRow(db, projectId);
  const orgId = (projectRow as { organization_id: string | null } | null)?.organization_id ?? null;
  if (orgId) {
    const { data: orgRow } = await db
      .from('organization_integration_settings')
      .select('github_installation_token_ref')
      .eq('organization_id', orgId)
      .maybeSingle();
    if (orgRow?.github_installation_token_ref) {
      const resolved = await resolveRef(String(orgRow.github_installation_token_ref));
      if (resolved) return resolved;
    }
  }

  // Step 3: the platform token, for the operator's own apps only.
  return platformGithubTokenFor(db, projectId);
}

/**
 * Walk: report → graph_nodes(node_type='report_group', label=reportId) →
 * graph_edges(edge_type='reports_against') → graph_nodes(node_type='action').
 * Then enrich with parent page (incoming `triggers` then `contains`) and
 * the implements story so the LLM has the full surface context.
 *
 * Returns null on any miss — the fix path MUST run for legacy reports.
 *
 * `overrideActionNodeId` lets the dispatcher skip the graph walk when it
 * already knows the anchor (e.g. an MCP caller picked one explicitly).
 */
async function loadInventoryAnchor(
  db: ReturnType<typeof getServiceClient>,
  projectId: string,
  reportId: string,
  overrideActionNodeId: string | null,
): Promise<InventoryAnchor | null> {
  try {
    let actionNodeId = overrideActionNodeId;
    if (!actionNodeId) {
      const { data: reportNode } = await db
        .from('graph_nodes')
        .select('id')
        .eq('project_id', projectId)
        .eq('node_type', 'report_group')
        .eq('label', reportId)
        .maybeSingle();
      if (!reportNode) return null;
      const { data: edge } = await db
        .from('graph_edges')
        .select('target_node_id')
        .eq('project_id', projectId)
        .eq('source_node_id', reportNode.id)
        .eq('edge_type', 'reports_against')
        .limit(1)
        .maybeSingle();
      if (!edge?.target_node_id) return null;
      actionNodeId = edge.target_node_id as string;
    }
    const { data: action } = await db
      .from('graph_nodes')
      .select('id, label, metadata')
      .eq('id', actionNodeId)
      .eq('node_type', 'action')
      .maybeSingle();
    if (!action) return null;
    const meta = (action.metadata as Record<string, unknown> | null) ?? {};

    let pagePath: string | undefined;
    let pageId: string | undefined;
    const { data: triggerEdge } = await db
      .from('graph_edges')
      .select('source_node_id')
      .eq('project_id', projectId)
      .eq('target_node_id', action.id)
      .eq('edge_type', 'triggers')
      .limit(1)
      .maybeSingle();
    if (triggerEdge?.source_node_id) {
      const { data: containsEdge } = await db
        .from('graph_edges')
        .select('source_node_id')
        .eq('project_id', projectId)
        .eq('target_node_id', triggerEdge.source_node_id)
        .eq('edge_type', 'contains')
        .limit(1)
        .maybeSingle();
      if (containsEdge?.source_node_id) {
        const { data: pageNode } = await db
          .from('graph_nodes')
          .select('metadata')
          .eq('id', containsEdge.source_node_id)
          .eq('node_type', 'page_v2')
          .maybeSingle();
        const pm = (pageNode?.metadata as Record<string, unknown> | null) ?? {};
        pagePath = typeof pm.path === 'string' ? pm.path : undefined;
        pageId = typeof pm.page_id === 'string' ? pm.page_id : undefined;
      }
    }

    let storyId: string | undefined;
    let storyTitle: string | undefined;
    const { data: implementsEdge } = await db
      .from('graph_edges')
      .select('target_node_id')
      .eq('project_id', projectId)
      .eq('source_node_id', action.id)
      .eq('edge_type', 'implements')
      .limit(1)
      .maybeSingle();
    if (implementsEdge?.target_node_id) {
      const { data: storyNode } = await db
        .from('graph_nodes')
        .select('label, metadata')
        .eq('id', implementsEdge.target_node_id)
        .eq('node_type', 'user_story')
        .maybeSingle();
      if (storyNode) {
        storyId = (storyNode.label as string | null) ?? undefined;
        const sm = (storyNode.metadata as Record<string, unknown> | null) ?? {};
        storyTitle = typeof sm.title === 'string' ? sm.title : undefined;
      }
    }

    return {
      actionNodeId: action.id as string,
      actionLabel: action.label as string,
      actionDescription: typeof meta.action === 'string' ? meta.action : undefined,
      pagePath,
      pageId,
      storyId,
      storyTitle,
      expectedOutcome: (meta.expected_outcome as Record<string, unknown> | null) ?? null,
    };
  } catch {
    return null;
  }
}

// ----------------------------------------------------------------------------
// GitHub PR creation via raw REST. Octokit doesn't run in Deno, but the
// Contents and Pulls APIs are simple JSON-over-HTTPS calls.
// ----------------------------------------------------------------------------


function buildPrBody(
  fix: { rationale: string; needsHumanReview: boolean; files: ReadonlyArray<{ path: string; reason: string }> },
  reportId: string,
  whatBroke: string | null,
  /** The other reports of a combined fix (ADR 0111): one `Mushi report:` line each. */
  alsoReports: ReadonlyArray<{ id: string; summary: string | null }> = [],
): string {
  // The template every fix agent's PR shares (plan Q7): what broke, what
  // changed, how it was checked. The fix model runs no commands, so the
  // checks are CI's and Mushi's own.
  const body = fixPrBody({
    reportId,
    whatBroke,
    whatChanged: fix.rationale,
    files: fix.files,
    evidence: null,
    checkedBy: ['The fix model cannot run commands, so nothing ran before this pull request opened. CI, Mushi verify and the AI review check it.'],
    needsReview: fix.needsHumanReview ? 'the fix model was not confident in this change. Read the rationale before approving.' : null,
    alsoReports,
  });
  const link = reportConsoleLink(reportId);
  return link ? `${body}\n\n${link}` : body;
}

/**
 * GitHub only links http(s) URLs, so the old custom-scheme report link was
 * dead text. ADMIN_BASE_URL is the console origin (team-notify uses the same
 * var); without it the line is left out rather than shipped broken.
 */
function reportConsoleLink(reportId: string): string {
  const adminBase = Deno.env.get('ADMIN_BASE_URL')?.replace(/\/$/, '') ?? null;
  return adminBase ? `[Open report in the Mushi console](${adminBase}/reports/${encodeURIComponent(reportId)})` : '';
}

