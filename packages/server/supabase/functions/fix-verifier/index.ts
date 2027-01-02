// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 Kenji Sakuramoto (kensaurus) — Mushi Mushi
/**
 * fix-verifier — Supabase Edge Function (verify_jwt = false, internal)
 *
 * Verified fixes (ADR 0035, Plan 024): an agent's PR merges on proof, not on
 * a model's verdict. Each tick this function:
 *
 *   1. picks fix attempts of every agent kind (cloud agents, the LLM fix
 *      path, `mushi work` and MCP, ADR 0083) with an open PR whose latest completed
 *      AI review is about the PR's head (`fix_attempts.commit_sha`) and that
 *      have no `fix_merge_gates` row for that head yet, or one older than
 *      10 minutes whose gates are not final; at most 10 a tick and 3 per app;
 *   2. reads the PR, its files (up to 300) and the check runs on its live
 *      head, computes the gates (`evaluateVerification`: review, CI, the
 *      host's fail-to-pass proof, protected paths, diff budget) and upserts
 *      the row for that head under a `run_id` claim; every write of the run
 *      is guarded on it;
 *   3. when gates 1 and 3 to 6 pass, runs the second review: the AI review
 *      prompt and rules (`buildReviewPrompt`, `normalizeReview`) on a second
 *      model family through an OpenAI-compatible call, on the project's own
 *      OpenAI or OpenRouter key (ADR 0023/0031 order; never the platform key;
 *      no key reads "unavailable" and blocks automatic merge);
 *   4. when every gate passes, `verified_auto_merge` is on, today's automatic
 *      merges for the app are under its limit and the report is not fixed
 *      yet, merges through `gatedMergePullRequest` as a service caller
 *      (squash, pinned to the verified head; a service caller can never
 *      override a hold), finalizes the fix, and records the outcome in
 *      `auto_merge_state` and a fix event;
 *   5. watches every fix merged through Mushi in the last 72 hours: default-
 *      branch CI on the merge commit, a reopened report, and new reports whose
 *      stack names a changed file. Each signal is one `fix_regressions` row;
 *      the first two mark the fix regressed and, with `auto_revert = 'pr'`,
 *      open a revert PR when no later commit touched the fix's files
 *      (otherwise `not_safe`). A revert PR is never merged automatically.
 *      Before CI on the merge counts, each failing check is read on earlier
 *      and later default-branch commits (`attributeCiFailure`): a check that
 *      already failed before the merge, or passed later with the fix still in,
 *      is not the fix's; with no later result the watch waits (nothing is
 *      recorded), and after `CI_CONFIRM_WAIT_MS` a person decides
 *      (`needs_person`). A security fix (label, advisory, raised version
 *      floor) is never reverted on its own either (`needs_person`), nor is a
 *      fix that shipped inside a batch PR (`merged_via_pr_number`): that
 *      merge carries other changes, so a person decides.
 *
 * `{ fixAttemptId, force: true }` (POST /v1/admin/fixes/:id/verify) checks one
 * fix now, whatever its state.
 *
 * Wall clock: the repo assumes 150 s per edge invocation. Fixes are checked
 * side by side; a second review starts only in the first 40 s of a run and
 * aborts at 90 s. Merges of one app run one at a time, so the daily cap holds.
 *
 * Auth: `requireServiceRoleAuth`. Invoked by pg_cron `mushi-fix-verifier`
 * (migration 20261022010615, `4-54/10 * * * *`) and by
 * POST /v1/admin/fixes/:id/verify.
 */

import { withPlainWriting } from '../_shared/plain-writing.ts'
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { z } from 'npm:zod@3'
import { getServiceClient } from '../_shared/db.ts'
import { log as rootLog } from '../_shared/logger.ts'
import { errorForLog } from '../_shared/log-error.ts'
import { withSentry } from '../_shared/sentry.ts'
import { requireServiceRoleAuth } from '../_shared/auth.ts'
import type { ResolvedKey } from '../_shared/byok.ts'
import { priceLlmCall } from '../_shared/llm-cost.ts'
import { extractLlmUsage, recordLlmUsage, servedModel } from '../_shared/llm-usage.ts'
import { loadKnownModelIds } from '../_shared/known-models.ts'
import { sanitizeForLLM } from '../_shared/sanitize.ts'
import { mapWithConcurrency } from '../_shared/concurrency.ts'
import { startCronRun } from '../_shared/telemetry.ts'
import {
  fetchPullRequestDetails,
  fetchPullRequestFiles,
  installationIdForAttempt,
  resolveProjectGithubToken,
  type GithubRepoRef,
  type PullRequestDetails,
  type PullRequestFile,
} from '../_shared/github.ts'
import { canonicalPrUrl, parsePullRequestUrl } from '../_shared/pr-substance.ts'
import { githubJobScope } from '../_shared/github-job-scope.ts'
import { SQL_APPLIED_MIGRATIONS } from '../_shared/connectors/supabase.ts'
import { migrationNameStem, migrationVersion } from '../_shared/recipe-drift.ts'
import { executeReadOnlySql, resolveSupabasePat } from '../_shared/supabase-mcp-client.ts'
import { DISPATCHABLE_CLOUD_AGENTS, FIX_WORKER_AGENTS } from '../_shared/agent-adapters.ts'

/**
 * Every agent whose PR gets the proof gates (ADR 0083): cloud agents, the LLM
 * fix path and `mushi work` / MCP (agent `mcp`). Before, only cloud agents'
 * PRs were checked, so a local or LLM fix never got fail-to-pass or the
 * test-weakening check.
 */
const VERIFIED_FIX_AGENTS: ReadonlySet<string> = new Set([...DISPATCHABLE_CLOUD_AGENTS, ...FIX_WORKER_AGENTS, 'mcp'])
import { gatedMergePullRequest } from '../_shared/gated-merge.ts'
import { logAuditRequired } from '../_shared/audit-required.ts'
import { finalizeFixMerge } from '../_shared/fix-merge.ts'
import { qualityDecision } from '../_shared/quality-gate-db.ts'
import { reportFramePaths } from '../_shared/report-seeds.ts'
import {
  AGENT_PR_REVIEW_SYSTEM_PROMPT,
  agentPrReviewSchema,
  buildReviewDiff,
  buildReviewPrompt,
  normalizeReview,
  REVIEW_SKIP_REASONS,
  type AgentPrReviewRaw,
  type ReviewSkipReason,
  type ReviewVerdict,
} from '../_shared/fix-review.ts'
import {
  autoMergeDecision,
  evaluateVerification,
  lockfileAllowance,
  type DependencyReportLike,
  isVerificationFinal,
  pickVerifyBatch,
  readSecondJudge,
  REGRESSION_LABEL,
  REGRESSION_WATCH_MS,
  reportReopenedSince,
  reportsInChangedFiles,
  revertSafety,
  SECOND_JUDGE_DEFAULT_MODEL,
  secondJudgeDue,
  signalRegresses,
  VERIFY_RECHECK_MS,
  type PrFile,
  type RegressionSignal,
  type SecondJudgeRecord,
  type SecondJudgeState,
  type VerifyCheckRunLike,
  type VerifySettings,
} from '../_shared/fix-verify.ts'
import {
  claimVerification,
  countAutoMergesToday,
  insertRegression,
  insertVerifyEvent,
  loadVerifySettings,
  markRegressed,
  notMigrated,
  resolveSecondJudgeKey,
  setRevertState,
  writeOwnVerification,
  type SecondJudgeKey,
} from '../_shared/fix-verify-db.ts'
import {
  compareCommits,
  fetchDefaultBranch,
  listCheckRunsWithOutput,
  listCommitsBefore,
  openRevertPr,
  verifyWorkflowInstalled,
} from '../_shared/fix-verify-github.ts'
import { requiredChecks } from '../_shared/github-pr-checks.ts'
import { attributeCiFailure, CI_ATTRIBUTION_COMMITS, CI_CONFIRM_WAIT_MS, ciFailureOnMerge, securityFixReason, type CiAttribution } from '../_shared/revert-guard.ts'
import { firstUpdateWith, functionDeploysFromJobs, sweepFixLive, type FixLiveDeps, type FixLiveSummary, type MergedAttemptRow, type CiJobRow } from '../_shared/fix-live.ts'
import { markDefaultBranch, shipsFrom, type BranchRow } from '../_shared/release-branch.ts'
import { invokeSecurityRetest } from '../_shared/security-check/invoke.ts'
import { sweepReporterFixNotices, type FixNoticeAttempt, type FixNoticeDeps, type FixNoticeSummary } from '../_shared/reporter-fix-notice.ts'
import { phoneUpdates, type PhoneUpdateEvent } from '../_shared/phone-update.ts'
import { notifyReporterFixReached } from '../_shared/report-status-notify.ts'
import { sweepLiveConfirmations, type LiveConfirmSummary } from '../_shared/live-proof.ts'
import { runStatusTransitionSideEffects } from '../_shared/report-transition.ts'
import { reportForModel, textForModel } from '../_shared/report-for-model.ts'
import { runWithKeyPrivacy } from '../_shared/route-request-params.ts'
import { recordRecentRecurrences, recordShippedGuards } from '../_shared/bug-guards-db.ts'
import { readRows } from '../_shared/paged-read.ts'

const log = rootLog.child('fix-verifier')

/** Open cloud-agent PRs read per tick to find the due ones. */
const CANDIDATE_SCAN = 200
/** Merged fixes watched per tick. */
export const WATCH_BATCH = 20
/** A second review starts only this early in a run, so it finishes inside the wall clock. */
export const JUDGE_START_DEADLINE_MS = 40_000
export const JUDGE_TIMEOUT_MS = 90_000
/** Thinking counts toward the cap; ~35k input + 8k output on gpt-5.4 ≈ $0.30 worst case. */
export const JUDGE_MAX_TOKENS = 8_000
/** New reports read per watched merge for the changed-file signal. */
const NEW_REPORTS_SCAN = 50

