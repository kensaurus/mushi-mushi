// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * review-followup — Supabase Edge Function (verify_jwt = false, internal)
 *
 * The review follow-up loop (ADR 0032). When the AI review of a cloud
 * agent's PR (ADR 0030) says "fix_first" on the PR's current head, Mushi
 * starts one NEW Cursor agent on that PR with the review's findings; the
 * push is then reviewed again. When the review says "merge" but CI on that
 * head fails on the code (ci_jobs, not an infra stop: ADR 0033), the same
 * loop sends one CI-repair agent with the failing check names and a
 * screened log excerpt (ADR 0032 amendment, 2026-10-22). Each tick:
 *
 *   1. settles: a follow-up that pushed gets the verdict of the review of
 *      its new head once that review completes (`verdict_after`);
 *   2. discovers: completed fix_first reviews (and merge reviews whose head
 *      fails CI on the code) of the last 3 days that have
 *      no follow-up for their head are queued (agent-pr-review also queues
 *      one the moment the verdict lands; the unique (attempt, head) keeps
 *      it to one). At most one per (fix attempt, reviewed head) and two per
 *      PR; on a hold only for a low-risk fix (release flag
 *      low_risk_holds_to_agent; owner, 2026-12-17), read again from the PR's
 *      real files before an agent starts; never on a closed or merged PR;
 *   3. dispatches up to 5 queued follow-ups (at most 2 per app). Each is
 *      claimed with a fresh `run_id`; every later write of the tick is
 *      guarded on it. It is skipped for good when the review changed, the PR
 *      moved, closed or merged, the per-PR limit is used, follow-ups are off
 *      for the organization or auto-fix is off for the app. It waits (stays
 *      queued with the reason, skipped as expired after a day; a pause, a
 *      safety stop or a repo a person must clean first never expires a round,
 *      and the waits after it get their own day) while another
 *      follow-up on the PR runs, the organization's daily limit or the app's
 *      auto-fix caps are reached (`checkAutofixBudget`, trigger automatic:
 *      the same caps every automatic dispatch obeys), no Cursor key resolves,
 *      or the model is not in the key's GET /v1/models list (read at most
 *      once an hour per key; unlisted fails closed). The spend-down stop-loss
 *      does not apply: follow-ups are its remedy. Then POST /v1/agents with
 *      `repos: [{ url, prUrl }]`, `workOnCurrentBranch: true`,
 *      `autoCreatePR: false` and the model, under a deterministic agent id
 *      (a retried create answers 409 agent_id_conflict and the agent is
 *      adopted; 409 agent_busy waits a tick);
 *   4. polls dispatched and running agents (`getCursorRun`). On a finished
 *      run it reads the PR head from GitHub: a moved head is "Follow-up
 *      pushed" and the review is re-queued with force (the
 *      pull_request.synchronize webhook may be missing); an unmoved head is
 *      "Follow-up made no change" (the agent's final message says why). A
 *      run that has not finished after 6 hours is marked failed.
 *
 * Every step adds a `followup` fix event. Nothing here merges.
 *
 * Before that, each tick works on what people asked to change in a fix's pull
 * request ("Ask for changes", MB-007: ./person-changes.ts).
 *
 * Cursor API: https://cursor.com/docs/cloud-agent/api/endpoints (verified
 * 2026-10-21). A follow-up run on the original agent cannot switch model and
 * bills the account that created it, so a follow-up is always a new agent.
 *
 * Auth: `requireServiceRoleAuth`. Invoked by pg_cron `mushi-review-followup`
 * (migration 20261021063310, `6-56/10 * * * *`).
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { getServiceClient } from '../_shared/db.ts'
import { log as rootLog } from '../_shared/logger.ts'
import { NO_AGENT_UNREADABLE, noAgentReason } from '../_shared/ai-scan/no-agent.ts'
import { safetyCheck, type SafetyVerdict } from '../_shared/safety-stops.ts'
import { withSentry } from '../_shared/sentry.ts'
import { requireServiceRoleAuth } from '../_shared/auth.ts'
import { startCronRun } from '../_shared/telemetry.ts'
import { createHealthGate, OFF_GATE, pauseReason, type HealthGate } from '../_shared/health-gate.ts'
import { followupNotice, followupReport } from '../_shared/followup-report.ts'
import { sanitizeForLLM } from '../_shared/sanitize.ts'
import { checkAutofixBudget, type AutofixBudgetCheck, type AutofixBudgetSettings } from '../_shared/autofix-budget.ts'
import {
  fetchFailingCheckNames,
  fetchPullRequestDetails,
  fetchPullRequestFiles,
  installationIdForAttempt,
  resolveProjectGithubToken,
  type GithubRepoRef,
  type PullRequestDetails,
  type PullRequestFile,
} from '../_shared/github.ts'
import { parsePullRequestUrl } from '../_shared/pr-substance.ts'
import { readFixCiInfra } from '../_shared/ci-infra.ts'
import { ciGithub, fetchJobLogTail } from '../_shared/ci-jobs.ts'
import { enqueueFixReview } from '../_shared/fix-review-db.ts'
import {
  cancelCursorRun,
  createCursorAgentV1,
  CursorApiError,
  deterministicCursorAgentId,
  getCursorAgent,
  getCursorRun,
  listCursorModelsV1,
  type CreateCursorAgentV1Input,
  type CursorAgent,
  type CursorCreateAgentResponse,
  type CursorModelInfo,
  type CursorRun,
} from '../_shared/cursor-cloud.ts'
import {
  buildCiRepairPrompt,
  buildFollowupPrompt,
  CI_REPAIR_MAX_CHECKS,
  CI_REPAIR_MAX_EXCERPTS,
  ciHeadState,
  extractCiLogExcerpt,
  cursorBackoffMs,
  expireIfStale,
  FOLLOWUP_CANCEL_GIVE_UP_MS,
  FOLLOWUP_CLAIM_STALE_MS,
  FOLLOWUP_DISCOVERY_WINDOW_MS,
  FOLLOWUP_REASONS,
  FOLLOWUP_RUN_TIMEOUT_MS,
  FOLLOWUP_VERDICT_WINDOW_MS,
  followupAgentInput,
  followupDispatchGate,
  followupModelSpec,
  followupTrigger,
  repoUrlFromPrUrl,
  screenFindings,
  validateCursorModel,
  type CiHeadState,
  type CiJobForRepair,
  type CiRepairCheck,
  type DispatchGate,
  type LivePr,
  type PrFilesForScreen,
  type FollowupFinding,
  type FollowupReason,
  type PriorFollowup,
} from '../_shared/review-followup.ts'
import {
  ciJobsForHeads,
  cursorKeyById,
  cursorModelsCached,
  enqueueReviewFollowup,
  loadFollowupSettings,
  notMigrated,
  orgFollowupsToday,
  PRIOR_COLUMNS,
  type FollowupKey,
  type FollowupSettings,
} from '../_shared/review-followup-db.ts'
import { markCursorKeyExhausted, resolveCursorApiKeyWithSource } from '../_shared/agent-adapters.ts'
import { isCursorKeyRefused } from '../_shared/cursor-keys.ts'
import { isCursorKeyLimitError } from '../_shared/spend-down.ts'
import { projectOrgRow } from '../_shared/project-org.ts'
import { fixesWithActiveAsk } from '../_shared/person-changes-db.ts'
import { recordRouterDecision, routeFollowupWriter, type RolePick } from '../_shared/model-router-db.ts'
import { fixRiskOf, storedPathRisk } from '../_shared/fix-risk.ts'
import { changeRisk } from '../_shared/quality-gate.ts'
import { REVIEW_AUTO_ROUND_CAP, roundCapFor } from '../_shared/fix-review-incremental.ts'
import { releaseFlagOn } from '../_shared/rollout.ts'
import { runPersonChanges } from './person-changes.ts'

const log = rootLog.child('review-followup')

/** Follow-ups dispatched per tick, and per app per tick. */
export const FOLLOWUP_BATCH = 5
const NO_AGENT_RETRY_MS = 15 * 60_000
export const FOLLOWUP_PER_PROJECT_PER_TICK = 2
/** Queued rows read per tick to fill the batch fairly. */
const QUEUE_SCAN = 40
/** Active agents polled per tick. */
const POLL_BATCH = 20
const DISCOVERY_SCAN = 200
const AGENT_RESULT_MAX = 2_000

const ROW_COLUMNS =
  'id, fix_review_id, fix_attempt_id, project_id, report_id, pr_url, head_sha_before, status, attempts, cursor_failures, queued_at, created_at, cursor_agent_id, cursor_run_id, key_id, key_kind, dispatched_at'
const ATTEMPT_COLUMNS = 'id, project_id, report_id, agent, branch_name, branch, pr_url, pr_state, merged_at, repo_id, ci_infra, expectation'

export interface FollowupRow {
  id: string
  fix_review_id: string
  fix_attempt_id: string
  project_id: string
  report_id: string | null
  pr_url: string | null
  head_sha_before: string
  status: string
  attempts: number | null
  /** Cursor 5xx / 429 / network failures; the back-off counts these, not claims. */
  cursor_failures?: number | null
  queued_at: string
  created_at: string | null
  cursor_agent_id: string | null
  cursor_run_id: string | null
  key_id: string | null
  /** 'pool' (key_id) or 'legacy' (the app's Integrations key); null before dispatch. */
  key_kind?: string | null
  dispatched_at: string | null
}

