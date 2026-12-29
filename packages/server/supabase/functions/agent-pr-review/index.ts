// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * agent-pr-review — Supabase Edge Function (verify_jwt = false, internal)
 *
 * The independent review of every cloud coding agent's pull request (ADR
 * 0030). When a cloud agent's PR is accepted as a fix (`applyCloudAgentOutcome`,
 * the one path cursor-webhook, agent-status-poll and the GitHub indexer share)
 * a `fix_reviews` row is queued; a push to a reviewed PR re-queues it. Each
 * tick this function:
 *
 *   1. puts reviews stuck in `running` for 15 min back in the queue, or marks
 *      them failed (with a timeline event) after 3 tries;
 *   2. on `{ backfill: true, limit }`, queues a review for every open
 *      cloud-agent PR that has none (newest first, at most `limit`);
 *   3. on `{ fixAttemptId, force }`, queues that attempt (again, with force)
 *      and reviews it now;
 *   4. claims up to 8 due reviews, one per project first and then spare slots
 *      round-robin (at most 3 per project per tick), and runs
 *      them side by side. A claim stamps a fresh `run_id`; every later write
 *      of that run is guarded on it, so a run that a re-queue or a newer run
 *      superseded can never overwrite the row.
 *        - skipped, with the reason stored, when the project turned review
 *          off, has no Anthropic key of its own (BYOK; the platform key is
 *          never spent on this), is over its monthly AI budget, or Mushi
 *          cannot read the PR;
 *        - otherwise the report (summary, description, repro, diagnosis),
 *          the PR title and description, CI on the head commit and the diff
 *          (budgeted by `buildReviewDiff`) go to Claude Opus 5.5 with
 *          structured output; the verdict is made consistent with its own
 *          findings (`normalizeReview`), stored with the reviewed head SHA,
 *          model, tokens and cost, added to the fix timeline ("AI review:
 *          hold"), and posted as one PR comment (no report text; a link to
 *          the console) that later reviews edit in place. A "fix_first"
 *          verdict also queues one review follow-up (ADR 0032,
 *          `review-followup`).
 *   A skipped or failed run keeps the last completed verdict, so a hold stays
 *   a hold. A model error retries after 10 min × tries.
 *
 * Re-reviews (ADR 0030 amendment 2026-12-09, P2-14; fix-review-incremental.ts):
 *   - the newest head: a caller that pushed wrote it to fix_attempts.commit_sha;
 *     when GitHub does not show it yet, the first try waits 2 minutes instead
 *     of reviewing the old head; after the save the head is read again, and a
 *     head that moved during the review is queued for review;
 *   - reused: the same head with the same CI verdict is never reviewed twice
 *     unless a person forced a fresh review (no model call, no comment);
 *   - carried: new commits that change none of the PR's own files (a base
 *     merge) keep the verdict for the new head (no model call);
 *   - incremental: a later head reads only the commits since the reviewed one,
 *     the earlier must-fix list to check off, and the report's summary and
 *     diagnosis; earlier blocker and major findings on files the commits did
 *     not touch are kept in code. A full review for the first pass, a
 *     person's forced run, a combined fix, an earlier review that was cut,
 *     did not fix the report or said hold, a history GitHub cannot compare,
 *     and a rewrite of more than half the PR's changed lines;
 *   - the round cap: after 3 automatic model reviews of a PR, an automatic run
 *     is skipped ("round_cap") until a person asks for the next one;
 *   - each run adds its tokens and cost to the row's totals.
 *
 * Readying (host repos skip CI on drafts, ADR 0047): a draft PR is marked
 * ready only on "merge", and only while the reviewed commit is still the PR's
 * head. "fix_first" leaves it a draft: its follow-up (ADR 0032) pushes a new
 * commit, so CI on this one would be spent on a head nobody merges.
 * fix-worker opens every PR as a draft and queues this review; its PR is
 * also never readied when the model's own check flagged the fix. When no review can run for it (review off, no
 * Anthropic key, AI budget used up) and it has no verdict yet, the
 * self-check alone decides, as before ADR 0047.
 *
 * Nothing here merges. A "hold" verdict makes every Mushi merge path refuse
 * until a person overrides it from the console with a reason.
 *
 * Wall clock: the repo assumes 150 s per edge invocation (inventory-propose
 * keeps a 110 s run budget). Reviews run in parallel, each model call aborts
 * at 100 s, and usage is recorded as soon as the call returns.
 *
 * Auth: `requireServiceRoleAuth`. Invoked by pg_cron `mushi-agent-pr-review`
 * (migration 20261020172855, `3-53/10 * * * *`) and by
 * POST /v1/admin/fixes/:id/review (re-run).
 */

import { withPlainWriting } from '../_shared/plain-writing.ts'
import { guardProse } from '../_shared/prose-guard.ts'
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { z } from 'npm:zod@3'
import { getServiceClient } from '../_shared/db.ts'
import { log as rootLog } from '../_shared/logger.ts'
import { withSentry } from '../_shared/sentry.ts'
import { requireServiceRoleAuth } from '../_shared/auth.ts'
import { resolveLlmKey, type ResolvedKey } from '../_shared/byok.ts'
import { runWithKeyPrivacy } from '../_shared/route-request-params.ts'
import { claudeGenerateObject } from '../_shared/claude-messages.ts'
import { isClaudeRefusal, resolveClaudeModel } from '../_shared/claude-request.ts'
import { isQuotaMessage } from '../_shared/llm-quota.ts'
import { priceLlmCall } from '../_shared/llm-cost.ts'
import { recordLlmUsage, extractLlmUsage, servedModel } from '../_shared/llm-usage.ts'
import { loadKnownModelIds } from '../_shared/known-models.ts'
import { sanitizeForLLM } from '../_shared/sanitize.ts'
import { reviewNoticeForReports } from '../_shared/ai-addressed-text.ts'
import { mapWithConcurrency } from '../_shared/concurrency.ts'
import { startCronRun } from '../_shared/telemetry.ts'
import { fetchWithTimeout } from '../_shared/http.ts'
import {
  fetchPullRequestDetails,
  fetchPullRequestFiles,
  installationIdForAttempt,
  markPullRequestReady,
  resolveProjectGithubToken,
  type GithubRepoRef,
  type PullRequestDetails,
  type PullRequestFile,
} from '../_shared/github.ts'
import { canonicalPrUrl, parsePullRequestUrl } from '../_shared/pr-substance.ts'
import { githubJobScope } from '../_shared/github-job-scope.ts'
import { DISPATCHABLE_CLOUD_AGENTS, FIX_WORKER_AGENTS } from '../_shared/agent-adapters.ts'
import { AGENT_PR_REVIEW_EFFORT, AGENT_PR_REVIEW_MODEL, OPENAI_PRIMARY } from '../_shared/models.ts'
import { reviewBudgetSpent } from '../_shared/report-auto-budget.ts'
import { readReopenedAt, readReportAutoUsage, storeAutoPause } from '../_shared/report-auto-budget-db.ts'
import { approvedAcceptanceCheck, queueAcceptanceRun } from '../_shared/acceptance-run.ts'
import { enqueueFixReview, isMissingRoundColumn, REVIEW_ROUND_COLUMNS, requeueReviewForNewHead } from '../_shared/fix-review-db.ts'
import {
  buildIncrementalReviewPrompt,
  carriedFindings,
  overRoundCap,
  roundCapFor,
  planReview,
  reviewReusable,
  type ReviewCompare,
  type ReviewMemory,
  type ReviewPlan,
} from '../_shared/fix-review-incremental.ts'
import { enqueueReviewFollowup } from '../_shared/review-followup-db.ts'
import type { AgentHold } from '../_shared/ai-scan/no-agent.ts'
import { cursorReviewTurn, endCursorReview, reviewerHold, type CursorReviewTurn, type CursorReviewTurnInput } from '../_shared/cursor-review-db.ts'
import { CURSOR_REVIEW_POLL_MS, type CursorReviewState } from '../_shared/cursor-review.ts'
import { modelFamily } from '../_shared/model-router.ts'
import { changeRisk, riskSeverity } from '../_shared/quality-gate.ts'
import { fixAboutAreas } from '../_shared/fix-about-db.ts'
import { fixRiskOf } from '../_shared/fix-risk.ts'
import { reportForModel, textForModel } from '../_shared/report-for-model.ts'
import { filesNamedByReport } from '../_shared/already-fixed-proof.ts'
import { gatherReviewFiles, renderReviewFiles, REVIEW_FILES_RULES, type ReviewChangedFile } from '../_shared/review-files.ts'
import {
  AGENT_PR_REVIEW_SYSTEM_PROMPT,
  agentPrReviewSchema,
  buildReviewDiff,
  buildReviewPrompt,
  ciPromptText,
  describeCi,
  failedRequestLines,
  fenceUntrusted,
  formatReviewComment,
  normalizeReview,
  personRequestsFrom,
  revealInvisibleUnicode,
  reviewExperienceContext,
  REVIEW_RUN_STALE_MS,
  REVIEW_SKIP_REASONS,
  VERDICT_LABEL,
  type AgentPrReviewRaw,
  type NormalizedReview,
  type ReviewSkipReason,
  type ReviewExperienceContext,
  type ReviewDiff,
  type ReviewVerdict,
} from '../_shared/fix-review.ts'
import { textOnly } from '../_shared/outbound-text.ts'

const log = rootLog.child('agent-pr-review')

/**
 * Reviews run per tick, side by side (each call is capped at 100 s, so the
 * tick stays inside the function's wall time). 3 a tick fell behind on
 * 2026-10-23: 74 queued, the oldest 4 hours old, while the merge queue
 * waited on re-reviews; one per app across 8 apps keeps every app moving.
 */
export const REVIEW_BATCH = 8
/**
 * Fairness: one project's backlog cannot take every slot of a tick. Every
 * project with a due review gets one slot first; slots left over then go
 * round-robin, up to this many per project. At 1, three apps with large
 * backlogs moved at 6 reviews an hour each while most of the 8 slots sat
 * idle (2026-11-06: 163 glot, 56 tsumagoi, 52 sbc approvals waiting).
 */
export const REVIEW_MAX_PER_PROJECT_PER_TICK = 3
/** Due rows read per tick to fill the batch fairly (one app's backlog can fill 30). */
const QUEUE_SCAN = 120
export const REVIEW_MAX_TRIES = 3
export const REVIEW_STALE_MS = REVIEW_RUN_STALE_MS
/** A model error waits this long × tries before the next try. */
export const REVIEW_RETRY_BACKOFF_MS = 10 * 60_000
/**
 * Under the 150 s edge wall clock the repo assumes (inventory-propose runs a
 * 110 s budget), with room left to record usage and store the verdict.
 */
export const REVIEW_CALL_TIMEOUT_MS = 100_000
/**
 * Thinking counts toward max_tokens. 8k is about what Opus 5.5 writes in the
 * 100 s window; a larger cap would only be cut off by the timeout. Worst case
 * per try: ~35k input × $4 + 8k output × $20 per MTok ≈ $0.30.
 */
export const REVIEW_MAX_TOKENS = 8_000
export const BACKFILL_DEFAULT_LIMIT = 50
export const BACKFILL_MAX_LIMIT = 200
/** Pages of open PRs one backfill reads at most (pageSize = max(limit, default)). */
const BACKFILL_MAX_PAGES = 10

/** GitHub's API can lag a fresh push by seconds: the first try waits this long for the head a caller pushed. */
export const HEAD_LAG_RETRY_MS = 2 * 60_000

const ATTEMPT_COLUMNS =
  'id, project_id, report_id, agent, status, pr_url, pr_number, pr_state, merged_at, branch, branch_name, repo_id, commit_sha, check_run_status, check_run_conclusion, ci_infra, review_passed'