const ATTEMPT_COLUMNS = 'id, project_id, report_id, agent, status, pr_url, pr_number, pr_state, merged_at, commit_sha, branch, repo_id, ci_infra, summary, merged_via_pr_number, merged_via_pr_url, combined_into'
const REVIEW_COLUMNS = 'fix_attempt_id, status, verdict, head_sha, reviewed_at, skip_reason, error'
const REPORT_COLUMNS = 'id, status, source, summary, description, category, severity, component, reproduction_steps, stage2_analysis, environment'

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
  commit_sha: string | null
  branch: string | null
  repo_id: string | null
  ci_infra?: unknown
  summary?: string | null
  /** Set when its own PR closed and the change shipped inside this batch PR (fix-release-ship.ts). */
  merged_via_pr_number?: number | null
  merged_via_pr_url?: string | null
  /** A member of a combined fix (ADR 0111): the lead that owns the pull request and its merge. */
  combined_into?: string | null
}

interface ReviewRow {
  fix_attempt_id: string
  status: string | null
  verdict: ReviewVerdict | null
  head_sha: string | null
  reviewed_at: string | null
  skip_reason: string | null
  error: string | null
}

interface VerificationStateRow {
  fix_attempt_id: string
  head_sha: string
  gates: unknown
  passed: boolean
  auto_merge_state: string | null
  evaluated_at: string | null
  claimed_at: string | null
  run_id: string | null
}

export interface JudgeCallInput {
  key: ResolvedKey
  model: string
  system: string
  prompt: string
  abortSignal?: AbortSignal
}

export interface JudgeCallResult {
  object: AgentPrReviewRaw
  usage?: { promptTokens?: number; completionTokens?: number }
  response?: { modelId?: string }
}

export interface VerifierDeps {
  now?: () => Date
  /** Milliseconds since the run started; injectable so tests can pass the judge deadline. */
  elapsedMs?: () => number
  newRunId?: () => string
  resolveGithubToken?: (db: SupabaseClient, attempt: AttemptRow) => Promise<string | null>
  fetchPr?: (token: string, ref: GithubRepoRef, n: number) => Promise<PullRequestDetails | null>
  fetchFiles?: (token: string, ref: GithubRepoRef, n: number) => Promise<{ files: PullRequestFile[]; complete: boolean } | null>
  listChecks?: (token: string, ref: GithubRepoRef, sha: string) => Promise<VerifyCheckRunLike[] | null>
  workflowInstalled?: (token: string, ref: GithubRepoRef, branch: string | null) => Promise<boolean | null>
  resolveJudgeKey?: (db: SupabaseClient, projectId: string, settings: VerifySettings) => Promise<SecondJudgeKey>
  callJudge?: (input: JudgeCallInput) => Promise<JudgeCallResult>
  merge?: typeof gatedMergePullRequest
  finalize?: typeof finalizeFixMerge
  compare?: typeof compareCommits
  defaultBranch?: typeof fetchDefaultBranch
  /** Commits before a sha, newest first (CI attribution). */
  commitsBefore?: typeof listCommitsBefore
  /** The status checks the default branch's rules require (CI attribution); [] when none. */
  requiredChecks?: (token: string, ref: GithubRepoRef, branch: string) => Promise<string[]>
  openRevert?: typeof openRevertPr
  /**
   * The quality gate (ADR 0102) on a verified merge: true when the head may
   * merge without a person, else the reason it waits. Absent → no gate (tests).
   */
  quality?: (db: SupabaseClient, attempt: AttemptRow, headSha: string, files: () => Promise<{ files: PullRequestFile[]; complete: boolean } | null>, title?: string | null) => Promise<{ allowed: true } | { allowed: false; reason: string }>
}

export type VerifyOutcome =
  | { outcome: 'evaluated'; headSha: string; passed: boolean; autoMerge: string }
  | { outcome: 'skipped'; reason: string }
  | { outcome: 'not_claimed'; reason: string }
  | { outcome: 'superseded' }
  | { outcome: 'error'; error: string }

export interface VerifierRunSummary {
  candidates: number
  checked: number
  passed: number
  merged: number
  judged: number
  skipped: number
  errors: number
  watched: number
  regressions: number
  revertsOpened: number
  results: Array<{ fixAttemptId: string } & VerifyOutcome>
}

export interface VerifierRunOptions {
  fixAttemptId?: string
  force?: boolean
}

// ─────────────────────────────────────────────────────────────────────────────
// Default I/O
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A token limited to the fix PR's repo and the verifier's permissions: merge,
 * revert PR, checks (github-job-scope.ts, ADR 0088).
 */
async function defaultResolveGithubToken(db: SupabaseClient, attempt: AttemptRow): Promise<string | null> {
  const pr = parsePullRequestUrl(canonicalPrUrl(attempt.pr_url) ?? '')
  if (!pr) return null
  const installationId = await installationIdForAttempt(db as never, attempt)
  return resolveProjectGithubToken(db as never, attempt.project_id, installationId, {
    scope: githubJobScope('fix_verifier', `${pr.owner}/${pr.repo}`),
  })
}

async function defaultCallJudge(input: JudgeCallInput): Promise<JudgeCallResult> {
  // The AI SDK loads on the first model call, not at boot (ai-sdk.ts).
  const [{ generateObject }, { openAiProvider }] = await Promise.all([
    import('../_shared/ai-sdk.ts'),
    import('../_shared/openai-compat.ts'),
  ])
  // The key's own base URL: an OpenRouter key is never sent to api.openai.com.
  const openai = openAiProvider({ apiKey: input.key.key, ...(input.key.baseUrl ? { baseURL: input.key.baseUrl } : {}) })
  const result = await generateObject({
    // structuredOutputs:false: agentPrReviewSchema has optional fields (ADR 0131), which strict mode rejects.
    model: openai(input.model, { structuredOutputs: false }),
    schema: agentPrReviewSchema,
    system: input.system,
    prompt: input.prompt,
    maxTokens: JUDGE_MAX_TOKENS,
    abortSignal: input.abortSignal,
  })
  return result as unknown as JudgeCallResult
}

// ─────────────────────────────────────────────────────────────────────────────
// Step 1: which fixes are due
// ─────────────────────────────────────────────────────────────────────────────

interface Candidate {
  attempt: AttemptRow
  review: ReviewRow
  /** Has no row for the reviewed head yet (checked before re-checks). */
  fresh: boolean
  /** When the head was last checked (re-checks go oldest first). */
  evaluatedAt: string | null
}

async function readIn<T>(db: SupabaseClient, table: string, columns: string, ids: string[]): Promise<T[]> {
  const out: T[] = []
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await db.from(table).select(columns).in('fix_attempt_id', ids.slice(i, i + 100))
    if (error) {
      if (notMigrated(error as { code?: string })) return []
      throw new Error(`${table} read failed: ${error.message}`)
    }
    out.push(...((data ?? []) as T[]))
  }
  return out
}

export async function loadCandidates(db: SupabaseClient, now: Date, opts: VerifierRunOptions = {}): Promise<Candidate[]> {
  let q = db.from('fix_attempts').select(ATTEMPT_COLUMNS)
  if (opts.fixAttemptId) {
    q = q.eq('id', opts.fixAttemptId)
  } else {
    q = q
      .in('agent', [...VERIFIED_FIX_AGENTS])
      .not('pr_url', 'is', null)
      .in('pr_state', ['open', 'draft'])
      .is('merged_at', null)
      .order('created_at', { ascending: false })
      .limit(CANDIDATE_SCAN)
  }
  const { data, error } = await q
  if (error) throw new Error(`candidate read failed: ${error.message}`)
  const attempts = ((data ?? []) as AttemptRow[]).filter((a) => a.pr_url && !a.merged_at && VERIFIED_FIX_AGENTS.has(a.agent))
  if (attempts.length === 0) return []
  const ids = attempts.map((a) => a.id)
  const [reviews, verifications] = await Promise.all([
    readIn<ReviewRow>(db, 'fix_reviews', REVIEW_COLUMNS, ids),
    readIn<VerificationStateRow>(db, 'fix_merge_gates', 'fix_attempt_id, head_sha, gates, passed, auto_merge_state, evaluated_at, claimed_at, run_id', ids),
  ])
  const reviewBy = new Map(reviews.map((r) => [r.fix_attempt_id, r]))
  const recheckBefore = new Date(now.getTime() - VERIFY_RECHECK_MS).toISOString()

  const fresh: Candidate[] = []
  const recheck: Candidate[] = []
  for (const attempt of attempts) {
    const review = reviewBy.get(attempt.id)
    // A verdict about the PR's head: the cached head (commit_sha) follows
    // pushes; an attempt with none yet takes the reviewed head.
    if (!review?.verdict || !review.head_sha) continue
    if (attempt.commit_sha && attempt.commit_sha !== review.head_sha) continue
    const row = verifications.find((v) => v.fix_attempt_id === attempt.id && v.head_sha === review.head_sha) ?? null
    if (!row) {
      fresh.push({ attempt, review, fresh: true, evaluatedAt: null })
      continue
    }
    if (opts.force && opts.fixAttemptId) {
      recheck.push({ attempt, review, fresh: false, evaluatedAt: row.evaluated_at })
      continue
    }
    if (isVerificationFinal(row)) continue
    if ((row.evaluated_at ?? '') > recheckBefore) continue
    recheck.push({ attempt, review, fresh: false, evaluatedAt: row.evaluated_at })
  }
  fresh.sort((a, b) => String(b.review.reviewed_at ?? '').localeCompare(String(a.review.reviewed_at ?? '')))
  recheck.sort((a, b) => String(a.evaluatedAt ?? '').localeCompare(String(b.evaluatedAt ?? '')))
  return [...fresh, ...recheck]
}

// ─────────────────────────────────────────────────────────────────────────────
// Steps 2 to 4: one fix
// ─────────────────────────────────────────────────────────────────────────────

function reportContext(report: Record<string, unknown> | null) {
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
  }
}

