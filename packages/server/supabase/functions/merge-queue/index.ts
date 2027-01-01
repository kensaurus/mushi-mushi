// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * merge-queue — Supabase Edge Function (verify_jwt = false, internal)
 *
 * "Merge when ready" (ADR 0041). Every 5 minutes (pg_cron `mushi-merge-queue`)
 * and right after a person queues PRs in the console:
 *
 *   - one PR per repo at a time (the oldest queued one not blocked), so a repo
 *     has at most one queued PR in CI (the CI runner agreement), plus a cheap
 *     re-check of blocked rows, which never hold their repo;
 *   - reads the PR and the check runs on its head (`_shared/merge-queue.ts`):
 *     behind → GitHub "update branch"; CI running → wait; CI failed or branch
 *     protection → blocked (looked at again every tick: a CI-repair follow-up
 *     may fix it); draft → mark ready; clean → merge through the review gate
 *     (ADR 0030) as a service caller pinned to the head CI passed, then the
 *     same finalize as every merge (report Fixed, reporter told);
 *   - a conflict → a Cursor agent on the PR's branch merges the base and
 *     resolves it (at most 2 per PR, on the organization's review follow-up
 *     key and model, only while follow-ups are on); the row waits for its
 *     push, then carries on.
 *
 * "Decide for me" (ADR 0055) runs first, for apps that turned it on: it
 * queues Opus-approved PRs and closes the ones Opus will not merge
 * (`./auto-decide.ts`).
 *
 * Auth: `requireServiceRoleAuth`. `POST { projectId }` runs that app's rows now;
 * `POST { projectId, autoDecide: 'dry_run' }` only lists what "Decide for me"
 * would do to that app's PRs, and changes nothing.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { getServiceClient } from '../_shared/db.ts'
import { readProjectOrganizationId } from '../_shared/project-org.ts'
import { withSentry } from '../_shared/sentry.ts'
import { requireServiceRoleAuth } from '../_shared/auth.ts'
import { qualityDecision } from '../_shared/quality-gate-db.ts'
import { activeFreezes, freezeMessage } from '../_shared/quality-gate-read.ts'
import {
  fetchPullRequestDetails,
  fetchPullRequestFiles,
  installationIdForAttempt,
  markPullRequestReady,
  resolveProjectGithubToken,
  type GithubRepoRef,
} from '../_shared/github.ts'
import { gatedMergePullRequest, gatedTrainMerge, mergeWithoutCiAllowed } from '../_shared/gated-merge.ts'
import { diffReadGateForPr, REVIEW_RECHECK_MS } from '../_shared/diff-read-db.ts'
import { finalizeFixMerge } from '../_shared/fix-merge.ts'
import { upkeepHeld } from '../_shared/upkeep-held.ts'
import { requeueReviewForNewHead } from '../_shared/fix-review-db.ts'
import { cursorKeyForNewWork, markCursorKeyExhausted } from '../_shared/agent-adapters.ts'
import { cursorKeyById, cursorModelsCached, loadFollowupSettings } from '../_shared/review-followup-db.ts'
import { validateCursorModel } from '../_shared/review-followup.ts'
import { createCursorAgentV1, getCursorAgent, getCursorRun } from '../_shared/cursor-cloud.ts'
import { checksView, type ChecksView } from '../_shared/merge-queue.ts'
import { requiredChecks } from '../_shared/github-pr-checks.ts'
import { AI_AUTOMATION_LINE, AI_GENERATED_LABEL, withAiGeneratedLine } from '../_shared/ai-disclosure.ts'
import { githubJobScope } from '../_shared/github-job-scope.ts'
import { canonicalPrUrl, parsePullRequestUrl } from '../_shared/pr-substance.ts'
import { failedWorkflowRunIds } from '../_shared/merge-train.ts'
import { runMergeQueue, type MergeQueueDeps } from './worker.ts'
import { createHealthGate } from '../_shared/health-gate.ts'
import { runAutoDecide } from './auto-decide.ts'
import { runAutoExpire } from '../_shared/report-expiry.ts'
import { log } from '../_shared/logger.ts'
import { noAgentReason } from '../_shared/ai-scan/no-agent.ts'
import { safetyCheck } from '../_shared/safety-stops.ts'