const REPORT_COLUMNS = 'id, summary, description, category, severity, component, reproduction_steps, stage2_analysis, network_logs, environment, breadcrumbs, console_logs'
const QUEUE_COLUMNS = 'id, fix_attempt_id, project_id, report_id, attempts, comment_id'

interface QueueRow {
  id: string
  fix_attempt_id: string
  project_id: string
  report_id: string | null
  attempts: number | null
  comment_id: number | string | null
}

interface AttemptRow {
  id: string
  project_id: string
  report_id: string | null
  agent: string
  status: string
  pr_url: string | null
  pr_number: number | null
  pr_state: string | null
  merged_at: string | null
  branch: string | null
  branch_name: string | null
  repo_id: string | null
  /** The newest head Mushi knows of (a push it made, the webhook, a review). */
  commit_sha?: string | null
  check_run_status: string | null
  check_run_conclusion: string | null
  /** The CI verdict for the PR head (Plan 022); an infra verdict never holds a merge. */
  ci_infra?: unknown
  /** fix-worker's own check of its fix (false: flagged, the PR stays a draft). */
  review_passed?: boolean | null
}

export interface ModelCallInput {
  apiKey: string
  /** 'openai' when the review runs on an OpenAI key (ADR 0039 amendment, 2026-10-31). */
  provider?: 'anthropic' | 'openai'
  /** The key's own base URL (an OpenRouter key is never sent to api.openai.com). */
  baseUrl?: string
  model: string
  system: string
  prompt: string
  abortSignal?: AbortSignal
}

export interface ModelCallResult {
  object: AgentPrReviewRaw
  usage?: { promptTokens?: number; completionTokens?: number }
  response?: { modelId?: string }
}

export interface ReviewDeps {
  now?: () => Date
  /** The claim token for a run; injectable so tests can assert the guarded writes. */
  newRunId?: () => string
  resolveAnthropicKey?: (db: SupabaseClient, projectId: string) => Promise<ResolvedKey | null>
  /** The OpenAI key a review falls back to; tests pin it (defaults to resolveLlmKey). */
  resolveOpenAiKey?: (db: SupabaseClient, projectId: string) => Promise<ResolvedKey | null>
  resolveGithubToken?: (db: SupabaseClient, attempt: AttemptRow) => Promise<string | null>
  fetchPr?: (token: string, ref: GithubRepoRef, n: number) => Promise<PullRequestDetails | null>
  fetchFiles?: (token: string, ref: GithubRepoRef, n: number) => Promise<{ files: PullRequestFile[]; complete: boolean } | null>
  /** GitHub's compare of the reviewed head with the new one (a re-review's delta); null when it cannot be read. */
  fetchCompare?: (db: SupabaseClient, attempt: AttemptRow, ref: GithubRepoRef, base: string, head: string) => Promise<ReviewCompare | null>
  callModel?: (input: ModelCallInput) => Promise<ModelCallResult>
  /** The platform reviewer model (env `AGENT_PR_REVIEW_MODEL`); tests pin it. */
  platformModel?: string | null
  upsertComment?: (
    token: string,
    ref: GithubRepoRef,
    n: number,
    body: string,
    existingId: number | null,
  ) => Promise<{ id: number; url: string } | null>
  markReady?: (
    token: string,
    ref: GithubRepoRef,
    n: number,
  ) => Promise<{ ok: boolean; alreadyReady: boolean; message?: string }>
  consoleBaseUrl?: () => string
  /** The repository files an API review reads beside the diff (default: gatherReviewFiles). */
  gatherFiles?: typeof gatherReviewFiles
  /** A skipped review stops the Cursor run it still has (default: endCursorReview). */
  endCursorReview?: typeof endCursorReview
  /** Asked when no review runs: a paused app or a held repo keeps its draft (default: reviewerHold). */
  reviewerHold?: (db: SupabaseClient, projectId: string) => Promise<AgentHold | null>
  /** ADR 0140: the review's Cursor turn on the router's apps; tests pin it (default: cursorReviewTurn). */
  cursorReview?: (db: SupabaseClient, input: CursorReviewTurnInput) => Promise<CursorReviewTurn>
  /** Where a "may already be fixed" review sends the report's approved acceptance check (review r3 P1-3). */
  runAcceptanceCheck?: (db: ReturnType<typeof getServiceClient>, input: { projectId: string; reportId: string }) => Promise<boolean>
}

export type ReviewOutcome =
  | { outcome: 'completed'; verdict: ReviewVerdict; mode?: 'full' | 'incremental' }
  /** The stored verdict answers this run (same head, same CI verdict): no model call. */
  | { outcome: 'reused'; verdict: ReviewVerdict }
  /** The new commits change none of the PR's own files: the verdict holds for the new head. */
  | { outcome: 'carried'; verdict: ReviewVerdict }
  | { outcome: 'skipped'; reason: ReviewSkipReason }
  | { outcome: 'retry' | 'failed'; error: string }
  | { outcome: 'not_claimed' }
  | { outcome: 'superseded' }

export interface ReviewRunSummary {
  requeued: number
  /** Reviews a missing or spent key stopped, queued again once a newer working key exists. */
  resumed: number
  gaveUp: number
  enqueued: number
  claimed: number
  completed: number
  skipped: number
  retried: number
  failed: number
  superseded: number
  /** Runs answered without a model call: the same inputs (reused) or a base merge (carried). */
  reused: number
  carried: number
  verdicts: Record<ReviewVerdict, number>
  results: Array<{ reviewId: string; fixAttemptId: string } & ReviewOutcome>
}

export interface ReviewRunOptions {
  backfill?: boolean
  limit?: number
  fixAttemptId?: string
  force?: boolean
}

// ─────────────────────────────────────────────────────────────────────────────
// Default I/O
// ─────────────────────────────────────────────────────────────────────────────

/** A token limited to the PR's repo and the review's permissions (github-job-scope.ts, ADR 0088). */
async function defaultResolveGithubToken(db: SupabaseClient, attempt: AttemptRow): Promise<string | null> {
  const pr = parsePullRequestUrl(canonicalPrUrl(attempt.pr_url) ?? '')
  if (!pr) return null
  const installationId = await installationIdForAttempt(db, attempt)
  return resolveProjectGithubToken(db, attempt.project_id, installationId, { scope: githubJobScope('pr_review', `${pr.owner}/${pr.repo}`) })
}

/**
 * GitHub's compare of `base...head` for a re-review. GitHub serves it under
 * Contents, which the review token (pull requests only, ADR 0088) does not
 * carry, so it reads with the `read` job scope. Null on any failure: the
 * review then reads the whole pull request.
 *
 * @internal Exported for tests only.
 */
export async function defaultFetchCompare(db: SupabaseClient, attempt: AttemptRow, ref: GithubRepoRef, base: string, head: string): Promise<ReviewCompare | null> {
  try {
    const installationId = await installationIdForAttempt(db, attempt)
    const token = await resolveProjectGithubToken(db, attempt.project_id, installationId, { scope: githubJobScope('read', `${ref.owner}/${ref.repo}`) })
    if (!token) return null
    const res = await fetchWithTimeout(
      `https://api.github.com/repos/${ref.owner}/${ref.repo}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`,
      { headers: githubHeaders(token) },
    )
    if (!res.ok) return null
    return parseCompare(await res.json().catch(() => null))
  } catch {
    return null
  }
}

/**
 * A compare response as a re-review reads it. GitHub lists at most 300 files
 * and 250 commits; either limit marks it incomplete.
 *
 * @internal Exported for tests only.
 */
export function parseCompare(body: unknown): ReviewCompare | null {
  const b = body as {
    status?: unknown
    total_commits?: unknown
    commits?: Array<{ parents?: unknown[] } | null>
    files?: Array<{ filename?: unknown; status?: unknown; additions?: unknown; deletions?: unknown; patch?: unknown } | null>
  } | null
  if (!b || typeof b.status !== 'string') return null
  const commits = Array.isArray(b.commits) ? b.commits : []
  const files = (Array.isArray(b.files) ? b.files : [])
    .filter((f): f is NonNullable<typeof f> => !!f && typeof f.filename === 'string')
    .map((f) => ({
      filename: f.filename as string,
      status: typeof f.status === 'string' ? f.status : 'modified',
      additions: typeof f.additions === 'number' ? f.additions : 0,
      deletions: typeof f.deletions === 'number' ? f.deletions : 0,
      patch: typeof f.patch === 'string' ? f.patch : null,
    }))
  const total = typeof b.total_commits === 'number' ? b.total_commits : commits.length
  return {
    status: b.status,
    files,
    complete: files.length < 300 && total <= commits.length,
    mergedBase: commits.some((c) => Array.isArray(c?.parents) && c!.parents!.length > 1),
  }
}

const MEMORY_BASE = 'verdict, risk, head_sha, fixes_report, findings, removes_behavior, needs_human_decision, summary, ci_state, diff_truncated, diff_stats'

/**
 * The row's last review and its rounds, read apart from QUEUE_COLUMNS: a
 * database before migration 20261215171500 has no round columns (then no
 * cap, no force), one before 20261207150200 no members. `rounds` says whether
 * the round columns exist, so the save writes them only then. Null memory on
 * any other failure: the run is a plain full review.
 *
 * @internal Exported for tests only.
 */
export async function readReviewMemory(db: SupabaseClient, reviewId: string): Promise<{ memory: (ReviewMemory & { diff_stats?: unknown }) | null; rounds: boolean }> {
  const read = async (columns: string) => {
    try {
      const { data, error } = await db.from('fix_reviews').select(columns).eq('id', reviewId).maybeSingle()
      if (error || !data || typeof data !== 'object' || Array.isArray(data)) return null
      return data as Record<string, unknown>
    } catch {
      return null
    }
  }
  const shape = (r: Record<string, unknown>, rounds: boolean) => ({
    memory: {
      verdict: (r.verdict as ReviewVerdict | null) ?? null,
      head_sha: typeof r.head_sha === 'string' ? r.head_sha : null,
      fixes_report: typeof r.fixes_report === 'boolean' ? r.fixes_report : null,
      findings: Array.isArray(r.findings) ? (r.findings as ReviewMemory['findings']) : null,
      removes_behavior: Array.isArray(r.removes_behavior) ? (r.removes_behavior as string[]) : null,
      needs_human_decision: typeof r.needs_human_decision === 'string' ? r.needs_human_decision : null,
      summary: typeof r.summary === 'string' ? r.summary : null,
      risk: typeof r.risk === 'string' ? r.risk : null,
      ci_state: typeof r.ci_state === 'string' ? r.ci_state : null,
      diff_truncated: typeof r.diff_truncated === 'boolean' ? r.diff_truncated : null,
      members: Array.isArray(r.members) ? r.members : null,
      diff_stats: r.diff_stats,
      auto_rounds: rounds && typeof r.auto_rounds === 'number' ? r.auto_rounds : null,
      person_requested: rounds ? r.person_requested === true : null,
      fresh_requested: rounds ? r.fresh_requested === true : null,
      total_input_tokens: rounds ? ((r.total_input_tokens as number | string | null) ?? null) : null,
      total_output_tokens: rounds ? ((r.total_output_tokens as number | string | null) ?? null) : null,
      total_cost_usd: rounds ? ((r.total_cost_usd as number | string | null) ?? null) : null,
    },
    rounds,
  })
  const full = await read(`${MEMORY_BASE}, members, ${REVIEW_ROUND_COLUMNS.join(', ')}`)
  if (full) return shape(full, true)
  const base = (await read(`${MEMORY_BASE}, members`)) ?? (await read(MEMORY_BASE))
  return base ? shape(base, false) : { memory: null, rounds: false }
}