/** Runs one function at a time per key: merges of one app never race the daily cap. */
class KeyedLock {
  private tails = new Map<string, Promise<unknown>>()
  run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.tails.get(key) ?? Promise.resolve()
    const next = prev.then(fn, fn)
    this.tails.set(key, next.catch(() => undefined))
    return next
  }
}

interface RunContext {
  db: SupabaseClient
  deps: VerifierDeps
  now: Date
  runStarted: number
  settings: Map<string, Promise<VerifySettings>>
  mergeLock: KeyedLock
  summary: VerifierRunSummary
}

function settingsFor(ctx: RunContext, projectId: string): Promise<VerifySettings> {
  let p = ctx.settings.get(projectId)
  if (!p) {
    p = loadVerifySettings(ctx.db, projectId).then((r) => {
      if (r.error) throw new Error(`verify settings read failed: ${r.error}`)
      return r.settings
    })
    ctx.settings.set(projectId, p)
  }
  return p
}

function elapsed(ctx: RunContext): number {
  return ctx.deps.elapsedMs?.() ?? Date.now() - ctx.runStarted
}

async function runSecondJudge(
  ctx: RunContext,
  input: {
    attempt: AttemptRow
    settings: VerifySettings
    stored: SecondJudgeRecord | null
    details: PullRequestDetails
    files: PullRequestFile[]
    filesComplete: boolean
    report: Record<string, unknown> | null
  },
): Promise<{ state: SecondJudgeState; record: SecondJudgeRecord | null }> {
  const { attempt, settings, stored } = input
  if (settings.verifySecondJudge === 'off') return { state: { kind: 'unavailable', reason: 'off' }, record: stored }
  if (stored && !secondJudgeDue(stored)) return { state: { kind: 'result', record: stored }, record: stored }
  if (elapsed(ctx) > JUDGE_START_DEADLINE_MS) {
    // Too late in this run to finish a model call: the next tick runs it.
    return { state: stored ? { kind: 'result', record: stored } : null, record: stored }
  }
  const resolved = await (ctx.deps.resolveJudgeKey ?? ((db, p, s) => resolveSecondJudgeKey(db, p, s)))(ctx.db, attempt.project_id, settings)
  // No key of the app's own: the platform keys run the second review through
  // the fix-verifier-judge KENSAURUS AI route (2026-11-21, ADR 0035 amendment),
  // on OpenAI-compatible candidates only, so it stays a different model family
  // from the AI review. Off and over-budget still mean unavailable.
  const onRoute = !resolved.key && resolved.reason === 'no_key'
  if (!resolved.key && !onRoute) return { state: { kind: 'unavailable', reason: resolved.reason }, record: stored }

  const diff = buildReviewDiff(input.files, { complete: input.filesComplete })
  const prompt = buildReviewPrompt({
    report: reportContext(input.report),
    pr: {
      title: input.details.title ?? null,
      body: input.details.body ?? null,
      agent: attempt.agent,
      branch: input.details.headRef ?? attempt.branch,
      headSha: input.details.headSha,
    },
    // Gate 3 passed before the second review runs.
    ci: 'passed',
    diff,
    scrub: (t) => sanitizeForLLM(textForModel(t)).text,
  })
  const usageFor = (model: string, keySource: 'byok' | 'env') => ({
    functionName: 'fix-verifier',
    stage: 'second_review',
    projectId: attempt.project_id,
    reportId: attempt.report_id,
    model,
    keySource,
    startedAt: Date.now(),
  } as const)
  const at = ctx.now.toISOString()
  ctx.summary.judged++
  const callJudge = ctx.deps.callJudge ?? defaultCallJudge
  /** One judge call, recorded (a failed call can still have spent tokens). */
  const judgeOn = async (key: ResolvedKey, model: string) => {
    const usageCtx = usageFor(model, key.source)
    try {
      const out = await callJudge({ key, model, system: withPlainWriting(AGENT_PR_REVIEW_SYSTEM_PROMPT), prompt, abortSignal: AbortSignal.timeout(JUDGE_TIMEOUT_MS) })
      void recordLlmUsage(ctx.db, usageCtx, { result: out })
      return out
    } catch (err) {
      void recordLlmUsage(ctx.db, usageCtx, { error: err })
      throw err
    }
  }
  let judgeProvider: 'openai' | 'openrouter' = resolved.key ? resolved.provider : 'openai'
  let judgeModel: string = resolved.key ? resolved.model : SECOND_JUDGE_DEFAULT_MODEL.openai
  let result: JudgeCallResult
  try {
    if (resolved.key) {
      // An OpenRouter key runs under the project's AI privacy setting (ADR 0096).
      const ownKey = resolved.key
      result = await runWithKeyPrivacy(ownKey, () => judgeOn(ownKey, resolved.model))
    } else {
      const { withPlatformRoute } = await import('../_shared/llm-failover.ts')
      const routed = await withPlatformRoute(ctx.db, attempt.project_id, { feature: 'fix-verifier-judge', tier: 'standard' }, {
        openai: (key) => {
          judgeModel = key.model ?? SECOND_JUDGE_DEFAULT_MODEL.openai
          judgeProvider = key.provider === 'openrouter' ? 'openrouter' : 'openai'
          return judgeOn(key, judgeModel)
        },
      })
      result = routed.result
    }
  } catch (err) {
    // The route found no platform key either: the same unavailable state as before.
    const e = err as { name?: string; code?: string } | null
    if (onRoute && e?.name === 'LlmFailoverError' && e.code === 'NO_KEYS_CONFIGURED') {
      return { state: { kind: 'unavailable', reason: 'no_key' }, record: stored }
    }
    const record: SecondJudgeRecord = {
      provider: judgeProvider,
      model: judgeModel,
      verdict: null,
      findings: [],
      summary: null,
      input_tokens: null,
      output_tokens: null,
      cost_usd: null,
      at,
      error: (err instanceof Error ? err.message : String(err)).slice(0, 300),
      tries: (stored?.verdict ? 0 : stored?.tries ?? 0) + 1,
    }
    return { state: { kind: 'result', record }, record }
  }
  const review = normalizeReview(result.object, {
    ciFailed: false,
    diffTruncated: diff.truncated,
    sourceOmitted: diff.sourceOmitted.length > 0,
    fileListIncomplete: diff.fileListIncomplete,
  })
  const model = servedModel(result, judgeModel, await loadKnownModelIds(ctx.db))
  const tokens = extractLlmUsage(result)
  const cost = (await priceLlmCall({ model, inputTokens: tokens.inputTokens, outputTokens: tokens.outputTokens })).costUsd
  const record: SecondJudgeRecord = {
    provider: judgeProvider,
    model,
    verdict: review.verdict,
    findings: review.findings,
    summary: review.summary,
    input_tokens: tokens.inputTokens ?? null,
    output_tokens: tokens.outputTokens ?? null,
    cost_usd: cost === null ? null : Math.round(cost * 10_000) / 10_000,
    at,
  }
  return { state: { kind: 'result', record }, record }
}

