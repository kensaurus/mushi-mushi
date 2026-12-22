// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * FILE: packages/server/supabase/functions/_shared/agent-adapters.ts
 * PURPOSE: The common interface for CLOUD coding agents that Mushi hands a
 *          fix to and then waits on — plus the one place that turns an
 *          agent outcome (PR opened / failed / finished without a PR) into
 *          fix_attempts + fix_dispatch_jobs + reports writes and the team
 *          notifications. `cursor-webhook`, `agent-status-poll` and
 *          `webhooks-github-indexer` all converge on `applyCloudAgentOutcome`
 *          so the three completion paths cannot drift (or double-notify).
 *
 *          Backends:
 *            cursor_cloud        Cursor Cloud Agents v1 (_shared/cursor-cloud.ts)
 *            github_cloud_agent  GitHub Copilot Agent Tasks (_shared/github-agent-tasks.ts)
 *            anthropic_managed   Anthropic Managed Agents — INTERFACE ONLY.
 *                                The adapter is a typed stub that throws
 *                                `not_implemented`; the beta needs a
 *                                `github_repository` session resource plus
 *                                Standard Webhooks registered in the Console,
 *                                which is a later pass (see the exec plan, C4).
 *
 *          The in-edge `fix-worker` LLM path stays the zero-config default
 *          and never goes through here. A spend-down dispatch names its
 *          Cursor key (`pinnedCursorKeyIdFromDispatch`); the adapter uses
 *          that key and does not resolve the pool again.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { markRouterRunFinished } from './model-router-run.ts'
import { log } from './logger.ts'
import { keyScopeFor, ownerUserColumnReady, projectKeyOwner, withOwnerUserColumn } from './byok-scope.ts'
import { isCursorKeyLimitError } from './spend-down.ts'
import {
  cursorKeyForNewWork,
  markCursorKeyPaid,
  cursorReachBlock,
  cursorTurnKeyIds,
  isCursorKeyRefused,
  resolveCursorApiKey,
  resolveCursorApiKeyWithSource,
  resolveVaultRef,
  type CursorKeyPick,
  type CursorKeySource,
} from './cursor-keys.ts'
import { capsOf, creditsEndFor, poolForModel, storedUsage, type CursorUsage, type KeyCaps } from './cursor-usage.ts'
import { chosenAccountRefusal, legacyKeyFingerprint, payerLabel, payerNameFromRef, withPayerLine } from './cursor-payer.ts'
import { payerNameFields, resolveChosenCursorKey } from './cursor-payer-db.ts'
import { fetchPullRequestCommits, fetchPullRequestFiles, parseGithubRepoUrl, platformGithubTokenFor, prNumberFromUrl, resolveProjectGithubToken } from './github.ts'
import { canonicalPrUrl, classifyPrSubstance, parsePullRequestUrl, type PrChangedFile } from './pr-substance.ts'
import { classifyNoPrSummary, noPrErrorText } from './cloud-agent-no-pr.ts'
import { generateCursorCloudBranchName, validateFixBranchName } from './github-pr.ts'
import { notifyTeamFixEvent } from './team-notify.ts'
import { dispatchPluginEventDetached } from './plugins.ts'
import { enqueueFixReview } from './fix-review-db.ts'
import { moveCombinedReportsToFixing } from './fix-together-fanout.ts'
import { prGainedWork, transferFixPr, type FixPrTransferDb, type PrCommit, type ReportFixPrRow } from './fix-pr-reuse.ts'
import { isOpenFixPr } from './autofix-brakes.ts'
import { applyNoPrVerdict } from './no-pr-verdict.ts'
import { FIX_AGENT_CONTRACT, stripTaskSection } from './fix-agent-contract.ts'
import { withPlainWriting } from './plain-writing.ts'
import { AI_GENERATED_LABEL, withAiGeneratedLine } from './ai-disclosure.ts'
import {
  CursorApiError,
  buildV0WebhookSecret,
  cancelCursorRun,
  createCursorAgentV0,
  createCursorAgentV1,
  cursorWebhookCallbackUrl,
  deterministicCursorAgentId,
  extractCursorBranch,
  extractCursorPrUrl,
  getCursorAgent,
  getCursorRun,
  mapCursorRunStatus,
  preferV0WebhookPath,
} from './cursor-cloud.ts'
import {
  createGithubAgentTask,
  extractGithubTaskError,
  extractGithubTaskHeadRef,
  extractGithubTaskPrUrl,
  getGithubAgentTask,
  mapGithubTaskState,
} from './github-agent-tasks.ts'

const alog = log.child('agent-adapters')

// ─────────────────────────────────────────────────────────────────────────────
// Kinds + allow-lists
// ─────────────────────────────────────────────────────────────────────────────

export type CloudAgentKind = 'cursor_cloud' | 'github_cloud_agent' | 'anthropic_managed'

/** Cloud kinds a project can actually select today (CHECK constraint on
 *  project_settings.autofix_agent). `anthropic_managed` is interface-only. */
export const DISPATCHABLE_CLOUD_AGENTS: ReadonlySet<string> = new Set(['cursor_cloud', 'github_cloud_agent'])

/**
 * `fix_attempts.agent` values written by fix-worker's own LLM path (it opens
 * the PR itself, as a draft; ADR 0047). Kept beside the cloud kinds so the
 * review worker can tell the two apart.
 */
export const FIX_WORKER_AGENTS: ReadonlySet<string> = new Set(['claude_code', 'rest_fix_worker', 'llm'])

export function isDispatchableCloudAgent(agent: string | null | undefined): agent is 'cursor_cloud' | 'github_cloud_agent' {
  return !!agent && DISPATCHABLE_CLOUD_AGENTS.has(agent)
}

/**
 * Agent overrides accepted by POST /v1/admin/fixes/dispatch (`agent` /
 * `agentOverride`). Runnable in the edge fix-worker: claude_code (default LLM
 * path), rest_worker / rest_fix_worker / llm (aliases of it), cursor_cloud,
 * github_cloud_agent. Orchestrator-only (codex, mcp) are accepted so the
 * worker can stamp an actionable `skipped_unsupported_agent` receipt instead
 * of the route silently swapping the choice. 'auto' = project default.
 */
export const ALLOWED_AGENT_OVERRIDES = [
  'claude_code',
  'codex',
  'auto',
  'rest_worker',
  'rest_fix_worker',
  'llm',
  'mcp',
  'cursor_cloud',
  'github_cloud_agent',
] as const

export type AllowedAgentOverride = (typeof ALLOWED_AGENT_OVERRIDES)[number]

export type AgentOverrideValidation =
  | { ok: true; agent: AllowedAgentOverride | null }
  | { ok: false; code: 'UNSUPPORTED_AGENT'; message: string }

/**
 * Validate the caller's agent choice. Absent ⇒ `{ ok: true, agent: null }`
 * (project default). Unknown ⇒ a 400-shaped error instead of the old silent
 * null (which downgraded `mushi fix --agent cursor_cloud` without a word).
 */