/**
 * The reviewer model: the project's `agent_pr_review_model`, else the
 * platform's `AGENT_PR_REVIEW_MODEL` env, else the code default. A better
 * Claude model is a setting away, never a deploy. Retired ids map back to the
 * default (`resolveClaudeModel`), and a non-Claude id does too: the review
 * always runs on the project's Anthropic key.
 *
 * @internal Exported for tests only.
 */
export function pickReviewModel(projectModel: string | null | undefined, platformModel: string | null | undefined): string {
  const chosen = (projectModel ?? '').trim() || (platformModel ?? '').trim()
  const resolved = resolveClaudeModel(chosen, AGENT_PR_REVIEW_MODEL)
  return /^claude-/.test(resolved) ? resolved : AGENT_PR_REVIEW_MODEL
}

/**
 * The key a review runs on: the app's own (or its organization's) Claude key,
 * else its OpenAI key (ADR 0039 amendment, 2026-10-31). An organization that
 * runs AI on OpenAI gets no Claude key from the resolver, so its reviews move
 * to OpenAI; one whose Claude key ran out moves too, instead of every review
 * stopping as "no key" and Decide for me (ADR 0055) waiting forever. Never the
 * platform key: a review the app did not pay for is not one Mushi absorbs.
 *
 * @internal Exported for tests only.
 */
export async function resolveReviewKey(
  db: SupabaseClient,
  projectId: string,
  resolve: (db: SupabaseClient, projectId: string, provider: 'anthropic' | 'openai') => Promise<ResolvedKey | null> = (d, p, provider) => resolveLlmKey(d, p, provider),
): Promise<(ResolvedKey & { reviewProvider: 'anthropic' | 'openai' }) | null> {
  const claude = await resolve(db, projectId, 'anthropic')
  if (claude && claude.source === 'byok') return { ...claude, reviewProvider: 'anthropic' }
  const openai = await resolve(db, projectId, 'openai')
  if (openai && openai.source === 'byok') return { ...openai, reviewProvider: 'openai' }
  return null
}

/**
 * How a verdict names its reviewer: "Opus" for Claude Opus, "GPT" for an OpenAI model, and the
 * family's own name for the others a Cursor review can run on.
 *
 * @internal Exported for tests only.
 */
export function reviewerName(model: string): string {
  // ADR 0140: a Cursor review can run on any family the router picks.
  const id = (model.split('/').pop() ?? model).toLowerCase()
  if (id.startsWith('gpt-')) return 'GPT'
  if (id.startsWith('gemini')) return 'Gemini'
  if (id.startsWith('grok')) return 'Grok'
  if (id.startsWith('claude-sonnet')) return 'Sonnet'
  if (id.startsWith('claude-fable')) return 'Fable'
  if (id.startsWith('claude-haiku')) return 'Haiku'
  return 'Opus'
}

/**
 * The OpenAI reviewer model: the project's `agent_pr_review_model` when it is
 * an OpenAI id (`gpt-…`), else GPT-6.1 Sol (`OPENAI_PRIMARY`).
 *
 * @internal Exported for tests only.
 */
export function pickOpenAiReviewModel(projectModel: string | null | undefined): string {
  const chosen = (projectModel ?? '').trim()
  return /^(openai\/)?gpt-[A-Za-z0-9._-]+$/.test(chosen) ? chosen : OPENAI_PRIMARY
}

/**
 * Whether reviews are on and which model the project chose. A failed read
 * reviews on the default (the switch defaults to true). Before migration
 * 20261022021555 adds `agent_pr_review_model`, naming it fails the read, so it
 * is read again without it: a project that turned reviews off stays off.
 *
 * @internal Exported for tests only.
 */
export async function readReviewSettings(
  db: SupabaseClient,
  projectId: string,
): Promise<{ enabled: boolean; model: string | null }> {
  const read = (columns: string) =>
    db.from('project_settings').select(columns).eq('project_id', projectId).maybeSingle()
  let { data, error } = await read('agent_pr_review_enabled, agent_pr_review_model')
  if (error) ({ data, error } = await read('agent_pr_review_enabled'))
  const row = (data as { agent_pr_review_enabled?: boolean | null; agent_pr_review_model?: string | null } | null) ?? null
  return { enabled: row?.agent_pr_review_enabled !== false, model: row?.agent_pr_review_model ?? null }
}

async function defaultCallModel(input: ModelCallInput): Promise<ModelCallResult> {
  if (input.provider === 'openai') {
    // The same call the second-family judge makes (fix-verifier, ADR 0035).
    const [{ generateObject }, { openAiProvider }] = await Promise.all([
      import('../_shared/ai-sdk.ts'),
      import('../_shared/openai-compat.ts'),
    ])
    const openai = openAiProvider({ apiKey: input.apiKey, ...(input.baseUrl ? { baseURL: input.baseUrl } : {}) })
    const result = await generateObject({
      // structuredOutputs:false: the schema's show-only experience fields are .optional() (ADR 0131),
      // which OpenAI's strict mode rejects (MUSHI-MUSHI-SERVER-1V guard).
      model: openai(input.model, { structuredOutputs: false }),
      schema: agentPrReviewSchema,
      system: input.system,
      prompt: input.prompt,
      maxTokens: REVIEW_MAX_TOKENS,
      abortSignal: input.abortSignal,
    })
    return result as unknown as ModelCallResult
  }
  const result = await claudeGenerateObject({
    apiKey: input.apiKey,
    model: input.model,
    schema: agentPrReviewSchema,
    effort: AGENT_PR_REVIEW_EFFORT,
    system: input.system,
    prompt: input.prompt,
    maxTokens: REVIEW_MAX_TOKENS,
    timeoutMs: REVIEW_CALL_TIMEOUT_MS,
    abortSignal: input.abortSignal,
  })
  return result as unknown as ModelCallResult
}

/** Console base for the report link; ADMIN_BASE_URL wins when it is an https URL. */
function defaultConsoleBaseUrl(): string {
  const env = typeof Deno !== 'undefined' ? Deno.env.get('ADMIN_BASE_URL') : undefined
  return env && /^https:\/\//.test(env) ? env.replace(/\/$/, '') : 'https://mushi.kensaur.us'
}

function githubHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'Content-Type': 'application/json',
  }
}

/** The review with every text in it as words (outbound-text.ts): the comment is on GitHub, the console keeps the original. */
function wordsOnly<T>(value: T): T {
  if (typeof value === 'string') return textOnly(value) as T
  if (Array.isArray(value)) return value.map(wordsOnly) as T
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, wordsOnly(v)])) as T
  return value
}

/** One Mushi review comment per PR: edit the earlier one, else post a new one. */
async function defaultUpsertComment(
  token: string,
  ref: GithubRepoRef,
  n: number,
  body: string,
  existingId: number | null,
): Promise<{ id: number; url: string } | null> {
  const base = `https://api.github.com/repos/${ref.owner}/${ref.repo}`
  if (existingId) {
    const res = await fetchWithTimeout(`${base}/issues/comments/${existingId}`, {
      method: 'PATCH',
      headers: githubHeaders(token),
      body: JSON.stringify({ body }),
    })
    if (res.ok) {
      const json = (await res.json()) as { id?: number; html_url?: string }
      return { id: json.id ?? existingId, url: json.html_url ?? '' }
    }
    if (res.status !== 404) throw new Error(`comment update ${res.status}`)
  }
  const res = await fetchWithTimeout(`${base}/issues/${n}/comments`, {
    method: 'POST',
    headers: githubHeaders(token),
    body: JSON.stringify({ body }),
  })
  if (!res.ok) throw new Error(`comment post ${res.status}`)
  const json = (await res.json()) as { id?: number; html_url?: string }
  return json.id ? { id: json.id, url: json.html_url ?? '' } : null
}

// ─────────────────────────────────────────────────────────────────────────────
// Timeline events
// ─────────────────────────────────────────────────────────────────────────────

async function insertReviewEvent(
  db: SupabaseClient,
  target: { id: string; fix_attempt_id: string; project_id: string },
  ev: { status: 'ok' | 'fail' | 'pending'; label: string; detail: string; dedupe: string; payload: Record<string, unknown> },
): Promise<void> {
  const { error } = await db.from('fix_events').insert({
    fix_attempt_id: target.fix_attempt_id,
    project_id: target.project_id,
    kind: 'reviewed',
    status: ev.status,
    label: ev.label,
    detail: ev.detail.slice(0, 500),
    at: new Date().toISOString(),
    dedupe_key: ev.dedupe,
    payload: ev.payload,
  })
  if (error && error.code !== '23505') log.warn('fix_events review insert failed (non-fatal)', { reviewId: target.id, err: error.message })
}

// ─────────────────────────────────────────────────────────────────────────────
// Queue maintenance
// ─────────────────────────────────────────────────────────────────────────────

async function recoverStale(db: SupabaseClient, now: Date): Promise<{ requeued: number; gaveUp: number }> {
  const staleIso = new Date(now.getTime() - REVIEW_STALE_MS).toISOString()
  const at = now.toISOString()
  const message = `The review did not finish after ${REVIEW_MAX_TRIES} tries.`
  const { data: gaveUp } = await db
    .from('fix_reviews')
    .update({ status: 'failed', run_id: null, error: message, completed_at: at, updated_at: at })
    .eq('status', 'running')
    .lt('started_at', staleIso)
    .gte('attempts', REVIEW_MAX_TRIES)
    .select('id, fix_attempt_id, project_id, attempts')
  for (const row of (gaveUp ?? []) as Array<{ id: string; fix_attempt_id: string; project_id: string; attempts: number | null }>) {
    await insertReviewEvent(db, row, {
      status: 'pending',
      label: 'AI review failed',
      detail: message,
      dedupe: `review-fail:${row.id}:${row.attempts ?? REVIEW_MAX_TRIES}`,
      payload: { reviewId: row.id, gaveUp: true },
    })
  }
  const { data: requeued } = await db
    .from('fix_reviews')
    .update({ status: 'queued', run_id: null, queued_at: at, updated_at: at })
    .eq('status', 'running')
    .lt('started_at', staleIso)
    .lt('attempts', REVIEW_MAX_TRIES)
    .select('id')
  return { requeued: requeued?.length ?? 0, gaveUp: gaveUp?.length ?? 0 }
}

const RESUME_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000
const RESUME_SCAN = 300

/** A review that stopped because its app had no working Claude key, or the key ran out. */
export function stoppedForKey(row: { status: string; skip_reason: string | null; error: string | null }): boolean {
  if (row.status === 'skipped') return row.skip_reason === 'no_anthropic_key' || row.skip_reason === 'repo_needs_a_person' || row.skip_reason === 'agents_paused'
  return row.status === 'failed' && !!row.error && isQuotaMessage(row.error)
}

/**
 * Reviews a missing or spent Claude key stopped are queued again once their
 * app resolves a working key that was added or replaced after they stopped,
 * and only while the PR is still open. On 2026-10-28 24 of them waited for a
 * person to press Re-run after the owner had already added the new key; a
 * key changed before the stop never resumes them, so a still-spent key does
 * not loop.
 */