interface AttemptRow {
  id: string
  project_id: string
  report_id: string | null
  /** Only cloud-agent PRs (cursor_cloud, github_cloud_agent) get follow-ups. */
  agent: string | null
  /** The branch the agent created; the PR head must be exactly this branch. */
  branch_name: string | null
  /** The branch of a fix made by Mushi's fixer or a local worker. */
  branch?: string | null
  pr_url: string | null
  pr_state: string | null
  merged_at: string | null
  repo_id: string | null
  /** CI verdict for the PR head (Plan 022): findings that only restate an infra stop are dropped. */
  ci_infra?: unknown
  /** The stored expectation contract: the path risk of the fix's files. */
  expectation?: unknown
}

export interface FollowupDeps {
  now?: () => Date
  newRunId?: () => string
  resolveKey?: (db: SupabaseClient, args: { projectId: string; organizationId: string; keyId: string | null; skipLegacy?: boolean; model?: string | null }) => Promise<FollowupKey>
  /** Polling: the key that started the run. */
  keyForRun?: (db: SupabaseClient, row: FollowupRow, organizationId: string) => Promise<FollowupKey>
  listModels?: (apiKey: string) => Promise<CursorModelInfo[]>
  createAgent?: (apiKey: string, input: CreateCursorAgentV1Input) => Promise<CursorCreateAgentResponse>
  getAgent?: (apiKey: string, agentId: string) => Promise<CursorAgent>
  getRun?: (apiKey: string, agentId: string, runId: string) => Promise<CursorRun>
  resolveGithubToken?: (db: SupabaseClient, attempt: AttemptRow) => Promise<string | null>
  fetchPr?: (token: string, ref: GithubRepoRef, n: number) => Promise<PullRequestDetails | null>
  /** Commits on `head` that `base` does not have; null when GitHub cannot say. */
  countCommits?: (token: string, ref: GithubRepoRef, base: string, head: string) => Promise<number | null>
  /** A comment on the PR; true when GitHub took it. */
  commentPr?: (token: string, ref: GithubRepoRef, n: number, body: string) => Promise<boolean>
  /** The PR's changed files: a finding about any other file is not sent. */
  fetchFiles?: (token: string, ref: GithubRepoRef, n: number) => Promise<{ files: PullRequestFile[]; complete: boolean } | null>
  cancelRun?: (apiKey: string, agentId: string, runId: string) => Promise<unknown>
  /** The run's own key, scope not checked: only to cancel a run whose key stopped serving the app. */
  keyForCancel?: (db: SupabaseClient, row: FollowupRow, organizationId: string) => Promise<FollowupKey>
  checkBudget?: (db: SupabaseClient, projectId: string, settings: AutofixBudgetSettings) => Promise<AutofixBudgetCheck>
  enqueueReview?: typeof enqueueFixReview
  /** Ask for changes on Mushi's built-in fixer (./person-changes.ts). */
  invokeFixWorker?: (dispatchId: string) => Promise<void>
  /** CI repair: the ci_jobs rows of one head (throws on a read error). */
  readCiJobs?: (db: SupabaseClient, projectId: string, headSha: string) => Promise<CiJobForRepair[]>
  /** CI repair: the tail of one job's log, or null when unreadable. */
  fetchJobLog?: (token: string, repo: string, jobId: number) => Promise<string | null>
  /** CI repair: names of the checks failing on the base branch's latest commit; null when unreadable. */
  baseFailingChecks?: (token: string, ref: GithubRepoRef, baseRef: string) => Promise<Set<string> | null>
  /**
   * "Pause: Coding agents" and the app's safety stops (ADR 0092). A follow-up
   * or CI repair pushes to the PR branch, so it asks as a fix does.
   */
  safety?: (db: SupabaseClient, projectId: string) => Promise<SafetyVerdict>
  /** ADR 0140: the routed writer on the router's apps (null: off, or nothing picked). */
  routeWriter?: (db: SupabaseClient, input: { projectId: string; attemptId: string; reportId: string | null; keyId: string; now: Date }) => Promise<Exclude<RolePick, { ok: false }> | null>
  /** ADR 0140: store the routed pick (best effort). */
  recordPick?: (db: SupabaseClient, row: { projectId: string; attemptId: string; pick: Exclude<RolePick, { ok: false }>; keyId: string }) => Promise<unknown>
}

export type FollowupOutcome =
  | { outcome: 'dispatched'; agentId: string }
  | { outcome: 'waiting' | 'skipped'; reason: FollowupReason }
  | { outcome: 'running' }
  | { outcome: 'pushed' | 'no_change' | 'head_unknown'; status: 'completed' | 'failed' }
  | { outcome: 'not_claimed' }
  | { outcome: 'superseded' }
  | { outcome: 'key_removed' }

export interface FollowupRunSummary {
  settled: number
  discovered: number
  dispatched: number
  waiting: number
  skipped: number
  polled: number
  pushed: number
  noChange: number
  timedOut: number
  results: Array<{ followupId: string } & FollowupOutcome>
  /** Rows left queued because a Health check stops follow-ups (health gate in enforce; absent otherwise). */
  healthPaused?: number
}

// ─────────────────────────────────────────────────────────────────────────────
// Defaults
// ─────────────────────────────────────────────────────────────────────────────

async function defaultGithubToken(db: SupabaseClient, attempt: AttemptRow): Promise<string | null> {
  const installationId = await installationIdForAttempt(db, attempt)
  return resolveProjectGithubToken(db, attempt.project_id, installationId)
}

/** The automatic reviews this pull request had; 0 when unknown (a database before migration 20261215171500). */
async function reviewRoundsOf(db: SupabaseClient, reviewId: string): Promise<number> {
  const { data, error } = await db.from('fix_reviews').select('auto_rounds').eq('id', reviewId).maybeSingle()
  const n = (data as { auto_rounds?: unknown } | null)?.auto_rounds
  return error || typeof n !== 'number' ? 0 : n
}

/**
 * The Cursor key a follow-up for one app runs on: the organization's chosen
 * key (`review_followup_key_id`; a universal key only when it serves this
 * app, ADR 0031), else the key the app's fixes use (the resolver: own pool
 * key, legacy Integrations key, shared key, the organization owners'
 * universal keys). `skipLegacy`: Cursor refused the Integrations key, so it
 * is left out (cursor-keys.ts).
 */
export async function resolveFollowupKey(
  db: SupabaseClient,
  args: { projectId: string; organizationId: string; keyId: string | null; skipLegacy?: boolean; model?: string | null },
): Promise<FollowupKey> {
  // A universal key must serve this app (ADR 0031), checked per dispatch.
  if (args.keyId) return cursorKeyById(db, args.keyId, args.organizationId, { projectId: args.projectId, newWork: { model: args.model ?? null } })
  const resolved = await resolveCursorApiKeyWithSource(db, args.projectId, { skipLegacy: args.skipLegacy === true })
  if (!resolved) return { ok: false, reason: 'no_cursor_key' }
  // The env key is the platform's own Cursor account. The repo has no
  // self-host flag to tell a self-hoster's env key apart, so follow-ups never
  // spend it: an unbilled agent run per fix_first PR is not Mushi's to absorb.
  if (resolved.source === 'env') return { ok: false, reason: 'platform_key' }
  return {
    ok: true,
    apiKey: resolved.key,
    keyId: resolved.keyId,
    cacheKey: resolved.keyId ? `key:${resolved.keyId}` : `${resolved.source}:${args.projectId}`,
    source: resolved.keyId ? 'pool' : 'legacy',
  }
}

/**
 * The key that started the run, and only that key: the run is billed to it.
 * A pool key that was deleted (key_id set null by the foreign key) is gone:
 * `key_removed`, never a fallback to whichever key the resolver picks now.
 * A legacy Integrations key is read again from the app, and only accepted if
 * it is still the legacy key.
 */
async function defaultKeyForRun(db: SupabaseClient, row: FollowupRow, organizationId: string): Promise<FollowupKey> {
  if (row.key_id) return cursorKeyById(db, row.key_id, organizationId, { requireActive: false, projectId: row.project_id })
  if (row.key_kind !== 'legacy') return { ok: false, reason: 'key_removed' }
  const resolved = await resolveCursorApiKeyWithSource(db, row.project_id)
  if (!resolved || resolved.source !== 'legacy') return { ok: false, reason: 'key_removed' }
  return { ok: true, apiKey: resolved.key, keyId: null, cacheKey: `legacy:${row.project_id}`, source: 'legacy' }
}