export async function verifyOne(ctx: RunContext, candidate: Candidate): Promise<VerifyOutcome> {
  const { db, deps, now } = ctx
  const { attempt, review } = candidate
  const nowIso = now.toISOString()

  const pr = parsePullRequestUrl(canonicalPrUrl(attempt.pr_url) ?? '')
  if (!pr) return { outcome: 'skipped', reason: 'pr_url_unreadable' }
  const ref: GithubRepoRef = { owner: pr.owner, repo: pr.repo }
  const token = await (deps.resolveGithubToken ?? defaultResolveGithubToken)(db, attempt)
  if (!token) return { outcome: 'skipped', reason: 'no_github_token' }
  const details = await (deps.fetchPr ?? fetchPullRequestDetails)(token, ref, pr.number)
  if (!details?.headSha) return { outcome: 'skipped', reason: 'pr_not_found' }
  if (details.merged || details.state !== 'open') return { outcome: 'skipped', reason: 'pr_not_open' }
  const headSha = details.headSha

  const runId = deps.newRunId?.() ?? crypto.randomUUID()
  const claim = await claimVerification(
    db,
    {
      fixAttemptId: attempt.id,
      projectId: attempt.project_id,
      reportId: attempt.report_id,
      repo: `${pr.owner}/${pr.repo}`.toLowerCase(),
      prNumber: pr.number,
      headSha,
    },
    runId,
    now,
  )
  if (!claim.claimed) return { outcome: 'not_claimed', reason: claim.reason === 'error' ? `claim failed: ${claim.error}` : claim.reason }
  const rowId = claim.row.id
  const wasPassed = claim.row.passed === true

  try {
    const [settings, listed, checks, workflow] = await Promise.all([
      settingsFor(ctx, attempt.project_id),
      (deps.fetchFiles ?? ((t, r, n) => fetchPullRequestFiles(t, r, n, { maxPages: 3 })))(token, ref, pr.number),
      (deps.listChecks ?? listCheckRunsWithOutput)(token, ref, headSha),
      (deps.workflowInstalled ?? verifyWorkflowInstalled)(token, ref, details.baseRef),
    ])
    let report: Record<string, unknown> | null = null
    if (attempt.report_id) {
      const { data } = await db.from('reports').select(REPORT_COLUMNS).eq('id', attempt.report_id).is('restricted_at', null).maybeSingle()
      report = reportForModel((data as Record<string, unknown> | null) ?? null)
    }
    const files: PrFile[] = (listed?.files ?? []).map((f) => ({ ...f, previous_filename: f.previousFilename ?? null }))
    const lockfiles = lockfileAllowance(files, report as DependencyReportLike | null)
    const reviewInput = {
      status: review.status,
      verdict: review.verdict,
      headSha: review.head_sha,
      reason: review.skip_reason && review.skip_reason in REVIEW_SKIP_REASONS ? REVIEW_SKIP_REASONS[review.skip_reason as ReviewSkipReason] : review.error,
    }
    const stored = readSecondJudge(claim.row.second_judge)
    const base = {
      headSha,
      review: reviewInput,
      checks: checks ?? [],
      ciInfra: attempt.ci_infra,
      workflowInstalled: workflow,
      files,
      filesComplete: listed ? listed.complete : false,
      settings,
      allowLockfiles: lockfiles.allowed,
      lockfileReason: lockfiles.reason,
      now,
    }
    let evaluation = evaluateVerification({ ...base, secondJudge: stored ? { kind: 'result', record: stored } : null })
    let record = stored
    if (evaluation.othersPass) {
      const judged = await runSecondJudge(ctx, { attempt, settings, stored, details, files: listed?.files ?? [], filesComplete: base.filesComplete, report })
      record = judged.record
      evaluation = evaluateVerification({ ...base, secondJudge: judged.state })
    }
    const verifyEvidence = evaluation.gates.find((g) => g.id === 'fail_to_pass')?.evidence as { baseSha?: string | null } | undefined

    const saved = await writeOwnVerification(db, rowId, runId, {
      gates: evaluation.gates,
      passed: evaluation.passed,
      second_judge: record,
      base_sha: verifyEvidence?.baseSha ?? null,
      report_id: attempt.report_id,
      evaluated_at: nowIso,
    })
    if (!saved) return { outcome: 'superseded' }
    if (evaluation.passed && !wasPassed) {
      await insertVerifyEvent(db, { fixAttemptId: attempt.id, projectId: attempt.project_id }, {
        kind: 'verified',
        status: 'ok',
        label: 'Verified: every check passed',
        detail: evaluation.gates.map((g) => g.label).join(' · '),
        dedupe: `verified:${attempt.id}:${headSha}`,
        payload: { headSha, gates: evaluation.gates.map((g) => ({ id: g.id, status: g.status })) },
      }).catch((err) => log.warn('verified event not written', { fixAttemptId: attempt.id, err: errorForLog(err) }))
    }

    // Step 4: merge, one app at a time so the daily cap holds.
    const autoMerge = await ctx.mergeLock.run(attempt.project_id, async () => {
      const mergedToday = evaluation.passed && settings.verifiedAutoMerge ? await countAutoMergesToday(db, attempt.project_id, now) : 0
      const decision = autoMergeDecision({
        passed: evaluation.passed,
        settings,
        mergedToday,
        reportStatus: (report?.status as string | null | undefined) ?? null,
        prOpen: details.state === 'open' && !details.merged,
      })
      if (!decision.merge) {
        await writeOwnVerification(db, rowId, runId, { auto_merge_state: decision.state, auto_merge_detail: decision.detail, run_id: null })
        return decision.state
      }
      // The quality gate (ADR 0102): a screen score drop, a broken design rule, or a screen
      // change from a model the app does not trust stops an automatic merge too.
      if (deps.quality) {
        const q = await deps.quality(db, attempt, headSha, () => (deps.fetchFiles ?? fetchPullRequestFiles)(token, ref, pr.number), details.title ?? null).catch((err: unknown) => ({
          allowed: false as const,
          reason: `the quality gate could not run (${(err instanceof Error ? err.message : String(err)).slice(0, 120)})`,
        }))
        if (!q.allowed) {
          await writeOwnVerification(db, rowId, runId, { auto_merge_state: 'skipped', auto_merge_detail: `Every check passed, but ${q.reason}`.slice(0, 500), run_id: null })
          return 'skipped'
        }
      }
      await writeOwnVerification(db, rowId, runId, { auto_merge_state: 'eligible', auto_merge_detail: decision.detail })
      return mergeVerified(ctx, { attempt, token, ref, prNumber: pr.number, details, headSha, rowId, runId, report })
    })
    if (evaluation.passed) ctx.summary.passed++
    return { outcome: 'evaluated', headSha, passed: evaluation.passed, autoMerge }
  } catch (err) {
    // Release the claim so the next tick can take the row; the row keeps its last gates.
    await writeOwnVerification(db, rowId, runId, { run_id: null }).catch(() => false)
    throw err
  }
}

async function mergeVerified(
  ctx: RunContext,
  m: {
    attempt: AttemptRow
    token: string
    ref: GithubRepoRef
    prNumber: number
    details: PullRequestDetails
    headSha: string
    rowId: string
    runId: string
    report: Record<string, unknown> | null
  },
): Promise<string> {
  const { db, deps } = ctx
  const fail = async (detail: string) => {
    await writeOwnVerification(db, m.rowId, m.runId, { auto_merge_state: 'failed', auto_merge_detail: detail.slice(0, 500), run_id: null })
    return 'failed'
  }
  const summary = (m.report?.summary as string | null | undefined) ?? m.attempt.summary ?? m.details.title ?? null
  // Audit first (ADR 0090): an automatic merge does not run without its row.
  try {
    await logAuditRequired(db as never, {
      projectId: m.attempt.project_id,
      actorId: '00000000-0000-0000-0000-000000000000',
      actorType: 'system',
      email: 'fix-verifier@mushi-mushi',
      action: 'fix.merge',
      resourceType: 'fix_attempt',
      resourceId: m.attempt.id,
      metadata: { stage: 'requested', source: 'verified_auto_merge', pr_number: m.prNumber, repo: `${m.ref.owner}/${m.ref.repo}`, head_sha: m.headSha },
    })
  } catch {
    return fail('Not merged: the audit log could not record this merge.')
  }
  let outcome: Awaited<ReturnType<typeof gatedMergePullRequest>>
  try {
    outcome = await (deps.merge ?? gatedMergePullRequest)(db, {
      projectId: m.attempt.project_id,
      token: m.token,
      ref: m.ref,
      number: m.prNumber,
      fixAttemptId: m.attempt.id,
      pull: { headSha: m.details.headSha, baseRepoId: m.details.baseRepoId ?? null, baseRepoFullName: m.details.baseRepoFullName ?? null },
      caller: 'service',
      userId: null,
      reason: 'verified_auto_merge',
      expectedHeadSha: m.headSha,
      // Ignored for a service caller; a service merge can never override.
      override: false,
      overrideReason: null,
      confirmPendingReview: false,
      authMethod: 'service',
      role: null,
      merge: { mergeMethod: 'squash', commitTitle: summary ? `fix: ${String(summary).slice(0, 72)}` : undefined },
    })
  } catch (err) {
    return fail(`GitHub did not merge: ${(err instanceof Error ? err.message : String(err)).slice(0, 200)}`)
  }
  if (!outcome.ok) return fail(outcome.message)
  if (!outcome.result.merged || outcome.result.alreadyMerged) {
    return fail(outcome.result.alreadyMerged ? 'The pull request was already merged.' : outcome.result.message ?? 'GitHub refused the merge.')
  }
  const mergedAt = ctx.now.toISOString()
  const mergeSha = outcome.result.sha ?? null
  await writeOwnVerification(db, m.rowId, m.runId, {
    auto_merge_state: 'merged',
    auto_merge_detail: 'Merged on proof: every check passed on this commit.',
    merged_at: mergedAt,
    ...(mergeSha ? { merge_sha: mergeSha } : {}),
    run_id: null,
  })
  ctx.summary.merged++
  try {
    await (deps.finalize ?? finalizeFixMerge)(db as never, {
      id: m.attempt.id,
      project_id: m.attempt.project_id,
      report_id: m.attempt.report_id ?? '',
      agent: m.attempt.agent,
      branch: m.attempt.branch,
      commit_sha: m.headSha,
      pr_url: m.attempt.pr_url,
      pr_number: m.prNumber,
      merged_at: null,
    }, {
      prUrl: canonicalPrUrl(m.attempt.pr_url) ?? m.attempt.pr_url ?? '',
      prNumber: m.prNumber,
      repository: `${m.ref.owner}/${m.ref.repo}`,
      source: 'verified_auto_merge',
    })
  } catch (err) {
    // GitHub merged; the webhook or ci-sync finishes the bookkeeping.
    log.warn('finalize after a verified merge failed', { fixAttemptId: m.attempt.id, err: errorForLog(err) })
  }
  await insertVerifyEvent(db, { fixAttemptId: m.attempt.id, projectId: m.attempt.project_id }, {
    kind: 'auto_merged',
    status: 'ok',
    label: 'Merged on proof',
    detail: `Every check passed on ${m.headSha.slice(0, 7)}; Mushi Mushi squash-merged it.`,
    dedupe: `auto_merged:${m.attempt.id}:${m.headSha}`,
    payload: { headSha: m.headSha, mergeSha },
  }).catch((err) => log.warn('auto_merged event not written', { fixAttemptId: m.attempt.id, err: errorForLog(err) }))
  return 'merged'
}

// ─────────────────────────────────────────────────────────────────────────────
// Step 5: regression watch
// ─────────────────────────────────────────────────────────────────────────────

interface MergedRow {
  fix_attempt_id: string
  project_id: string
  head_sha: string
  merge_sha: string
  merged_at: string
}

export async function watchRegressions(ctx: RunContext): Promise<void> {
  const { db, deps, now } = ctx
  const since = new Date(now.getTime() - REGRESSION_WATCH_MS).toISOString()
  const { data, error } = await db
    .from('fix_merge_gates')
    .select('fix_attempt_id, project_id, head_sha, merge_sha, merged_at')
    .not('merge_sha', 'is', null)
    .gte('merged_at', since)
    .order('merged_at', { ascending: false })
    .limit(WATCH_BATCH * 2)
  if (error) {
    if (notMigrated(error as { code?: string })) return
    throw new Error(`regression watch read failed: ${error.message}`)
  }
  // One merge per fix attempt (its newest).
  const seen = new Set<string>()
  const merges = ((data ?? []) as MergedRow[]).filter((r) => (seen.has(r.fix_attempt_id) ? false : (seen.add(r.fix_attempt_id), true))).slice(0, WATCH_BATCH)
  for (const merge of merges) {
    try {
      await watchOne(ctx, merge)
      ctx.summary.watched++
    } catch (err) {
      ctx.summary.errors++
      log.warn('regression watch failed for one fix', { fixAttemptId: merge.fix_attempt_id, err: errorForLog(err) })
    }
  }
}