export async function resumeKeyBlocked(
  db: SupabaseClient,
  now: Date,
  resolveKey: (db: SupabaseClient, projectId: string) => Promise<ResolvedKey | null> = (d, p) => resolveReviewKey(d, p),
): Promise<number> {
  const since = new Date(now.getTime() - RESUME_LOOKBACK_MS).toISOString()
  const { data } = await db
    .from('fix_reviews')
    .select('id, project_id, fix_attempt_id, status, skip_reason, error, completed_at')
    .in('status', ['skipped', 'failed'])
    .gte('completed_at', since)
    .order('completed_at', { ascending: false })
    .limit(RESUME_SCAN)
  type Row = { id: string; project_id: string; fix_attempt_id: string; status: string; skip_reason: string | null; error: string | null; completed_at: string | null }
  const stopped = ((data ?? []) as Row[]).filter(stoppedForKey)
  if (stopped.length === 0) return 0

  const { data: open } = await db
    .from('fix_attempts')
    .select('id')
    .in('id', [...new Set(stopped.map((r) => r.fix_attempt_id))])
    .in('pr_state', ['open', 'draft'])
  const openIds = new Set(((open ?? []) as Array<{ id: string }>).map((a) => a.id))

  // When each app's working key last changed, or null when it has none.
  const keyChangedAt = new Map<string, string | null>()
  for (const projectId of new Set(stopped.map((r) => r.project_id))) {
    let changed: string | null = null
    try {
      const key = await resolveKey(db, projectId)
      if (key?.source === 'byok' && key.keyId) {
        const { data: row } = await db.from('byok_keys').select('status, created_at, rotated_at').eq('id', key.keyId).maybeSingle()
        const k = row as { status: string; created_at: string; rotated_at: string | null } | null
        if (k && k.status === 'active') changed = k.rotated_at && k.rotated_at > k.created_at ? k.rotated_at : k.created_at
      }
    } catch {
      changed = null
    }
    keyChangedAt.set(projectId, changed)
  }

  const ids = stopped
    .filter((r) => openIds.has(r.fix_attempt_id))
    .filter((r) => {
      const changed = keyChangedAt.get(r.project_id)
      return !!changed && !!r.completed_at && changed > r.completed_at
    })
    .map((r) => r.id)
  if (ids.length === 0) return 0
  const at = now.toISOString()
  const { data: resumed } = await db
    .from('fix_reviews')
    .update({ status: 'queued', run_id: null, attempts: 0, error: null, skip_reason: null, completed_at: null, queued_at: at, updated_at: at })
    .in('id', ids)
    .in('status', ['skipped', 'failed'])
    .select('id')
  return resumed?.length ?? 0
}

/** Queue a review for each open cloud-agent or fix-worker PR that has none. */
export async function enqueueBackfill(db: SupabaseClient, limit: number, now: Date): Promise<number> {
  // Page through open cloud-agent PRs newest first, skipping ones that already
  // have a review, until `limit` new reviews are queued. Reading only the
  // newest `limit` rows (2026-10-21) never reached older unreviewed PRs once
  // the newest ones were all reviewed: mushi-mushi #524–#532 stayed unreviewed.
  const pageSize = Math.max(limit, BACKFILL_DEFAULT_LIMIT)
  const seen = new Set<string>()
  let queued = 0
  for (let page = 0; page < BACKFILL_MAX_PAGES && queued < limit; page++) {
    const from = page * pageSize
    const { data: open, error } = await db
      .from('fix_attempts')
      .select('id, project_id, report_id, pr_url')
      .in('agent', [...DISPATCHABLE_CLOUD_AGENTS, ...FIX_WORKER_AGENTS])
      // One review per PR: a combined fix's lead (ADR 0111).
      .is('combined_into', null)
      .eq('status', 'completed')
      .not('pr_url', 'is', null)
      .in('pr_state', ['open', 'draft'])
      .is('merged_at', null)
      .order('created_at', { ascending: false })
      .range(from, from + pageSize - 1)
    if (error) throw new Error(`backfill: open PR read failed: ${error.message}`)
    const fetched = (open ?? []) as Array<{ id: string; project_id: string; report_id: string | null; pr_url: string | null }>
    const rows = fetched.filter((r) => !seen.has(r.id))
    for (const r of rows) seen.add(r.id)
    if (rows.length === 0) break
    const { data: existing, error: existingErr } = await db
      .from('fix_reviews')
      .select('fix_attempt_id')
      .in('fix_attempt_id', rows.map((r) => r.id))
    if (existingErr) throw new Error(`backfill: review read failed: ${existingErr.message}`)
    const have = new Set(((existing ?? []) as Array<{ fix_attempt_id: string }>).map((r) => r.fix_attempt_id))
    for (const r of rows) {
      if (queued >= limit) break
      if (have.has(r.id)) continue
      const res = await enqueueFixReview(
        db,
        { fixAttemptId: r.id, projectId: r.project_id, reportId: r.report_id, prUrl: r.pr_url },
        { now },
      )
      if (res.queued) queued++
    }
    if (fetched.length < pageSize) break
  }
  return queued
}

/**
 * Round-robin over projects in the order given (re-reviews, then oldest due):
 * every project's first row, then every project's second, and so on, at most
 * `perProject` each, until the batch is full. A project with one due review is
 * never pushed out by another project's backlog; a backlog only uses the slots
 * nobody else needs.
 */
export function pickFairBatch<T extends { project_id: string }>(rows: T[], batch = REVIEW_BATCH, perProject = REVIEW_MAX_PER_PROJECT_PER_TICK): T[] {
  const byProject = new Map<string, T[]>()
  for (const row of rows) {
    const list = byProject.get(row.project_id)
    if (list) list.push(row)
    else byProject.set(row.project_id, [row])
  }
  const out: T[] = []
  for (let round = 0; round < perProject && out.length < batch; round++) {
    for (const list of byProject.values()) {
      if (out.length >= batch) break
      const row = list[round]
      if (row) out.push(row)
    }
  }
  return out
}

// ─────────────────────────────────────────────────────────────────────────────
// One review
// ─────────────────────────────────────────────────────────────────────────────

const EVENT_STATUS: Record<ReviewVerdict, 'ok' | 'pending' | 'fail'> = { merge: 'ok', fix_first: 'pending', hold: 'fail' }

// Marking a draft ready starts CI only where the repo's workflow waits for that (BL-408), so no label promises it.
export const READY_AFTER_REVIEW_LABEL = 'Marked ready after review'
export const READY_WITHOUT_REVIEW_LABEL = 'Marked ready without an AI review'
export const LEFT_DRAFT_LABEL = 'Left a draft: mark it ready for review on GitHub'

/** Skips after which a never-reviewed fix-worker PR falls back to the model's own check (ADR 0047). */
export const NO_REVIEW_FALLBACK_REASONS: ReadonlySet<ReviewSkipReason> = new Set(['review_off', 'no_anthropic_key', 'llm_budget_exceeded'])

/**
 * Whether a verdict readies the PR (ADR 0047): only "merge". A "fix_first"
 * head is about to be replaced by its follow-up's push, and nothing reads CI
 * on it (the findings follow-up sends findings, not CI; CI repair and
 * fix-verifier start from a "merge" review). fix-worker: never a fix its
 * model flagged either.
 */
export function readiesOnVerdict(attempt: { agent: string; review_passed?: boolean | null }, verdict: ReviewVerdict): boolean {
  if (verdict !== 'merge') return false
  return !FIX_WORKER_AGENTS.has(attempt.agent) || attempt.review_passed !== false
}

/**
 * Whether a "merge" review may mark this attempt's draft ready. Mushi's own
 * PRs (fix-worker, the cloud agents it dispatched) may. A draft from anyone
 * else, the local worker included, only where the app turned on
 * project_settings.ready_local_worker_drafts: once ready, Decide for me and
 * the trains merge it, and on 2026-12-03 such drafts were merged with no
 * person asked. Before that column exists, as before.
 *
 * @internal Exported for tests only.
 */
export async function mayReadyDraft(db: SupabaseClient, attempt: { agent: string; project_id: string }): Promise<boolean> {
  if (FIX_WORKER_AGENTS.has(attempt.agent) || DISPATCHABLE_CLOUD_AGENTS.has(attempt.agent)) return true
  const { data, error } = await db.from('project_settings').select('ready_local_worker_drafts').eq('project_id', attempt.project_id).maybeSingle()
  if (error) return (error as { code?: string }).code === '42703' || (error as { code?: string }).code === 'PGRST204'
  return (data as { ready_local_worker_drafts?: boolean | null } | null)?.ready_local_worker_drafts === true
}

/**
 * No review can run for this project. A fix-worker PR that was never
 * reviewed is readied when its model's own check passed, as before ADR 0047,
 * so it is not stranded as a draft; a PR with any verdict on record keeps it,
 * and so does one of an app where no agent may start now (`hold`).
 */
async function readyWithoutReview(
  db: SupabaseClient,
  row: QueueRow,
  attempt: AttemptRow,
  reason: ReviewSkipReason,
  hold: AgentHold | null,
  deps: ReviewDeps,
): Promise<void> {
  const { data: last } = await db.from('fix_reviews').select('verdict').eq('id', row.id).maybeSingle()
  if ((last as { verdict?: string | null } | null)?.verdict) return
  const pr = attempt.pr_url ? parsePullRequestUrl(attempt.pr_url) : null
  if (!pr) return
  const token = await (deps.resolveGithubToken ?? defaultResolveGithubToken)(db, attempt)
  if (!token) return
  const ref: GithubRepoRef = { owner: pr.owner, repo: pr.repo }
  const details = await (deps.fetchPr ?? fetchPullRequestDetails)(token, ref, pr.number)
  if (!details || details.merged || details.state === 'closed' || details.draft !== true) return
  // Paused, stopped, or a repo a person must clean (or that could not be read): the draft waits for a person.
  if (hold) {
    await insertReviewEvent(db, row, {
      status: 'pending',
      label: LEFT_DRAFT_LABEL,
      detail: `${REVIEW_SKIP_REASONS[reason]}. ${hold.reason}`,
      dedupe: `review-draft:${row.id}:${details.headSha ?? 'none'}`,
      payload: { reviewId: row.id, skipReason: reason, headSha: details.headSha ?? null },
    })
    return
  }
  const ready = await (deps.markReady ?? markPullRequestReady)(token, ref, pr.number)
  if (ready.ok && !ready.alreadyReady) {
    await insertReviewEvent(db, row, {
      status: 'ok',
      label: READY_WITHOUT_REVIEW_LABEL,
      detail: `${REVIEW_SKIP_REASONS[reason]}. The fix passed its own check.`,
      dedupe: `review-ready-noreview:${row.id}:${details.headSha ?? 'none'}`,
      payload: { reviewId: row.id, skipReason: reason, headSha: details.headSha ?? null },
    })
  } else if (!ready.ok) {
    log.warn('PR not marked ready (no review)', { reviewId: row.id, message: ready.message })
  }
}

/**
 * ADR 0131: each report's breakdown and layer trace, read apart from REPORT_COLUMNS so a database
 * without reports.eb_primary (before 20261213300000) still reviews. Empty on any error.
 *
 * @internal Exported for tests only.
 */
export async function readReportExperience(db: SupabaseClient, ids: readonly string[]): Promise<Map<string, ReviewExperienceContext>> {
  const out = new Map<string, ReviewExperienceContext>()
  if (ids.length === 0) return out
  try {
    const { data, error } = await db.from('reports').select('id, eb_primary, eb_secondary, experience').in('id', [...ids]).is('restricted_at', null)
    if (error) return out
    for (const r of (Array.isArray(data) ? data : []) as Array<Record<string, unknown>>) {
      const ctx = reviewExperienceContext(r.eb_primary, r.eb_secondary, r.experience)
      if (ctx) out.set(String(r.id), ctx)
    }
  } catch {
    return out
  }
  return out
}

/** Review columns a database may not have yet; a save drops the one it names and keeps the verdict. */
const OPTIONAL_REVIEW_COLUMNS = ['members', 'experience', 'possibly_already_fixed', 'already_fixed_evidence', 'review_path', 'cursor_review'] as const
type OptionalReviewColumn = (typeof OPTIONAL_REVIEW_COLUMNS)[number]