export function validateAgentOverride(raw: unknown): AgentOverrideValidation {
  if (raw === undefined || raw === null || raw === '') return { ok: true, agent: null }
  if (typeof raw !== 'string') {
    return { ok: false, code: 'UNSUPPORTED_AGENT', message: 'agent must be a string' }
  }
  if ((ALLOWED_AGENT_OVERRIDES as readonly string[]).includes(raw)) {
    return { ok: true, agent: raw as AllowedAgentOverride }
  }
  return {
    ok: false,
    code: 'UNSUPPORTED_AGENT',
    message: `agent "${raw}" is not supported. Allowed: ${ALLOWED_AGENT_OVERRIDES.join(', ')}.`,
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Adapter contract
// ─────────────────────────────────────────────────────────────────────────────

/** Subset of a fix_attempts row the adapters read. */
export interface FixAttemptRow {
  id: string
  project_id: string
  report_id: string
  agent: string
  status: string
  pr_url: string | null
  branch_name?: string | null
  cursor_agent_id?: string | null
  cursor_run_id?: string | null
  github_task_id?: string | null
  github_task_url?: string | null
  external_agent_ref?: Record<string, unknown> | null
  started_at?: string | null
}

export interface CloudDispatchInput {
  db: SupabaseClient
  projectId: string
  reportId: string
  dispatchId: string
  attemptId: string
  /** `https://github.com/owner/repo` */
  repoUrl: string
  baseRef: string
  /** Fully composed prompt (see buildCloudAgentPrompt). */
  prompt: string
  /** Branch the agent is asked to push to (recorded for the indexer fallback). */
  branchName?: string
  /** Optional model override (Cursor model id / GitHub model slug). */
  model?: string
  /** Short label for vendor dashboards. */
  name?: string
  /**
   * Spend-down already chose this `byok_keys` id. The Cursor adapter uses it
   * instead of resolving the pool: the pool still returns a quota-held row
   * after its cooldown, which would bill the key spend-down skipped.
   */
  pinnedCursorKeyId?: string
  /** The person confirmed this saved Cursor account. It pays, or the dispatch fails. */
  chosenCursorKeyId?: string
  /**
   * false = branch-only: the agent pushes a branch and Cursor opens no pull
   * request (`mushi fix --no-auto-pr`, or the app's `cursor_auto_create_pr`).
   * Default true. Cursor only; GitHub's agent always opens a draft.
   */
  autoCreatePR?: boolean
}

/**
 * The `byok_keys` id spend-down stored on the dispatch (`spend_down_key_id`),
 * or undefined when this dispatch did not name one. fix-worker passes the
 * result as `pinnedCursorKeyId`. A blank or non-string value is not a pin.
 */
export function pinnedCursorKeyIdFromDispatch(metadata: unknown): string | undefined {
  if (!metadata || typeof metadata !== 'object') return undefined
  const id = (metadata as { spend_down_key_id?: unknown }).spend_down_key_id
  return typeof id === 'string' && id.length > 0 ? id : undefined
}

export interface CloudDispatchResult {
  externalAgentId: string
  externalRunId?: string
  statusUrl?: string
  prUrl?: string | null
  /** Vendor-specific extras persisted verbatim into fix_attempts.external_agent_ref. */
  ref?: Record<string, unknown>
}

export interface CloudPollInput {
  db: SupabaseClient
  projectId: string
  attempt: FixAttemptRow
}

export interface CloudPollResult {
  status: 'working' | 'completed' | 'failed' | 'cancelled'
  prUrl?: string | null
  branch?: string | null
  summary?: string
  error?: string
  /** Ids learned while polling (e.g. a v0 agent's latestRunId) to persist. */
  ref?: Record<string, unknown>
}

export interface CloudAgentAdapter {
  kind: CloudAgentKind
  dispatch(input: CloudDispatchInput): Promise<CloudDispatchResult>
  poll(input: CloudPollInput): Promise<CloudPollResult>
}

export class CloudAgentNotImplementedError extends Error {
  readonly code = 'not_implemented' as const
  constructor(kind: CloudAgentKind, detail: string) {
    super(`not_implemented: ${kind} — ${detail}`)
    this.name = 'CloudAgentNotImplementedError'
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Credentials
// ─────────────────────────────────────────────────────────────────────────────

// The key order lives in cursor-keys.ts (the health probe reads it too).
export { cursorKeyForNewWork, cursorReachBlock, resolveCursorApiKey, resolveCursorApiKeyWithSource }

/**
 * How long a Cursor key Cursor refused for its plan's usage limit is skipped
 * for NEW agents (`byok_keys.exhausted_until`). Runs it already started keep
 * polling with it. On 2026-10-24 three accounts were run to their limits one
 * after another; the used-up key stayed first and the next one idled.
 */
const CURSOR_KEY_EXHAUSTED_MS = 6 * 3_600_000

/**
 * The Cursor key spend-down named, when this project may use it. Null when
 * the row is missing, not Cursor, not active, used up, out of scope, or has
 * no secret — the caller must not fall back to the pool, which would bill
 * the quota-held key spend-down skipped.
 */
async function cursorKeyPinned(
  db: SupabaseClient,
  projectId: string,
  keyId: string,
): Promise<CursorKeyPick | null> {
  const ready = await ownerUserColumnReady(db)
  const { data, error } = await db
    .from('byok_keys')
    .select(withOwnerUserColumn('id, provider_slug, project_id, organization_id, status, vault_secret_id, exhausted_until, label', ready))
    .eq('id', keyId)
    .maybeSingle()
  const row = data as {
    id: string
    provider_slug: string
    project_id: string | null
    organization_id: string | null
    owner_user_id?: string | null
    status: string
    vault_secret_id: string | null
    exhausted_until?: string | null
    label?: string | null
  } | null
  if (error || !row || row.provider_slug !== 'cursor' || row.status !== 'active') return null
  if (row.exhausted_until && Date.parse(row.exhausted_until) > Date.now()) return null
  const owner = await projectKeyOwner(db, projectId)
  if (!keyScopeFor(row, owner)) return null
  const secret = await resolveVaultRef(db, row.vault_secret_id ? `vault://${row.vault_secret_id}` : null)
  if (!secret) return null
  return { key: secret, keyId: row.id, source: 'pool', label: row.label ?? null }
}

/**
 * How long a key Cursor refused for its usage limit rests. A first refusal
 * rests 6 hours (it may be a short spike). Refused again within a day of the
 * last rest, the plan's allowance is spent: with a known renewal date
 * (`credits_expire_at`, set in Settings → AI keys → spend-down) it rests until
 * then, instead of failing every 6 hours until the month turns (2026-10-31:
 * the kensaurus key was 100% used until Nov 19).
 *
 * @internal Exported for tests only.
 */
export function cursorKeyRestUntil(now: number, previousRestUntil: string | null | undefined, renewsAt: string | null | undefined): Date {
  const short = new Date(now + CURSOR_KEY_EXHAUSTED_MS)
  const previous = previousRestUntil ? Date.parse(previousRestUntil) : NaN
  const renews = renewsAt ? Date.parse(renewsAt) : NaN
  const refusedAgain = Number.isFinite(previous) && now - previous < 24 * 3_600_000
  return refusedAgain && Number.isFinite(renews) && renews > short.getTime() ? new Date(renews) : short
}

/**
 * Cursor refused a model its plan bills to the other pool (Claude, GPT, Gemini…) while the Cursor
 * pool (Composer, Grok…) is still under its cap: only the other pool is spent. 2026-12-19: kensaurus
 * read 83% Cursor, 100% others, and the whole key rested until its reset, so 17% that Grok 4.7
 * could have used was lost. Then only the other pool is marked full; keyRoom keeps other-pool
 * models off the key and Cursor-pool models go on using it.
 *
 * @internal Exported for tests only.
 */
export function onlyOtherPoolSpent(model: string | null | undefined, usage: CursorUsage | null, caps: KeyCaps): boolean {
  if (!model || !usage) return false
  if (poolForModel(model, usage) !== 'other') return false
  const first = usage.first ?? null
  return first !== null && first < caps.first
}

/** Mark a key used up for new agents (Cursor refused it for its usage limit), or only its other pool (onlyOtherPoolSpent). */
export async function markCursorKeyExhausted(db: SupabaseClient, keyId: string, reason: string, model?: string | null): Promise<void> {
  // ADR 0109: with no renewal date typed in, the account's own reset from its meter.
  let res = await db.from('byok_keys').select('exhausted_until, credits_expire_at, usage_reading, usage_cap_first, usage_cap_other').eq('id', keyId).maybeSingle()
  if (res.error) res = await db.from('byok_keys').select('exhausted_until, credits_expire_at').eq('id', keyId).maybeSingle()
  const row = (res.data ?? {}) as { exhausted_until?: string | null; credits_expire_at?: string | null; usage_reading?: unknown; usage_cap_first?: unknown; usage_cap_other?: unknown }
  const usage = storedUsage(row.usage_reading)
  if (onlyOtherPoolSpent(model, usage, capsOf(row))) {
    const { error } = await db
      .from('byok_keys')
      .update({ usage_reading: { ...usage, other: 100 }, last_error: reason.slice(0, 500) })
      .eq('id', keyId)
    if (error) alog.warn('Cursor key other pool not marked full', { keyId, err: error.message })
    return
  }
  const until = cursorKeyRestUntil(Date.now(), row.exhausted_until, creditsEndFor(row.credits_expire_at, storedUsage(row.usage_reading)))
  const { error } = await db
    .from('byok_keys')
    .update({ exhausted_until: until.toISOString(), last_error: reason.slice(0, 500) })
    .eq('id', keyId)
  if (error) alog.warn('Cursor key not marked used up', { keyId, err: error.message })
}

/** The key that started this attempt's run (recorded on it), else the app's current first key. */
async function markRunKeyExhausted(db: SupabaseClient, target: CloudAgentOutcomeTarget, reason: string): Promise<void> {
  const { data } = await db.from('fix_attempts').select('external_agent_ref').eq('id', target.attemptId).maybeSingle()
  const recorded = ((data as { external_agent_ref?: { key_id?: unknown } } | null)?.external_agent_ref?.key_id)
  const keyId = typeof recorded === 'string' && recorded ? recorded : (await resolveCursorApiKeyWithSource(db, target.projectId))?.keyId
  if (keyId) await markCursorKeyExhausted(db, keyId, reason)
}

/**
 * The key a run was started with (recorded on the attempt), else the
 * resolver's pick. A run that recorded Cursor refusing the app's Integrations
 * key (`legacy_key_refused`), or that ran on a pool or server key, is never
 * read back with the Integrations key: that key cannot see the run, and a
 * refused one answers 401 on every poll.
 * @internal Exported for tests.
 */
export async function cursorKeyForRun(db: SupabaseClient, projectId: string, ref: unknown): Promise<string | null> {
  const r = (ref ?? {}) as { key_id?: unknown; key_source?: unknown; legacy_key_refused?: unknown }
  if (typeof r.key_id === 'string' && r.key_id) {
    const { data } = await db.from('byok_keys').select('vault_secret_id, provider_slug').eq('id', r.key_id).maybeSingle()
    const row = data as { vault_secret_id?: string | null; provider_slug?: string } | null
    if (row?.provider_slug === 'cursor' && row.vault_secret_id) {
      const key = await resolveVaultRef(db, `vault://${row.vault_secret_id}`)
      if (key) return key
    }
  }
  const skipLegacy = r.legacy_key_refused === true || r.key_source === 'pool' || r.key_source === 'env'
  return (await resolveCursorApiKeyWithSource(db, projectId, { skipLegacy }))?.key ?? null
}

/**
 * GitHub USER-TO-SERVER token for Agent Tasks: `project_settings.
 * github_user_token_ref` (vault ref; column added by a sibling migration —
 * a missing column is treated as "not configured") → env `GITHUB_TOKEN`.
 * Installation tokens from resolveProjectGithubToken are deliberately NOT
 * consulted: the Agent Tasks API rejects them.
 */
export async function resolveGithubUserToken(db: SupabaseClient, projectId: string): Promise<string | null> {
  const { data, error } = await db
    .from('project_settings')
    .select('github_user_token_ref')
    .eq('project_id', projectId)
    .maybeSingle()
  if (error) {
    alog.warn('github_user_token_ref not readable (column missing?) — falling back to GITHUB_TOKEN', {
      projectId,
      error: error.message,
    })
  } else {
    const ref = (data as { github_user_token_ref?: string | null } | null)?.github_user_token_ref ?? null
    const token = await resolveVaultRef(db, ref)
    if (token) return token
  }
  return typeof Deno !== 'undefined' ? platformGithubTokenFor(db, projectId) : null
}

// ─────────────────────────────────────────────────────────────────────────────
// Prompt + branch conventions shared by every cloud backend
// ─────────────────────────────────────────────────────────────────────────────

export interface CloudAgentPromptContext {
  reportId: string
  repoOwner: string
  repoName: string
  baseRef: string
  branchName: string
  /** 'cursor_cloud' | 'github_cloud_agent' — only changes the wording. */
  kind: CloudAgentKind
  /**
   * The bug's pull request that is still open (fix-pr-reuse.ts
   * pickReusableFixPr). The agent is asked to push to its branch instead of
   * opening another; if it opens one anyway, the older PR is closed with a
   * link to the new one (fix-supersede.ts).
   */
  existingPr?: { number: number; url: string; branch: string } | null
  /**
   * false = branch-only (CloudDispatchInput.autoCreatePR): the prompt asks for
   * a pushed branch and no pull request. Default true.
   */
  autoCreatePR?: boolean
}

/**
 * Wrap the fix-worker's user prompt (same bug report / RAG / inventory
 * context the in-edge path builds) with the instructions a repo-level agent
 * needs and the LLM-only path never had: branch + base ref, the DRAFT PR
 * requirement (Cursor has no draft flag; Copilot opens drafts by default but
 * we still say it), the PR title convention that webhooks-github-indexer and
 * the console rely on, and the "do not merge" rule.
 */
export function buildCloudAgentPrompt(basePrompt: string, ctx: CloudAgentPromptContext): string {
  const agentLabel = ctx.kind === 'github_cloud_agent' ? 'GitHub Copilot cloud agent' : 'Cursor Cloud Agent'
  const pr = ctx.existingPr ?? null
  const step1 = pr
    ? `1. This bug already has an open draft pull request: #${pr.number} (${pr.url}) on the branch \`${pr.branch}\`. Check out \`${pr.branch}\`, bring it up to date with \`${ctx.baseRef}\`, and push your commits there so they land on #${pr.number}. Do not open a second pull request for this bug. If the platform forces its own branch name, keep \`MUSHI-${ctx.reportId}\` in it.`
    : `1. Start from \`${ctx.baseRef}\`. Create the branch \`${ctx.branchName}\` and push your commits there (if the platform forces its own branch name, keep \`MUSHI-${ctx.reportId}\` in it).`
  const branchOnly = ctx.autoCreatePR === false
  const step3 = branchOnly
    ? pr
      ? `3. Do not open a pull request and do not edit #${pr.number}: this run is branch-only. Push your commits to \`${pr.branch}\` and stop. Put the line \`Mushi report: ${ctx.reportId}\` in your last commit message, then say what broke and what you changed in your final message, with the evidence footer.`
      : `3. Do not open a pull request: this run is branch-only, and a person opens it. Push your commits to \`${ctx.branchName}\` and stop. Put the line \`Mushi report: ${ctx.reportId}\` in your last commit message, then say what broke and what you changed in your final message, with the evidence footer.`
    : pr
    ? `3. Keep #${pr.number} a DRAFT against \`${ctx.baseRef}\`. Rewrite its description: keep the line \`Mushi report: ${ctx.reportId}\`, then say what broke, what you changed, and paste the evidence footer.`
    : `3. Open the pull request as a DRAFT against \`${ctx.baseRef}\`. Title it \`fix: <short summary> (MUSHI-${ctx.reportId})\`. In the description put the line \`Mushi report: ${ctx.reportId}\`, then say what broke, what you changed, and paste the evidence footer.`
  // The LLM fix path's own task ("output a structured fix plan") is not this
  // agent's: it gets the shared contract instead (fix-agent-contract.ts).
  // The output format (the contract's evidence footer and verdict line)
  // stays the last instruction; the shared writing rules go right before
  // it (ADR 0084).
  return `${withPlainWriting(`${stripTaskSection(basePrompt)}

## Cloud agent instructions (${agentLabel})
You have the full repository \`${ctx.repoOwner}/${ctx.repoName}\` checked out. The "Relevant Code" above is a retrieval hint, not a boundary: read whatever you need.

${step1}
2. Fix it as described under "How to fix it" below.
${step3}
4. Never merge, never force-push, never touch secrets or CI credentials. A person can read every line before it merges.
5. If you cannot find the cause, do NOT open a pull request. Finish the run without one, with the verdict line described below, and say what you checked and what to look at next. A pull request that only adds notes, markdown or TODO comments is not a fix: Mushi Mushi flags it as needs-investigation and leaves the report open.`)}

${FIX_AGENT_CONTRACT}

Mushi Mushi reads the verdict line to decide whether to run an agent on this report again. Leave it out if none fits.`
}

/** Branch the agent is asked to use; the Cursor helper owns the prefix/validation rules. */
export function cloudAgentBranchName(kind: CloudAgentKind, reportId: string, category?: string | null): string {
  const cursorName = generateCursorCloudBranchName(reportId, category)
  if (kind === 'cursor_cloud') return cursorName
  const name = cursorName.replace(/-cursor-cloud$/, kind === 'github_cloud_agent' ? '-github-agent' : '-managed-agent')
  validateFixBranchName(name)
  return name
}

/** `<prefix>/MUSHI-<uuid>-<suffix>` ⇒ { reportId, kind } for head-ref matching. */
export const MUSHI_CLOUD_BRANCH_RE =
  /MUSHI-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-(cursor-cloud|github-agent|managed-agent)/i

export function parseCloudAgentBranchRef(headRef: string | null | undefined): { reportId: string; kind: CloudAgentKind } | null {
  if (!headRef) return null
  const m = MUSHI_CLOUD_BRANCH_RE.exec(headRef)
  if (!m) return null
  const kind: CloudAgentKind = m[2].toLowerCase() === 'github-agent'
    ? 'github_cloud_agent'
    : m[2].toLowerCase() === 'managed-agent'
      ? 'anthropic_managed'
      : 'cursor_cloud'
  return { reportId: m[1].toLowerCase(), kind }
}

// ─────────────────────────────────────────────────────────────────────────────
// cursor_cloud
// ─────────────────────────────────────────────────────────────────────────────

const cursorAdapter: CloudAgentAdapter = {
  kind: 'cursor_cloud',

  async dispatch(input) {
    // A spend-down run names its key. Do not resolve the pool: that still
    // returns a quota-held row, and the call would be billed to the key
    // spend-down skipped.
    const pinned = input.pinnedCursorKeyId
      ? await cursorKeyPinned(input.db, input.projectId, input.pinnedCursorKeyId)
      : null
    if (input.pinnedCursorKeyId && !pinned) {
      throw new Error('Spend-down Cursor key is not usable for this app.')
    }
    // A person chose who pays (#1417): that account, or the fix does not start. Never another one.
    const chosenId = input.pinnedCursorKeyId ? undefined : input.chosenCursorKeyId
    const chosen = chosenId ? await resolveChosenCursorKey(input.db, input.projectId, chosenId, { repoUrl: input.repoUrl, model: input.model ?? null }) : null
    if (chosen && !chosen.ok) throw new Error(chosenAccountRefusal(chosen.message))
    const picked = pinned ?? chosen?.key ?? (await cursorKeyForNewWork(input.db, input.projectId, { repoUrl: input.repoUrl, model: input.model ?? null }))
    if (!picked?.key) {
      if (!pinned && (await cursorTurnKeyIds(input.db, input.projectId)).length) {
        throw new Error(chosenAccountRefusal("none of the accounts that take turns on this app's fixes can pay right now."))
      }
      // Keys exist, but none whose account reaches this repo: say that, not "not configured".
      const block = input.pinnedCursorKeyId ? null : await cursorReachBlock(input.db, input.projectId, input.repoUrl).catch(() => null)
      if (block) throw new Error(block)
      throw new Error(
        'Cursor API key not configured. Add a crsr_… key under Settings → Integrations → Cursor Cloud (or BYOK provider "cursor").',
      )
    }
    // A key Cursor refuses for its usage limit is marked used up and the same
    // dispatch goes once more on the next key, so nothing waits for a retry.
    // A pinned spend-down key does not swap here: the pool's next key can be
    // the quota-held row this run was started to avoid. The throw fails this
    // dispatch. The next spend-down tick sees exhausted_until, pins the
    // following key, and picks the report up again
    // (reportsToRetryAfterKeyLimit). A pin that is already unusable throws
    // before Cursor; that message is the same retry.
    //
    // The app's Integrations key comes before the shared pool (ADR 0023). When
    // Cursor refuses it (401/403: revoked or deleted), the dispatch goes again
    // at once on the pool without it, instead of failing every fix on a dead
    // key (2026-12-02: two apps' Integrations keys answered 401). App-scoped
    // pool keys still come first; they never reach this branch.
    let key = picked
    let legacyRefused = false
    let limitSwaps = 0
    const payerRef = async () => ({
      ...cursorPayerRef(key, legacyRefused),
      // The Integrations vault name stays the same when the key is replaced, so a later comment
      // matches this fingerprint of the key that paid, never the name alone.
      ...(key.source === 'legacy' ? { legacy_key_sha256: await legacyKeyFingerprint(key.key) } : {}),
      ...(await payerNameFields(input.db, key.keyId)),
      ...(chosen ? { key_chosen: true as const } : {}),
    })
    for (;;) {
      try {
        const result = await cursorDispatchWithKey(input, { apiKey: key.key })
        await markCursorKeyPaid(input.db, key.keyId)
        // The run is polled and cancelled with the key that started it, and
        // the attempt says which key paid.
        return { ...result, ref: { ...(result.ref ?? {}), ...(await payerRef()) } }
      } catch (err) {
        // A failed dispatch still says which key Cursor answered for, so the
        // failed attempt records it too (fix-worker reads cursorPayerOfError).
        attachCursorPayer(err, await payerRef())
        const message = err instanceof Error ? err.message : String(err)
        if (chosen) {
          // A person chose who pays: never another key. Plain words, and not Cursor's limit text,
          // which spend-down would send again on another key.
          const limited = isCursorKeyLimitError(message)
          if (limited && key.keyId) await markCursorKeyExhausted(input.db, key.keyId, message, input.model ?? null)
          if (!limited && !isCursorKeyRefused(err)) throw err
          const refusal = new Error(chosenAccountRefusal(`${payerLabel(key.label)} ${limited ? 'is out of usage.' : 'was refused by Cursor.'}`))
          attachCursorPayer(refusal, await payerRef())
          throw refusal
        }
        if (key.source === 'legacy' && !legacyRefused && isCursorKeyRefused(err)) {
          legacyRefused = true
          const next = await cursorKeyForNewWork(input.db, input.projectId, { repoUrl: input.repoUrl, model: input.model ?? null, skipLegacy: true })
          if (!next?.key) throw err
          alog.warn("Cursor refused the app's Integrations key; dispatching on the pool", {
            status: (err as { status?: number }).status,
            next: next.keyId,
          })
          key = next
          continue
        }
        if (!key.keyId || !isCursorKeyLimitError(message)) throw err
        await markCursorKeyExhausted(input.db, key.keyId, message, input.model ?? null)
        if (input.pinnedCursorKeyId) throw err
        const next = limitSwaps++ === 0
          ? await cursorKeyForNewWork(input.db, input.projectId, { repoUrl: input.repoUrl, model: input.model ?? null, skipLegacy: legacyRefused })
          : null
        if (!next?.key || next.keyId === key.keyId) throw err
        alog.info('Cursor key used up; dispatching on the next key', { usedUp: key.keyId, next: next.keyId })
        key = next
      }
    }
  },

  async poll({ db, projectId, attempt }) {
    const apiKey = await cursorKeyForRun(db, projectId, attempt.external_agent_ref)
    if (!apiKey) return { status: 'working', error: 'Cursor API key not configured' }
    return cursorPollWithKey(db, attempt, { apiKey })
  },
}

/**
 * What a Cursor attempt records about the key that paid
 * (`fix_attempts.external_agent_ref`): its `byok_keys` id (null for the
 * Integrations key and the env key) and where it came from. Poll and cancel
 * read `key_id`; the console and audits read both.
 * @internal Exported for tests.
 */
export function cursorPayerRef(
  key: Pick<CursorKeyPick, 'keyId' | 'source'>,
  legacyRefused = false,
): { key_id: string | null; key_source: CursorKeySource; legacy_key_refused?: true } {
  return { key_id: key.keyId, key_source: key.source, ...(legacyRefused ? { legacy_key_refused: true as const } : {}) }
}

export type CursorPayerRef = ReturnType<typeof cursorPayerRef>

const PAYER = Symbol.for('mushi.cursorPayer')

function attachCursorPayer(err: unknown, payer: CursorPayerRef): void {
  if (err && typeof err === 'object') (err as Record<symbol, unknown>)[PAYER] = payer
}

/**
 * The key a failed Cursor dispatch was sent with (attached by the adapter),
 * or null when the error did not come from a Cursor call. fix-worker stores
 * it on the failed attempt, so "which account paid" reads back on failures.
 */
export function cursorPayerOfError(err: unknown): CursorPayerRef | null {
  if (!err || typeof err !== 'object') return null
  const payer = (err as Record<symbol, unknown>)[PAYER]
  return payer && typeof payer === 'object' ? (payer as CursorPayerRef) : null
}

/** Marks a branch-only run on the attempt, so its finish without a PR is read as the expected result. */
function branchOnlyRef(input: Pick<CloudDispatchInput, 'autoCreatePR'>): { auto_create_pr?: false } {
  return input.autoCreatePR === false ? { auto_create_pr: false } : {}
}

async function cursorDispatchWithKey(input: CloudDispatchInput, client: { apiKey: string }): Promise<CloudDispatchResult> {

  if (preferV0WebhookPath()) {
    // v0: the only API that pushes a completion webhook back to us today.
    const secret = await buildV0WebhookSecret(input.projectId)
    const created = await createCursorAgentV0(client, {
      prompt: input.prompt,
      repoUrl: input.repoUrl,
      ref: input.baseRef,
      branchName: input.branchName,
      model: input.model,
      autoCreatePr: input.autoCreatePR ?? true,
      webhook: { url: cursorWebhookCallbackUrl(input.projectId), secret },
    })
    return {
      externalAgentId: created.id,
      statusUrl: created.target?.url,
      prUrl: created.target?.prUrl ?? null,
      ref: { api: 'v0', webhook: true, ...branchOnlyRef(input) },
    }
  }

  const agentId = await deterministicCursorAgentId(input.dispatchId)
  try {
    // Cursor v1 refuses envVars together with a client-chosen agentId
    // (400 validation_error, 2026-10-03). The deterministic agentId is what
    // keeps a retried dispatch from starting a second agent, so the ids the
    // agent needs travel in the prompt instead; none of them is a secret.
    const created = await createCursorAgentV1(client, {
      prompt: `${input.prompt}

Mushi Mushi ids for this fix: project ${input.projectId}, report ${input.reportId}, fix attempt ${input.attemptId}.`,
      repoUrl: input.repoUrl,
      startingRef: input.baseRef,
      agentId,
      name: input.name ?? `Mushi Mushi fix ${input.reportId.slice(0, 8)}`,
      model: input.model,
      autoCreatePR: input.autoCreatePR ?? true,
      skipReviewerRequest: true,
    })
    return {
      externalAgentId: created.agent.id,
      externalRunId: created.run.id,
      statusUrl: created.agent.url,
      prUrl: extractCursorPrUrl(created.run),
      ref: { api: 'v1', runStatus: created.run.status, ...branchOnlyRef(input) },
    }
  } catch (err) {
    // Same dispatchId re-POSTed (sweeper re-invoke, lost response):
    // Cursor already has this agent. Recover its run id instead of failing.
    if (err instanceof CursorApiError && err.status === 409 && err.code === 'agent_id_conflict') {
      alog.info('Cursor agent already exists for dispatch — reusing', { dispatchId: input.dispatchId, agentId })
      const existing = await getCursorAgent(client, agentId)
      return {
        externalAgentId: existing.id,
        externalRunId: existing.latestRunId,
        statusUrl: existing.url,
        prUrl: null,
        ref: { api: 'v1', reused: true, ...branchOnlyRef(input) },
      }
    }
    throw err
  }
}

async function cursorPollWithKey(db: SupabaseClient, attempt: CloudPollInput['attempt'], client: { apiKey: string }): Promise<CloudPollResult> {
  const agentId = attempt.cursor_agent_id
  if (!agentId) return { status: 'failed', error: 'fix_attempts.cursor_agent_id is empty' }

  let runId = attempt.cursor_run_id ?? null
  const learned: Record<string, unknown> = {}
  if (!runId) {
    // v0-created agents carry no run id; the v1 agent resource exposes it.
    const agent = await getCursorAgent(client, agentId)
    runId = agent.latestRunId ?? null
    if (!runId) return { status: 'working' }
    learned.cursor_run_id = runId
  }
  const run = await getCursorRun(client, agentId, runId)
  const status = mapCursorRunStatus(run.status)
  return {
    status,
    prUrl: extractCursorPrUrl(run),
    branch: extractCursorBranch(run),
    summary: typeof run.result === 'string' ? run.result.slice(0, 2000) : undefined,
    error: status === 'failed' ? `Cursor run ${run.status}` : undefined,
    ref: { ...learned, runStatus: run.status, durationMs: run.durationMs ?? null },
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// github_cloud_agent
// ─────────────────────────────────────────────────────────────────────────────

const githubAdapter: CloudAgentAdapter = {
  kind: 'github_cloud_agent',

  async dispatch(input) {
    const token = await resolveGithubUserToken(input.db, input.projectId)
    if (!token) {
      throw new Error(
        'GitHub cloud agent needs a user-to-server token. Store a fine-grained PAT with "Agent tasks" (read+write), Contents and Pull requests as project_settings.github_user_token_ref (vault) or set GITHUB_TOKEN. Installation tokens are rejected by the Agent Tasks API.',
      )
    }
    const repo = parseGithubRepoUrl(input.repoUrl)
    if (!repo) throw new Error(`GitHub cloud agent: cannot parse repo URL "${input.repoUrl}"`)
    const task = await createGithubAgentTask(
      { token },
      {
        owner: repo.owner,
        repo: repo.repo,
        prompt: input.prompt,
        baseRef: input.baseRef,
        model: input.model,
        createPullRequest: true,
      },
    )
    return {
      externalAgentId: task.id,
      statusUrl: task.html_url,
      prUrl: extractGithubTaskPrUrl(task),
      ref: { api: 'agent-tasks/2026-03-10', state: task.state, owner: repo.owner, repo: repo.repo },
    }
  },

  async poll({ db, projectId, attempt }) {
    const token = await resolveGithubUserToken(db, projectId)
    if (!token) return { status: 'working', error: 'GitHub user token not configured' }
    const taskId = attempt.github_task_id
    if (!taskId) return { status: 'failed', error: 'fix_attempts.github_task_id is empty' }
    const ref = (attempt.external_agent_ref ?? {}) as { owner?: unknown; repo?: unknown }
    const owner = typeof ref.owner === 'string' ? ref.owner : undefined
    const repoName = typeof ref.repo === 'string' ? ref.repo : undefined
    const task = await getGithubAgentTask({ token }, { taskId, owner, repo: repoName })
    const status = mapGithubTaskState(task.state)
    return {
      status,
      prUrl: extractGithubTaskPrUrl(task),
      branch: extractGithubTaskHeadRef(task),
      error: status === 'failed' ? (extractGithubTaskError(task) ?? `GitHub agent task ${task.state}`) : undefined,
      ref: { state: task.state, sessionCount: task.session_count ?? null },
    }
  },
}

// ─────────────────────────────────────────────────────────────────────────────
// anthropic_managed — interface only
// ─────────────────────────────────────────────────────────────────────────────

const anthropicManagedAdapter: CloudAgentAdapter = {
  kind: 'anthropic_managed',
  dispatch() {
    return Promise.reject(
      new CloudAgentNotImplementedError(
        'anthropic_managed',
        'Anthropic Managed Agents (beta managed-agents-2026-04-01) is designed into this interface but not built: it needs a github_repository session resource + Console-registered Standard Webhooks. Pick cursor_cloud or github_cloud_agent.',
      ),
    )
  },
  poll() {
    return Promise.reject(new CloudAgentNotImplementedError('anthropic_managed', 'no poll endpoint wired'))
  },
}

const REGISTRY: Record<CloudAgentKind, CloudAgentAdapter> = {
  cursor_cloud: cursorAdapter,
  github_cloud_agent: githubAdapter,
  anthropic_managed: anthropicManagedAdapter,
}

export function getCloudAgentAdapter(kind: string): CloudAgentAdapter {
  const adapter = REGISTRY[kind as CloudAgentKind]
  if (!adapter) throw new Error(`Unknown cloud agent kind "${kind}"`)
  return adapter
}

// ─────────────────────────────────────────────────────────────────────────────
// Outcome application — the single completion path
// ─────────────────────────────────────────────────────────────────────────────

export type CloudAgentOutcome =
  | {
      kind: 'pr_opened'
      prUrl: string
      branch?: string | null
      summary?: string | null
      /**
       * True when the vendor says the agent run is over (poll `completed`,
       * Cursor FINISHED), so the PR's files are final. A `pull_request.opened`
       * delivery or a PR seen at dispatch time leaves it unset: the GitHub
       * Copilot agent opens its draft PR before it pushes anything.
       */
      agentFinished?: boolean
    }
  | {
      kind: 'completed_no_pr'
      summary?: string | null
      /** The branch the run pushed, when the vendor says (a branch-only run's result). */
      branch?: string | null
    }
  | { kind: 'failed'; error: string; failureCategory?: string | null }

export interface CloudAgentOutcomeTarget {
  attemptId: string
  projectId: string
  reportId: string
  agent: string
  /**
   * The PR already attached to this still-open attempt while the agent was
   * working (fix_attempts.pr_url). A final "finished without a PR" then means
   * "finished, and that PR is the result", so it is judged, not dropped.
   */
  pendingPrUrl?: string | null
}

export interface CloudAgentOutcomeResult {
  applied: boolean
  reason?: 'already_has_pr' | 'pr_url_conflict' | 'not_open' | 'update_failed' | 'invalid_pr_url' | 'pr_unread'
  /** The PR only adds notes (markdown / TODO comments), or the finished
   *  agent's PR changes nothing: the attempt is flagged needs-investigation
   *  and the report is NOT moved to fixing. */
  needsInvestigation?: true
  /** The agent is still working and its PR has no code change yet: the PR
   *  is attached, the attempt stays open, and the verdict waits for the
   *  agent to finish (agent-status-poll / cursor-webhook). */
  awaitingChanges?: true
}

/** What Mushi could read of a cloud agent's PR before trusting it. */
export type CloudPrInspection =
  | { kind: 'read'; files: PrChangedFile[]; complete: boolean }
  | { kind: 'unread'; reason: string }

export interface CloudAgentOutcomeDeps {
  /** Reads the PR's changed files; injectable for tests. */
  inspectPr?: (db: SupabaseClient, projectId: string, prUrl: string) => Promise<CloudPrInspection>
  /** Moves the PR from an older attempt of the same report; injectable for tests. */
  takeOverPr?: (db: SupabaseClient, target: CloudAgentOutcomeTarget, prUrl: string) => Promise<void>
  /** The open PR this run was told to push to, when it did; injectable for tests. */
  continuedPr?: (db: SupabaseClient, target: CloudAgentOutcomeTarget) => Promise<ContinuedPr>
  /** Closes the report's older open PRs; injectable for tests. */
  supersede?: (db: SupabaseClient, target: CloudAgentOutcomeTarget, prUrl: string) => Promise<void>
  /** Marks the PR AI-generated (label and first line); injectable for tests. */
  disclose?: (db: SupabaseClient, target: CloudAgentOutcomeTarget, prUrl: string) => Promise<void>
}

/**
 * When another attempt of the SAME report holds `prUrl` (a retry pushed to
 * the bug's open PR), move the PR to `target` (fix-pr-reuse.ts
 * transferFixPr). An attempt of another report keeps it: the claim below
 * then hits the unique index and is skipped, as before.
 * @internal Exported for unit tests; applyCloudAgentOutcome calls it.
 */
export async function takeOverPrFromSameReport(db: SupabaseClient, target: CloudAgentOutcomeTarget, prUrl: string): Promise<void> {
  const { data } = await db
    .from('fix_attempts')
    .select('id, project_id, report_id, created_at')
    .eq('pr_url', prUrl)
    .neq('id', target.attemptId)
    .is('combined_into', null)
    .limit(1)
    .maybeSingle()
  const holder = data as { id: string; project_id: string; report_id: string | null; created_at?: string | null } | null
  if (!holder || holder.project_id !== target.projectId || holder.report_id !== target.reportId) return
  // A late outcome from an older attempt never pulls the PR back from a newer one.
  const { data: mine } = await db.from('fix_attempts').select('created_at').eq('id', target.attemptId).maybeSingle()
  const mineAt = Date.parse((mine as { created_at?: string | null } | null)?.created_at ?? '')
  const holderAt = Date.parse(holder.created_at ?? '')
  if (Number.isFinite(mineAt) && Number.isFinite(holderAt) && mineAt < holderAt) return
  const moved = await transferFixPr(db as unknown as FixPrTransferDb, { fromAttemptId: holder.id, toAttemptId: target.attemptId, now: new Date() })
  if (!moved.ok) alog.warn('PR not moved to the retry', { from: holder.id, to: target.attemptId, err: moved.error })
}

/** `unread`: GitHub or the database did not answer, so the run is not judged yet. */
export type ContinuedPr = { kind: 'pushed'; prUrl: string; branch: string } | { kind: 'none' } | { kind: 'unread'; reason: string }

/**
 * A retry is told to push to its bug's open PR (buildCloudAgentPrompt step 1).
 * Cursor then reports no PR, only a branch of its own that was never pushed,
 * so "finished without a PR" is checked against that PR: a commit of its own
 * since the dispatch means the run did its work. The PR and its review stay
 * with the attempt that opened it: the push already queued a new review there.
 * On 2026-12-17..20 three of three such runs were filed as failed.
 * @internal Exported for unit tests; applyCloudAgentOutcome calls it.
 */
export async function findContinuedPr(
  db: SupabaseClient,
  target: CloudAgentOutcomeTarget,
  deps: {
    loadPrs?: (db: SupabaseClient, projectId: string, reportId: string) => Promise<ReportFixPrRow[] | null>
    loadCommits?: (db: SupabaseClient, projectId: string, prUrl: string) => Promise<PrCommit[] | null>
  } = {},
): Promise<ContinuedPr> {
  const { data, error } = await db.from('fix_attempts').select('external_agent_ref').eq('id', target.attemptId).maybeSingle()
  if (error) return { kind: 'unread', reason: error.message }
  const ref = (data as { external_agent_ref?: { branch_name?: unknown; dispatched_at?: unknown; auto_create_pr?: unknown } | null } | null)?.external_agent_ref
  const branch = typeof ref?.branch_name === 'string' ? ref.branch_name : ''
  const dispatchedAt = typeof ref?.dispatched_at === 'string' ? ref.dispatched_at : ''
  if (!branch || !dispatchedAt || ref?.auto_create_pr === false) return { kind: 'none' }
  try {
    const rows = await (deps.loadPrs ?? loadReportPrs)(db, target.projectId, target.reportId)
    if (!rows) return { kind: 'unread', reason: "the report's pull requests could not be read" }
    const held = rows.find((r) => r.id !== target.attemptId && isOpenFixPr(r) && (r.branch === branch || r.branch_name === branch))
    if (!held?.pr_url) return { kind: 'none' }
    const commits = await (deps.loadCommits ?? loadPrCommits)(db, target.projectId, held.pr_url)
    return commits && prGainedWork(commits, dispatchedAt) ? { kind: 'pushed', prUrl: held.pr_url, branch } : { kind: 'none' }
  } catch (err) {
    return { kind: 'unread', reason: String(err instanceof Error ? err.message : err).slice(0, 200) }
  }
}

async function loadReportPrs(db: SupabaseClient, projectId: string, reportId: string): Promise<ReportFixPrRow[] | null> {
  // Loaded on use, for the reason supersedeAfterCloudPr gives.
  const { loadReportFixPrs } = await import('./fix-supersede.ts')
  return await loadReportFixPrs(db as never, projectId, reportId)
}

/** Null when no token is stored or the PR is gone: there is nothing to wait for. */
async function loadPrCommits(db: SupabaseClient, projectId: string, prUrl: string): Promise<PrCommit[] | null> {
  const pr = parsePullRequestUrl(prUrl)
  const token = pr ? await cloudPrToken(db, projectId, pr) : null
  return pr && token ? await fetchPullRequestCommits(token, { owner: pr.owner, repo: pr.repo }, pr.number) : null
}

/** The project's GitHub token for a PR's repo (inspectCloudAgentPr's order). */
async function cloudPrToken(db: SupabaseClient, projectId: string, pr: { owner: string; repo: string }): Promise<string | null> {
  const { data: repoRow } = await db
    .from('project_repos')
    .select('github_app_installation_id')
    .eq('project_id', projectId)
    .eq('repo_url', `https://github.com/${pr.owner}/${pr.repo}`)
    .limit(1)
    .maybeSingle()
  const installationId = (repoRow as { github_app_installation_id?: number | null } | null)?.github_app_installation_id ?? null
  return await resolveProjectGithubToken(db, projectId, installationId)
}

/** supersedeOlderFixPrs with the project's GitHub token for the PR's repo (inspectCloudAgentPr's order). */
async function supersedeAfterCloudPr(db: SupabaseClient, target: CloudAgentOutcomeTarget, prUrl: string): Promise<void> {
  const pr = parsePullRequestUrl(prUrl)
  if (!pr) return
  const token = await cloudPrToken(db, target.projectId, pr)
  if (!token) return
  // Loaded on use: fix-supersede pulls in fix-merge, whose imports read Deno
  // at load time, and this file is imported by unit tests that run in Node.
  const { supersedeOlderFixPrs } = await import('./fix-supersede.ts')
  await supersedeOlderFixPrs(db as never, {
    token,
    projectId: target.projectId,
    reportId: target.reportId,
    keep: { attemptId: target.attemptId, prUrl, prNumber: pr.number },
  })
}

/**
 * Read a cloud agent PR's changed files with the project's own GitHub token:
 * the App installation bound to that repo when there is one, else the
 * project / org PAT, else the platform token (resolveProjectGithubToken's
 * order). Never throws; an unreadable PR is reported, not guessed.
 */
export async function inspectCloudAgentPr(
  db: SupabaseClient,
  projectId: string,
  prUrl: string,
): Promise<CloudPrInspection> {
  const pr = parsePullRequestUrl(prUrl)
  if (!pr) return { kind: 'unread', reason: 'not a GitHub pull request URL' }
  try {
    const { data: repoRow } = await db
      .from('project_repos')
      .select('github_app_installation_id')
      .eq('project_id', projectId)
      .eq('repo_url', `https://github.com/${pr.owner}/${pr.repo}`)
      .limit(1)
      .maybeSingle()
    const installationId =
      (repoRow as { github_app_installation_id?: number | null } | null)?.github_app_installation_id ?? null
    const token = await resolveProjectGithubToken(db, projectId, installationId)
    if (!token) return { kind: 'unread', reason: 'no GitHub token is stored for this project' }
    const listed = await fetchPullRequestFiles(token, { owner: pr.owner, repo: pr.repo }, pr.number)
    if (!listed) return { kind: 'unread', reason: 'GitHub did not find the pull request' }
    return { kind: 'read', files: listed.files, complete: listed.complete }
  } catch (err) {
    return { kind: 'unread', reason: String(err instanceof Error ? err.message : err).slice(0, 200) }
  }
}

const OPEN_ATTEMPT_STATUSES = ['running', 'queued', 'dispatched', 'pending']

function failureCategoryFor(agent: string, explicit?: string | null): string {
  if (explicit) return explicit
  return agent === 'github_cloud_agent' ? 'github_other_error' : 'cursor_api_error'
}

/**
 * A cloud agent opens its PR in its vendor's or the user's name. Mushi marks
 * it AI-generated (ai-disclosure.ts): the `ai-generated` label, and the
 * disclosure line first in its description unless the agent already wrote
 * it. Uses the project's GitHub token; a PR that token cannot edit keeps the
 * vendor's text. In a private repository it also names the Cursor account
 * that paid: a label can be a person's handle, so never on a public PR.
 * @internal Exported for unit tests; applyCloudAgentOutcome calls it.
 */
export async function discloseCloudPr(
  db: SupabaseClient,
  target: Pick<CloudAgentOutcomeTarget, 'projectId'> & { attemptId?: string },
  prUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const pr = parsePullRequestUrl(prUrl)
  if (!pr) return
  const token = await cloudPrToken(db, target.projectId, pr)
  if (!token) return
  const api = `https://api.github.com/repos/${pr.owner}/${pr.repo}`
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'Content-Type': 'application/json',
  }
  await fetchImpl(`${api}/issues/${pr.number}/labels`, { method: 'POST', headers, body: JSON.stringify({ labels: [AI_GENERATED_LABEL] }) })
  const res = await fetchImpl(`${api}/pulls/${pr.number}`, { headers })
  if (!res.ok) return
  const live = (await res.json()) as { body?: string | null; base?: { repo?: { private?: boolean } } }
  const body = live.body ?? ''
  let next = withAiGeneratedLine(body)
  if (live.base?.repo?.private === true && target.attemptId) {
    const { data: att } = await db.from('fix_attempts').select('external_agent_ref').eq('id', target.attemptId).maybeSingle()
    const payer = payerNameFromRef((att as { external_agent_ref?: unknown } | null)?.external_agent_ref, null)
    if (payer) next = withPayerLine(next, payer)
  }
  if (next !== body) await fetchImpl(`${api}/pulls/${pr.number}`, { method: 'PATCH', headers, body: JSON.stringify({ body: next }) })
}

/**
 * Idempotent: the PR write is guarded on `pr_url IS NULL` at write time, so a
 * webhook, a poll tick and a GitHub `pull_request.opened` delivery racing for
 * the same attempt produce exactly one transition and one notification. A
 * unique-index hit on `uq_fix_attempts_pr_url` (another attempt already owns
 * that PR) is logged and skipped, as is an attempt that is no longer open.
 *
 * Before a PR moves the report to `fixing`, its changed files are read:
 *   - a PR that only adds notes (markdown, a NEEDS_INVESTIGATION file, TODO
 *     comments), or a finished agent's PR that changes no file, closes the
 *     attempt as needs-investigation;
 *   - while the agent is still working (`agentFinished` unset), a PR with no
 *     files or only notes so far is attached but NOT judged: the attempt
 *     stays open, agent-status-poll keeps polling it, and the verdict is made
 *     on the files the finished agent left;
 *   - when the files cannot be read while the agent is still working, the PR
 *     is attached and the verdict waits the same way (a transient GitHub
 *     error never passes a PR that nobody will re-read);
 *   - when the files still cannot be read once the agent has finished (no
 *     token, GitHub down), the PR is trusted and the timeline says it went
 *     unchecked.
 */
export async function applyCloudAgentOutcome(
  db: SupabaseClient,
  target: CloudAgentOutcomeTarget,
  rawOutcome: CloudAgentOutcome,
  deps: CloudAgentOutcomeDeps = {},
): Promise<CloudAgentOutcomeResult> {
  const now = new Date().toISOString()
  // "Finished, no PR" on an attempt that already holds the PR the agent
  // opened while working: that PR is the result, so it gets judged.
  const preliminary: CloudAgentOutcome =
    rawOutcome.kind === 'completed_no_pr' && target.pendingPrUrl
      ? { kind: 'pr_opened', prUrl: target.pendingPrUrl, summary: rawOutcome.summary ?? null, agentFinished: true }
      : rawOutcome
  // ADR 0030: store one spelling per PR (claimAttemptForPr, attachPendingPr
  // and the review queue all key on it). A vendor URL that is not a GitHub
  // PR is not attached at all.
  const canonicalUrl = preliminary.kind === 'pr_opened' ? canonicalPrUrl(preliminary.prUrl) : null
  if (preliminary.kind === 'pr_opened' && !canonicalUrl) {
    alog.warn('Cloud agent reported a PR URL that is not a GitHub pull request; not attached', {
      attemptId: target.attemptId,
      prUrl: String(preliminary.prUrl).slice(0, 200),
    })
    return { applied: false, reason: 'invalid_pr_url' }
  }
  const outcome: CloudAgentOutcome =
    preliminary.kind === 'pr_opened' ? { ...preliminary, prUrl: canonicalUrl! } : preliminary
  // ADR 0140: the routed writer's run ended (Cursor opens its PR as it finishes). Whichever path
  // closes the attempt first (poller, webhook, GitHub indexer) records it; the first write wins.
  if (target.agent === 'cursor_cloud') await markRouterRunFinished(db, { attemptId: target.attemptId, role: 'write' }, null)

  if (outcome.kind === 'pr_opened') {
    const finished = outcome.agentFinished === true
    // A retry that pushed to its bug's open PR reports that same PR. The
    // older attempt of the same report lets go of it first (pr_url is
    // unique, ADR 0075 §6 one PR per bug); another report's PR stays theirs.
    await (deps.takeOverPr ?? takeOverPrFromSameReport)(db, target, outcome.prUrl).catch((err) =>
      alog.warn('PR take-over from an earlier attempt failed', { attemptId: target.attemptId, err: String(err).slice(0, 200) }),
    )
    const inspection = await (deps.inspectPr ?? inspectCloudAgentPr)(db, target.projectId, outcome.prUrl).catch(
      (err): CloudPrInspection => ({ kind: 'unread', reason: String(err).slice(0, 200) }),
    )
    if (inspection.kind === 'read') {
      const verdict = classifyPrSubstance(inspection.files, { complete: inspection.complete })
      const empty = inspection.files.length === 0
      if (!finished && (empty || verdict.speculative)) {
        return await attachPendingPr(
          db,
          target,
          outcome,
          empty ? 'the pull request has no files yet' : 'the pull request only has notes so far',
        )
      }
      if (empty) {
        return await applyNeedsInvestigationPr(
          db,
          target,
          outcome,
          { reason: 'the agent finished, but its pull request changes no files', files: [] },
          now,
        )
      }
      if (verdict.speculative) {
        return await applyNeedsInvestigationPr(db, target, outcome, verdict, now)
      }
    } else if (!finished) {
      // A transient read failure (GitHub 5xx / 403 / rate limit / timeout)
      // while the agent still works must not pass the PR as a fix: once the
      // attempt is claimed, nothing re-reads it. Attach it and let the
      // finished agent's outcome (agent-status-poll / cursor-webhook) judge.
      alog.warn('Cloud agent PR contents not readable yet — waiting for the agent to finish', {
        attemptId: target.attemptId,
        prUrl: outcome.prUrl,
        reason: inspection.reason,
      })
      return await attachPendingPr(db, target, outcome, `the pull request's files could not be read yet (${inspection.reason})`)
    } else {
      alog.warn('Cloud agent PR contents not checked', {
        attemptId: target.attemptId,
        prUrl: outcome.prUrl,
        reason: inspection.reason,
      })
    }
    const contentCheck = inspection.kind === 'unread' ? `not_checked: ${inspection.reason}` : 'code_change'

    const claim = await claimAttemptForPr(db, target.attemptId, outcome.prUrl, {
      status: 'completed',
      pr_url: outcome.prUrl,
      pr_number: prNumberFromUrl(outcome.prUrl),
      pr_state: 'open',
      ...(outcome.branch ? { branch: outcome.branch, branch_name: outcome.branch } : {}),
      ...(outcome.summary ? { summary: outcome.summary.slice(0, 2000) } : {}),
      completed_at: now,
    })
    if (claim.error) {
      if (claim.error.code === '23505') {
        alog.warn('PR already attached to another fix attempt — skipping', {
          attemptId: target.attemptId,
          prUrl: outcome.prUrl,
        })
        return { applied: false, reason: 'pr_url_conflict' }
      }
      alog.error('fix_attempts PR update failed', { attemptId: target.attemptId, error: claim.error.message })
      return { applied: false, reason: 'update_failed' }
    }
    if (!claim.claimed) {
      if (finished) {
        const closed = await closeAttemptWhosePrClosed(db, target, outcome.prUrl, now)
        if (closed) return closed
      }
      return { applied: false, reason: 'already_has_pr' }
    }

    await db
      .from('fix_dispatch_jobs')
      .update({ status: 'completed', pr_url: outcome.prUrl, finished_at: now })
      .eq('fix_attempt_id', target.attemptId)
      .in('status', ['queued', 'running'])

    // One PR per bug: the report's older open PRs in this repo are closed
    // with a link to this one. Never throws.
    await (deps.supersede ?? supersedeAfterCloudPr)(db, target, outcome.prUrl).catch((err) =>
      alog.warn('supersede after a cloud PR failed', { attemptId: target.attemptId, err: String(err).slice(0, 200) }),
    )
    // Marked AI-generated (EU AI Act Art. 50). Never throws.
    await (deps.disclose ?? discloseCloudPr)(db, target, outcome.prUrl).catch((err) =>
      alog.warn('AI-generated label on a cloud PR failed', { attemptId: target.attemptId, err: String(err).slice(0, 200) }),
    )

    // Mirror onto the report exactly like the in-edge success path and
    // PATCH /v1/admin/fixes/:id do (reports.fix_pr_url is what the console
    // and MCP triage read).
    await db
      .from('reports')
      .update({
        fix_pr_url: outcome.prUrl,
        ...(outcome.branch ? { fix_branch: outcome.branch } : {}),
        status: 'fixing',
        processing_error: null,
      })
      .eq('id', target.reportId)
      .eq('project_id', target.projectId)
    // A combined fix (ADR 0111): every report it fixes goes to Fixing with the PR.
    await moveCombinedReportsToFixing(db as never, target.attemptId, { url: outcome.prUrl, branch: outcome.branch ?? null }, async () => undefined)

    await insertFixEvent(db, {
      fix_attempt_id: target.attemptId,
      project_id: target.projectId,
      kind: 'pr_opened',
      status: 'ok',
      label: 'Draft PR opened by cloud agent',
      detail: outcome.prUrl,
      dedupe_key: `cloud-pr:${target.attemptId}`,
      payload: { agent: target.agent, prUrl: outcome.prUrl, branch: outcome.branch ?? null, contentCheck },
    })

    // ADR 0030: every cloud agent PR accepted as a fix gets an independent
    // AI review (agent-pr-review drains the queue). Best-effort: a failed
    // enqueue never fails the PR bookkeeping, and the merge gate treats a
    // missing review as "not reviewed".
    const queued = await enqueueFixReview(db, {
      fixAttemptId: target.attemptId,
      projectId: target.projectId,
      reportId: target.reportId,
      prUrl: outcome.prUrl,
    })
    if (!queued.queued) {
      alog.warn('Agent PR review not queued (non-fatal)', { attemptId: target.attemptId, err: queued.error ?? null })
    }

    dispatchPluginEventDetached(db, target.projectId, 'fix.proposed', {
      report: { id: target.reportId },
      fix: {
        id: target.attemptId,
        agent: target.agent,
        branch: outcome.branch ?? null,
        prUrl: outcome.prUrl,
        summary: outcome.summary ?? null,
      },
    }).catch((e) => alog.warn('Plugin dispatch failed', { event: 'fix.proposed', err: String(e) }))

    void notifyTeamFixEvent(db, target.projectId, target.reportId, 'fix_pr_opened', {
      prUrl: outcome.prUrl,
      branch: outcome.branch ?? null,
    }).catch((e) => alog.warn('Team fix notification failed', { event: 'fix_pr_opened', err: String(e) }))

    return { applied: true }
  }

  // Terminal without a PR (failed / cancelled / finished empty-handed).
  // A finished agent usually says why it opened nothing ("already fixed on
  // main", "the code is in the backend repo"); keep that verdict instead of
  // filing an API error the console would offer to retry.
  const isFailure = outcome.kind === 'failed'
  // A run that failed on the account's usage limit: mark the key that started
  // it, so new agents go to the next key (cursorKeyForNewWork).
  if (isFailure && target.agent === 'cursor_cloud' && isCursorKeyLimitError(outcome.error)) {
    await markRunKeyExhausted(db, target, outcome.error)
  }
  const noPr = isFailure ? null : classifyNoPrSummary(outcome.summary)
  // A branch-only run (`mushi fix --no-auto-pr`, cursor_auto_create_pr off)
  // finishing without a PR did what it was asked: it is not a failure, and it
  // does not count against the bug's tries. An explicit verdict still wins.
  if (outcome.kind === 'completed_no_pr' && !noPr?.category) {
    if (await attemptIsBranchOnly(db, target.attemptId)) {
      const branch = outcome.branch ?? null
      return await finishWithoutOwnPr(db, target, outcome, now, {
        branch,
        label: branch ? `Agent pushed ${branch}; no pull request was asked for` : 'Agent finished; no pull request was asked for',
        detail: branch,
        payload: { branch_only: true },
      })
    }
    const continued = await (deps.continuedPr ?? findContinuedPr)(db, target)
    if (continued.kind === 'unread') {
      // The attempt stays open; agent-status-poll asks again (and gives up after 24 h).
      alog.warn('Could not tell whether the run pushed to its open PR; trying again next tick', { attemptId: target.attemptId, reason: continued.reason })
      return { applied: false, reason: 'pr_unread' }
    }
    if (continued.kind === 'pushed') {
      const done = await finishWithoutOwnPr(db, target, outcome, now, {
        branch: continued.branch,
        label: `Agent pushed to pull request #${prNumberFromUrl(continued.prUrl)}, which was already open`,
        detail: continued.prUrl,
        payload: { continued_pr: continued.prUrl },
        openPrUrl: continued.prUrl,
      })
      if (done.applied) {
        await db.from('reports').update({ processing_error: null }).eq('id', target.reportId).eq('project_id', target.projectId)
      }
      return done
    }
  }
  const errorText = isFailure ? outcome.error.slice(0, 1000) : noPrErrorText(noPr!).slice(0, 1000)
  const failureCategory = isFailure
    ? failureCategoryFor(target.agent, outcome.failureCategory)
    : // A finished run with notes but no verdict is not an API error: the console
      // would offer Retry and the stop-loss would read it as a Cursor fault.
      (noPr?.category ?? 'unknown')
  const { data: closed, error: closeErr } = await db
    .from('fix_attempts')
    .update({
      status: 'failed',
      error: errorText,
      failure_category: failureCategory,
      ...(!isFailure && outcome.summary ? { summary: outcome.summary.slice(0, 2000) } : {}),
      completed_at: now,
    })
    .eq('id', target.attemptId)
    .in('status', OPEN_ATTEMPT_STATUSES)
    .select('id')
  if (closeErr) {
    alog.error('fix_attempts close failed', { attemptId: target.attemptId, error: closeErr.message })
    return { applied: false, reason: 'update_failed' }
  }
  if (!closed || closed.length === 0) return { applied: false, reason: 'not_open' }

  await db
    .from('fix_dispatch_jobs')
    .update({
      // 'skipped' when the agent explained itself: nothing is waiting on GitHub.
      status: isFailure ? 'failed' : noPr?.category ? 'skipped' : 'completed_no_pr',
      error: errorText.slice(0, 500),
      finished_at: now,
    })
    .eq('fix_attempt_id', target.attemptId)
    .in('status', ['queued', 'running'])

  await db
    .from('reports')
    .update({ processing_error: `autofix_blocked: ${errorText}`.slice(0, 500) })
    .eq('id', target.reportId)
    .eq('project_id', target.projectId)

  await insertFixEvent(db, {
    fix_attempt_id: target.attemptId,
    project_id: target.projectId,
    kind: 'failed',
    status: 'fail',
    label: isFailure
      ? 'Cloud agent failed'
      : noPr?.category === 'already_fixed'
        ? 'Agent found nothing to change'
        : noPr?.category === 'wrong_repo'
          ? 'Agent says the code is in another repo'
          : noPr?.category === 'not_actionable'
            ? 'Agent found nothing it can tie to code'
            : noPr?.category === 'needs_human'
              ? 'Agent says this needs a person'
              : 'Cloud agent finished without a PR',
    detail: errorText.slice(0, 500),
    dedupe_key: `cloud-final:${target.attemptId}`,
    payload: { agent: target.agent, ...(noPr?.category ? { verdict: noPr.category } : {}) },
  })

  // The verdict reaches the report and its Sentry issue (ADR 0076): resolve on
  // already_fixed (or wait for an open PR), archive / comment / route otherwise.
  if (noPr?.category) {
    await applyNoPrVerdict(db, target, { category: noPr.category, reason: noPr.reason, ...('request' in noPr ? { request: noPr.request } : {}) }, { now: () => new Date(now) })
  }

  dispatchPluginEventDetached(db, target.projectId, 'fix.failed', {
    report: { id: target.reportId },
    fix: { id: target.attemptId, agent: target.agent, error: errorText.slice(0, 500) },
  }).catch((e) => alog.warn('Plugin dispatch failed', { event: 'fix.failed', err: String(e) }))

  void notifyTeamFixEvent(db, target.projectId, target.reportId, 'fix_failed', {
    error: errorText.slice(0, 500),
    failureCategory,
  }).catch((e) => alog.warn('Team fix notification failed', { event: 'fix_failed', err: String(e) }))

  return { applied: true }
}


async function attemptIsBranchOnly(db: SupabaseClient, attemptId: string): Promise<boolean> {
  const { data } = await db.from('fix_attempts').select('external_agent_ref').eq('id', attemptId).maybeSingle()
  return (data as { external_agent_ref?: { auto_create_pr?: unknown } | null } | null)?.external_agent_ref?.auto_create_pr === false
}

/** A run that did its work but opened no PR of its own (branch-only, or pushed to the open one): close the attempt and job as done. */
async function finishWithoutOwnPr(
  db: SupabaseClient,
  target: CloudAgentOutcomeTarget,
  outcome: Extract<CloudAgentOutcome, { kind: 'completed_no_pr' }>,
  now: string,
  what: { branch: string | null; label: string; detail: string | null; payload: Record<string, unknown>; openPrUrl?: string },
): Promise<CloudAgentOutcomeResult> {
  const { branch } = what
  const { data: closed, error } = await db
    .from('fix_attempts')
    .update({
      status: 'completed_no_pr',
      ...(outcome.summary ? { summary: outcome.summary.slice(0, 2000) } : {}),
      ...(branch ? { branch, branch_name: branch } : {}),
      completed_at: now,
    })
    .eq('id', target.attemptId)
    .in('status', OPEN_ATTEMPT_STATUSES)
    .select('id')
  if (error) {
    alog.error('fix_attempts close failed', { attemptId: target.attemptId, error: error.message })
    return { applied: false, reason: 'update_failed' }
  }
  if (!closed || closed.length === 0) return { applied: false, reason: 'not_open' }
  // The job says where the work is (it has no unique pr_url; the attempt's would collide with the PR's owner).
  await db
    .from('fix_dispatch_jobs')
    .update(what.openPrUrl ? { status: 'completed', pr_url: what.openPrUrl, finished_at: now } : { status: 'completed_no_pr', finished_at: now })
    .eq('fix_attempt_id', target.attemptId)
    .in('status', ['queued', 'running'])
  await insertFixEvent(db, {
    fix_attempt_id: target.attemptId,
    project_id: target.projectId,
    kind: 'branch',
    status: 'ok',
    label: what.label,
    detail: what.detail,
    dedupe_key: `cloud-final:${target.attemptId}`,
    payload: { agent: target.agent, ...what.payload, ...(branch ? { branch } : {}) },
  })
  return { applied: true }
}

/**
 * A cloud agent opened a PR that only adds notes. Record the PR on the attempt
 * (so the race guard and the unique index still hold, and a human can find
 * and close it), close the attempt as needs-investigation, and leave the
 * report's status alone: nothing was fixed.
 */
async function applyNeedsInvestigationPr(
  db: SupabaseClient,
  target: CloudAgentOutcomeTarget,
  outcome: Extract<CloudAgentOutcome, { kind: 'pr_opened' }>,
  verdict: { reason: string; files: string[] },
  now: string,
): Promise<CloudAgentOutcomeResult> {
  const errorText =
    `needs_investigation: ${verdict.reason}. The agent did not find a fix; read its notes, then close the PR: ${outcome.prUrl}`
      .slice(0, 1000)
  const claim = await claimAttemptForPr(db, target.attemptId, outcome.prUrl, {
    status: 'failed',
    pr_url: outcome.prUrl,
    pr_number: prNumberFromUrl(outcome.prUrl),
    pr_state: 'open',
    ...(outcome.branch ? { branch: outcome.branch, branch_name: outcome.branch } : {}),
    ...(outcome.summary ? { summary: outcome.summary.slice(0, 2000) } : {}),
    files_changed: verdict.files.slice(0, 50),
    review_passed: false,
    review_reasoning: verdict.reason.slice(0, 1000),
    error: errorText,
    failure_category: 'validation_rejected',
    completed_at: now,
  })
  if (claim.error) {
    if (claim.error.code === '23505') {
      alog.warn('PR already attached to another fix attempt — skipping', { attemptId: target.attemptId, prUrl: outcome.prUrl })
      return { applied: false, reason: 'pr_url_conflict' }
    }
    alog.error('fix_attempts needs-investigation update failed', { attemptId: target.attemptId, error: claim.error.message })
    return { applied: false, reason: 'update_failed' }
  }
  if (!claim.claimed) {
    if (outcome.agentFinished === true) {
      const closed = await closeAttemptWhosePrClosed(db, target, outcome.prUrl, now)
      if (closed) return closed
    }
    return { applied: false, reason: 'already_has_pr' }
  }

  await db
    .from('fix_dispatch_jobs')
    .update({ status: 'completed_no_pr', pr_url: outcome.prUrl, error: errorText.slice(0, 500), finished_at: now })
    .eq('fix_attempt_id', target.attemptId)
    .in('status', ['queued', 'running'])

  // processing_error only: the report keeps its status (not `fixing`).
  await db
    .from('reports')
    .update({ processing_error: `autofix_blocked: ${errorText}`.slice(0, 500) })
    .eq('id', target.reportId)
    .eq('project_id', target.projectId)

  await insertFixEvent(db, {
    fix_attempt_id: target.attemptId,
    project_id: target.projectId,
    kind: 'failed',
    status: 'fail',
    label: 'Cloud agent PR needs investigation (notes only, no fix)',
    detail: `${verdict.reason} — ${outcome.prUrl}`.slice(0, 500),
    dedupe_key: `cloud-final:${target.attemptId}`,
    payload: { agent: target.agent, prUrl: outcome.prUrl, files: verdict.files.slice(0, 20), needsInvestigation: true },
  })

  dispatchPluginEventDetached(db, target.projectId, 'fix.failed', {
    report: { id: target.reportId },
    fix: { id: target.attemptId, agent: target.agent, error: errorText.slice(0, 500), prUrl: outcome.prUrl },
  }).catch((e) => alog.warn('Plugin dispatch failed', { event: 'fix.failed', err: String(e) }))

  void notifyTeamFixEvent(db, target.projectId, target.reportId, 'fix_failed', {
    error: errorText.slice(0, 500),
    failureCategory: 'validation_rejected',
  }).catch((e) => alog.warn('Team fix notification failed', { event: 'fix_failed', err: String(e) }))

  return { applied: true, needsInvestigation: true }
}

type DbError = { code?: string; message: string }

/**
 * Write a PR verdict onto the attempt exactly once. First writer wins on
 * `pr_url IS NULL` (as always); an attempt whose PR was attached while the
 * agent was still working is claimed instead on "same PR, still open, PR not
 * closed". The second write leaves `pr_state` alone: the indexer keeps it
 * current (a Copilot PR is a draft until someone readies it).
 */
async function claimAttemptForPr(
  db: SupabaseClient,
  attemptId: string,
  prUrl: string,
  patch: Record<string, unknown>,
): Promise<{ claimed: boolean; error: DbError | null }> {
  const first = await db.from('fix_attempts').update(patch).eq('id', attemptId).is('pr_url', null).select('id')
  if (first.error) return { claimed: false, error: first.error }
  if (first.data && first.data.length > 0) return { claimed: true, error: null }

  const pendingPatch = Object.fromEntries(Object.entries(patch).filter(([key]) => key !== 'pr_state'))
  const second = await db
    .from('fix_attempts')
    .update(pendingPatch)
    .eq('id', attemptId)
    .eq('pr_url', prUrl)
    .in('status', OPEN_ATTEMPT_STATUSES)
    .in('pr_state', ['open', 'draft'])
    .select('id')
  if (second.error) return { claimed: false, error: second.error }
  return { claimed: !!second.data && second.data.length > 0, error: null }
}

/**
 * The agent is still working and its PR has no code change yet. Attach the PR
 * (so the unique index and the indexer's pr_url lookups hold) but keep the
 * attempt open and the report where it is; the finished agent's files decide.
 * No team notification and no `fix.proposed`: nothing is proposed yet.
 */
async function attachPendingPr(
  db: SupabaseClient,
  target: CloudAgentOutcomeTarget,
  outcome: Extract<CloudAgentOutcome, { kind: 'pr_opened' }>,
  waitingFor: string,
): Promise<CloudAgentOutcomeResult> {
  const { data: attached, error } = await db
    .from('fix_attempts')
    .update({
      pr_url: outcome.prUrl,
      pr_number: prNumberFromUrl(outcome.prUrl),
      pr_state: 'open',
      ...(outcome.branch ? { branch: outcome.branch, branch_name: outcome.branch } : {}),
    })
    .eq('id', target.attemptId)
    .is('pr_url', null)
    .in('status', OPEN_ATTEMPT_STATUSES)
    .select('id')
  if (error) {
    if (error.code === '23505') {
      alog.warn('PR already attached to another fix attempt — skipping', { attemptId: target.attemptId, prUrl: outcome.prUrl })
      return { applied: false, reason: 'pr_url_conflict' }
    }
    alog.error('fix_attempts pending PR attach failed', { attemptId: target.attemptId, error: error.message })
    return { applied: false, reason: 'update_failed' }
  }
  if (!attached || attached.length === 0) return { applied: false, reason: 'already_has_pr' }

  await insertFixEvent(db, {
    fix_attempt_id: target.attemptId,
    project_id: target.projectId,
    kind: 'pr_opened',
    status: 'pending',
    label: 'Draft PR opened; waiting for the agent to finish',
    detail: `${waitingFor} — ${outcome.prUrl}`.slice(0, 500),
    dedupe_key: `cloud-pr-pending:${target.attemptId}`,
    payload: {
      agent: target.agent,
      prUrl: outcome.prUrl,
      branch: outcome.branch ?? null,
      contentCheck: `pending: ${waitingFor}`,
    },
  })
  return { applied: true, awaitingChanges: true }
}

/**
 * The agent finished, but the PR it opened while working was closed before
 * that: nothing to judge. Close the attempt so it stops blocking re-dispatch
 * (the report never moved to fixing).
 */
async function closeAttemptWhosePrClosed(
  db: SupabaseClient,
  target: CloudAgentOutcomeTarget,
  prUrl: string,
  now: string,
): Promise<CloudAgentOutcomeResult | null> {
  const errorText = `The cloud agent's pull request was closed before the agent finished: ${prUrl}`.slice(0, 1000)
  const { data: closed, error } = await db
    .from('fix_attempts')
    .update({
      status: 'failed',
      error: errorText,
      failure_category: failureCategoryFor(target.agent, null),
      completed_at: now,
    })
    .eq('id', target.attemptId)
    .eq('pr_url', prUrl)
    .eq('pr_state', 'closed')
    .in('status', OPEN_ATTEMPT_STATUSES)
    .select('id')
  if (error) {
    alog.error('fix_attempts close (PR closed) failed', { attemptId: target.attemptId, error: error.message })
    return { applied: false, reason: 'update_failed' }
  }
  if (!closed || closed.length === 0) return null

  await db
    .from('fix_dispatch_jobs')
    .update({ status: 'completed_no_pr', pr_url: prUrl, error: errorText.slice(0, 500), finished_at: now })
    .eq('fix_attempt_id', target.attemptId)
    .in('status', ['queued', 'running'])

  await insertFixEvent(db, {
    fix_attempt_id: target.attemptId,
    project_id: target.projectId,
    kind: 'failed',
    status: 'fail',
    label: 'Cloud agent finished after its PR was closed',
    detail: errorText.slice(0, 500),
    dedupe_key: `cloud-final:${target.attemptId}`,
    payload: { agent: target.agent, prUrl },
  })
  return { applied: true }
}

async function insertFixEvent(
  db: SupabaseClient,
  row: {
    fix_attempt_id: string
    project_id: string
    kind: 'dispatched' | 'pr_opened' | 'failed' | 'completed' | 'branch'
    status: 'ok' | 'fail' | 'pending'
    label: string
    detail?: string | null
    dedupe_key: string
    payload?: Record<string, unknown> | null
  },
): Promise<void> {
  const { error } = await db.from('fix_events').insert({
    fix_attempt_id: row.fix_attempt_id,
    project_id: row.project_id,
    kind: row.kind,
    status: row.status,
    label: row.label,
    detail: row.detail ?? null,
    at: new Date().toISOString(),
    dedupe_key: row.dedupe_key,
    payload: row.payload ?? null,
  })
  // 23505 on dedupe_key is the expected replay signal — not a warning.
  if (error && error.code !== '23505') {
    alog.warn('fix_events insert failed (non-fatal)', { kind: row.kind, err: error.message })
  }
}

/** Timeline breadcrumb the fix-worker writes right after a successful dispatch. */
export async function recordCloudAgentDispatched(
  db: SupabaseClient,
  target: CloudAgentOutcomeTarget,
  result: CloudDispatchResult,
): Promise<void> {
  await insertFixEvent(db, {
    fix_attempt_id: target.attemptId,
    project_id: target.projectId,
    kind: 'dispatched',
    status: 'pending',
    label: `Dispatched to ${target.agent}`,
    detail: result.statusUrl ?? result.externalAgentId,
    dedupe_key: `cloud-dispatch:${target.attemptId}`,
    payload: { agent: target.agent, externalAgentId: result.externalAgentId, externalRunId: result.externalRunId ?? null },
  })
}

/**
 * Operator cancel (POST /v1/admin/fixes/dispatches/:id/cancel) for a cloud
 * attempt: best-effort vendor cancel (Cursor v1 has one; GitHub Agent Tasks
 * has no cancel endpoint) and close the attempt so the poller stops and the
 * report can be re-dispatched. No team notification — the operator did this.
 */
export async function cancelCloudAgentAttempt(
  db: SupabaseClient,
  input: { attemptId: string; projectId: string; kind: string; externalAgentId?: string | null; externalRunId?: string | null },
): Promise<{ vendorCancelled: boolean }> {
  let vendorCancelled = false
  if (input.kind === 'cursor_cloud' && input.externalAgentId && input.externalRunId) {
    try {
      // Cancel with the key that started the run (a used-up key may no longer be first).
      const { data: att } = await db.from('fix_attempts').select('external_agent_ref').eq('id', input.attemptId).maybeSingle()
      const apiKey = await cursorKeyForRun(db, input.projectId, (att as { external_agent_ref?: unknown } | null)?.external_agent_ref)
      if (apiKey) {
        await cancelCursorRun({ apiKey }, input.externalAgentId, input.externalRunId)
        vendorCancelled = true
      }
    } catch (err) {
      // 409 run_not_cancellable (already finished) is the common case.
      alog.info('Cursor run cancel skipped', { attemptId: input.attemptId, err: String(err).slice(0, 200) })
    }
  }
  if (input.kind === 'cursor_cloud') {
    // ADR 0140: a fix still in its plan step has no writer yet; stop its planner instead. Before
    // the router's migration the read fails and there is nothing to stop.
    try {
      const { data: planRow } = await db.from('fix_attempts').select('fix_plan').eq('id', input.attemptId).maybeSingle()
      const plan = (planRow as { fix_plan?: { status?: unknown; agent_id?: unknown; run_id?: unknown; key_id?: unknown } | null } | null)?.fix_plan
      if (plan?.status === 'running' && typeof plan.agent_id === 'string' && typeof plan.run_id === 'string') {
        const apiKey = await cursorKeyForRun(db, input.projectId, { key_id: typeof plan.key_id === 'string' ? plan.key_id : null, key_source: 'pool' })
        if (apiKey) {
          await cancelCursorRun({ apiKey }, plan.agent_id, plan.run_id)
          vendorCancelled = true
        }
      }
    } catch (err) {
      alog.info('Cursor plan run cancel skipped', { attemptId: input.attemptId, err: String(err).slice(0, 200) })
    }
  }
  await db
    .from('fix_attempts')
    .update({
      status: 'cancelled',
      error: 'Cancelled by operator.',
      completed_at: new Date().toISOString(),
    })
    .eq('id', input.attemptId)
    .in('status', OPEN_ATTEMPT_STATUSES)
  // The run is over for the meter too: a cancelled writer kept a share of every rise (ADR 0140, 2026-12-17).
  if (input.kind === 'cursor_cloud') for (const role of ['write', 'plan'] as const) await markRouterRunFinished(db, { attemptId: input.attemptId, role }, null)
  return { vendorCancelled }
}

/** Outcome of stopping one Cursor Cloud agent's current run. */
export type CursorStopOutcome = 'stopped' | 'already_finished' | 'no_key' | 'failed'

/**
 * Stop the latest run of a Cursor Cloud agent known only by its agent id
 * (skill pipeline steps store `agent_ref`, not the run id). Cursor v1 has a
 * run cancel; GET /v1/agents/{id} names the run. A 409 means the run already
 * ended, which is not a failure. GitHub Agent Tasks has no cancel endpoint,
 * so only Cursor agents can be stopped from Mushi.
 */
export async function stopCursorAgentLatestRun(
  db: SupabaseClient,
  projectId: string,
  agentId: string,
): Promise<CursorStopOutcome> {
  const apiKey = await resolveCursorApiKey(db, projectId)
  if (!apiKey) return 'no_key'
  try {
    const agent = await getCursorAgent({ apiKey }, agentId)
    if (!agent.latestRunId) return 'already_finished'
    await cancelCursorRun({ apiKey }, agentId, agent.latestRunId)
    return 'stopped'
  } catch (err) {
    if (err instanceof CursorApiError && err.status === 409) return 'already_finished'
    alog.warn('Cursor agent stop failed', { agentId, err: String(err).slice(0, 200) })
    return 'failed'
  }
}

/** Poll → outcome mapping shared by the cron poller (kept pure for tests). */
export function pollResultToOutcome(poll: CloudPollResult): CloudAgentOutcome | null {
  switch (poll.status) {
    case 'working':
      return null
    case 'completed':
      return poll.prUrl
        ? { kind: 'pr_opened', prUrl: poll.prUrl, branch: poll.branch ?? null, summary: poll.summary ?? null, agentFinished: true }
        : { kind: 'completed_no_pr', summary: poll.summary ?? null, ...(poll.branch ? { branch: poll.branch } : {}) }
    case 'cancelled':
      return { kind: 'failed', error: poll.error ?? 'Cloud agent run was cancelled' }
    case 'failed':
      return { kind: 'failed', error: poll.error ?? 'Cloud agent run failed' }
  }
}
