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
import { sanitizeForLLM } from '../_shared/sanitize.ts'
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
import { enqueueFixReview } from '../_shared/fix-review-db.ts'
import { enqueueReviewFollowup } from '../_shared/review-followup-db.ts'
import { reportForModel, textForModel } from '../_shared/report-for-model.ts'
import {
  AGENT_PR_REVIEW_SYSTEM_PROMPT,
  agentPrReviewSchema,
  buildReviewDiff,
  buildReviewPrompt,
  ciPromptText,
  describeCi,
  failedRequestLines,
  formatReviewComment,
  normalizeReview,
  reviewExperienceContext,
  REVIEW_RUN_STALE_MS,
  REVIEW_SKIP_REASONS,
  VERDICT_LABEL,
  type AgentPrReviewRaw,
  type NormalizedReview,
  type ReviewSkipReason,
  type ReviewExperienceContext,
  type ReviewVerdict,
} from '../_shared/fix-review.ts'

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

const ATTEMPT_COLUMNS =
  'id, project_id, report_id, agent, status, pr_url, pr_number, pr_state, merged_at, branch, branch_name, repo_id, check_run_status, check_run_conclusion, ci_infra, review_passed'
const REPORT_COLUMNS = 'id, summary, description, category, severity, component, reproduction_steps, stage2_analysis, network_logs'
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
}

export type ReviewOutcome =
  | { outcome: 'completed'; verdict: ReviewVerdict }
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
 * How a verdict names its reviewer: "Opus" for Claude, "GPT" for an OpenAI model.
 *
 * @internal Exported for tests only.
 */