/**
 * The optional column a failed save names as missing (42703 / PGRST204), or null.
 *
 * @internal Exported for tests only.
 */
export function missingReviewColumn(e: { code?: string; message?: string } | null | undefined): OptionalReviewColumn | null {
  if (!e || !/42703|PGRST204|column/.test(`${e.code ?? ''} ${e.message ?? ''}`)) return null
  return OPTIONAL_REVIEW_COLUMNS.find((c) => new RegExp(`\\b${c}\\b`).test(e.message ?? '')) ?? null
}

/**
 * A person's requests for this fix attempt (fix-review.ts personRequestsFrom): the note on its
 * dispatch and its "Ask for changes" texts. A failed read leaves them out (the review then judges
 * against the report alone, as before) and says so.
 */
async function readPersonRequests(db: ReturnType<typeof getServiceClient>, fixAttemptId: string): Promise<string[]> {
  try {
    const [jobs, asks] = await Promise.all([
      db.from('fix_dispatch_jobs').select('dispatch_metadata, created_at').eq('fix_attempt_id', fixAttemptId).limit(10),
      db.from('fix_change_requests').select('body, text_erased_at, created_at').eq('fix_attempt_id', fixAttemptId).order('created_at', { ascending: false }).limit(10),
    ])
    if (jobs.error || asks.error) log.warn('person requests not read; reviewing against the report alone', { fixAttemptId, err: (jobs.error ?? asks.error)?.message })
    return personRequestsFrom(
      Array.isArray(jobs.data) ? (jobs.data as Array<{ dispatch_metadata?: unknown; created_at?: string | null }>) : [],
      Array.isArray(asks.data) ? (asks.data as Array<{ body?: string | null; text_erased_at?: string | null; created_at?: string | null }>) : [],
    )
  } catch {
    return []
  }
}

/** Run the report's approved acceptance check now (acceptance-run.ts); false when it has none. */
async function defaultRunAcceptanceCheck(db: ReturnType<typeof getServiceClient>, input: { projectId: string; reportId: string }): Promise<boolean> {
  const check = await approvedAcceptanceCheck(db as never, input.projectId, input.reportId)
  if (!check) return false
  const runId = await queueAcceptanceRun(db as never, { projectId: input.projectId, storyId: check.id, provider: check.provider }, {
    supabaseUrl: Deno.env.get('SUPABASE_URL') ?? '',
    serviceKey: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
  })
  return runId != null
}

/** The stored stop says the acceptance check is running, so the bug's line can say so. */
async function markAcceptanceQueued(db: ReturnType<typeof getServiceClient>, reportId: string): Promise<void> {
  const { data } = await db.from('reports').select('custom_metadata').eq('id', reportId).maybeSingle()
  const meta = ((data as { custom_metadata?: Record<string, unknown> } | null)?.custom_metadata ?? {}) as Record<string, unknown>
  const paused = meta.auto_paused && typeof meta.auto_paused === 'object' ? (meta.auto_paused as Record<string, unknown>) : null
  if (!paused) return
  await db.from('reports').update({ custom_metadata: { ...meta, auto_paused: { ...paused, check_queued: true } } }).eq('id', reportId)
}

function reportContext(report: Record<string, unknown> | null, experience: ReviewExperienceContext | null = null) {
  const s2 = ((report?.stage2_analysis ?? null) as Record<string, unknown> | null) ?? {}
  const steps = (s2.reproductionSteps ?? report?.reproduction_steps ?? null) as unknown
  return {
    summary: (report?.summary as string | null) ?? null,
    description: (report?.description as string | null) ?? null,
    category: (report?.category as string | null) ?? null,
    severity: (report?.severity as string | null) ?? null,
    component: (report?.component as string | null) ?? null,
    reproductionSteps: Array.isArray(steps) ? steps.map(String) : null,
    rootCause: typeof s2.rootCause === 'string' ? s2.rootCause : null,
    suggestedFix: typeof s2.suggestedFix === 'string' ? s2.suggestedFix : null,
    failedRequests: failedRequestLines(report?.network_logs),
    experience,
  }
}

/**
 * The other reports of a combined fix whose lead is `leadAttemptId` (ADR 0111), oldest first.
 * Empty for a single fix, or when the read fails (the review then judges the lead alone).
 */
export async function memberReports(db: SupabaseClient, leadAttemptId: string): Promise<Array<{ id: string; report: Record<string, unknown> | null; row: Record<string, unknown> | null }>> {
  const { data: kids, error } = await db.from('fix_attempts').select('report_id, created_at').eq('combined_into', leadAttemptId).order('created_at', { ascending: true })
  if (error) return []
  const ids = [...new Set((Array.isArray(kids) ? (kids as Array<{ report_id: string | null }>) : []).map((k) => k.report_id).filter((x): x is string => !!x))].slice(0, 20)
  if (!ids.length) return []
  const { data: rows } = await db.from('reports').select(REPORT_COLUMNS).in('id', ids).is('restricted_at', null)
  const byId = new Map((Array.isArray(rows) ? (rows as Array<Record<string, unknown>>) : []).map((r) => [String(r.id), r]))
  return ids.map((id) => ({ id, report: reportForModel(byId.get(id) ?? null), row: byId.get(id) ?? null }))
}

/**
 * The <mushi-data> block of an API review, or null: the app has not allowed Mushi to read its code,
 * or nothing could be read. Never throws: a review without the files is what every review was before.
 */
async function readReviewFiles(
  db: SupabaseClient,
  deps: ReviewDeps,
  input: { attempt: AttemptRow; token: string; ref: GithubRepoRef; details: PullRequestDetails; changed: readonly ReviewChangedFile[]; reports: ReadonlyArray<Record<string, unknown> | null> },
): Promise<string | null> {
  const { attempt, token, ref, details, changed } = input
  try {
    const { data: settings } = await db.from('project_settings').select('codebase_index_enabled').eq('project_id', attempt.project_id).maybeSingle()
    if ((settings as { codebase_index_enabled?: boolean | null } | null)?.codebase_index_enabled !== true) return null
    const reports = input.reports.filter((r): r is Record<string, unknown> => r !== null) as Array<Parameters<typeof filesNamedByReport>[0]>
    const found = await (deps.gatherFiles ?? gatherReviewFiles)({
      token,
      owner: ref.owner,
      repo: ref.repo,
      headSha: details.headSha!,
      baseRef: details.baseRef,
      named: reports.flatMap((r) => filesNamedByReport(r)),
      changed,
      reportText: reports.map((r) => [r.summary, r.description, r.stage2_analysis?.rootCause, r.stage2_analysis?.suggestedFix].filter(Boolean).join('\n')).join('\n'),
    })
    return renderReviewFiles(found, (text) => fenceUntrusted(revealInvisibleUnicode(text)))
  } catch (err) {
    log.warn('repository files not read; the review sees the diff only', { attemptId: attempt.id, err: err instanceof Error ? err.message : String(err) })
    return null
  }
}