async function watchOne(ctx: RunContext, merge: MergedRow): Promise<void> {
  const { db, deps, now } = ctx
  const { data: existing, error: regErr } = await db
    .from('fix_regressions')
    .select('id, signal, revert_state, revert_pr_url')
    .eq('fix_attempt_id', merge.fix_attempt_id)
  if (regErr) throw new Error(`fix_regressions read failed: ${regErr.message}`)
  const recorded = (existing ?? []) as Array<{ id: string; signal: string; revert_state: string; revert_pr_url: string | null }>
  const has = (s: RegressionSignal) => recorded.some((r) => r.signal === s)
  if (has('ci_failed_on_merge') && has('report_reopened') && has('new_report_in_changed_file')) return

  const { data: attemptData } = await db.from('fix_attempts').select(ATTEMPT_COLUMNS).eq('id', merge.fix_attempt_id).maybeSingle()
  const attempt = (attemptData as AttemptRow | null) ?? null
  if (!attempt?.pr_url) return
  const pr = parsePullRequestUrl(canonicalPrUrl(attempt.pr_url) ?? '')
  if (!pr) return
  const ref: GithubRepoRef = { owner: pr.owner, repo: pr.repo }
  const token = await (deps.resolveGithubToken ?? defaultResolveGithubToken)(db, attempt)
  if (!token) return

  const found: Array<{ signal: RegressionSignal; detail: string | null; evidence: Record<string, unknown> | null; notCaused?: CiAttribution }> = []
  // A member of a combined fix shares its lead's merge: CI on that merge and the files it changed are
  // watched once, on the lead's row. A member watches only its own report (one merge, one signal).
  const member = Boolean(attempt.combined_into)
  if (!member && !has('ci_failed_on_merge')) {
    const checks = await (deps.listChecks ?? listCheckRunsWithOutput)(token, ref, merge.merge_sha)
    // The checks that failed on the merge commit that shipped it (a batch's, for a fix folded into one), F22.
    const ci = ciFailureOnMerge(checks ?? [], { now, shippedInPr: attempt.merged_via_pr_number ?? null })
    if (ci.failed) {
      // Was it the fix? Read before anything is recorded, so "wait" can look again next tick.
      const blame = await attributeOnMain(ctx, { token, ref, mergeSha: merge.merge_sha, failing: ci.failing })
      const evidence = { ...(ci.evidence ?? {}), attribution: { verdict: blame.verdict, checks: blame.checks } }
      const waited = now.getTime() - Date.parse(merge.merged_at)
      if (blame.verdict === 'caused') found.push({ signal: 'ci_failed_on_merge', detail: ci.detail, evidence })
      else if (blame.verdict === 'not_caused' || blame.verdict === 'person' || waited >= CI_CONFIRM_WAIT_MS) {
        found.push({ signal: 'ci_failed_on_merge', detail: `${ci.detail}. Not reverted: ${blame.sentence}`, evidence, notCaused: blame })
      }
      // 'unknown' inside the wait: record nothing; the next tick reads main again.
    }
  }
  if (attempt.report_id && !has('report_reopened')) {
    const { data } = await db.from('reports').select('id, status, reopened_at').eq('id', attempt.report_id).maybeSingle()
    const report = (data as { status?: string | null; reopened_at?: string | null } | null) ?? null
    if (reportReopenedSince(report, merge.merged_at)) {
      found.push({ signal: 'report_reopened', detail: 'The report was reopened after the merge.', evidence: { reportId: attempt.report_id, status: report?.status ?? null, reopenedAt: report?.reopened_at ?? null } })
    }
  }

  // The PR's files: for the changed-file signal and for a revert.
  let prFiles: string[] | null = null
  const loadPrFiles = async (): Promise<string[] | null> => {
    if (prFiles) return prFiles
    const listed = await (deps.fetchFiles ?? ((t, r, n) => fetchPullRequestFiles(t, r, n, { maxPages: 3 })))(token, ref, pr.number)
    if (!listed || !listed.complete) return null
    prFiles = [...new Set(listed.files.flatMap((f) => (f.previousFilename ? [f.filename, f.previousFilename] : [f.filename])))]
    return prFiles
  }

  if (!member && !has('new_report_in_changed_file')) {
    let q = db
      .from('reports')
      .select('id, custom_metadata, console_logs')
      .eq('project_id', merge.project_id)
      .gt('created_at', merge.merged_at)
      .order('created_at', { ascending: true })
      .limit(NEW_REPORTS_SCAN)
    if (attempt.report_id) q = q.neq('id', attempt.report_id)
    const { data: newReports } = await q
    const withFrames = ((newReports ?? []) as Array<{ id: string; custom_metadata: unknown; console_logs: unknown }>)
      .map((r) => ({ id: r.id, framePaths: reportFramePaths(r as never) }))
      .filter((r) => r.framePaths.length > 0)
    if (withFrames.length > 0) {
      const files = await loadPrFiles()
      const hits = files ? reportsInChangedFiles(withFrames, files) : []
      if (hits.length > 0) {
        found.push({
          signal: 'new_report_in_changed_file',
          detail: `${hits.length} new report${hits.length === 1 ? '' : 's'} point${hits.length === 1 ? 's' : ''} at ${hits[0].files[0]}.`,
          evidence: { reports: hits.slice(0, 10) },
        })
      }
    }
  }
  if (found.length === 0) return

  const settings = await settingsFor(ctx, merge.project_id)
  // One revert PR per fix. A revert already merged or closed (a person kept the fix, or the
  // console closed a stale one, _shared/revert-prs.ts) is not opened again by a later signal.
  const priorRevert = recorded.find((r) => r.revert_state === 'pr_opened') ?? recorded.find((r) => r.revert_state === 'pr_merged' || r.revert_state === 'pr_closed')
  let revertUrl = priorRevert?.revert_pr_url ?? null
  let revertState = (priorRevert?.revert_state ?? 'pr_opened') as 'pr_opened' | 'pr_merged' | 'pr_closed'
  for (const signal of found) {
    const row = await insertRegression(db, {
      fixAttemptId: merge.fix_attempt_id,
      projectId: merge.project_id,
      mergeSha: merge.merge_sha,
      signal: signal.signal,
      detail: signal.detail,
      evidence: signal.evidence,
    })
    if (!row) continue
    ctx.summary.regressions++
    if (signal.notCaused) {
      // CI failed on the merge, but not because of this fix (or Mushi cannot tell): no revert, no "regressed".
      await setRevertState(db, row.id, 'needs_person', null, {
        detail: signal.notCaused.verdict === 'not_caused' ? 'The failing checks are not this fix\'s.' : 'Mushi Mushi could not tell whether this fix broke CI.',
        evidence: signal.evidence,
      })
      await insertVerifyEvent(db, { fixAttemptId: merge.fix_attempt_id, projectId: merge.project_id }, {
        kind: 'regressed',
        status: 'pending',
        label: 'CI failed after the merge: needs a person',
        detail: signal.detail,
        dedupe: `regressed:${merge.fix_attempt_id}:${signal.signal}`,
        payload: { signal: signal.signal, mergeSha: merge.merge_sha, needsPerson: true },
      })
      continue
    }
    const regresses = signalRegresses(signal.signal)
    if (regresses) await markRegressed(db, merge.fix_attempt_id, now.toISOString())
    await insertVerifyEvent(db, { fixAttemptId: merge.fix_attempt_id, projectId: merge.project_id }, {
      kind: 'regressed',
      status: regresses ? 'fail' : 'pending',
      label: REGRESSION_LABEL[signal.signal],
      detail: signal.detail,
      dedupe: `regressed:${merge.fix_attempt_id}:${signal.signal}`,
      payload: { signal: signal.signal, mergeSha: merge.merge_sha },
    })
    if (!regresses) continue
    if (settings.autoRevert === 'off') {
      await setRevertState(db, row.id, 'off', null)
      continue
    }
    if (revertUrl) {
      await setRevertState(db, row.id, revertState, revertUrl)
      continue
    }
    // Shipped inside a batch PR (its own PR closed): the merge commit carries other changes, and
    // restoring the fix's files to before it can undo them too. A person decides.
    if (attempt.merged_via_pr_number) {
      await holdBatchRevert(ctx, { attempt, merge, regressionId: row.id, signal: signal.signal, detail: signal.detail, evidence: signal.evidence })
      continue
    }
    // A combined fix (ADR 0111): its merge carries other findings' fixes, so a revert undoes them too.
    if (member || (await hasMembers(db, attempt.id))) {
      await holdTogetherRevert(ctx, { attempt, merge, regressionId: row.id, signal: signal.signal, detail: signal.detail, evidence: signal.evidence })
      continue
    }
    revertState = 'pr_opened'
    revertUrl = await tryRevert(ctx, { attempt, token, ref, merge, regressionId: row.id, signal: signal.signal, detail: signal.detail, evidence: signal.evidence, loadPrFiles })
  }
}

/**
 * Each failing check's result on the commits before the merge (newest first)
 * and on the later default-branch commits (oldest first, from the compare).
 * Only check runs GitHub already has are read; nothing is re-run.
 */
async function attributeOnMain(
  ctx: RunContext,
  a: { token: string; ref: GithubRepoRef; mergeSha: string; failing: string[] },
): Promise<CiAttribution> {
  const { deps } = ctx
  const list = deps.listChecks ?? listCheckRunsWithOutput
  const readAll = async (shas: readonly string[]) => {
    const out: Array<{ sha: string; checks: Awaited<ReturnType<typeof list>> }> = []
    for (const sha of shas.slice(0, CI_ATTRIBUTION_COMMITS)) out.push({ sha, checks: await list(a.token, a.ref, sha).catch(() => null) })
    return out
  }
  const earlier = (await (deps.commitsBefore ?? listCommitsBefore)(a.token, a.ref, a.mergeSha, CI_ATTRIBUTION_COMMITS).catch(() => null)) ?? []
  const defaultBranch = await (deps.defaultBranch ?? fetchDefaultBranch)(a.token, a.ref).catch(() => null)
  const compare = defaultBranch ? await (deps.compare ?? compareCommits)(a.token, a.ref, a.mergeSha, defaultBranch).catch(() => null) : null
  const later = compare?.status === 'ahead' ? [...(compare.commitShas ?? [])] : []
  const required = defaultBranch ? await (deps.requiredChecks ?? requiredChecks)(a.token, a.ref, defaultBranch).catch(() => [] as string[]) : []
  return attributeCiFailure(a.failing, await readAll(earlier), await readAll(later), required)
}