const GH_HEADERS = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }

async function githubChecks(token: string, ref: GithubRepoRef, sha: string): Promise<ChecksView> {
  const res = await fetch(`https://api.github.com/repos/${ref.owner}/${ref.repo}/commits/${sha}/check-runs?per_page=100`, {
    headers: { ...GH_HEADERS, Authorization: `Bearer ${token}` },
  })
  if (!res.ok) throw new Error(`GitHub check runs answered ${res.status}`)
  const body = (await res.json()) as { check_runs?: Array<{ id?: number; name?: string; status?: string; conclusion?: string | null; started_at?: string | null }> }
  return checksView(body.check_runs ?? [], await defaultBranchRequiredChecks(token, ref), await githubStatuses(token, ref, sha))
}

/**
 * The commit statuses on a head (Vercel, Netlify, older CI). They count only
 * as "something tested this commit" (`nothingTested`, ADR 0083). An
 * unreadable answer is none; the row is looked at again next tick.
 */
async function githubStatuses(token: string, ref: GithubRepoRef, sha: string): Promise<Array<{ context?: string; state?: string }>> {
  try {
    const res = await fetch(`https://api.github.com/repos/${ref.owner}/${ref.repo}/commits/${sha}/status?per_page=100`, {
      headers: { ...GH_HEADERS, Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) return []
    const body = (await res.json()) as { statuses?: Array<{ context?: string; state?: string }> }
    return Array.isArray(body.statuses) ? body.statuses : []
  } catch {
    return []
  }
}

/**
 * The checks the repo's default branch requires (rulesets), cached per repo
 * for 10 minutes so a queue tick does not spend two GitHub calls per head.
 * An unreadable answer is an empty set: every check holds, as before.
 */
const REQUIRED_CHECKS_TTL_MS = 10 * 60_000
const requiredChecksCache = new Map<string, { at: number; names: Promise<ReadonlySet<string>> }>()

function defaultBranchRequiredChecks(token: string, ref: GithubRepoRef): Promise<ReadonlySet<string>> {
  const key = `${ref.owner}/${ref.repo}`.toLowerCase()
  const hit = requiredChecksCache.get(key)
  if (hit && Date.now() - hit.at < REQUIRED_CHECKS_TTL_MS) return hit.names
  const names = (async (): Promise<ReadonlySet<string>> => {
    try {
      const repo = await fetch(`https://api.github.com/repos/${ref.owner}/${ref.repo}`, {
        headers: { ...GH_HEADERS, Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(10_000),
      })
      if (!repo.ok) return new Set()
      const branch = ((await repo.json()) as { default_branch?: string }).default_branch
      return branch ? new Set(await requiredChecks(token, ref, branch)) : new Set()
    } catch {
      return new Set()
    }
  })()
  requiredChecksCache.set(key, { at: Date.now(), names })
  return names
}

/** GitHub's "Update branch": merges the base into the PR branch (202), or 422 on a conflict. */
async function githubUpdateBranch(token: string, ref: GithubRepoRef, n: number, headSha: string) {
  const res = await fetch(`https://api.github.com/repos/${ref.owner}/${ref.repo}/pulls/${n}/update-branch`, {
    method: 'PUT',
    headers: { ...GH_HEADERS, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(headSha ? { expected_head_sha: headSha } : {}),
  })
  if (res.status === 202) return { ok: true, conflict: false }
  const body = (await res.json().catch(() => ({}))) as { message?: string }
  const message = body.message ?? `GitHub answered ${res.status}`
  return { ok: false, conflict: res.status === 422 && /conflict/i.test(message), message }
}

/**
 * The organization's review follow-up key and model (ADR 0032): an agent
 * pushes to a PR branch only while follow-ups are on, never on the platform
 * env key, and only with a model the key lists.
 */
async function followupCursorKey(db: SupabaseClient, projectId: string) {
  const org = (await readProjectOrganizationId(db, projectId)).organizationId
  if (!org) return { ok: false as const, reason: 'This app has no organization.' }
  const settings = await loadFollowupSettings(db, org)
  if (!settings.enabled) {
    return { ok: false as const, reason: 'Review changes are off, so no agent may push to the branch. Resolve it on GitHub, or turn them on in Settings → AI keys.' }
  }
  let apiKey: string
  let cacheKey: string
  let keyId: string | null = null
  if (settings.keyId) {
    const k = await cursorKeyById(db, settings.keyId, org, { projectId, newWork: { model: settings.model } })
    if (!k.ok) return { ok: false as const, reason: `The follow-up Cursor key cannot be used here (${k.reason}).` }
    apiKey = k.apiKey
    cacheKey = k.cacheKey
    keyId = k.keyId
  } else {
    // Skips a key whose account is used up (byok_keys.exhausted_until), like every new agent.
    const r = await cursorKeyForNewWork(db, projectId)
    if (!r || r.source === 'env') return { ok: false as const, reason: 'No Cursor key of yours serves this app.' }
    apiKey = r.key
    cacheKey = r.keyId ? `key:${r.keyId}` : `${r.source}:${projectId}`
    keyId = r.keyId
  }
  // The follow-up model, else the app's own Cursor model; never Cursor's account default.
  let spec = settings.model
  if (!spec) {
    const { data: ps } = await db.from('project_settings').select('cursor_default_model').eq('project_id', projectId).maybeSingle()
    const appModel = (ps as { cursor_default_model?: string | null } | null)?.cursor_default_model
    spec = typeof appModel === 'string' && appModel.trim() ? appModel.trim() : null
  }
  if (!spec) {
    return { ok: false as const, reason: 'No model is chosen for review changes or for this app, so no agent starts. Choose one in Settings > AI keys.' }
  }
  const check = validateCursorModel(spec, await cursorModelsCached(cacheKey, apiKey, new Date()))
  if (!check.ok) return { ok: false as const, reason: `The follow-up model cannot run (${check.detail ?? check.reason}).` }
  return { ok: true as const, apiKey, model: check.model, keyId }
}

async function githubBehindBy(token: string, ref: GithubRepoRef, base: string, head: string): Promise<number> {
  const res = await fetch(`https://api.github.com/repos/${ref.owner}/${ref.repo}/compare/${encodeURIComponent(base)}...${head}`, {
    headers: { ...GH_HEADERS, Authorization: `Bearer ${token}` },
  })
  if (!res.ok) return 0
  const body = (await res.json()) as { behind_by?: number }
  return body.behind_by ?? 0
}

/** Whether `head` already contains `base`. Null when the compare call fails. */
async function githubContainsBase(token: string, ref: GithubRepoRef, base: string, head: string): Promise<boolean | null> {
  try {
    const res = await fetch(`https://api.github.com/repos/${ref.owner}/${ref.repo}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`, {
      headers: { ...GH_HEADERS, Authorization: `Bearer ${token}` },
    })
    if (!res.ok) return null
    const body = (await res.json()) as { behind_by?: number }
    return typeof body.behind_by === 'number' ? body.behind_by === 0 : null
  } catch {
    return null
  }
}

async function gh(token: string, method: string, path: string, body?: unknown): Promise<Response> {
  return await fetch(`https://api.github.com${path}`, {
    method,
    headers: { ...GH_HEADERS, Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
}

/** Live GitHub calls for release trains (ADR 0044). */
const trainDeps: NonNullable<MergeQueueDeps['train']> = {
  branchSha: async (token, ref, branch) => {
    const res = await gh(token, 'GET', `/repos/${ref.owner}/${ref.repo}/git/ref/heads/${branch.split('/').map(encodeURIComponent).join('/')}`)
    if (!res.ok) return null
    return ((await res.json()) as { object?: { sha?: string } }).object?.sha ?? null
  },
  containsBase: githubContainsBase,
  createBranch: async (token, ref, branch, sha) => (await gh(token, 'POST', `/repos/${ref.owner}/${ref.repo}/git/refs`, { ref: `refs/heads/${branch}`, sha })).status === 201,
  mergeInto: async (token, ref, branch, head, message) => {
    // GitHub's merge endpoint merges a commit into a branch server-side.
    const res = await gh(token, 'POST', `/repos/${ref.owner}/${ref.repo}/merges`, { base: branch, head, commit_message: message })
    if (res.status === 201) return { outcome: 'merged', sha: ((await res.json()) as { sha?: string }).sha }
    if (res.status === 204) return { outcome: 'noop' }
    if (res.status === 409) return { outcome: 'conflict' }
    return { outcome: 'error', message: `GitHub answered ${res.status}` }
  },
  openPr: async (token, ref, pr) => {
    // A train carries agents' fixes: marked AI-generated (EU AI Act Art. 50).
    const res = await gh(token, 'POST', `/repos/${ref.owner}/${ref.repo}/pulls`, { head: pr.head, base: pr.base, title: pr.title, body: withAiGeneratedLine(pr.body, AI_AUTOMATION_LINE), draft: false })
    if (res.status !== 201) return null
    const number = ((await res.json()) as { number: number }).number
    await gh(token, 'POST', `/repos/${ref.owner}/${ref.repo}/issues/${number}/labels`, { labels: [AI_GENERATED_LABEL] }).catch(() => undefined)
    return { number }
  },
  // True when GitHub closed it: "Decide for me" recorded a PR closed even when GitHub refused (auto-decide.ts).
  closePr: async (token, ref, n, comment) => {
    await gh(token, 'POST', `/repos/${ref.owner}/${ref.repo}/issues/${n}/comments`, { body: comment })
    const res = await gh(token, 'PATCH', `/repos/${ref.owner}/${ref.repo}/pulls/${n}`, { state: 'closed' })
    return res.ok
  },
  rerunFailed: async (token, ref, sha) => {
    // A red train's failed Actions runs, re-run once before any member is blamed.
    const res = await gh(token, 'GET', `/repos/${ref.owner}/${ref.repo}/commits/${sha}/check-runs?per_page=100`)
    if (!res.ok) return 0
    const body = (await res.json()) as { check_runs?: Array<{ conclusion?: string | null; details_url?: string | null }> }
    let n = 0
    for (const id of failedWorkflowRunIds(body.check_runs ?? [])) {
      const r = await gh(token, 'POST', `/repos/${ref.owner}/${ref.repo}/actions/runs/${id}/rerun-failed-jobs`)
      if (r.status === 201) n++
    }
    return n
  },
  deleteBranch: async (token, ref, branch) => {
    // Only Mushi's own train branches are ever deleted.
    if (!branch.startsWith('mushi/train/')) return
    await gh(token, 'DELETE', `/repos/${ref.owner}/${ref.repo}/git/refs/heads/${branch.split('/').map(encodeURIComponent).join('/')}`)
  },
  mergeMethod: async (token, ref, base) => {
    // Merge commits need allow_merge_commit and no linear-history rule (ruleset or classic protection).
    const repo = await gh(token, 'GET', `/repos/${ref.owner}/${ref.repo}`)
    const allowMerge = repo.ok ? ((await repo.json()) as { allow_merge_commit?: boolean }).allow_merge_commit !== false : true
    if (!allowMerge) return 'squash'
    const enc = base.split('/').map(encodeURIComponent).join('/')
    const rules = await gh(token, 'GET', `/repos/${ref.owner}/${ref.repo}/rules/branches/${enc}`)
    if (rules.ok && ((await rules.json()) as Array<{ type?: string }>).some((r) => r.type === 'required_linear_history')) return 'squash'
    const prot = await gh(token, 'GET', `/repos/${ref.owner}/${ref.repo}/branches/${enc}/protection`)
    if (prot.ok && ((await prot.json()) as { required_linear_history?: { enabled?: boolean } }).required_linear_history?.enabled) return 'squash'
    return 'merge'
  },
  trainMerge: gatedTrainMerge,
  upkeepHeld,
  // ADR 0102: a rolled-back release freezes its repo until the revert merges or a person lifts it.
  frozen: async (db, projectId, repo, token) => {
    const [owner, name] = repo.split('/')
    const open = await activeFreezes(db, {
      projectId,
      repo,
      isMerged: async (url) => {
        const m = /\/pull\/(\d+)/.exec(url)
        if (!m) return null
        const p = await fetchPullRequestDetails(token, { owner, repo: name }, Number(m[1]))
        return p ? p.merged : null
      },
      now: new Date(),
    })
    return open[0] ? freezeMessage(open[0]) : null
  },
  // ADR 0102: the quality gate on each member's head before it rides.
  quality: async (db, m, token, ref) => {
    const { data } = await db.from('fix_attempts').select('id, project_id, branch, llm_model').eq('id', m.fixAttemptId).maybeSingle()
    const attempt = data as { id: string; project_id: string; branch: string | null; llm_model: string | null } | null
    if (!attempt) return { allowed: false, reason: 'its fix was not found' }
    // One read of the PR's files per member per tick, shared by both gates.
    let files: ReturnType<typeof fetchPullRequestFiles> | null = null
    const filesOnce = () => (files ??= fetchPullRequestFiles(token, ref, m.prNumber))
    const q = await qualityDecision(db, { attempt, headSha: m.headSha, files: filesOnce, now: new Date(), title: m.title })
    if (!q.allowed) return { allowed: q.allowed, reason: q.reason }
    // ADR 0132: a high-risk member waits here for a person's read, so no train is built around it.
    // R4-2: the queue merges on its own, so only a person's verified decision on this head counts.
    const unread = await diffReadGateForPr(db, { projectId: attempt.project_id, token, ref, prNumber: m.prNumber, attemptIds: [attempt.id], headSha: m.headSha, files: filesOnce, recheckMs: REVIEW_RECHECK_MS, verifiedOnly: true })
    return unread ? { allowed: false, reason: null, detail: unread.message } : { allowed: true, reason: null }
  },
}

const liveDeps: MergeQueueDeps = {
  // A token limited to the PR's repo and the queue's permissions: merge, train branch, re-runs (ADR 0088).
  token: async (db, attempt) => {
    const pr = parsePullRequestUrl(canonicalPrUrl(attempt.pr_url) ?? '')
    if (!pr) return null
    return resolveProjectGithubToken(db as never, attempt.project_id, await installationIdForAttempt(db as never, attempt as never), {
      scope: githubJobScope('merge_queue', `${pr.owner}/${pr.repo}`),
    })
  },
  pull: fetchPullRequestDetails,
  checks: githubChecks,
  mergeWithoutCi: mergeWithoutCiAllowed,
  updateBranch: githubUpdateBranch,
  behindBy: githubBehindBy,
  ready: markPullRequestReady,
  // ADR 0102: check the head with the quality gate first and store its verdict; the shared
  // merge gate then reads it (and refuses a head the gate never checked).
  merge: async (db, input) => {
    if (input.fixAttemptId && input.expectedHeadSha) {
      try {
        const { data } = await db.from('fix_attempts').select('id, project_id, branch, llm_model').eq('id', input.fixAttemptId).maybeSingle()
        const attempt = data as { id: string; project_id: string; branch: string | null; llm_model: string | null } | null
        if (attempt) {
          const pr = await fetchPullRequestDetails(input.token, input.ref, input.number).catch(() => null)
          await qualityDecision(db, { attempt, headSha: input.expectedHeadSha, files: () => fetchPullRequestFiles(input.token, input.ref, input.number), now: new Date(), title: pr?.title ?? null })
        }
      } catch (err) {
        log.warn('quality gate check before merge failed', { err: err instanceof Error ? err.message : String(err) })
      }
    }
    return gatedMergePullRequest(db, input)
  },
  finalize: finalizeFixMerge,
  requeueReview: requeueReviewForNewHead,
  markKeyUsedUp: markCursorKeyExhausted,
  train: trainDeps,
  cursorKey: followupCursorKey,
  safety: (db, projectId) => safetyCheck(db as never, projectId, 'fix', { log }),
  noAgent: noAgentReason,
  createAgent: async (apiKey, input) => ({ agentId: (await createCursorAgentV1({ apiKey }, input)).agent.id }),
  agentDone: async (apiKey, agentId) => {
    const agent = await getCursorAgent({ apiKey }, agentId)
    if (!agent.latestRunId) return { done: false, result: null }
    const run = await getCursorRun({ apiKey }, agentId, agent.latestRunId)
    return { done: ['FINISHED', 'ERROR', 'CANCELLED', 'EXPIRED'].includes(String(run.status)), result: run.result ?? null }
  },
}

export async function handler(req: Request): Promise<Response> {
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ ok: false, error: { code: 'METHOD_NOT_ALLOWED' } }), { status: 405 })
  }
  const unauthorized = requireServiceRoleAuth(req)
  if (unauthorized) return unauthorized
  const body = (await req.json().catch(() => ({}))) as { projectId?: unknown; autoDecide?: unknown; limit?: unknown }
  const db = getServiceClient()
  const projectId = typeof body.projectId === 'string' ? body.projectId : undefined
  const decideDeps = {
    token: liveDeps.token,
    pull: liveDeps.pull,
    checks: liveDeps.checks,
    closePr: trainDeps.closePr,
    baseSha: trainDeps.branchSha,
    requeueReview: liveDeps.requeueReview,
    files: (token: string, ref: GithubRepoRef, n: number) => fetchPullRequestFiles(token, ref, n),
    // The quality gate (ADR 0102) on every PR "Decide for me" would queue.
    quality: async (qdb: SupabaseClient, a: { id: string; project_id: string; branch: string | null; pr_number: number | null }, token: string, ref: GithubRepoRef, headSha: string, title?: string | null) => {
      const out = await qualityDecision(qdb, {
        attempt: { id: a.id, project_id: a.project_id, branch: a.branch },
        headSha,
        files: () => (a.pr_number ? fetchPullRequestFiles(token, ref, a.pr_number) : Promise.resolve(null)),
        now: new Date(),
        title: title ?? null,
      })
      if (!out.quality) return { gateOn: false, row: null }
      // warn shows the verdict but stops nothing; only block gates the queue.
      return { gateOn: out.mode === 'block', row: { verdict: out.quality.verdict, reasons: out.quality.reasons, approvedAt: out.quality.approvedAt } }
    },
  }
  if (body.autoDecide === 'dry_run') {
    if (!projectId) return new Response(JSON.stringify({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'A dry run needs projectId.' } }), { status: 400 })
    const limit = Math.min(200, Math.max(1, Number(body.limit) || 50))
    const out = await runAutoDecide(db, decideDeps, { projectId, dryRun: true, limit })
    return new Response(JSON.stringify({ ok: true, data: out }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }
  // A failure here never stops the queue tick.
  const decided = await runAutoDecide(db, decideDeps, { projectId }).catch((err) => {
    log.child('merge-queue').warn('auto-decide failed', { err: err instanceof Error ? err.message : String(err) })
    return { tally: { error: 1 } as Record<string, number> }
  })
  // Once an hour (the tick at minute 1): set aside waiting reports Mushi gave up on and that saw no
  // fix run for 30 days (_shared/report-expiry.ts). Listed on /pipeline with Undo; never stops the tick.
  const now = new Date()
  const expired = now.getUTCMinutes() < 5
    ? await runAutoExpire(db, { now, projectId }).catch((err) => {
        log.child('merge-queue').warn('auto-expire failed', { err: err instanceof Error ? err.message : String(err) })
        return { expired: 0, looked: 0, failed: true }
      })
    : null
  // The health gate reads its switch once per tick (off unless mushi_runtime_config says otherwise).
  const healthGate = await createHealthGate(db, 'merge-queue')
  const tally = await runMergeQueue(db, { ...liveDeps, healthGate }, projectId)
  return new Response(JSON.stringify({ ok: true, data: { ...tally, autoDecide: decided.tally, autoExpire: expired } }), { status: 200, headers: { 'Content-Type': 'application/json' } })
}

if (typeof Deno !== 'undefined') {
  Deno.serve(withSentry('merge-queue', handler))
}