export async function reviewOne(db: SupabaseClient, row: QueueRow, deps: ReviewDeps = {}): Promise<ReviewOutcome> {
  const now = deps.now?.() ?? new Date()
  const nowIso = now.toISOString()
  const tries = (row.attempts ?? 0) + 1
  const runId = deps.newRunId?.() ?? crypto.randomUUID()

  const { data: claimed, error: claimErr } = await db
    .from('fix_reviews')
    .update({ status: 'running', run_id: runId, started_at: nowIso, attempts: tries, updated_at: nowIso })
    .eq('id', row.id)
    .eq('status', 'queued')
    .lte('queued_at', nowIso)
    .select('id')
  if (claimErr || !claimed || claimed.length === 0) return { outcome: 'not_claimed' }

  /** Every write of this run: only while this run still owns the row. */
  const ownWrite = (patch: Record<string, unknown>) =>
    db.from('fix_reviews').update({ ...patch, updated_at: nowIso }).eq('id', row.id).eq('status', 'running').eq('run_id', runId).select('id')

  const finishSkipped = async (attempt: AttemptRow | null, reason: ReviewSkipReason, why?: string): Promise<ReviewOutcome> => {
    // Only these skips can mark a draft ready, and only a fix-worker one that passed its own check.
    const mayReady = attempt && NO_REVIEW_FALLBACK_REASONS.has(reason) && FIX_WORKER_AGENTS.has(attempt.agent) && attempt.review_passed === true
    const held = mayReady ? await (deps.reviewerHold ?? reviewerHold)(db, attempt.project_id) : null
    // One lost read must not leave the draft for good.
    if (held?.kind === 'unread' && tries < REVIEW_MAX_TRIES) return retryOrFail(held.reason, false)
    // The last completed verdict (if any) is kept: a skip never clears a hold.
    const { data } = await ownWrite({ status: 'skipped', skip_reason: reason, error: null, completed_at: nowIso })
    if (!data || data.length === 0) return { outcome: 'superseded' }
    if (attempt) await (deps.endCursorReview ?? endCursorReview)(db, { reviewId: row.id, attemptId: attempt.id, projectId: attempt.project_id, now })
    if (attempt && reason !== 'review_off') {
      await insertReviewEvent(db, row, {
        status: 'pending',
        label: 'AI review skipped',
        detail: why ? `${why} No review ran. Check this fix yourself, or add an AI key (Settings, AI keys) and press Re-run review.` : REVIEW_SKIP_REASONS[reason],
        dedupe: `review-skip:${row.id}:${reason}:${tries}`,
        payload: { reviewId: row.id, skipReason: reason },
      })
    }
    if (mayReady) {
      try {
        await readyWithoutReview(db, row, attempt, reason, held, deps)
      } catch (err) {
        log.warn('PR not marked ready (no review)', { reviewId: row.id, err: err instanceof Error ? err.message : String(err) })
      }
    }
    return { outcome: 'skipped', reason }
  }

  /** The review could not run: back to the queue with a wait, or `failed` for good. Never a pass: a failed review keeps the draft. */
  const retryOrFail = async (message: string, final: boolean, saved = message): Promise<ReviewOutcome> => {
    const { data } = await ownWrite({
      status: final ? 'failed' : 'queued',
      run_id: null,
      error: saved,
      ...(final
        ? { completed_at: nowIso }
        : { queued_at: new Date(now.getTime() + REVIEW_RETRY_BACKOFF_MS * tries).toISOString() }),
    })
    if (!data || data.length === 0) return { outcome: 'superseded' }
    if (final) {
      await insertReviewEvent(db, row, {
        status: 'pending',
        label: 'AI review failed',
        detail: message,
        dedupe: `review-fail:${row.id}:${tries}`,
        payload: { reviewId: row.id },
      })
    }
    return final ? { outcome: 'failed', error: message } : { outcome: 'retry', error: message }
  }

  const { data: attemptData } = await db.from('fix_attempts').select(ATTEMPT_COLUMNS).eq('id', row.fix_attempt_id).maybeSingle()
  const attempt = (attemptData as AttemptRow | null) ?? null
  if (!attempt) return finishSkipped(null, 'attempt_missing')
  if (!attempt.pr_url) return finishSkipped(attempt, 'no_pr')
  if (attempt.merged_at || attempt.pr_state === 'merged' || attempt.pr_state === 'closed') {
    return finishSkipped(attempt, 'pr_not_open')
  }

  // Default on: a missing row or a failed read reviews (the column defaults to true).
  const settings = await readReviewSettings(db, attempt.project_id)
  if (!settings.enabled) return finishSkipped(attempt, 'review_off')
  let key: (ResolvedKey & { reviewProvider: 'anthropic' | 'openai' }) | null
  try {
    key = deps.resolveAnthropicKey
      ? await resolveReviewKey(db, attempt.project_id, (d, p, provider) =>
          provider === 'anthropic' ? deps.resolveAnthropicKey!(d, p) : (deps.resolveOpenAiKey ?? ((dd, pp) => resolveLlmKey(dd, pp, 'openai')))(d, p),
        )
      : await resolveReviewKey(db, attempt.project_id)
  } catch (err) {
    if ((err as { name?: string } | null)?.name === 'LlmBudgetExceededError') {
      return finishSkipped(attempt, 'llm_budget_exceeded')
    }
    throw err
  }
  // The project's own (or its organization's shared) key only: a review the
  // project did not pay for would be an unbilled call on the platform key. No key is no reason to
  // skip yet: on the router's apps the Cursor review below runs on Cursor credit (ADR 0140), so the
  // skip waits until neither path can answer.
  const apiKey = key
  let reviewModel = apiKey?.reviewProvider === 'openai'
    ? pickOpenAiReviewModel(settings.model)
    : pickReviewModel(
        settings.model,
        deps.platformModel !== undefined ? deps.platformModel : typeof Deno !== 'undefined' ? Deno.env.get('AGENT_PR_REVIEW_MODEL') : undefined,
      )

  const pr = parsePullRequestUrl(attempt.pr_url)
  if (!pr) return finishSkipped(attempt, 'pr_not_found')
  const ref: GithubRepoRef = { owner: pr.owner, repo: pr.repo }
  const token = await (deps.resolveGithubToken ?? defaultResolveGithubToken)(db, attempt)
  if (!token) return finishSkipped(attempt, 'no_github_token')

  const details = await (deps.fetchPr ?? fetchPullRequestDetails)(token, ref, pr.number)
  // A verdict is always about one commit: no head SHA, no review.
  if (!details || !details.headSha) return finishSkipped(attempt, 'pr_not_found')
  if (details.merged || details.state === 'closed') return finishSkipped(attempt, 'pr_not_open')
  const listed = await (deps.fetchFiles ?? fetchPullRequestFiles)(token, ref, pr.number)
  if (!listed) return finishSkipped(attempt, 'pr_not_found')
  if (listed.files.length === 0) return finishSkipped(attempt, 'no_files')

  // The newest head (P2-14): a caller that pushed wrote it to commit_sha. GitHub's API can lag a
  // fresh push; the first try waits for it rather than review, reuse or carry the old head. A later
  // try takes GitHub's head as the truth (commit_sha may simply be older).
  const knownHead = attempt.commit_sha ?? null
  if (knownHead && knownHead !== details.headSha && tries === 1) {
    const { data } = await ownWrite({ status: 'queued', run_id: null, queued_at: new Date(now.getTime() + HEAD_LAG_RETRY_MS).toISOString() })
    return data && data.length ? { outcome: 'retry', error: 'GitHub does not show the newest commit yet.' } : { outcome: 'superseded' }
  }
  if (knownHead !== details.headSha) {
    await db.from('fix_attempts').update({ commit_sha: details.headSha }).eq('id', attempt.id).then(() => null, () => null)
  }

  const ci = describeCi(attempt.check_run_conclusion, attempt.check_run_status, attempt.ci_infra, details.draft === true)
  const { memory, rounds } = await readReviewMemory(db, row.id)
  /** Clears a person's request once a run answered it (only where the columns exist). */
  const roundsDone = rounds ? { person_requested: false, fresh_requested: false } : {}

  // The same head with the same CI verdict: the stored review already answers it. Only once the
  // round columns exist: before them a person's "review it again anyway" could not be told apart.
  if (rounds && memory?.verdict && reviewReusable(memory, { headSha: details.headSha, ciText: ci.text })) {
    const { data } = await ownWrite({ status: 'completed', run_id: null, skip_reason: null, error: null, completed_at: nowIso, ...roundsDone })
    return data && data.length ? { outcome: 'reused', verdict: memory.verdict } : { outcome: 'superseded' }
  }

  // A combined fix (ADR 0111): its other reports, so the review judges the PR against every one.
  const members = await memberReports(db, attempt.id)
  // One risk rule (quality-gate.ts changeRisk): the files, their changed lines and what the bug's report names.
  const sensitive = changeRisk(listed.files.map((f) => ({ filename: f.filename, patch: f.patch ?? null, additions: f.additions })), listed.complete, await fixAboutAreas(db, [attempt.id]))
  let compare: ReviewCompare | null = null
  if (memory?.verdict && memory.head_sha && memory.head_sha !== details.headSha && memory.fresh_requested !== true) {
    compare = await (deps.fetchCompare ?? defaultFetchCompare)(db, attempt, ref, memory.head_sha, details.headSha).catch(() => null)
  }
  const plan: ReviewPlan = planReview({ memory, headSha: details.headSha, prFiles: listed.files, compare, ciText: ci.text, combined: members.length > 0 })

  // New commits that change none of the PR's own files (the base branch merged in): the PR's
  // change is the one the verdict judged, so it holds for the new head. No model call.
  if (plan.mode === 'carry' && memory?.verdict && memory.head_sha) {
    const stats = memory.diff_stats && typeof memory.diff_stats === 'object' ? (memory.diff_stats as Record<string, unknown>) : {}
    const { data } = await ownWrite({
      status: 'completed', run_id: null, skip_reason: null, error: null, completed_at: nowIso,
      head_sha: details.headSha, ci_state: ci.text,
      diff_stats: { ...stats, mode: 'carried', base: memory.head_sha },
      ...roundsDone,
    })
    if (!data || data.length === 0) return { outcome: 'superseded' }
    await insertReviewEvent(db, row, {
      status: EVENT_STATUS[memory.verdict],
      label: `AI review kept: ${VERDICT_LABEL[memory.verdict]}`,
      detail: `The new commits only bring in the base branch; the pull request's own changes are the ones reviewed at ${memory.head_sha.slice(0, 7)}.`,
      dedupe: `review-carry:${row.id}:${details.headSha}`,
      payload: { reviewId: row.id, verdict: memory.verdict, headSha: details.headSha, base: memory.head_sha, carried: true },
    })
    return { outcome: 'carried', verdict: memory.verdict }
  }

  // After two automatic reviews (three on a low-risk fix) a person asks for the next one; the last verdict stays.
  const path = changeRisk(listed.files.map((f) => ({ filename: f.filename, patch: null })), listed.complete).tier
  if (overRoundCap(memory, roundCapFor(fixRiskOf({ path, review: memory?.risk })))) return finishSkipped(attempt, 'round_cap')
  // Review r3 P1-2: AUTO_REVIEWS_PER_REPORT model reviews per REPORT, over all its pull requests. A
  // person's "Re-run review" still runs (and counts); an automatic run stops and the bug is handed over.
  if (attempt.report_id && memory?.person_requested !== true) {
    // The window starts at the last reopen: a reopened bug gets a fresh budget.
    const usage = await readReportAutoUsage(db, attempt.report_id, await readReopenedAt(db, attempt.report_id))
    // Unreadable: the review runs (one review too many costs less than a PR nobody reviews), and says so.
    if (!usage) log.warn('report review budget unreadable; reviewing anyway', { reportId: attempt.report_id, reviewId: row.id })
    if (usage && reviewBudgetSpent(usage.reviews)) {
      await storeAutoPause(db, { reportId: attempt.report_id, projectId: attempt.project_id, why: 'review_budget', usage })
      return finishSkipped(attempt, 'report_review_cap')
    }
  }

  let report: Record<string, unknown> | null = null
  let leadRow: Record<string, unknown> | null = null
  if (attempt.report_id) {
    const { data } = await db.from('reports').select(REPORT_COLUMNS).eq('id', attempt.report_id).is('restricted_at', null).maybeSingle()
    leadRow = (data as Record<string, unknown> | null) ?? null
    report = reportForModel(leadRow)
  }
  const experienceById = await readReportExperience(db, [...(attempt.report_id ? [attempt.report_id] : []), ...members.map((m) => m.id)])
  const scrub = (t: string) => sanitizeForLLM(textForModel(t)).text
  // From the stored rows, before any scrub: the fixing agent was warned about the same text. A re-review leaves out the description.
  const noticeWith = (description: boolean): string => reviewNoticeForReports([leadRow, ...members.map((m) => m.row)].map((r) => r ?? {}), description ? ['description', 'network'] : ['network'])
  // What a person asked this fix to do (their dispatch note, their asks for changes): judged against too.
  const leadContext = { ...reportContext(report, (attempt.report_id && experienceById.get(attempt.report_id)) || null), personRequests: await readPersonRequests(db, attempt.id) }
  const incremental = plan.mode === 'incremental' && memory?.verdict && memory.head_sha ? { plan, memory, base: memory.head_sha, verdict: memory.verdict } : null
  const diff: ReviewDiff = incremental ? buildReviewDiff(incremental.plan.files, { complete: true }) : buildReviewDiff(listed.files, { complete: listed.complete })
  const headSha = details.headSha
  // A re-review of the whole diff after a review that found the fix: summary and diagnosis only.
  // A person's forced review and a first review read the whole report.
  const brief = memory !== null && !!memory.verdict && memory.fixes_report === true && memory.fresh_requested !== true && memory.head_sha !== details.headSha && members.length === 0
  const agentNotice = noticeWith(!incremental && !brief)
  // A function: the API review adds repository files the Cursor review reads for itself.
  const promptWith = (repoFiles: string | null): string => {
    if (incremental) return buildIncrementalReviewPrompt({
      report: leadContext,
      agentNotice,
      pr: { title: details.title ?? null, agent: attempt.agent, headSha },
      earlier: {
        headSha: incremental.base,
        verdict: incremental.verdict,
        fixesReport: memory!.fixes_report,
        findings: memory!.findings ?? [],
        removesBehavior: memory!.removes_behavior ?? [],
        needsHumanDecision: memory!.needs_human_decision,
        summary: memory!.summary,
      },
      prFiles: listed.files,
      ci: ciPromptText(ci),
      delta: diff,
      scrub,
      repoFiles,
    })
    return buildReviewPrompt({
      report: leadContext,
      agentNotice,
      otherReports: members.map((m) => reportContext(m.report, experienceById.get(m.id) ?? null)),
      pr: {
        title: details.title ?? null,
        body: details.body ?? null,
        agent: attempt.agent,
        branch: details.headRef ?? attempt.branch_name ?? attempt.branch,
        headSha: details.headSha,
      },
      ci: ciPromptText(ci),
      diff,
      scrub,
      brief,
      repoFiles,
    })
  }

  let prompt = promptWith(null)

  const usageCtx = {
    functionName: 'agent-pr-review',
    stage: 'pr_review',
    projectId: attempt.project_id,
    reportId: attempt.report_id,
    model: reviewModel,
    keySource: apiKey?.source ?? null,
    startedAt: Date.now(),
  } as const
  // ADR 0140 (ADR 0030 amendment 2026-12-15): on the router's apps a read-only Cursor agent on the
  // PR's head reviews first, on Cursor credit, with the same prompt and verdict schema. It spans
  // ticks; if it fails or runs out of time the API review below answers, so no fix goes unreviewed.
  const systemPrompt = withPlainWriting(AGENT_PR_REVIEW_SYSTEM_PROMPT)
  let reviewPath: 'api' | 'cursor' | 'api_fallback' = 'api'
  let cursorState: CursorReviewState | null = null
  let cursorAnswer: ModelCallResult | null = null
  let hold: AgentHold | null = null
  try {
    const turn = await (deps.cursorReview ?? cursorReviewTurn)(db, {
      reviewId: row.id,
      attemptId: attempt.id,
      projectId: attempt.project_id,
      prUrl: canonicalPrUrl(attempt.pr_url) ?? attempt.pr_url,
      repoUrl: `https://github.com/${pr.owner}/${pr.repo}`,
      headSha: details.headSha,
      baseRef: details.baseRef,
      system: systemPrompt,
      prompt,
      now,
      // Recall is worth more on sign-in, payments and data than on a check's baseline (ADR 0140).
      // An unread file list counts as the riskiest tier.
      tier: listed.complete ? (riskSeverity(sensitive.high.map((h) => h.what)) ?? 3) : 1,
    })
    if (turn.kind === 'pending') {
      // Back to the queue without counting a try: the Cursor run is working.
      const { data } = await ownWrite({ status: 'queued', run_id: null, attempts: row.attempts ?? 0, queued_at: new Date(now.getTime() + CURSOR_REVIEW_POLL_MS).toISOString(), cursor_review: turn.state })
      return data && data.length ? { outcome: 'retry', error: 'The Cursor review is still running.' } : { outcome: 'superseded' }
    }
    if (turn.kind === 'answered') {
      cursorAnswer = { object: turn.object }
      reviewModel = turn.state.model
      reviewPath = 'cursor'
      cursorState = turn.state
    } else if (turn.kind === 'fallback') {
      reviewPath = 'api_fallback'
      hold = turn.hold ?? null
      const writer = await db.from('fix_attempts').select('llm_model').eq('id', attempt.id).maybeSingle().then((r) => (r.data as { llm_model?: string | null } | null)?.llm_model ?? null, () => null)
      const independence = writer && modelFamily(writer) === modelFamily(reviewModel) ? 'breached' : 'kept'
      cursorState = turn.state ? { ...turn.state, status: 'fallback', why: turn.why, independence } : null
      log.info('Cursor review fell back to the API review', { reviewId: row.id, why: turn.why, independence })
    }
  } catch (err) {
    reviewPath = 'api_fallback'
    log.warn('Cursor review turn failed; the API review answers', { reviewId: row.id, err: err instanceof Error ? err.message : String(err) })
  }

  let result: ModelCallResult
  if (cursorAnswer) result = cursorAnswer
  // Neither path can answer: no Cursor review (off, or it fell back) and no AI key.
  // While no agent may start here, that is not "no key": the draft stays a draft, not reviewed, for a
  // person; when that could not be read, the review is tried again.
  else if (!apiKey) {
    hold ??= await (deps.reviewerHold ?? reviewerHold)(db, attempt.project_id)
    if (!hold) return finishSkipped(attempt, 'no_anthropic_key')
    if (hold.kind === 'unread') return retryOrFail(hold.reason, tries >= REVIEW_MAX_TRIES)
    return finishSkipped(attempt, hold.kind === 'paused' ? 'agents_paused' : 'repo_needs_a_person', hold.reason)
  } else try {
    const files = await readReviewFiles(db, deps, { attempt, token, ref, details, changed: incremental ? incremental.plan.files : listed.files, reports: [report, ...members.map((m) => m.report)] })
    if (files) prompt = promptWith(files)
    // An OpenRouter key runs under the project's AI privacy setting (ADR 0096).
    const call = deps.callModel ?? defaultCallModel
    result = await runWithKeyPrivacy(apiKey, () => call({
      apiKey: apiKey.key,
      provider: apiKey.reviewProvider,
      ...(apiKey.baseUrl ? { baseUrl: apiKey.baseUrl } : {}),
      model: reviewModel,
      system: withPlainWriting(files ? `${AGENT_PR_REVIEW_SYSTEM_PROMPT}\n\n${REVIEW_FILES_RULES}` : AGENT_PR_REVIEW_SYSTEM_PROMPT),
      prompt,
      abortSignal: AbortSignal.timeout(REVIEW_CALL_TIMEOUT_MS + 5_000),
    }))
  } catch (err) {
    // A failed call can still have spent tokens (a schema-invalid answer):
    // record it before anything else.
    void recordLlmUsage(db, usageCtx, { error: err })
    const message = (err instanceof Error ? err.message : String(err)).slice(0, 500)
    return isClaudeRefusal(err)
      ? retryOrFail(message, true, 'Claude declined to review this pull request.')
      : retryOrFail(message, tries >= REVIEW_MAX_TRIES)
  }
  // Record the spend first: everything below may throw. A Cursor review spent Cursor credit, not
  // the app's AI key: the router's decision row holds it (model_router_decisions).
  if (!cursorAnswer) void recordLlmUsage(db, usageCtx, { result })

  // A re-review saw only the new commits: an earlier blocker or major finding on a file they did
  // not touch is kept (fix-review-incremental.ts), so a push elsewhere cannot clear it.
  const raw = incremental
    ? {
        ...result.object,
        findings: [
          ...(result.object.findings ?? []),
          ...carriedFindings(incremental.memory.findings, incremental.plan.files.map((f) => f.filename), result.object.findings ?? [], incremental.base),
        ],
      }
    : result.object
  const normalized: NormalizedReview = normalizeReview(raw, {
    ciFailed: ci.failed,
    diffTruncated: diff.truncated,
    changedFiles: listed.files.map((f) => f.filename),
    sourceOmitted: diff.sourceOmitted.length > 0,
    fileListIncomplete: diff.fileListIncomplete || !listed.complete,
    ...(members.length && attempt.report_id ? { memberReportIds: [attempt.report_id, ...members.map((m) => m.id)] } : {}),
  })
  const model = servedModel(result, reviewModel, await loadKnownModelIds(db))
  // The summary a person reads: chat wrapper stripped, AI tells counted and
  // logged per model. Measure only; it never changes the verdict (Q8).
  const review: NormalizedReview = {
    ...normalized,
    // The reviewer called a tax fix and a cross-account read low risk (2026-12-17): its word can raise the risk, never lower it.
    risk: sensitive.tier === 'high' ? 'high' : normalized.risk,
    summary: (await guardProse(normalized.summary, { surface: 'review_summary', model })).text,
  }
  const tokens = extractLlmUsage(result)
  const cost = (await priceLlmCall({ model, inputTokens: tokens.inputTokens, outputTokens: tokens.outputTokens })).costUsd

  const savedFields = {
    status: 'completed',
    run_id: null,
    verdict: review.verdict,
    fixes_report: review.fixes_report,
    risk: review.risk,
    findings: review.findings,
    scope_creep: review.scope_creep,
    removes_behavior: review.removes_behavior,
    needs_human_decision: review.needs_human_decision,
    summary: review.summary,
    rules_applied: review.rules_applied,
    skip_reason: null,
    error: null,
    pr_url: canonicalPrUrl(attempt.pr_url) ?? attempt.pr_url,
    repo: `${pr.owner}/${pr.repo}`.toLowerCase(),
    // GitHub's id survives a rename; the merge gate finds this review by it.
    repo_id: details.baseRepoId ?? null,
    pr_number: pr.number,
    head_sha: details.headSha,
    diff_truncated: diff.truncated,
    diff_stats: {
      files: diff.totalFiles,
      shownFiles: diff.shownFiles,
      additions: diff.additions,
      deletions: diff.deletions,
      omittedForBudget: diff.omittedForBudget.slice(0, 50),
      sourceOmitted: diff.sourceOmitted.slice(0, 50),
      fileListIncomplete: diff.fileListIncomplete,
      // P2-14: how much this run read, for the cost views. `base`: the head an incremental run compared with.
      mode: incremental ? 'incremental' : 'full',
      ...(incremental ? { base: incremental.base, prFiles: listed.files.length } : plan.mode === 'full' ? { fullReason: plan.reason } : {}),
      promptChars: prompt.length,
    },
    ci_state: ci.text,
    model,
    input_tokens: tokens.inputTokens ?? null,
    output_tokens: tokens.outputTokens ?? null,
    cost_usd: cost === null ? null : Math.round(cost * 10_000) / 10_000,
    reviewed_at: nowIso,
    completed_at: nowIso,
  }
  // A database before 20261207150200 has no members column, one before the ADR 0131 column no
  // experience column: keep the verdict, drop the detail the error names, once per column.
  // experience is show-only until 2027-01-05 (fix-review.ts): it is stored and shown, nothing else.
  const fields: Record<string, unknown> = {
    ...savedFields,
    members: review.members,
    experience: review.experience,
    // Review r3 P1-3: migration 20261216160000; dropped like the columns above until it is applied.
    possibly_already_fixed: review.possibly_already_fixed === true,
    already_fixed_evidence: review.already_fixed_evidence ?? null,
    // ADR 0140: which path answered, and the Cursor run when there was one. Dropped like the
    // columns above until migration 20261217130000 is applied.
    review_path: reviewPath,
    ...(cursorState ? { cursor_review: cursorState } : {}),
    // The cost centre (P2-14): every run's tokens and cost add up per pull request, and an
    // automatic run counts toward the round cap. Only where migration 20261215171500 is applied.
    ...(rounds ? roundTotals(memory, tokens, cost) : {}),
  }
  let write = await ownWrite(fields)
  for (let i = 0; i <= OPTIONAL_REVIEW_COLUMNS.length; i++) {
    if (isMissingRoundColumn(write.error) && 'auto_rounds' in fields) {
      for (const c of REVIEW_ROUND_COLUMNS) delete fields[c]
      write = await ownWrite(fields)
      continue
    }
    const missing = missingReviewColumn(write.error)
    if (!missing || !(missing in fields)) break
    delete fields[missing]
    write = await ownWrite(fields)
  }
  const { data: saved, error: saveErr } = write
  if (saveErr) throw new Error(`review save failed: ${saveErr.message}`)
  // A re-queue (new push, re-run) or a newer run took the row: this verdict is
  // about a commit nobody is merging any more. Drop it; the next run decides.
  if (!saved || saved.length === 0) return { outcome: 'superseded' }

  await insertReviewEvent(db, row, {
    status: EVENT_STATUS[review.verdict],
    label: `${reviewerName(reviewModel)} review: ${VERDICT_LABEL[review.verdict]}`,
    detail: hold ? `${review.summary}\n\nReviewed without an agent in the repo. ${hold.reason}` : review.summary,
    dedupe: `review:${row.id}:${details.headSha ?? nowIso}:${tries}`,
    payload: {
      reviewId: row.id,
      verdict: review.verdict,
      risk: review.risk,
      fixesReport: review.fixes_report,
      findings: review.findings.length,
      blockers: review.findings.filter((f) => f.severity === 'blocker').length,
      model,
      headSha: details.headSha,
    },
  })

  // Review r3 P1-3: the review thinks the bug may already be fixed. No new fix and no follow-up start
  // on their own: the report's approved acceptance check runs against production, and a person
  // checks. Stored once (a re-review does not run the check again). Never throws.
  if (review.possibly_already_fixed && attempt.report_id) {
    try {
      const fresh = await storeAutoPause(db, { reportId: attempt.report_id, projectId: attempt.project_id, why: 'maybe_fixed', note: review.already_fixed_evidence ?? null })
      if (fresh) {
        const ran = await (deps.runAcceptanceCheck ?? defaultRunAcceptanceCheck)(db, { projectId: attempt.project_id, reportId: attempt.report_id })
        if (ran) await markAcceptanceQueued(db, attempt.report_id)
      }
    } catch (err) {
      log.warn('may-already-be-fixed handover failed', { reviewId: row.id, err: err instanceof Error ? err.message : String(err) })
    }
  }

  // A "fix first" verdict on this head earns one follow-up (ADR 0032): a new
  // Cursor agent on the PR with these findings. The review-followup worker
  // also discovers it, so a failed enqueue here only delays it a tick.
  // Not when the bug may already be fixed (review r3 P1-3): a person checks first.
  if (review.verdict === 'fix_first' && !review.possibly_already_fixed) {
    const queued = await enqueueReviewFollowup(
      db,
      {
        review: { id: row.id, fix_attempt_id: row.fix_attempt_id, project_id: attempt.project_id, report_id: attempt.report_id, status: 'completed', verdict: 'fix_first', head_sha: details.headSha, needs_human_decision: review.needs_human_decision },
        attempt,
        requireEnabled: true,
      },
      now,
    )
    if (queued.error) log.warn('review follow-up not queued (worker discovery retries)', { reviewId: row.id, err: queued.error })
  }

  try {
    const reportUrl = attempt.report_id ? `${(deps.consoleBaseUrl ?? defaultConsoleBaseUrl)()}/reports/${attempt.report_id}` : null
    const body = formatReviewComment(wordsOnly(review), { model, headSha: details.headSha, diff, reportUrl, sinceSha: incremental?.base ?? null })
    const existing = row.comment_id == null ? null : Number(row.comment_id) || null
    const posted = await (deps.upsertComment ?? defaultUpsertComment)(token, ref, pr.number, body, existing)
    if (posted) {
      await db.from('fix_reviews').update({ comment_id: posted.id, comment_url: posted.url || null }).eq('id', row.id)
    }
  } catch (err) {
    // The verdict is stored and gates merges either way; the comment is a courtesy.
    log.warn('review comment not posted', { reviewId: row.id, err: err instanceof Error ? err.message : String(err) })
  }

  // The newest head (P2-14): read it again. A push during the review that no webhook reported
  // (a repo without one, or a run that read a lagging head) is queued for review here, so the
  // verdict never stays on an older commit with nothing coming.
  let current: PullRequestDetails | null = null
  try {
    current = await (deps.fetchPr ?? fetchPullRequestDetails)(token, ref, pr.number)
  } catch (err) {
    log.warn('PR head not re-read after the review', { reviewId: row.id, err: err instanceof Error ? err.message : String(err) })
  }
  if (current?.headSha && current.headSha !== details.headSha && !current.merged && current.state !== 'closed') {
    const requeued = await requeueReviewForNewHead(
      db,
      { fixAttemptId: row.fix_attempt_id, projectId: attempt.project_id, reportId: attempt.report_id, prUrl: attempt.pr_url },
      current.headSha,
      now,
    ).catch(() => 'error' as const)
    log.info('PR head moved during the review', { reviewId: row.id, review: requeued })
  }

  // Many repos skip CI on draft PRs and run it on ready_for_review (glot.it,
  // 2026-10-20: 131 queued runs on one runner). A PR the review would let
  // through is marked ready, so CI runs there too; fix_first and hold stay drafts
  // (ADR 0047). A fix-worker PR the model flagged stays a draft even on merge.
  if (readiesOnVerdict(attempt, review.verdict)) {
    try {
      // Only the reviewed commit: a push during the review re-queued it, and
      // the next review decides about the new head.
      if (!current || current.headSha !== details.headSha || current.merged || current.state === 'closed') {
        log.info('PR not marked ready: its head moved or it closed during the review', { reviewId: row.id })
      } else if (current.draft === true && !(await mayReadyDraft(db, attempt))) {
        await insertReviewEvent(db, row, {
          status: 'pending',
          label: LEFT_DRAFT_LABEL,
          detail: 'This app does not let Mushi Mushi mark drafts from local workers ready (Fixes page, merge queue).',
          dedupe: `review-draft:${row.id}:${details.headSha ?? nowIso}`,
          payload: { reviewId: row.id, verdict: review.verdict, headSha: details.headSha },
        })
      } else if (current.draft === true) {
        const ready = await (deps.markReady ?? markPullRequestReady)(token, ref, pr.number)
        if (ready.ok && !ready.alreadyReady) {
          await insertReviewEvent(db, row, {
            status: 'ok',
            label: READY_AFTER_REVIEW_LABEL,
            detail: `${reviewerName(reviewModel)} review: ${VERDICT_LABEL[review.verdict]}`,
            dedupe: `review-ready:${row.id}:${details.headSha ?? nowIso}`,
            payload: { reviewId: row.id, verdict: review.verdict, headSha: details.headSha },
          })
        } else if (!ready.ok) {
          log.warn('PR not marked ready', { reviewId: row.id, message: ready.message })
        }
      }
    } catch (err) {
      // The verdict gates merges either way; readying the PR only starts CI.
      log.warn('PR not marked ready', { reviewId: row.id, err: err instanceof Error ? err.message : String(err) })
    }
  }

  return { outcome: 'completed', verdict: review.verdict, mode: incremental ? 'incremental' : 'full' }
}