/** Why the fix behind this revert is a security fix, or null (labels and body from the PR, its summary, its manifest diffs). */
async function securityReasonFor(ctx: RunContext, r: { attempt: AttemptRow; token: string; ref: GithubRepoRef }): Promise<string | null> {
  const { db, deps } = ctx
  // A security finding's fix (an RLS or grant change has no advisory text) is never reverted on its own.
  const { data: report } = r.attempt.report_id ? await db.from('reports').select('source').eq('id', r.attempt.report_id).maybeSingle() : { data: null }
  const reportSource = (report as { source?: string | null } | null)?.source ?? null
  const n = r.attempt.pr_number ?? parsePullRequestUrl(canonicalPrUrl(r.attempt.pr_url) ?? '')?.number ?? null
  const pr = n ? await (deps.fetchPr ?? fetchPullRequestDetails)(r.token, r.ref, n).catch(() => null) : null
  const listed = n ? await (deps.fetchFiles ?? ((t, ref, num) => fetchPullRequestFiles(t, ref, num, { maxPages: 3 })))(r.token, r.ref, n).catch(() => null) : null
  return securityFixReason({ reportSource, labels: pr?.labels ?? [], texts: [pr?.title, pr?.body, r.attempt.summary], files: listed?.files ?? [] })
}

/** A regression on a fix that shipped inside a batch PR: no revert PR, a person decides (needs_person). */
async function holdBatchRevert(
  ctx: RunContext,
  r: { attempt: AttemptRow; merge: MergedRow; regressionId: string; signal: RegressionSignal; detail: string | null; evidence: Record<string, unknown> | null },
): Promise<void> {
  const n = r.attempt.merged_via_pr_number as number
  const why = `This fix shipped inside PR #${n} with other changes, so Mushi Mushi does not revert it on its own. Check it and revert by hand, or keep it.`
  await setRevertState(ctx.db, r.regressionId, 'needs_person', null, {
    detail: why,
    evidence: { ...(r.evidence ?? {}), shippedIn: { number: n, url: r.attempt.merged_via_pr_url ?? null } },
    rowDetail: `${r.detail ? `${r.detail.replace(/\.$/, '')}. ` : ''}Not reverted: ${why}`,
  })
  await insertVerifyEvent(ctx.db, { fixAttemptId: r.attempt.id, projectId: r.attempt.project_id }, {
    kind: 'regressed',
    status: 'pending',
    label: 'Revert held: shipped in a batch, needs a person',
    detail: why,
    dedupe: `revert_held:${r.attempt.id}:${r.merge.merge_sha}`,
    payload: { signal: r.signal, shippedIn: n },
  })
}

/** Does this fix carry other findings' fixes (it is the lead of a combined fix)? A failed read says yes: never revert blind. */
async function hasMembers(db: SupabaseClient, attemptId: string): Promise<boolean> {
  const { count, error } = await db.from('fix_attempts').select('id', { count: 'exact', head: true }).eq('combined_into', attemptId)
  return error ? true : (count ?? 0) > 0
}

/** A regression on a combined fix: no revert PR, a person decides (needs_person). */
async function holdTogetherRevert(
  ctx: RunContext,
  r: { attempt: AttemptRow; merge: MergedRow; regressionId: string; signal: RegressionSignal; detail: string | null; evidence: Record<string, unknown> | null },
): Promise<void> {
  const why = 'This fix was made together with other findings in one pull request, so reverting it would undo them too. Check it and revert by hand, or keep it.'
  await setRevertState(ctx.db, r.regressionId, 'needs_person', null, {
    detail: why,
    evidence: { ...(r.evidence ?? {}), together: { lead: r.attempt.combined_into ?? r.attempt.id } },
    rowDetail: `${r.detail ? `${r.detail.replace(/\.$/, '')}. ` : ''}Not reverted: ${why}`,
  })
  await insertVerifyEvent(ctx.db, { fixAttemptId: r.attempt.id, projectId: r.attempt.project_id }, {
    kind: 'regressed',
    status: 'pending',
    label: 'Revert held: fixed together with others, needs a person',
    detail: why,
    dedupe: `revert_held:${r.attempt.id}:${r.merge.merge_sha}`,
    payload: { signal: r.signal, together: r.attempt.combined_into ?? r.attempt.id },
  })
}