function defaults(deps: FollowupDeps): Required<FollowupDeps> {
  return {
    now: deps.now ?? (() => new Date()),
    newRunId: deps.newRunId ?? (() => crypto.randomUUID()),
    resolveKey: deps.resolveKey ?? resolveFollowupKey,
    routeWriter: deps.routeWriter ?? routeFollowupWriter,
    recordPick: deps.recordPick ?? ((db, r) => recordRouterDecision(db, { projectId: r.projectId, attemptId: r.attemptId, pick: { ...r.pick, why: `follow-up: ${r.pick.why}`.slice(0, 300) }, keyId: r.keyId })),
    keyForRun: deps.keyForRun ?? defaultKeyForRun,
    listModels: deps.listModels ?? ((apiKey) => listCursorModelsV1({ apiKey })),
    createAgent: deps.createAgent ?? ((apiKey, input) => createCursorAgentV1({ apiKey }, input)),
    getAgent: deps.getAgent ?? ((apiKey, id) => getCursorAgent({ apiKey }, id)),
    getRun: deps.getRun ?? ((apiKey, agentId, runId) => getCursorRun({ apiKey }, agentId, runId)),
    resolveGithubToken: deps.resolveGithubToken ?? defaultGithubToken,
    fetchPr: deps.fetchPr ?? fetchPullRequestDetails,
    countCommits: deps.countCommits ?? (async (token, ref, base, head) => (await (await import('../_shared/fix-verify-github.ts')).compareCommits(token, ref, base, head))?.totalCommits ?? null),
    commentPr: deps.commentPr ?? (async (token, ref, n, body) => (await import('../_shared/fix-close.ts')).commentOnPull(token, ref, n, body)),
    fetchFiles: deps.fetchFiles ?? fetchPullRequestFiles,
    cancelRun: deps.cancelRun ?? ((apiKey, agentId, runId) => cancelCursorRun({ apiKey }, agentId, runId)),
    keyForCancel:
      deps.keyForCancel ??
      ((db, row, org) =>
        row.key_id
          ? cursorKeyById(db, row.key_id, org, { requireActive: false, skipScopeCheck: true })
          : Promise.resolve({ ok: false, reason: 'key_removed' } as FollowupKey)),
    checkBudget:
      deps.checkBudget ?? ((d, pid, s) => checkAutofixBudget(d, pid, s, { trigger: 'automatic' })),
    enqueueReview: deps.enqueueReview ?? enqueueFixReview,
    invokeFixWorker: deps.invokeFixWorker ?? (async (id) => (await import('../_shared/dispatch.ts')).invokeFixWorker(id)),
    readCiJobs:
      deps.readCiJobs ?? (async (d, pid, sha) => (await ciJobsForHeads(d, [pid], [sha])).get(sha) ?? []),
    fetchJobLog:
      deps.fetchJobLog ?? ((token, repo, jobId) => fetchJobLogTail(ciGithub(token, 1), repo, jobId)),
    baseFailingChecks: deps.baseFailingChecks ?? fetchFailingCheckNames,
    safety: deps.safety ?? ((d, pid) => safetyCheck(d, pid, 'fix', { log })),
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Timeline events
// ─────────────────────────────────────────────────────────────────────────────

async function followupEvent(
  db: SupabaseClient,
  row: Pick<FollowupRow, 'id' | 'fix_attempt_id' | 'project_id'>,
  ev: { status: 'ok' | 'fail' | 'pending'; label: string; detail: string; dedupe: string; payload: Record<string, unknown>; at: string },
): Promise<void> {
  const { error } = await db.from('fix_events').insert({
    fix_attempt_id: row.fix_attempt_id,
    project_id: row.project_id,
    kind: 'followup',
    status: ev.status,
    label: ev.label,
    detail: ev.detail.slice(0, 500),
    at: ev.at,
    dedupe_key: ev.dedupe,
    payload: { followupId: row.id, ...ev.payload },
  })
  if (error && error.code !== '23505') log.warn('fix_events follow-up insert failed (non-fatal)', { followupId: row.id, err: error.message })
}

// ─────────────────────────────────────────────────────────────────────────────
// Claiming
// ─────────────────────────────────────────────────────────────────────────────

/** Take the row for this tick: only in the expected status, and only when no live tick holds it. */
async function claim(db: SupabaseClient, row: FollowupRow, runId: string, now: Date, extra: Record<string, unknown> = {}): Promise<boolean> {
  const staleIso = new Date(now.getTime() - FOLLOWUP_CLAIM_STALE_MS).toISOString()
  const { data, error } = await db
    .from('fix_review_followups')
    .update({ run_id: runId, claimed_at: now.toISOString(), updated_at: now.toISOString(), ...extra })
    .eq('id', row.id)
    .eq('status', row.status)
    .or(`claimed_at.is.null,claimed_at.lt.${staleIso}`)
    .select('id')
  return !error && Array.isArray(data) && data.length > 0
}

/** A write of this tick, guarded on its claim; it releases the claim. */
function ownWrite(db: SupabaseClient, rowId: string, runId: string, now: Date, patch: Record<string, unknown>) {
  return db
    .from('fix_review_followups')
    .update({ ...patch, run_id: null, claimed_at: null, updated_at: now.toISOString() })
    .eq('id', rowId)
    .eq('run_id', runId)
    .select('id')
}

async function written(q: PromiseLike<{ data: unknown; error: unknown }>): Promise<boolean> {
  const { data, error } = await q
  return !error && Array.isArray(data) && data.length > 0
}

// ─────────────────────────────────────────────────────────────────────────────
// Shared reads
// ─────────────────────────────────────────────────────────────────────────────

async function readAttempt(db: SupabaseClient, id: string): Promise<AttemptRow | null> {
  const { data } = await db.from('fix_attempts').select(ATTEMPT_COLUMNS).eq('id', id).maybeSingle()
  return (data as AttemptRow | null) ?? null
}

/** The PR as GitHub sees it now, or null when it cannot be read. */
async function livePr(db: SupabaseClient, d: Required<FollowupDeps>, attempt: AttemptRow): Promise<LivePr | null> {
  const pr = attempt.pr_url ? parsePullRequestUrl(attempt.pr_url) : null
  if (!pr) return null
  try {
    const token = await d.resolveGithubToken(db, attempt)
    if (!token) return null
    const details = await d.fetchPr(token, { owner: pr.owner, repo: pr.repo }, pr.number)
    if (!details) return null
    return {
      open: details.state === 'open' && !details.merged,
      headSha: details.headSha ?? null,
      headRef: details.headRef ?? null,
      headRepoId: details.headRepoId ?? null,
      baseRepoId: details.baseRepoId ?? null,
      baseRef: details.baseRef ?? null,
    }
  } catch (err) {
    log.warn('PR read failed', { attemptId: attempt.id, err: err instanceof Error ? err.message : String(err) })
    return null
  }
}

/** The PR's changed files (with old names), whether the list is whole, and its diff; null when unreadable. */
async function changedFiles(db: SupabaseClient, d: Required<FollowupDeps>, attempt: AttemptRow): Promise<PrFilesForScreen | null> {
  const pr = attempt.pr_url ? parsePullRequestUrl(attempt.pr_url) : null
  if (!pr) return null
  try {
    const token = await d.resolveGithubToken(db, attempt)
    if (!token) return null
    const listed = await d.fetchFiles(token, { owner: pr.owner, repo: pr.repo }, pr.number)
    if (!listed) return null
    return {
      files: listed.files.map((f) => ({ filename: f.filename, previousFilename: f.previousFilename ?? null })),
      complete: listed.complete,
      patches: listed.files.map((f) => f.patch ?? ''),
    }
  } catch (err) {
    log.warn('PR files read failed', { attemptId: attempt.id, err: err instanceof Error ? err.message : String(err) })
    return null
  }
}

/** The app sends low-risk holds back to the agent (release flag). A flag that cannot be read is off. */
async function lowRiskHoldsOn(db: SupabaseClient, projectId: string): Promise<boolean> {
  return releaseFlagOn(db, projectId, 'low_risk_holds_to_agent').catch(() => false)
}

async function projectContext(
  db: SupabaseClient,
  projectId: string,
): Promise<{ organizationId: string | null; settings: Record<string, unknown> | null; error: string | null }> {
  const [{ data: project, error: projectErr }, { data: settings, error: settingsErr }] = await Promise.all([
    projectOrgRow(db, projectId),
    db
      .from('project_settings')
      .select('autofix_enabled, autofix_max_spend_usd, autofix_max_dispatches_per_day, autofix_approval_cost_threshold_usd, cursor_default_model')
      .eq('project_id', projectId)
      .maybeSingle(),
  ])
  return {
    organizationId: (project as { organization_id?: string | null } | null)?.organization_id ?? null,
    settings: (settings as Record<string, unknown> | null) ?? null,
    error: projectErr?.message ?? settingsErr?.message ?? null,
  }
}

function asFindings(raw: unknown): FollowupFinding[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((f): f is Record<string, unknown> => !!f && typeof f === 'object')
    .map((f) => ({
      severity: String(f.severity ?? 'minor'),
      file: String(f.file ?? '(general)'),
      line: typeof f.line === 'number' ? f.line : null,
      issue: String(f.issue ?? ''),
      suggested_fix: String(f.suggested_fix ?? ''),
    }))
    .filter((f) => f.issue.trim() !== '')
}

// ─────────────────────────────────────────────────────────────────────────────
// Dispatch one queued follow-up
// ─────────────────────────────────────────────────────────────────────────────

export async function dispatchOne(db: SupabaseClient, row: FollowupRow, deps: FollowupDeps = {}): Promise<FollowupOutcome> {
  const d = defaults(deps)
  const now = d.now()
  const nowIso = now.toISOString()
  const runId = d.newRunId()
  const tries = (row.attempts ?? 0) + 1
  if (!(await claim(db, row, runId, now, { attempts: tries }))) return { outcome: 'not_claimed' }

  const finish = async (
    gate: Exclude<DispatchGate, { action: 'dispatch' }>,
    extra: Record<string, unknown> = {},
  ): Promise<FollowupOutcome> => {
    const patch =
      gate.action === 'skip'
        ? { status: 'skipped', skip_reason: gate.reason, error: gate.detail ?? null, finished_at: nowIso, ...extra }
        : { skip_reason: gate.reason, error: gate.detail ?? null, ...extra }
    if (!(await written(ownWrite(db, row.id, runId, now, patch)))) return { outcome: 'superseded' }
    log.info(gate.action === 'skip' ? 'review-followup.skipped' : 'review-followup.waiting', {
      followupId: row.id,
      projectId: row.project_id,
      reason: gate.reason,
      detail: gate.detail ?? null,
    })
    return { outcome: gate.action === 'skip' ? 'skipped' : 'waiting', reason: gate.reason }
  }
  // What a person lifts: the pause, a safety stop, a repo they must clean first. However long that
  // takes, the round stays open, and the waits after it start a new day (`queued_at`).
  const held = async (): Promise<FollowupOutcome | null> => {
    const hold = (reason: FollowupReason, detail: string, retryMs: number) =>
      finish({ action: 'wait', reason, detail }, { queued_at: new Date(now.getTime() + retryMs).toISOString(), cursor_failures: 0 })
    const safety = await d.safety(db, row.project_id)
    // Next tick again, behind the rows of other apps.
    if (!safety.allowed) return hold('paused', safety.reason, 0)
    const noAgent = await noAgentReason(db, row.project_id)
    if (noAgent === false) return null
    // Every 15 minutes, so it takes no place in every tick.
    return noAgent === null ? hold('findings_unread', NO_AGENT_UNREADABLE, NO_AGENT_RETRY_MS) : hold('repo_needs_a_person', noAgent, NO_AGENT_RETRY_MS)
  }
  // A round is only given up as expired when no person holds it.
  const settle = async (gate: Exclude<DispatchGate, { action: 'dispatch' }>, extra: Record<string, unknown> = {}): Promise<FollowupOutcome> =>
    (gate.reason === 'expired' ? await held() : null) ?? finish(gate, extra)
  const wait = (reason: FollowupReason, detail?: string, extra: Record<string, unknown> = {}) =>
    settle(expireIfStale(row, { action: 'wait', reason, detail }, now) as Exclude<DispatchGate, { action: 'dispatch' }>, extra)

  const [{ data: reviewData }, attempt, { data: priorData }, ctx] = await Promise.all([
    db.from('fix_reviews').select('id, status, verdict, risk, head_sha, findings, needs_human_decision').eq('id', row.fix_review_id).maybeSingle(),
    readAttempt(db, row.fix_attempt_id),
    db.from('fix_review_followups').select(PRIOR_COLUMNS).eq('fix_attempt_id', row.fix_attempt_id),
    projectContext(db, row.project_id),
  ])
  const review = reviewData as { id: string; status: string; verdict: string | null; risk?: string | null; head_sha: string | null; findings: unknown; needs_human_decision: string | null } | null
  // A failed read is not "no organization": wait rather than skip for good.
  if (ctx.error) return wait('budget_unavailable', `app read failed: ${ctx.error}`)
  if (!ctx.organizationId) return finish({ action: 'skip', reason: 'attempt_missing' })

  let settings: FollowupSettings
  try {
    settings = await loadFollowupSettings(db, ctx.organizationId)
  } catch (err) {
    return wait('budget_unavailable', err instanceof Error ? err.message : String(err))
  }
  const pr = attempt ? await livePr(db, d, attempt) : null
  const { data: orgProjects, error: orgProjectsErr } = await db.from('projects').select('id').eq('organization_id', ctx.organizationId)
  if (orgProjectsErr) return wait('budget_unavailable', `organization apps read failed: ${orgProjectsErr.message}`)
  // The daily limit is read here and the dispatch happens a few calls later,
  // so two ticks running at once (cron plus a manual call) can each pass it:
  // the overshoot is bounded by one tick's batch (5). Accepted, not locked.
  let dailyUsed = 0
  try {
    dailyUsed = await orgFollowupsToday(db, ((orgProjects ?? []) as Array<{ id: string }>).map((p) => p.id), now)
  } catch (err) {
    return wait('budget_unavailable', err instanceof Error ? err.message : String(err))
  }
  const s = ctx.settings ?? {}
  let budget: AutofixBudgetCheck | null = null
  try {
    budget = await d.checkBudget(db, row.project_id, {
      autofix_max_spend_usd: (s.autofix_max_spend_usd as number | null) ?? null,
      autofix_max_dispatches_per_day: (s.autofix_max_dispatches_per_day as number | null) ?? null,
      autofix_approval_cost_threshold_usd: (s.autofix_approval_cost_threshold_usd as number | null) ?? null,
    })
  } catch (err) {
    log.warn('auto-fix budget read failed', { followupId: row.id, err: err instanceof Error ? err.message : String(err) })
  }

  // A "merge" review earns a CI repair only while CI on its head fails on
  // the code: read that head's jobs (a failed read waits, never "not failing").
  let ci: CiHeadState | null = null
  if (review?.verdict === 'merge' && review.status !== 'queued' && review.status !== 'running') {
    let rows: CiJobForRepair[]
    try {
      rows = await d.readCiJobs(db, row.project_id, row.head_sha_before)
    } catch (err) {
      return wait('ci_pending', err instanceof Error ? err.message.slice(0, 300) : String(err))
    }
    ci = ciHeadState(rows)
    // A check that is red on the base branch too is not this PR's: read the
    // base branch's latest checks live, before anything is spent. Unreadable
    // (no token, GitHub down): the agent is still told to leave such checks.
    if (ci.state === 'code_failure' && pr?.baseRef && attempt?.pr_url) {
      const ref = parsePullRequestUrl(attempt.pr_url)
      try {
        const token = ref ? await d.resolveGithubToken(db, attempt) : null
        const onBase = token && ref ? await d.baseFailingChecks(token, { owner: ref.owner, repo: ref.repo }, pr.baseRef) : null
        if (onBase) ci = ciHeadState(rows, onBase)
        else log.warn('base branch checks not read (CI repair proceeds)', { followupId: row.id })
      } catch (err) {
        log.warn('base branch checks read failed (CI repair proceeds)', { followupId: row.id, err: err instanceof Error ? err.message : String(err) })
      }
    }
  }

  // A hold goes back to the agent only on a low-risk fix, judged on the files the PR changes now. A
  // list GitHub did not return, or not whole, is never low risk.
  let files: PrFilesForScreen | null = null
  let lowRiskHold = false
  if (review?.verdict === 'hold' && attempt) {
    files = await changedFiles(db, d, attempt)
    if (!files) return wait('pr_unreadable', 'The changed-file list could not be read.')
    const path = changeRisk(files.files.map((f) => ({ filename: f.filename, patch: null })), files.complete).tier
    lowRiskHold = fixRiskOf({ path, review: review.risk }) === 'low' && (await lowRiskHoldsOn(db, row.project_id))
  }

  // Two automatic reviews, three on a low-risk fix: past them nothing would check the change.
  let noReviewLeft = false
  const rounds = await reviewRoundsOf(db, row.fix_review_id)
  if (review && attempt && rounds >= REVIEW_AUTO_ROUND_CAP) {
    files ??= await changedFiles(db, d, attempt)
    if (!files) return wait('pr_unreadable', 'The changed-file list could not be read.')
    const path = changeRisk(files.files.map((f) => ({ filename: f.filename, patch: null })), files.complete).tier
    noReviewLeft = rounds >= roundCapFor(fixRiskOf({ path, review: review.risk }))
  }

  const gate = followupDispatchGate({
    row,
    review,
    attempt,
    livePr: pr,
    prior: (priorData ?? []) as PriorFollowup[],
    orgEnabled: settings.enabled,
    autofixEnabled: s.autofix_enabled === true,
    dailyUsed,
    dailyLimit: settings.dailyLimit,
    budget,
    ci,
    lowRiskHold,
    noReviewLeft,
    now,
  })
  if (gate.action !== 'dispatch') return settle(gate)
  const isCiRepair = gate.kind === 'ci_repair'
  // Asked after the pull request was read again (closed, merged or a newer commit ended the round
  // above) and before any key or model call is spent. Both findings rounds and CI repairs.
  const onHold = await held()
  if (onHold) return onHold
  // A person's ask is being worked on (MB-007): two agents never push to one branch.
  try {
    if ((await fixesWithActiveAsk(db, [row.fix_attempt_id], now)).size > 0) return wait('another_running')
  } catch (err) {
    return wait('another_running', err instanceof Error ? err.message.slice(0, 300) : String(err))
  }

  const { spec, escalated } = followupModelSpec({
    model: settings.model,
    escalationModel: settings.escalationModel,
    appDefault: typeof s.cursor_default_model === 'string' && s.cursor_default_model.trim() ? s.cursor_default_model.trim() : null,
    priorDispatched: ((priorData ?? []) as PriorFollowup[]).filter((p) => p.id !== row.id && p.cursor_agent_id).length,
  })
  // The key that pays, then the model it may run (fail closed).
  const firstKey = await d.resolveKey(db, { projectId: row.project_id, organizationId: ctx.organizationId, keyId: settings.keyId, model: spec })
  if (!firstKey.ok) return wait(firstKey.reason)
  let key = firstKey
  // Cursor refused the app's Integrations key (401/403): go on, once, with the
  // key the app's fixes use without it, as the cloud dispatch does
  // (cursor-keys.ts). A key the organization chose is never swapped.
  let legacyRefused = false
  const organizationId = ctx.organizationId
  const dropRefusedLegacy = async (err: unknown): Promise<boolean> => {
    if (legacyRefused || key.source !== 'legacy' || settings.keyId || !isCursorKeyRefused(err)) return false
    const next = await d.resolveKey(db, { projectId: row.project_id, organizationId, keyId: null, skipLegacy: true })
    if (!next.ok || next.source === 'legacy') return false
    legacyRefused = true
    log.warn("Cursor refused the app's Integrations key; the follow-up uses the next key", { followupId: row.id, next: next.keyId })
    key = next
    return true
  }
  // ADR 0140: on the router's apps the follow-up is a write pick through the optimiser, on the
  // payer this follow-up already resolved and the fix's spend-down pool. A model a person set for
  // follow-ups (or for the escalation round) wins, as a dispatch's named model does.
  const routed = !settings.model && !settings.escalationModel && key.keyId
    ? await d.routeWriter(db, { projectId: row.project_id, attemptId: row.fix_attempt_id, reportId: row.report_id ?? null, keyId: key.keyId, now }).catch(() => null)
    : null
  const chosenSpec = routed?.spec ?? spec
  // No model anywhere: refuse rather than let Cursor run its account default
  // (which may be a cheaper model than the one the app chose).
  if (!chosenSpec) return wait('no_model')
  let model: string | null = null
  if (chosenSpec) {
    let models: CursorModelInfo[] | null = null
    while (!models) {
      try {
        models = await cursorModelsCached(key.cacheKey, key.apiKey, now, d.listModels)
      } catch (err) {
        if (await dropRefusedLegacy(err)) continue
        return wait('models_unavailable', err instanceof Error ? err.message.slice(0, 300) : String(err))
      }
    }
    const check = validateCursorModel(chosenSpec, models)
    if (!check.ok) return wait(check.reason, check.detail)
    model = check.model
    if (routed && key.keyId) await d.recordPick(db, { projectId: row.project_id, attemptId: row.fix_attempt_id, pick: routed, keyId: key.keyId }).catch(() => null)
  }

  const prUrl = attempt!.pr_url!
  const repoUrl = repoUrlFromPrUrl(prUrl)
  if (!repoUrl) return finish({ action: 'skip', reason: 'no_pr' })
  let report: Record<string, unknown> | null = null
  if (row.report_id) {
    const { data } = await db.from('reports').select('id, summary, component, stage2_analysis, description, environment, breadcrumbs, console_logs, network_logs').eq('id', row.report_id).maybeSingle()
    report = (data as Record<string, unknown> | null) ?? null
  }
  const agentNotice = followupNotice(report)
  const forPrompt = followupReport(report, row.report_id)
  let promptText: string
  let sentCount: number
  let droppedCount = 0
  let ciChecks: string[] = []
  if (isCiRepair) {
    // Make CI green without weakening tests: the failing check names and a
    // screened, bounded excerpt of the first few logs (output of
    // agent-written code: untrusted, fenced like the findings).
    const failing = ci?.state === 'code_failure' ? ci.failing.slice(0, CI_REPAIR_MAX_CHECKS) : []
    const token = await d.resolveGithubToken(db, attempt!).catch(() => null)
    const checks: CiRepairCheck[] = []
    for (const [i, job] of failing.entries()) {
      let excerpt: string | null = null
      if (token && i < CI_REPAIR_MAX_EXCERPTS) {
        try {
          const raw = await d.fetchJobLog(token, job.repo, job.jobId)
          if (raw) {
            const ex = extractCiLogExcerpt(raw)
            droppedCount += ex.linesDropped
            excerpt = ex.text || null
          }
        } catch (err) {
          log.warn('CI job log read failed (sent without it)', { followupId: row.id, jobId: job.jobId, err: err instanceof Error ? err.message : String(err) })
        }
      }
      checks.push({ name: job.name, workflow: job.workflow, failedSteps: job.failedSteps, excerpt })
    }
    ciChecks = checks.map((c) => (c.workflow ? `${c.workflow} / ${c.name}` : c.name))
    const prompt = buildCiRepairPrompt({
      report: forPrompt,
      agentNotice,
      prUrl,
      branch: pr?.headRef ?? null,
      headSha: row.head_sha_before,
      checks,
      alsoFailingOnBase: ci?.state === 'code_failure' ? ci.onBase : undefined,
      scrub: (t) => sanitizeForLLM(t).text,
    })
    promptText = prompt.text
    sentCount = prompt.checksSent
  } else {
    // Only findings about files this PR changed, with no URL or command in
    // them, reach the agent: the review is model output about agent-written
    // code, the one place an injected instruction could reach the next agent.
    files ??= await changedFiles(db, d, attempt!)
    if (!files) return wait('pr_unreadable', 'The changed-file list could not be read.')
    const allFindings = asFindings(review!.findings)
    if (allFindings.length === 0) return finish({ action: 'skip', reason: 'no_findings' })
    const screened = screenFindings(allFindings, files, { ciInfra: readFixCiInfra(attempt!.ci_infra)?.infra === true })
    droppedCount =
      screened.dropped.url + screened.dropped.command + screened.dropped.injection + screened.dropped.ciConfig + screened.dropped.notInPr + screened.dropped.ciInfra
    if (droppedCount > 0) log.info('review-followup.findings_dropped', { followupId: row.id, ...screened.dropped })
    if (screened.kept.length === 0) {
      return finish(
        {
          action: 'skip',
          reason: 'no_usable_findings',
          detail: `${droppedCount} dropped: ${screened.dropped.injection} reading as instructions, ${screened.dropped.ciConfig} about CI or deploy config, ${screened.dropped.command} with a command or a leak, ${screened.dropped.url} with a foreign URL, ${screened.dropped.notInPr} outside the PR, ${screened.dropped.ciInfra} only saying CI stopped on the test machine.`,
        },
        { findings_dropped: droppedCount },
      )
    }
    const prompt = buildFollowupPrompt({
      report: forPrompt,
      agentNotice,
      prUrl,
      branch: pr?.headRef ?? null,
      headSha: row.head_sha_before,
      findings: screened.kept,
      scrub: (t) => sanitizeForLLM(t).text,
    })
    promptText = prompt.text
    sentCount = prompt.findingsSent
  }
  const agentId = await deterministicCursorAgentId(`review-followup:${row.id}`)
  const input = followupAgentInput({ prompt: promptText, repoUrl, prUrl, agentId, model, reportId: row.report_id, kind: isCiRepair ? 'ci_repair' : 'findings' })

  let created: { agentId: string; runId: string | null; url: string | null } | null = null
  while (!created) {
    try {
      const res = await d.createAgent(key.apiKey, input)
      created = { agentId: res.agent.id, runId: res.run.id, url: res.agent.url ?? null }
    } catch (err) {
      if (await dropRefusedLegacy(err)) continue
      if (err instanceof CursorApiError && err.status === 409 && err.code === 'agent_id_conflict') {
        // A lost response or a retried tick: the agent exists, adopt it.
        try {
          const existing = await d.getAgent(key.apiKey, agentId)
          created = { agentId: existing.id, runId: existing.latestRunId ?? null, url: existing.url ?? null }
        } catch (readErr) {
          return wait('cursor_error', readErr instanceof Error ? readErr.message.slice(0, 300) : String(readErr))
        }
      } else if (err instanceof CursorApiError && err.status === 409) {
        // agent_busy (one active run per agent): try again next tick.
        return wait('agent_busy', err.message.slice(0, 300))
      } else if (err instanceof CursorApiError && isCursorKeyLimitError(err.message)) {
        // The account reached its plan's limit: mark the key for every path and wait (it may come back, or another key may be chosen).
        if (key.keyId) await markCursorKeyExhausted(db, key.keyId, err.message)
        return wait('key_used_up', err.message.slice(0, 300))
      } else if (err instanceof CursorApiError && err.status >= 400 && err.status < 500 && err.status !== 429) {
        // Cursor refused the request itself (bad model, no repo access, …): the
        // same request would be refused again. Shown in the console as is.
        return finish({ action: 'skip', reason: 'cursor_rejected', detail: err.message.slice(0, 300) }, { findings_dropped: droppedCount })
      } else {
        // 5xx, 429 or the network: back off 2^failures × 10 min, at most 6 h.
        // Counted apart from claims, so waits for other reasons (caps, limits)
        // do not lengthen it.
        const failures = (row.cursor_failures ?? 0) + 1
        return wait('cursor_unavailable', err instanceof Error ? err.message.slice(0, 300) : String(err), {
          cursor_failures: failures,
          queued_at: new Date(now.getTime() + cursorBackoffMs(failures)).toISOString(),
        })
      }
    }
  }

  const dispatchedPatch = {
    status: 'dispatched',
    cursor_agent_id: created.agentId,
    cursor_run_id: created.runId,
    cursor_agent_url: created.url,
    key_id: key.keyId,
    key_kind: key.source,
    model,
    findings_count: sentCount,
    findings_dropped: droppedCount,
    prompt_chars: promptText.length,
    dispatched_at: nowIso,
    skip_reason: null,
    error: null,
  }
  // The kind of what was actually sent (a re-review can turn a queued
  // findings row into a CI repair). Before migration 20261022100000 the
  // column does not exist: write the rest without it.
  let saveRes = await ownWrite(db, row.id, runId, now, { ...dispatchedPatch, kind: isCiRepair ? 'ci_repair' : 'findings' })
  if (saveRes.error && notMigrated(saveRes.error as { code?: string })) {
    saveRes = await ownWrite(db, row.id, runId, now, dispatchedPatch)
  }
  const saved = !saveRes.error && Array.isArray(saveRes.data) && saveRes.data.length > 0
  // The deterministic agent id makes a retry adopt this agent, so a lost write is recoverable.
  if (!saved) return { outcome: 'superseded' }
  await followupEvent(db, row, {
    status: 'pending',
    label: isCiRepair ? 'CI repair dispatched' : 'Follow-up dispatched',
    detail: isCiRepair
      ? `${sentCount} failing check(s) sent to Cursor to make CI green without weakening tests${model ? ` (${model})` : ''}: ${ciChecks.join(', ').slice(0, 300)}.`
      : `${sentCount} AI review finding(s) sent to Cursor${model ? ` (${model}${escalated ? ', last round on the escalation model' : ''})` : ''}${droppedCount > 0 ? `; ${droppedCount} left out by the safety screen` : ''}.`,
    dedupe: `followup-dispatched:${row.id}`,
    payload: { agentId: created.agentId, runId: created.runId, model, ...(escalated ? { escalated: true } : {}), keyId: key.keyId, headSha: row.head_sha_before, kind: isCiRepair ? 'ci_repair' : 'findings', ...(isCiRepair ? { checks: ciChecks } : {}) },
    at: nowIso,
  })
  log.info('review-followup.dispatched', {
    followupId: row.id,
    projectId: row.project_id,
    fixAttemptId: row.fix_attempt_id,
    agentId: created.agentId,
    keyId: key.keyId,
    model,
    kind: isCiRepair ? 'ci_repair' : 'findings',
    findings: sentCount,
    findingsDropped: droppedCount,
    promptChars: promptText.length,
  })
  return { outcome: 'dispatched', agentId: created.agentId }
}

// ─────────────────────────────────────────────────────────────────────────────
// Poll one dispatched / running follow-up
// ─────────────────────────────────────────────────────────────────────────────

export async function pollOne(db: SupabaseClient, row: FollowupRow, deps: FollowupDeps = {}): Promise<FollowupOutcome> {
  const d = defaults(deps)
  const now = d.now()
  const nowIso = now.toISOString()
  const runId = d.newRunId()
  if (!(await claim(db, row, runId, now))) return { outcome: 'not_claimed' }
  const release = () => ownWrite(db, row.id, runId, now, {})
  const age = row.dispatched_at != null ? now.getTime() - Date.parse(row.dispatched_at) : 0
  const timedOut = age >= FOLLOWUP_RUN_TIMEOUT_MS
  const giveUp = age >= FOLLOWUP_RUN_TIMEOUT_MS + FOLLOWUP_CANCEL_GIVE_UP_MS

  const attempt = await readAttempt(db, row.fix_attempt_id)
  const ctx = await projectContext(db, row.project_id)
  let run: CursorRun | null = null
  let readError: string | null = null
  let apiKey: string | null = null
  let cursorRunId = row.cursor_run_id
  if (ctx.organizationId && row.cursor_agent_id) {
    const key = await d.keyForRun(db, row, ctx.organizationId)
    if (!key.ok && key.reason === 'key_removed') {
      // The key that pays for this run was deleted. Do not read or cancel it
      // with another account's key: stop watching and say why.
      const saved = await written(
        ownWrite(db, row.id, runId, now, {
          status: 'failed',
          skip_reason: 'key_removed',
          error: FOLLOWUP_REASONS.key_removed,
          finished_at: nowIso,
        }),
      )
      if (!saved) return { outcome: 'superseded' }
      await followupEvent(db, row, {
        status: 'fail',
        label: 'Follow-up stopped: key deleted',
        detail: FOLLOWUP_REASONS.key_removed,
        dedupe: `followup-key-removed:${row.id}`,
        payload: { agentId: row.cursor_agent_id },
        at: nowIso,
      })
      log.warn('review-followup.key_removed', { followupId: row.id, projectId: row.project_id, agentId: row.cursor_agent_id })
      return { outcome: 'key_removed' }
    }
    if (!key.ok && key.reason === 'key_not_allowed') {
      // The run's key no longer serves this app (a universal key whose owner
      // left the organization, ADR 0031). Stop the agent with that same key
      // if Cursor still accepts it (same account, nothing new spent), then
      // stop watching; never poll on with it or switch to another key.
      let cancelNote = 'no run to cancel'
      const cancelKey = await d.keyForCancel(db, row, ctx.organizationId)
      if (cancelKey.ok && row.cursor_agent_id && cursorRunId) {
        try {
          await d.cancelRun(cancelKey.apiKey, row.cursor_agent_id, cursorRunId)
          cancelNote = 'the run was cancelled'
        } catch (err) {
          cancelNote = `cancel failed: ${err instanceof Error ? err.message.slice(0, 200) : String(err)}`
        }
      } else if (!cancelKey.ok) cancelNote = 'cancel not possible: the key could not be read'
      const saved = await written(
        ownWrite(db, row.id, runId, now, {
          status: 'failed',
          skip_reason: 'key_not_allowed',
          error: `${FOLLOWUP_REASONS.key_not_allowed} Stopped watching; ${cancelNote}.`,
          finished_at: nowIso,
        }),
      )
      if (!saved) return { outcome: 'superseded' }
      await followupEvent(db, row, {
        status: 'fail',
        label: 'Follow-up stopped: key no longer serves this app',
        detail: `${FOLLOWUP_REASONS.key_not_allowed} ${cancelNote}.`,
        dedupe: `followup-key-not-allowed:${row.id}`,
        payload: { agentId: row.cursor_agent_id, cancelNote },
        at: nowIso,
      })
      log.warn('review-followup.key_not_allowed', { followupId: row.id, projectId: row.project_id, cancelNote })
      return { outcome: 'key_removed' }
    }
    if (key.ok) {
      apiKey = key.apiKey
      try {
        if (!cursorRunId) cursorRunId = (await d.getAgent(key.apiKey, row.cursor_agent_id)).latestRunId ?? null
        if (cursorRunId) run = await d.getRun(key.apiKey, row.cursor_agent_id, cursorRunId)
      } catch (err) {
        readError = err instanceof Error ? err.message.slice(0, 300) : String(err)
      }
    } else readError = FOLLOWUP_REASONS[key.reason]
  }

  const status = run?.status ? String(run.status).toUpperCase() : null
  const finishedRun = status === 'FINISHED' || status === 'ERROR' || status === 'CANCELLED' || status === 'EXPIRED'
  if (!finishedRun && !timedOut) {
    if (status === 'RUNNING' && row.status === 'dispatched') {
      await ownWrite(db, row.id, runId, now, { status: 'running', cursor_run_id: run!.id })
    } else await release()
    if (readError) log.warn('follow-up run not read (retried next tick)', { followupId: row.id, err: readError })
    return { outcome: 'running' }
  }

  // Past the timeout and still running: stop the agent before calling it
  // done, so it cannot push after Mushi stopped watching. Only a cancel Cursor
  // accepted (or a terminal status) ends the row; otherwise retry next tick,
  // and give up a day later with the reason stored.
  let cancelled = false
  let cancelError: string | null = null
  if (!finishedRun) {
    if (apiKey && row.cursor_agent_id && cursorRunId) {
      try {
        await d.cancelRun(apiKey, row.cursor_agent_id, cursorRunId)
        cancelled = true
      } catch (err) {
        cancelError = err instanceof Error ? err.message.slice(0, 300) : String(err)
      }
    } else cancelError = readError ?? 'The run could not be read to cancel it.'
    if (!cancelled && !giveUp) {
      await ownWrite(db, row.id, runId, now, { error: `Timed out; cancel not accepted yet: ${cancelError}` })
      log.warn('follow-up cancel failed (retried next tick)', { followupId: row.id, err: cancelError })
      return { outcome: 'running' }
    }
  }

  const pr = attempt ? await livePr(db, d, attempt) : null
  if (finishedRun && !pr && !timedOut) {
    // The head decides pushed vs no change: read it next tick rather than guess.
    await release()
    return { outcome: 'running' }
  }
  const headAfter = pr?.headSha ?? null
  const headKnown = !!headAfter
  const pushed = headKnown && headAfter !== row.head_sha_before
  const finalStatus: 'completed' | 'failed' = finishedRun && status === 'FINISHED' ? 'completed' : 'failed'
  const hours = FOLLOWUP_RUN_TIMEOUT_MS / 3_600_000
  const error = finishedRun
    ? finalStatus === 'failed' ? `Cursor run ended ${status}.` : null
    : cancelled
      ? `Cancelled: no finished run after ${hours} hours.`
      : `No finished run after ${hours} hours and Cursor did not accept a cancel for a day: ${cancelError}`
  const agentResult = typeof run?.result === 'string' ? run.result.slice(0, AGENT_RESULT_MAX) : null
  const saved = await written(
    ownWrite(db, row.id, runId, now, {
      status: finalStatus,
      head_sha_after: headAfter,
      agent_result: agentResult,
      error,
      finished_at: nowIso,
    }),
  )
  if (!saved) return { outcome: 'superseded' }

  if (pushed) {
    await followupEvent(db, row, {
      status: 'ok',
      label: 'Follow-up pushed',
      detail: `New commit ${String(headAfter).slice(0, 7)} on the pull request; AI reviews it again.`,
      dedupe: `followup-pushed:${row.id}`,
      payload: { headBefore: row.head_sha_before, headAfter, runStatus: status, cancelled },
      at: nowIso,
    })
    // The pull_request.synchronize webhook re-queues the review too, but it may
    // be missing (no GitHub App webhook on the repo): queue it here as well.
    const res = await d.enqueueReview(
      db,
      { fixAttemptId: row.fix_attempt_id, projectId: row.project_id, reportId: row.report_id, prUrl: attempt?.pr_url ?? row.pr_url },
      // The pushed head, so the review never reads a lagging GitHub head (P2-14).
      { force: true, now, headSha: headAfter },
    )
    if (!res.queued) log.warn('re-review not queued after follow-up push', { followupId: row.id, err: res.error ?? null })
  } else if (!headKnown) {
    // GitHub could not be read: do not claim the agent changed nothing.
    await followupEvent(db, row, {
      status: 'fail',
      label: 'Follow-up ended, push unknown',
      detail: `${error ?? `Cursor run ended ${status}.`} Mushi Mushi could not read the pull request, so whether the agent pushed is unknown; a push is reviewed when GitHub reports it.`,
      dedupe: `followup-unknown:${row.id}`,
      payload: { headBefore: row.head_sha_before, runStatus: status, timedOut: !finishedRun, cancelled },
      at: nowIso,
    })
  } else {
    const why = agentResult ? sanitizeForLLM(agentResult).text.slice(0, 300) : null
    await followupEvent(db, row, {
      status: finalStatus === 'failed' ? 'fail' : 'pending',
      label: 'Follow-up made no change',
      detail: why ? `The agent pushed nothing. Its last message: ${why}` : `The agent pushed nothing (run ${status ?? (cancelled ? 'cancelled after the timeout' : 'not finished')}).`,
      dedupe: `followup-nochange:${row.id}`,
      payload: { headBefore: row.head_sha_before, runStatus: status, timedOut: !finishedRun, cancelled },
      at: nowIso,
    })
  }
  const outcome = pushed ? 'pushed' : headKnown ? 'no_change' : 'head_unknown'
  log.info(`review-followup.${outcome}`, {
    followupId: row.id,
    projectId: row.project_id,
    fixAttemptId: row.fix_attempt_id,
    runStatus: status,
    timedOut: !finishedRun,
    cancelled,
    headBefore: row.head_sha_before,
    headAfter,
  })
  return { outcome, status: finalStatus }
}

// ─────────────────────────────────────────────────────────────────────────────
// Discovery and settling
// ─────────────────────────────────────────────────────────────────────────────

type DiscoveredReview = {
  id: string
  risk?: string | null
  possibly_already_fixed?: boolean | null
  fix_attempt_id: string
  project_id: string
  report_id: string | null
  status: string
  verdict: string | null
  head_sha: string | null
}

/**
 * Queue a follow-up for each fix_first review that has none for its head,
 * and a CI repair for each merge review whose head fails CI on the code
 * (ci_jobs), in organizations with follow-ups on only. Each organization's window
 * starts 3 days before it turned them on (`review_followup_enabled_at`), so
 * turning them on deliberately picks up the last 3 days of fix_first PRs.
 */
export async function discover(db: SupabaseClient, now: Date): Promise<number> {
  const { data: orgs, error: orgErr } = await db
    .from('organizations')
    .select('id, review_followup_enabled_at')
    .eq('review_followup_enabled', true)
  if (orgErr) throw new Error(`organizations with follow-ups read failed: ${orgErr.message}`)
  const reviews: DiscoveredReview[] = []
  for (const org of (orgs ?? []) as Array<{ id: string; review_followup_enabled_at: string | null }>) {
    const enabledAt = org.review_followup_enabled_at ? Date.parse(org.review_followup_enabled_at) : NaN
    const since = new Date((Number.isFinite(enabledAt) ? enabledAt : now.getTime()) - FOLLOWUP_DISCOVERY_WINDOW_MS).toISOString()
    const { data: projects, error: pErr } = await db.from('projects').select('id').eq('organization_id', org.id)
    if (pErr) throw new Error(`organization apps read failed: ${pErr.message}`)
    const ids = ((projects ?? []) as Array<{ id: string }>).map((p) => p.id)
    for (let i = 0; i < ids.length; i += 100) {
      // One read per verdict: merge reviews (most with green CI) must not
      // crowd fix_first ones out of the scan window.
      for (const verdict of ['fix_first', 'merge', 'hold'] as const) {
        const { data, error } = await db
          .from('fix_reviews')
          .select('id, fix_attempt_id, project_id, report_id, status, verdict, risk, head_sha, needs_human_decision, possibly_already_fixed')
          .in('project_id', ids.slice(i, i + 100))
          .eq('status', 'completed')
          .eq('verdict', verdict)
          .gte('reviewed_at', since)
          .order('reviewed_at', { ascending: false })
          .limit(DISCOVERY_SCAN)
        if (error) throw new Error(`${verdict} reviews read failed: ${error.message}`)
        reviews.push(...((data ?? []) as DiscoveredReview[]))
      }
    }
  }
  if (reviews.length === 0) return 0
  const attemptIds = [...new Set(reviews.map((r) => r.fix_attempt_id))]
  const attempts = new Map<string, AttemptRow>()
  const prior = new Map<string, PriorFollowup[]>()
  for (let i = 0; i < attemptIds.length; i += 100) {
    const part = attemptIds.slice(i, i + 100)
    const [aRes, fRes] = await Promise.all([
      db.from('fix_attempts').select(ATTEMPT_COLUMNS).in('id', part),
      db.from('fix_review_followups').select(`fix_attempt_id, ${PRIOR_COLUMNS}`).in('fix_attempt_id', part),
    ])
    if (aRes.error) throw new Error(`fix attempts read failed: ${aRes.error.message}`)
    if (fRes.error) throw new Error(`follow-ups read failed: ${fRes.error.message}`)
    for (const a of (aRes.data ?? []) as AttemptRow[]) attempts.set(a.id, a)
    for (const f of (fRes.data ?? []) as Array<PriorFollowup & { fix_attempt_id: string }>) {
      prior.set(f.fix_attempt_id, [...(prior.get(f.fix_attempt_id) ?? []), f])
    }
  }
  // CI on the heads of merge reviews that could still earn a CI repair (open
  // cloud-agent PRs, under the per-PR limit, no follow-up for that head yet).
  const mergeReviews = reviews.filter((r) => {
    if (r.verdict !== 'merge' || !r.head_sha) return false
    const decision = followupTrigger({
      review: r,
      attempt: attempts.get(r.fix_attempt_id) ?? null,
      prior: prior.get(r.fix_attempt_id) ?? [],
      ci: { state: 'code_failure', failing: [] },
    })
    return decision.queue
  })
  let ciByHead = new Map<string, CiJobForRepair[]>()
  if (mergeReviews.length > 0) {
    try {
      ciByHead = await ciJobsForHeads(db, [...new Set(mergeReviews.map((r) => r.project_id))], mergeReviews.map((r) => r.head_sha as string))
    } catch (err) {
      // Next tick reads again; fix_first follow-ups are not held up by it.
      log.warn('CI jobs read for CI repairs failed (next tick)', { err: err instanceof Error ? err.message : String(err) })
    }
  }
  const mergeIds = new Set(mergeReviews.map((r) => r.id))
  const holdsOn = new Map<string, boolean>()
  let queued = 0
  let enqueueErrors = 0
  let firstEnqueueError: string | null = null
  for (const review of reviews) {
    if (review.verdict === 'merge' && !mergeIds.has(review.id)) continue
    const ci = review.verdict === 'merge'
      ? ciHeadState((ciByHead.get(review.head_sha ?? '') ?? []).filter((j) => !j.project_id || j.project_id === review.project_id))
      : null
    if (review.verdict === 'merge' && ci?.state !== 'code_failure') continue
    const attempt = attempts.get(review.fix_attempt_id) ?? null
    let lowRiskHold = false
    if (review.verdict === 'hold') {
      // The bug may already be fixed: a person checks first, as with "fix first" (review r3 P1-3).
      if (review.possibly_already_fixed === true) continue
      // Stored risk only here (no GitHub call); dispatchOne reads the PR's files before an agent starts.
      if (fixRiskOf({ path: storedPathRisk(attempt?.expectation), review: review.risk }) !== 'low') continue
      if (!holdsOn.has(review.project_id)) holdsOn.set(review.project_id, await lowRiskHoldsOn(db, review.project_id))
      lowRiskHold = holdsOn.get(review.project_id) === true
      if (!lowRiskHold) continue
    }
    const res = await enqueueReviewFollowup(
      db,
      { review, attempt, prior: prior.get(review.fix_attempt_id) ?? [], ci, lowRiskHold },
      now,
    )
    if (res.queued) queued++
    else if (res.error) {
      enqueueErrors++
      firstEnqueueError ??= res.error
    }
  }
  // Once per tick: e.g. the kind column missing before migration 20261022100000.
  if (enqueueErrors > 0) log.warn('review follow-up enqueue failed', { count: enqueueErrors, err: firstEnqueueError })
  return queued
}

/** Record the Opus verdict about each pushed follow-up's new head once that review completes. */
export async function settleVerdicts(db: SupabaseClient, now: Date): Promise<number> {
  const since = new Date(now.getTime() - FOLLOWUP_VERDICT_WINDOW_MS).toISOString()
  const { data, error } = await db
    .from('fix_review_followups')
    .select('id, fix_attempt_id, head_sha_before, head_sha_after')
    .in('status', ['completed', 'failed'])
    .not('head_sha_after', 'is', null)
    .is('verdict_after', null)
    .gte('finished_at', since)
    .limit(100)
  if (error) throw new Error(`pushed follow-ups read failed: ${error.message}`)
  const rows = ((data ?? []) as Array<{ id: string; fix_attempt_id: string; head_sha_before: string; head_sha_after: string | null }>).filter(
    (r) => r.head_sha_after && r.head_sha_after !== r.head_sha_before,
  )
  if (rows.length === 0) return 0
  const { data: reviews, error: rErr } = await db
    .from('fix_reviews')
    .select('fix_attempt_id, status, verdict, head_sha')
    .in('fix_attempt_id', [...new Set(rows.map((r) => r.fix_attempt_id))])
  if (rErr) throw new Error(`reviews read failed: ${rErr.message}`)
  const byAttempt = new Map(
    ((reviews ?? []) as Array<{ fix_attempt_id: string; status: string; verdict: string | null; head_sha: string | null }>).map((r) => [r.fix_attempt_id, r]),
  )
  let settled = 0
  for (const row of rows) {
    const review = byAttempt.get(row.fix_attempt_id)
    if (!review || review.status !== 'completed' || !review.verdict || review.head_sha !== row.head_sha_after) continue
    const { error: upErr } = await db
      .from('fix_review_followups')
      .update({ verdict_after: review.verdict, updated_at: now.toISOString() })
      .eq('id', row.id)
      .is('verdict_after', null)
    if (!upErr) {
      settled++
      log.info('review-followup.verdict_after', { followupId: row.id, fixAttemptId: row.fix_attempt_id, verdict: review.verdict })
    }
  }
  return settled
}

/** Oldest first, at most FOLLOWUP_PER_PROJECT_PER_TICK per app. */
export function pickFollowupBatch<T extends { project_id: string }>(rows: T[], batch = FOLLOWUP_BATCH, perProject = FOLLOWUP_PER_PROJECT_PER_TICK): T[] {
  const taken = new Map<string, number>()
  const out: T[] = []
  for (const row of rows) {
    if (out.length >= batch) break
    const n = taken.get(row.project_id) ?? 0
    if (n >= perProject) continue
    taken.set(row.project_id, n + 1)
    out.push(row)
  }
  return out
}

// ─────────────────────────────────────────────────────────────────────────────
// A tick
// ─────────────────────────────────────────────────────────────────────────────

/**
 * `gate`: the health gate (ADR 0054, Proposed). It can only withhold a new
 * dispatch, leaving the row queued for a later tick; polling running agents
 * is never gated. The default is off, so callers that pass none run as before.
 */
const runAsks = (db: SupabaseClient, d: Required<FollowupDeps>) =>
  runPersonChanges(db, {
    deps: d,
    readAttempt,
    livePr: (c, attempt) => livePr(c, d, attempt),
    changedFiles: (c, attempt) => changedFiles(c, d, attempt),
    projectContext,
    asFindings,
  })

export async function runReviewFollowups(db: SupabaseClient, deps: FollowupDeps = {}, gate: HealthGate = OFF_GATE): Promise<FollowupRunSummary> {
  const now = (deps.now ?? (() => new Date()))()
  const summary: FollowupRunSummary = {
    settled: 0,
    discovered: 0,
    dispatched: 0,
    waiting: 0,
    skipped: 0,
    polled: 0,
    pushed: 0,
    noChange: 0,
    timedOut: 0,
    results: [],
  }
  const tally = (row: FollowupRow, o: FollowupOutcome) => {
    summary.results.push({ followupId: row.id, ...o })
    if (o.outcome === 'dispatched') summary.dispatched++
    else if (o.outcome === 'waiting') summary.waiting++
    else if (o.outcome === 'skipped') summary.skipped++
    else if (o.outcome === 'pushed') summary.pushed++
    else if (o.outcome === 'no_change') summary.noChange++
  }

  try {
    summary.settled = await settleVerdicts(db, now)
  } catch (err) {
    log.warn('settling verdicts failed (next tick)', { err: err instanceof Error ? err.message : String(err) })
  }
  // What a person asked for goes first; a follow-up on the same pull request then waits for it.
  await runAsks(db, defaults(deps))
  summary.discovered = await discover(db, now)

  const nowIso = now.toISOString()
  const { data: queued, error: qErr } = await db
    .from('fix_review_followups')
    .select(ROW_COLUMNS)
    .eq('status', 'queued')
    .lte('queued_at', nowIso)
    .order('queued_at', { ascending: true })
    .limit(QUEUE_SCAN)
  if (qErr) throw new Error(`follow-up queue read failed: ${qErr.message}`)
  // One at a time: each dispatch reads today's count the next one must see.
  const startedNow = new Set<string>()
  for (const row of pickFollowupBatch((queued ?? []) as FollowupRow[])) {
    // Stop the line: a Health check that stops follow-ups for this app (the
    // follow-up key was deleted) leaves the row queued instead of failing it.
    const health = await gate.check(row.project_id, 'followups')
    if (health.withhold) {
      summary.healthPaused = (summary.healthPaused ?? 0) + 1
      log.info('review-followup.health_paused', { followupId: row.id, projectId: row.project_id, reason: pauseReason(health) })
      continue
    }
    try {
      const o = await dispatchOne(db, row, deps)
      if (o.outcome === 'dispatched') startedNow.add(row.id)
      tally(row, o)
    } catch (err) {
      // The claim expires after 15 minutes and the row is tried again.
      log.warn('follow-up dispatch failed unexpectedly', { followupId: row.id, err: err instanceof Error ? err.message : String(err) })
    }
  }

  const { data: active, error: aErr } = await db
    .from('fix_review_followups')
    .select(ROW_COLUMNS)
    .in('status', ['dispatched', 'running'])
    // Least recently touched first: every poll writes updated_at, so a row
    // whose cancel keeps failing goes to the back instead of holding a slot.
    .order('updated_at', { ascending: true })
    .limit(POLL_BATCH)
  if (aErr) throw new Error(`active follow-ups read failed: ${aErr.message}`)
  // An agent started this tick is first polled next tick.
  for (const row of ((active ?? []) as FollowupRow[]).filter((r) => !startedNow.has(r.id))) {
    try {
      const o = await pollOne(db, row, deps)
      summary.polled++
      tally(row, o)
      if ((o.outcome === 'pushed' || o.outcome === 'no_change' || o.outcome === 'head_unknown') && row.dispatched_at &&
        now.getTime() - Date.parse(row.dispatched_at) >= FOLLOWUP_RUN_TIMEOUT_MS) summary.timedOut++
    } catch (err) {
      log.warn('follow-up poll failed unexpectedly', { followupId: row.id, err: err instanceof Error ? err.message : String(err) })
    }
  }

  log.info('review-followup.done', { ...summary, results: summary.results.length })
  return summary
}

export async function handler(req: Request): Promise<Response> {
  if (req.method !== 'POST' && req.method !== 'GET') {
    return new Response(JSON.stringify({ ok: false, error: { code: 'METHOD_NOT_ALLOWED' } }), { status: 405 })
  }
  const unauthorized = requireServiceRoleAuth(req)
  if (unauthorized) return unauthorized
  const raw = req.method === 'POST' ? ((await req.json().catch(() => ({}))) as { trigger?: unknown; asksOnly?: unknown }) : {}
  const db = getServiceClient()
  // The console just stored an ask for changes (fix-ask.ts): start it now; the rest keeps its 10-minute tick.
  if (raw?.asksOnly === true) {
    const asks = await runAsks(db, defaults({}))
    return new Response(JSON.stringify({ ok: true, data: { asks: asks.length } }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }
  const cronRun = await startCronRun(db, 'review-followup', raw?.trigger === 'cron' ? 'cron' : 'http')
  try {
    const summary = await runReviewFollowups(db, {}, await createHealthGate(db, 'review-followup'))
    await cronRun.finish({ rowsAffected: summary.dispatched, metadata: { ...summary, results: summary.results.slice(0, 20) } })
    return new Response(JSON.stringify({ ok: true, data: summary }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  } catch (err) {
    await cronRun.fail(err)
    throw err
  }
}

if (typeof Deno !== 'undefined') {
  Deno.serve(withSentry('review-followup', handler))
}