/**
 * The round and cost columns a completed model run writes: one more automatic round unless a
 * person asked for it, the person's request cleared, and this run's tokens and cost added to the
 * pull request's totals.
 *
 * @internal Exported for tests only.
 */
export function roundTotals(
  memory: Pick<ReviewMemory, 'auto_rounds' | 'person_requested' | 'total_input_tokens' | 'total_output_tokens' | 'total_cost_usd'> | null,
  tokens: { inputTokens?: number | null; outputTokens?: number | null },
  cost: number | null,
): Record<(typeof REVIEW_ROUND_COLUMNS)[number], number | boolean> {
  const n = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0)
  return {
    auto_rounds: n(memory?.auto_rounds) + (memory?.person_requested === true ? 0 : 1),
    person_requested: false,
    fresh_requested: false,
    total_input_tokens: n(memory?.total_input_tokens) + n(tokens.inputTokens),
    total_output_tokens: n(memory?.total_output_tokens) + n(tokens.outputTokens),
    total_cost_usd: Math.round((n(memory?.total_cost_usd) + n(cost)) * 10_000) / 10_000,
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// A tick
// ─────────────────────────────────────────────────────────────────────────────

export async function runAgentPrReview(
  db: SupabaseClient,
  opts: ReviewRunOptions = {},
  deps: ReviewDeps = {},
): Promise<ReviewRunSummary> {
  const now = deps.now?.() ?? new Date()
  const nowIso = now.toISOString()
  const summary: ReviewRunSummary = {
    requeued: 0,
    resumed: 0,
    gaveUp: 0,
    enqueued: 0,
    claimed: 0,
    completed: 0,
    skipped: 0,
    retried: 0,
    failed: 0,
    superseded: 0,
    reused: 0,
    carried: 0,
    verdicts: { merge: 0, fix_first: 0, hold: 0 },
    results: [],
  }

  const stale = await recoverStale(db, now)
  summary.requeued = stale.requeued
  summary.gaveUp = stale.gaveUp
  summary.resumed = await resumeKeyBlocked(db, now, deps.resolveAnthropicKey)

  let rows: QueueRow[]
  if (opts.fixAttemptId) {
    const { data: attempt } = await db
      .from('fix_attempts')
      .select('id, project_id, report_id, pr_url')
      .eq('id', opts.fixAttemptId)
      .maybeSingle()
    const a = attempt as { id: string; project_id: string; report_id: string | null; pr_url: string | null } | null
    if (!a) return summary
    const res = await enqueueFixReview(
      db,
      { fixAttemptId: a.id, projectId: a.project_id, reportId: a.report_id, prUrl: a.pr_url },
      { force: opts.force === true, now },
    )
    if (res.queued) summary.enqueued++
    const { data } = await db
      .from('fix_reviews')
      .select(QUEUE_COLUMNS)
      .eq('fix_attempt_id', a.id)
      .eq('status', 'queued')
      .lte('queued_at', nowIso)
      .limit(1)
    rows = (data ?? []) as QueueRow[]
  } else {
    if (opts.backfill) {
      const limit = Math.min(Math.max(1, Math.floor(opts.limit ?? BACKFILL_DEFAULT_LIMIT)), BACKFILL_MAX_LIMIT)
      summary.enqueued = await enqueueBackfill(db, limit, now)
    }
    // Re-reviews first: a row that already has a verdict was re-queued by a
    // push (a review follow-up, ADR 0032, or the author), and its verdict
    // decides a merge. A first-review backfill must not hold it for hours.
    const due = (rereview: boolean) => {
      const q = db.from('fix_reviews').select(QUEUE_COLUMNS).eq('status', 'queued').lte('queued_at', nowIso)
      return (rereview ? q.not('verdict', 'is', null) : q.is('verdict', null)).order('queued_at', { ascending: true }).limit(QUEUE_SCAN)
    }
    const [again, first] = await Promise.all([due(true), due(false)])
    const error = again.error ?? first.error
    if (error) throw new Error(`review queue read failed: ${error.message}`)
    rows = pickFairBatch([...((again.data ?? []) as QueueRow[]), ...((first.data ?? []) as QueueRow[])])
  }

  const outcomes = await mapWithConcurrency(rows, REVIEW_BATCH, async (row) => {
    try {
      return await reviewOne(db, row, deps)
    } catch (err) {
      // An unexpected failure leaves the row `running`; recoverStale retries it.
      const error = err instanceof Error ? err.message : String(err)
      log.warn('review failed unexpectedly (retried after the stale window)', { reviewId: row.id, err: error })
      return { outcome: 'retry', error } as ReviewOutcome
    }
  })

  outcomes.forEach((o, i) => {
    const row = rows[i]
    summary.results.push({ reviewId: row.id, fixAttemptId: row.fix_attempt_id, ...o })
    if (o.outcome === 'not_claimed') return
    summary.claimed++
    if (o.outcome === 'completed') {
      summary.completed++
      summary.verdicts[o.verdict]++
    } else if (o.outcome === 'reused') summary.reused++
    else if (o.outcome === 'carried') summary.carried++
    else if (o.outcome === 'skipped') summary.skipped++
    else if (o.outcome === 'retry') summary.retried++
    else if (o.outcome === 'superseded') summary.superseded++
    else summary.failed++
  })

  log.info('agent-pr-review.done', { ...summary, results: summary.results.length })
  return summary
}

const bodySchema = z
  .object({
    trigger: z.string().max(40).optional(),
    backfill: z.boolean().optional(),
    limit: z.number().int().min(1).max(BACKFILL_MAX_LIMIT).optional(),
    fixAttemptId: z.string().uuid().optional(),
    force: z.boolean().optional(),
  })
  .passthrough()

export async function handler(req: Request): Promise<Response> {
  if (req.method !== 'POST' && req.method !== 'GET') {
    return new Response(JSON.stringify({ ok: false, error: { code: 'METHOD_NOT_ALLOWED' } }), { status: 405 })
  }
  const unauthorized = requireServiceRoleAuth(req)
  if (unauthorized) return unauthorized

  const raw = req.method === 'POST' ? await req.json().catch(() => ({})) : {}
  const parsed = bodySchema.safeParse(raw ?? {})
  if (!parsed.success) {
    return new Response(
      JSON.stringify({ ok: false, error: { code: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message ?? 'bad body' } }),
      { status: 400, headers: { 'Content-Type': 'application/json' } },
    )
  }
  const body = parsed.data
  const db = getServiceClient()
  const trigger = body.trigger === 'cron' ? 'cron' : body.fixAttemptId || body.backfill ? 'manual' : 'http'
  const cronRun = await startCronRun(db, 'agent-pr-review', trigger)
  try {
    const summary = await runAgentPrReview(db, body)
    await cronRun.finish({
      rowsAffected: summary.completed,
      metadata: { ...summary, results: summary.results.slice(0, 20) },
    })
    return new Response(JSON.stringify({ ok: true, data: summary }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  } catch (err) {
    await cronRun.fail(err)
    throw err
  }
}

if (typeof Deno !== 'undefined') {
  Deno.serve(withSentry('agent-pr-review', handler))
}