async function tryRevert(
  ctx: RunContext,
  r: {
    attempt: AttemptRow
    token: string
    ref: GithubRepoRef
    merge: MergedRow
    regressionId: string
    signal: RegressionSignal
    detail: string | null
    evidence: Record<string, unknown> | null
    loadPrFiles: () => Promise<string[] | null>
  },
): Promise<string | null> {
  const { db, deps } = ctx
  const why = (detail: string) => ({ detail, evidence: r.evidence })
  try {
    const files = await r.loadPrFiles()
    if (!files || files.length === 0) {
      await setRevertState(db, r.regressionId, 'not_safe', null, why('Mushi Mushi could not list every file the fix changed.'))
      return null
    }
    const defaultBranch = await (deps.defaultBranch ?? fetchDefaultBranch)(r.token, r.ref)
    if (!defaultBranch) {
      await setRevertState(db, r.regressionId, 'failed', null, why('Mushi Mushi could not read the default branch.'))
      return null
    }
    const compare = await (deps.compare ?? compareCommits)(r.token, r.ref, r.merge.merge_sha, defaultBranch)
    const safety = revertSafety(files, compare)
    if (!safety.safe) {
      await setRevertState(db, r.regressionId, 'not_safe', null, why(safety.reason))
      return null
    }
    // A revert of a security fix re-opens the hole: a person decides (yen-yen 2026-12-05).
    const security = await securityReasonFor(ctx, r)
    if (security) {
      await setRevertState(db, r.regressionId, 'needs_person', null, {
        ...why(security),
        rowDetail: `${r.detail ? `${r.detail.replace(/\.$/, '')}. ` : ''}Not reverted: this is a security fix. ${security}`,
      })
      await insertVerifyEvent(db, { fixAttemptId: r.attempt.id, projectId: r.attempt.project_id }, {
        kind: 'regressed',
        status: 'pending',
        label: 'Revert held: security fix, needs a person',
        detail: security,
        dedupe: `revert_held:${r.attempt.id}:${r.merge.merge_sha}`,
        payload: { signal: r.signal, reason: security },
      })
      return null
    }
    const title = (r.attempt.summary ?? '').trim() || `fix #${r.attempt.pr_number ?? ''}`.trim()
    const pr = await (deps.openRevert ?? openRevertPr)({
      token: r.token,
      ref: r.ref,
      defaultBranch,
      mergeSha: r.merge.merge_sha,
      paths: files,
      title,
      signal: r.signal,
      detail: r.detail,
      prUrl: canonicalPrUrl(r.attempt.pr_url) ?? r.attempt.pr_url,
    })
    await setRevertState(db, r.regressionId, 'pr_opened', pr.url)
    ctx.summary.revertsOpened++
    await insertVerifyEvent(db, { fixAttemptId: r.attempt.id, projectId: r.attempt.project_id }, {
      kind: 'revert_opened',
      status: 'pending',
      label: 'Revert PR opened',
      detail: `${pr.url} (Mushi Mushi never merges a revert on its own)`,
      dedupe: `revert_opened:${r.attempt.id}:${r.merge.merge_sha}`,
      payload: { url: pr.url, number: pr.number, branch: pr.branch, signal: r.signal },
    })
    return pr.url
  } catch (err) {
    const message = (err instanceof Error ? err.message : String(err)).slice(0, 300)
    await setRevertState(db, r.regressionId, 'failed', null, why(message)).catch(() => undefined)
    log.warn('revert PR not opened', { fixAttemptId: r.attempt.id, err: message })
    return null
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// A tick
// ─────────────────────────────────────────────────────────────────────────────

export async function runFixVerifier(db: SupabaseClient, opts: VerifierRunOptions = {}, deps: VerifierDeps = {}): Promise<VerifierRunSummary> {
  const now = deps.now?.() ?? new Date()
  const summary: VerifierRunSummary = {
    candidates: 0,
    checked: 0,
    passed: 0,
    merged: 0,
    judged: 0,
    skipped: 0,
    errors: 0,
    watched: 0,
    regressions: 0,
    revertsOpened: 0,
    results: [],
  }
  const ctx: RunContext = { db, deps, now, runStarted: Date.now(), settings: new Map(), mergeLock: new KeyedLock(), summary }

  const candidates = await loadCandidates(db, now, opts)
  summary.candidates = candidates.length
  const batch = opts.fixAttemptId ? candidates.slice(0, 1) : pickVerifyBatch(candidates.map((c) => ({ ...c, project_id: c.attempt.project_id })))
  const outcomes = await mapWithConcurrency(batch, batch.length || 1, async (c) => {
    try {
      return await verifyOne(ctx, c)
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err)
      log.warn('verification failed (retried next tick)', { fixAttemptId: c.attempt.id, err: error })
      return { outcome: 'error', error } as VerifyOutcome
    }
  })
  outcomes.forEach((o, i) => {
    summary.results.push({ fixAttemptId: batch[i].attempt.id, ...o })
    if (o.outcome === 'evaluated') summary.checked++
    else if (o.outcome === 'error') summary.errors++
    else summary.skipped++
  })

  // The watch runs on cron ticks, not on a single fix's re-check.
  if (!opts.fixAttemptId) await watchRegressions(ctx)

  log.info('fix-verifier.done', { ...summary, results: summary.results.length })
  return summary
}

// ─────────────────────────────────────────────────────────────────────────────
// Merged → Live (fix-live.ts): a cron tick proves merged fixes live
// ─────────────────────────────────────────────────────────────────────────────

/** The PR a fix landed through: its release batch PR when it merged through one. */
function landedPr(a: MergedAttemptRow): { ref: GithubRepoRef; number: number } | null {
  const pr = parsePullRequestUrl(canonicalPrUrl(a.pr_url) ?? '')
  if (!pr) return null
  return { ref: { owner: pr.owner, repo: pr.repo }, number: a.merged_via_pr_number ?? pr.number }
}

/** Runs marked when they ran on their repo's own default branch. A failed read leaves main and master as they are. */
async function withDefaultBranch<T extends BranchRow & { project_id: string; repo: string }>(db: SupabaseClient, rows: T[]): Promise<T[]> {
  const marked = await markDefaultBranch(db, rows)
  if (marked.error) log.warn('default branches read failed (only main and master count this tick)', { err: errorForLog(marked.error) })
  return marked.rows
}

/** Is every migration file in the database's own list? By version or by name, as recipe-drift.ts compares them. */
function migrationsListed(files: readonly string[], applied: readonly string[]): boolean {
  const versions = new Set(applied.map(migrationVersion))
  const names = new Set(applied.map(migrationNameStem))
  return files.every((f) => {
    const version = migrationVersion(f)
    const name = migrationNameStem(f)
    return (version !== null && versions.has(version)) || (name !== null && names.has(name))
  })
}

/** The migrations the app's linked database lists as applied, read now; null when it is not linked. */
async function readAppliedMigrations(db: SupabaseClient, projectId: string): Promise<string[] | null> {
  const { data } = await db.from('project_settings').select('supabase_project_ref').eq('project_id', projectId).maybeSingle()
  const projectRef = (data as { supabase_project_ref?: string | null } | null)?.supabase_project_ref
  const pat = projectRef ? await resolveSupabasePat(db, projectId) : null
  if (!projectRef || !pat) return null
  const rows = (await executeReadOnlySql({ projectRef, pat }, SQL_APPLIED_MIGRATIONS)) as Array<{ version: string; name?: string | null }>
  return rows.map((r) => (r.name ? `${r.version}_${r.name}` : String(r.version)))
}

/** @internal Exported for unit tests. */
export function liveDeps(db: SupabaseClient, now: Date): FixLiveDeps {
  const tokens = new Map<string, Promise<string | null>>()
  const lists = new Map<string, Promise<string[] | null>>()
  const tokenFor = (a: MergedAttemptRow) => {
    if (!tokens.has(a.id)) tokens.set(a.id, defaultResolveGithubToken(db, { project_id: a.project_id, pr_url: a.pr_url } as AttemptRow).catch(() => null))
    return tokens.get(a.id)!
  }
  return {
    now,
    readDeployJobs: async (since) => {
      const { data, error } = await readRows('ci_jobs', (count) => db
        .from('ci_jobs')
        .select('project_id, repo, run_id, run_attempt, workflow_name, job_name, event, head_branch, head_sha, status, conclusion, completed_at, run_updated_at', { count })
        .ilike('workflow_name', '%deploy%')
        .gte('completed_at', since))
      if (error) throw new Error(error.message)
      return withDefaultBranch(db, (data ?? []) as Array<CiJobRow & { repo: string }>)
    },
    readMirroredCommits: async (projectIds, since) => {
      const { data, error } = await readRows('deploy_observations', (count) => db
        .from('deploy_observations')
        .select('project_id, observed_commit', { count })
        .in('project_id', projectIds)
        .eq('source', 'workflow_run')
        .gte('observed_at', since))
      if (error) throw new Error(error.message)
      return ((data ?? []) as Array<{ project_id: string; observed_commit: string | null }>).filter((r) => !!r.observed_commit) as never
    },
    insertObservations: async (rows) => {
      const { error } = await db.from('deploy_observations').insert(rows)
      if (error) throw new Error(error.message)
    },
    readMergedAttempts: async (since, recheckBefore, limit) => {
      const { data, error } = await db
        .from('fix_attempts')
        // Live is what the customer got: a fix that shipped, through its own PR or a batch (shipped_at).
        .select('id, project_id, report_id, pr_url, merged_at:shipped_at, merged_via_pr_number, merge_commit_sha, files_changed')
        .not('shipped_at', 'is', null)
        .is('live_at', null)
        // A combined fix's children take "live" from the lead (ADR 0111).
        .is('combined_into', null)
        .gte('shipped_at', since)
        .or(`live_checked_at.is.null,live_checked_at.lt.${recheckBefore}`)
        // Least recently checked first, so every merged fix of the 30 days gets its turn:
        // newest-first starved everything below the first two batches.
        .order('live_checked_at', { ascending: true, nullsFirst: true })
        .order('shipped_at', { ascending: false })
        .limit(limit)
      if (error) throw new Error(error.message)
      return (data ?? []) as MergedAttemptRow[]
    },
    readDeploys: async (projectId, since) => {
      const { data, error } = await db
        .from('deploy_observations')
        .select('observed_at, observed_commit, source, environment, ok')
        .eq('project_id', projectId)
        .eq('ok', true)
        .not('observed_commit', 'is', null)
        .gte('observed_at', since)
        .order('observed_at', { ascending: true })
        .limit(1000)
      if (error) throw new Error(error.message)
      return (data ?? []) as never
    },
    storedMergeSha: async (a) => {
      const train = async (n: number | null | undefined) => {
        if (!n) return null
        const { data } = await db.from('release_trains').select('merge_sha').eq('project_id', a.project_id).eq('pr_number', n).not('merge_sha', 'is', null).limit(1).maybeSingle()
        return (data as { merge_sha?: string | null } | null)?.merge_sha ?? null
      }
      if (a.merged_via_pr_number) return train(a.merged_via_pr_number)
      const { data } = await db.from('fix_merge_gates').select('merge_sha').eq('fix_attempt_id', a.id).not('merge_sha', 'is', null).limit(1).maybeSingle()
      return (data as { merge_sha?: string | null } | null)?.merge_sha ?? (await train(landedPr(a)?.number))
    },
    githubMergeSha: async (a) => {
      const landed = landedPr(a)
      const token = landed ? await tokenFor(a) : null
      if (!landed || !token) return null
      const res = await fetch(`https://api.github.com/repos/${landed.ref.owner}/${landed.ref.repo}/pulls/${landed.number}`, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
        signal: AbortSignal.timeout(10_000),
      })
      if (!res.ok) return null
      const body = (await res.json().catch(() => null)) as { merged?: boolean; merge_commit_sha?: string | null } | null
      return body?.merged && typeof body.merge_commit_sha === 'string' ? body.merge_commit_sha : null
    },
    githubContains: async (a, base, head) => {
      const landed = landedPr(a)
      const token = landed ? await tokenFor(a) : null
      if (!landed || !token) return null
      const cmp = await compareCommits(token, landed.ref, base, head)
      if (!cmp) return null
      return cmp.status === 'ahead' || cmp.status === 'identical'
    },
    fixFiles: async (a) => {
      if (Array.isArray(a.files_changed) && a.files_changed.length > 0) return a.files_changed.filter((f): f is string => typeof f === 'string')
      // Its own pull request, not the batch it landed in.
      const pr = parsePullRequestUrl(canonicalPrUrl(a.pr_url) ?? '')
      const token = pr ? await tokenFor(a) : null
      if (!pr || !token) return null
      const res = await fetch(`https://api.github.com/repos/${pr.owner}/${pr.repo}/pulls/${pr.number}/files?per_page=100`, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
        signal: AbortSignal.timeout(10_000),
      })
      if (!res.ok) return null
      const body = (await res.json().catch(() => null)) as Array<{ filename?: string }> | null
      return Array.isArray(body) ? body.map((f) => f.filename).filter((f): f is string => !!f) : null
    },
    readFunctionDeploys: async (projectId, since) => {
      const { data, error } = await db
        .from('ci_jobs')
        .select('project_id, repo, run_id, workflow_name, job_name, event, head_branch, head_sha, status, conclusion, completed_at, steps')
        .eq('project_id', projectId)
        .eq('conclusion', 'success')
        .or('workflow_name.ilike.%deploy%function%,job_name.ilike.%deploy%function%')
        .gte('completed_at', since)
        .order('completed_at', { ascending: false })
        .limit(500)
      if (error) throw new Error(error.message)
      return functionDeploysFromJobs(await withDefaultBranch(db, (data ?? []) as Array<CiJobRow & { repo: string }>))
    },
    migrationsAppliedAt: async (projectId, files) => {
      const { data, error } = await db
        .from('connector_snapshots')
        .select('observed_at, applied:snapshot->facts->appliedVersions')
        .eq('project_id', projectId)
        .eq('kind', 'supabase')
        .eq('is_current', true)
        .eq('ok', true)
        .limit(1)
        .maybeSingle()
      if (error) throw new Error(error.message)
      const seen = data as { observed_at: string; applied: string[] | null } | null
      if (seen?.applied && migrationsListed(files, seen.applied)) return seen.observed_at
      // The stored list is up to four days old: once an hour, ask the database itself.
      if (now.getUTCMinutes() >= 10) return null
      if (!lists.has(projectId)) lists.set(projectId, readAppliedMigrations(db, projectId).catch(() => null))
      const live = await lists.get(projectId)!
      return live && migrationsListed(files, live) ? now.toISOString() : null
    },
    updateAttempt: async (id, patch) => {
      const { error } = await db.from('fix_attempts').update(patch).eq('id', id)
      if (error) throw new Error(error.message)
    },
    // A security finding's fix is live: re-test that one finding now (the merge-time re-test ran
    // before the deploy). The security-check function decides whether the report still waits for proof.
    onLive: async (a) => {
      if (!a.report_id) return
      const { data } = await db.from('reports').select('source').eq('id', a.report_id).eq('project_id', a.project_id).maybeSingle()
      if ((data as { source?: string | null } | null)?.source === 'security_check') invokeSecurityRetest(a.project_id, a.report_id)
    },
  }
}