export function reviewerName(model: string): string {
  return /(^|\/)gpt-/.test(model) ? 'GPT' : 'Opus'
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
  if (row.status === 'skipped') return row.skip_reason === 'no_anthropic_key'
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

export const READY_AFTER_REVIEW_LABEL = 'Marked ready after review; CI runs now'
export const READY_WITHOUT_REVIEW_LABEL = 'Marked ready without an AI review; CI runs now'
export const LEFT_DRAFT_LABEL = 'Left a draft: mark it ready for review on GitHub to run its CI'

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
 * so it is not stranded as a draft; a PR with any verdict on record keeps it.
 */
async function readyWithoutReview(
  db: SupabaseClient,
  row: QueueRow,
  attempt: AttemptRow,
  reason: ReviewSkipReason,
  deps: ReviewDeps,
): Promise<void> {
  if (!FIX_WORKER_AGENTS.has(attempt.agent) || attempt.review_passed !== true) return
  const { data: last } = await db.from('fix_reviews').select('verdict').eq('id', row.id).maybeSingle()
  if ((last as { verdict?: string | null } | null)?.verdict) return
  const pr = attempt.pr_url ? parsePullRequestUrl(attempt.pr_url) : null
  if (!pr) return
  const token = await (deps.resolveGithubToken ?? defaultResolveGithubToken)(db, attempt)
  if (!token) return
  const ref: GithubRepoRef = { owner: pr.owner, repo: pr.repo }
  const details = await (deps.fetchPr ?? fetchPullRequestDetails)(token, ref, pr.number)
  if (!details || details.merged || details.state === 'closed' || details.draft !== true) return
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
const OPTIONAL_REVIEW_COLUMNS = ['members', 'experience'] as const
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
export async function memberReports(db: SupabaseClient, leadAttemptId: string): Promise<Array<{ id: string; report: Record<string, unknown> | null }>> {
  const { data: kids, error } = await db.from('fix_attempts').select('report_id, created_at').eq('combined_into', leadAttemptId).order('created_at', { ascending: true })
  if (error) return []
  const ids = [...new Set((Array.isArray(kids) ? (kids as Array<{ report_id: string | null }>) : []).map((k) => k.report_id).filter((x): x is string => !!x))].slice(0, 20)
  if (!ids.length) return []
  const { data: rows } = await db.from('reports').select(REPORT_COLUMNS).in('id', ids).is('restricted_at', null)
  const byId = new Map((Array.isArray(rows) ? (rows as Array<Record<string, unknown>>) : []).map((r) => [String(r.id), r]))
  return ids.map((id) => ({ id, report: reportForModel(byId.get(id) ?? null) }))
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

  const finishSkipped = async (attempt: AttemptRow | null, reason: ReviewSkipReason): Promise<ReviewOutcome> => {
    // The last completed verdict (if any) is kept: a skip never clears a hold.
    const { data } = await ownWrite({ status: 'skipped', skip_reason: reason, error: null, completed_at: nowIso })
    if (!data || data.length === 0) return { outcome: 'superseded' }
    if (attempt && reason !== 'review_off') {
      await insertReviewEvent(db, row, {
        status: 'pending',
        label: 'AI review skipped',
        detail: REVIEW_SKIP_REASONS[reason],
        dedupe: `review-skip:${row.id}:${reason}:${tries}`,
        payload: { reviewId: row.id, skipReason: reason },
      })
    }
    if (attempt && NO_REVIEW_FALLBACK_REASONS.has(reason)) {
      try {
        await readyWithoutReview(db, row, attempt, reason, deps)
      } catch (err) {
        log.warn('PR not marked ready (no review)', { reviewId: row.id, err: err instanceof Error ? err.message : String(err) })
      }
    }
    return { outcome: 'skipped', reason }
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
  // project did not pay for would be an unbilled call on the platform key.
  if (!key) return finishSkipped(attempt, 'no_anthropic_key')
  const reviewModel = key.reviewProvider === 'openai'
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

  const diff = buildReviewDiff(listed.files, { complete: listed.complete })
  const ci = describeCi(attempt.check_run_conclusion, attempt.check_run_status, attempt.ci_infra, details.draft === true)
  let report: Record<string, unknown> | null = null
  if (attempt.report_id) {
    const { data } = await db.from('reports').select(REPORT_COLUMNS).eq('id', attempt.report_id).is('restricted_at', null).maybeSingle()
    report = reportForModel((data as Record<string, unknown> | null) ?? null)
  }
  // A combined fix (ADR 0111): its other reports, so the review judges the PR against every one.
  const members = await memberReports(db, attempt.id)
  const experienceById = await readReportExperience(db, [...(attempt.report_id ? [attempt.report_id] : []), ...members.map((m) => m.id)])
  const prompt = buildReviewPrompt({
    report: reportContext(report, (attempt.report_id && experienceById.get(attempt.report_id)) || null),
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
    scrub: (t) => sanitizeForLLM(textForModel(t)).text,
  })

  const usageCtx = {
    functionName: 'agent-pr-review',
    stage: 'pr_review',
    projectId: attempt.project_id,
    reportId: attempt.report_id,
    model: reviewModel,
    keySource: key.source,
    startedAt: Date.now(),
  } as const
  let result: ModelCallResult
  try {
    // An OpenRouter key runs under the project's AI privacy setting (ADR 0096).
    const call = deps.callModel ?? defaultCallModel
    result = await runWithKeyPrivacy(key, () => call({
      apiKey: key.key,
      provider: key.reviewProvider,
      ...(key.baseUrl ? { baseUrl: key.baseUrl } : {}),
      model: reviewModel,
      system: withPlainWriting(AGENT_PR_REVIEW_SYSTEM_PROMPT),
      prompt,
      abortSignal: AbortSignal.timeout(REVIEW_CALL_TIMEOUT_MS + 5_000),
    }))
  } catch (err) {
    // A failed call can still have spent tokens (a schema-invalid answer):
    // record it before anything else.
    void recordLlmUsage(db, usageCtx, { error: err })
    const message = (err instanceof Error ? err.message : String(err)).slice(0, 500)
    const final = isClaudeRefusal(err) || tries >= REVIEW_MAX_TRIES
    const { data } = await ownWrite({
      status: final ? 'failed' : 'queued',
      run_id: null,
      error: isClaudeRefusal(err) ? 'Claude declined to review this pull request.' : message,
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
  // Record the spend first: everything below may throw.
  void recordLlmUsage(db, usageCtx, { result })

  const normalized: NormalizedReview = normalizeReview(result.object, {
    ciFailed: ci.failed,
    diffTruncated: diff.truncated,
    changedFiles: listed.files.map((f) => f.filename),
    sourceOmitted: diff.sourceOmitted.length > 0,
    fileListIncomplete: diff.fileListIncomplete,
    ...(members.length && attempt.report_id ? { memberReportIds: [attempt.report_id, ...members.map((m) => m.id)] } : {}),
  })
  const model = servedModel(result, reviewModel)
  // The summary a person reads: chat wrapper stripped, AI tells counted and
  // logged per model. Measure only; it never changes the verdict (Q8).
  const review: NormalizedReview = {
    ...normalized,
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
  const fields: Record<string, unknown> = { ...savedFields, members: review.members, experience: review.experience }
  let write = await ownWrite(fields)
  for (let i = 0; i < OPTIONAL_REVIEW_COLUMNS.length; i++) {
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
    detail: review.summary,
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

  // A "fix first" verdict on this head earns one follow-up (ADR 0032): a new
  // Cursor agent on the PR with these findings. The review-followup worker
  // also discovers it, so a failed enqueue here only delays it a tick.
  if (review.verdict === 'fix_first') {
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
    const body = formatReviewComment(review, { model, headSha: details.headSha, diff, reportUrl })
    const existing = row.comment_id == null ? null : Number(row.comment_id) || null
    const posted = await (deps.upsertComment ?? defaultUpsertComment)(token, ref, pr.number, body, existing)
    if (posted) {
      await db.from('fix_reviews').update({ comment_id: posted.id, comment_url: posted.url || null }).eq('id', row.id)
    }
  } catch (err) {
    // The verdict is stored and gates merges either way; the comment is a courtesy.
    log.warn('review comment not posted', { reviewId: row.id, err: err instanceof Error ? err.message : String(err) })
  }

  // Host repos skip CI on draft PRs and run it on ready_for_review (glot.it,
  // 2026-10-20: 131 queued runs on one runner). A PR the review would let
  // through is marked ready so its CI runs; fix_first and hold stay drafts
  // (ADR 0047). A fix-worker PR the model flagged stays a draft even on merge.
  if (readiesOnVerdict(attempt, review.verdict)) {
    try {
      // Only the reviewed commit: a push during the review re-queued it, and
      // the next review decides about the new head.
      const current = await (deps.fetchPr ?? fetchPullRequestDetails)(token, ref, pr.number)
      if (!current || current.headSha !== details.headSha || current.merged || current.state === 'closed') {
        log.info('PR not marked ready: its head moved or it closed during the review', { reviewId: row.id })
      } else if (current.draft === true && !(await mayReadyDraft(db, attempt))) {
        await insertReviewEvent(db, row, {
          status: 'pending',
          label: LEFT_DRAFT_LABEL,
          detail: 'This app does not let Mushi mark drafts from local workers ready (Fixes page, merge queue).',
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

  return { outcome: 'completed', verdict: review.verdict }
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
    } else if (o.outcome === 'skipped') summary.skipped++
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