/** Cron only: mirror deploy runs and prove merged fixes live. Never fails the tick. */
async function runFixLive(db: SupabaseClient): Promise<FixLiveSummary | { error: string }> {
  try {
    return await sweepFixLive(liveDeps(db, new Date()))
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err)
    log.warn('fix-live sweep failed (retried next tick)', { err: error })
    return { error }
  }
}

/** Attempts read per tick for each reporter notice window. */
const FIX_NOTICE_SCAN = 200
const FIX_NOTICE_COLUMNS = 'id, project_id, report_id, shipped_at, live_at, pr_url, merged_at:shipped_at, merged_via_pr_number, merge_commit_sha'

/** @internal Exported for unit tests. */
export function fixNoticeDeps(db: SupabaseClient, now: Date): FixNoticeDeps {
  const github = liveDeps(db, now)
  return {
    now,
    // No combined_into filter: a combined fix's children carry the lead's live_at (ADR 0111) and their own report.
    readLiveAttempts: async (since) => {
      const { data, error } = await db
        .from('fix_attempts')
        .select(FIX_NOTICE_COLUMNS)
        .not('shipped_at', 'is', null)
        .gte('live_at', since)
        .order('live_at', { ascending: true })
        .limit(FIX_NOTICE_SCAN)
      if (error) throw new Error(error.message)
      return (data ?? []) as FixNoticeAttempt[]
    },
    readShippedAttempts: async (from, to, projectIds) => {
      const shipped = db.from('fix_attempts').select(FIX_NOTICE_COLUMNS)
      const { data, error } = await (projectIds ? shipped.in('project_id', projectIds) : shipped)
        .gte('shipped_at', from)
        .lte('shipped_at', to)
        .order('shipped_at', { ascending: true })
        .limit(FIX_NOTICE_SCAN)
      if (error) throw new Error(error.message)
      return (data ?? []) as FixNoticeAttempt[]
    },
    readReports: async (ids) => {
      const { data, error } = await db.from('reports').select('id, project_id, status, reporter_token_hash, fixed_release_id, custom_metadata, verified_at, reopened_at, environment, reporter_kind, source').in('id', ids)
      if (error) throw new Error(error.message)
      return (data ?? []) as never
    },
    readPhoneUpdates: async (since) => {
      const { data, error } = await db
        .from('ops_events')
        .select('project_id, facts, url, occurred_at')
        .eq('kind', 'deploy.succeeded')
        .eq('source', 'app')
        .not('project_id', 'is', null)
        // Only phone updates name a platform; website deploys fill the same kind.
        .contains('facts', JSON.stringify([{ label: 'Platform' }]))
        .gte('occurred_at', since)
        .order('occurred_at', { ascending: false })
        .limit(500)
      if (error) throw new Error(error.message)
      const updates = phoneUpdates((data ?? []) as PhoneUpdateEvent[])
      if (updates.length === 0) return []
      // The run says which commit went out; only a run on a branch that ships moves forward (release-branch.ts).
      // One row per job, so the runs are read 100 at a time: the API cuts a longer answer without an error.
      const runIds = [...new Set(updates.flatMap((u) => (u.runId ? [Number(u.runId)] : [])))]
      const reads = await Promise.all(
        Array.from({ length: Math.ceil(runIds.length / 100) }, (_, i) =>
          db.from('ci_jobs').select('project_id, repo, run_id, head_branch, head_sha').in('run_id', runIds.slice(i * 100, (i + 1) * 100))),
      )
      const failed = reads.find((r) => r.error)
      if (failed?.error) throw new Error(failed.error.message)
      const jobs = (await withDefaultBranch(db, reads.flatMap((r) => (r.data ?? []) as Array<{ project_id: string; repo: string; run_id: number; head_branch: string | null; head_sha: string | null }>))).filter(shipsFrom)
      const commits = new Map(jobs.map((j) => [`${j.project_id}:${j.run_id}`, j.head_sha]))
      return updates.map((u) => ({ ...u, commit: u.commit ?? commits.get(`${u.projectId}:${u.runId}`) ?? null }))
    },
    firstUpdateWithFix: async (attempt, updates) => {
      const a = attempt as FixNoticeAttempt & MergedAttemptRow
      const sha = a.merge_commit_sha ?? (await github.storedMergeSha(a)) ?? (await github.githubMergeSha(a))
      return sha ? firstUpdateWith(sha, a.merged_at, updates, (head) => github.githubContains(a, sha, head)) : null
    },
    readShippedOf: async (ids) => {
      const { data, error } = await db.from('fix_attempts').select('report_id, shipped_at').in('report_id', ids).not('shipped_at', 'is', null).order('shipped_at', { ascending: false }).limit(1000)
      if (error) throw new Error(error.message)
      return data ?? []
    },
    readPriorNotices: async (ids) => {
      // Rows in any status (a discarded `fixed` is still a decision), and the ledger too: a reporter
      // with in-app updates off has only an `in_app` skipped "in_app_off" ledger row for `merged`.
      const [rows, ledger] = await Promise.all([
        readRows('reporter_notifications', (count) => db.from('reporter_notifications').select('report_id, notification_type, reporter_token_hash, status, created_at', { count }).in('report_id', ids).in('notification_type', ['merged', 'fixed'])),
        readRows('notification_deliveries', (count) => db.from('notification_deliveries').select('report_id, notification_type, reporter_token_hash, status, created_at', { count }).in('report_id', ids).in('notification_type', ['merged', 'fixed'])),
      ])
      if (rows.error) throw new Error(rows.error.message)
      if (ledger.error) throw new Error(ledger.error.message)
      return [...(rows.data ?? []), ...(ledger.data ?? [])] as never
    },
    send: (notice) => notifyReporterFixReached(db as never, notice),
  }
}

/** Cron only: tell reporters a merged fix is in the app, or still unproven after 7 days (ADR 0131 N4). Never fails the tick. */
async function runReporterFixNotices(db: SupabaseClient): Promise<FixNoticeSummary | { error: string }> {
  try {
    return await sweepReporterFixNotices(fixNoticeDeps(db, new Date()))
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err)
    log.warn('reporter fix notices failed (retried next tick)', { err: error })
    return { error }
  }
}

/**
 * Cron only: a report closed as fixed whose acceptance check passed in production, or whose Sentry
 * issues stayed quiet 72 h after the fix went live while somebody used the app, becomes `verified` (ADR 0139). The status-change
 * side effects run as a system actor with no reporter notice: the reporter did not confirm, so no
 * "Thanks for confirming" and no confirmation points (report-transition.ts skips
 * notifyReportStatusTransition when notifyReporter is false). Never fails the tick.
 * @internal Exported for unit tests.
 */
export async function runLiveConfirmations(db: SupabaseClient): Promise<LiveConfirmSummary | { error: string }> {
  try {
    return await sweepLiveConfirmations(db, {
      now: new Date(),
      afterVerified: (report, previousStatus) =>
        runStatusTransitionSideEffects(db, {
          reportId: report.id,
          projectId: report.project_id,
          reporterTokenHash: null,
          previousStatus,
          newStatus: 'verified',
          actor: { kind: 'system', id: 'fix-verifier:live-confirm' },
          notifyReporter: false,
        }),
    })
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err)
    log.warn('live confirmation sweep failed (retried next tick)', { err: error })
    return { error }
  }
}

/** The live quality gate (ADR 0102) for a verified merge: only a ship, or a head a person approved, merges on its own. */
async function liveQualityGate(
  db: SupabaseClient,
  attempt: AttemptRow,
  headSha: string,
  files: () => Promise<{ files: PullRequestFile[]; complete: boolean } | null>,
  title?: string | null,
): Promise<{ allowed: true } | { allowed: false; reason: string }> {
  const out = await qualityDecision(db, { attempt: { id: attempt.id, project_id: attempt.project_id, branch: attempt.branch }, headSha, files, now: new Date(), title: title ?? null })
  return out.allowed ? { allowed: true } : { allowed: false, reason: out.reason ?? 'the quality gate stopped it' }
}

const bodySchema = z
  .object({
    trigger: z.string().max(40).optional(),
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
  const trigger = body.trigger === 'cron' ? 'cron' : body.fixAttemptId ? 'manual' : 'http'
  const cronRun = await startCronRun(db, 'fix-verifier', trigger)
  try {
    const summary = await runFixVerifier(db, body, { quality: liveQualityGate })
    // Merged → Live, on the cron tick only (a single fix's re-check skips it).
    const live = body.fixAttemptId ? null : await runFixLive(db)
    // After Live: the reporters of fixes just proven live (or 7 days unproven) hear `fixed` (cron tick only).
    const reporterNotices = body.fixAttemptId ? null : await runReporterFixNotices(db)
    // After the notices: Live → Confirmed when an acceptance check or a quiet signal proved it (ADR 0139, cron tick only).
    const confirmations = body.fixAttemptId ? null : await runLiveConfirmations(db)
    // ADR 0129: shipped fixes that have no guard yet get the guards their proof names (cron tick only).
    const guards = body.fixAttemptId ? null : await recordShippedGuards(db as never)
    // ADR 0129 §4: bugs a Sentry issue or CloudWatch alarm brought back mark their guards lax (cron tick only).
    const recurrences = body.fixAttemptId ? null : await recordRecentRecurrences(db as never)
    await cronRun.finish({
      rowsAffected: summary.checked + summary.regressions,
      metadata: { ...summary, results: summary.results.slice(0, 20), live, reporterNotices, confirmations, guards, recurrences },
    })
    return new Response(JSON.stringify({ ok: true, data: { ...summary, live } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  } catch (err) {
    await cronRun.fail(err)
    throw err
  }
}

if (typeof Deno !== 'undefined') {
  Deno.serve(withSentry('fix-verifier', handler))
}
