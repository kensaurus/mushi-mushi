// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * merge-queue worker: one tick of "Merge when ready" (ADR 0041). Kept apart
 * from index.ts (which serves) so tests import it with fake GitHub and Cursor.
 */

import { activeAskRefusal } from '../_shared/person-changes-db.ts'
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import type { GithubRepoRef, PullRequestDetails } from '../_shared/github.ts'
import type { gatedMergePullRequest } from '../_shared/gated-merge.ts'
import type { finalizeFixMerge } from '../_shared/fix-merge.ts'
import type { requeueReviewForNewHead } from '../_shared/fix-review-db.ts'
import { log as rootLog } from '../_shared/logger.ts'
import { deciderFromConsoleSignals, isAgentAccount, type ConsoleSignals } from '../_shared/fix-decisions.ts'

/** The queue merges with no browser in the loop; the queueing request already checked its signals. */
const NO_SIGNALS: ConsoleSignals = { declared: false, reported: null, userAgent: null }
import { isExpress } from '../_shared/merge-train.ts'
import { runTrainTick, trainSettingsFrom, type TrainDeps } from './train.ts'
import { canonicalPrUrl } from '../_shared/pr-substance.ts'
import { deterministicCursorAgentId, type CreateCursorAgentV1Input } from '../_shared/cursor-cloud.ts'
import {
  CONFLICT_AGENT_TIMEOUT_MS,
  MAX_CONFLICT_AGENTS,
  conflictPrompt,
  nextQueueStep,
  reviewRefusal,
  type ChecksView,
} from '../_shared/merge-queue.ts'
import { isCursorKeyLimitError } from '../_shared/spend-down.ts'
import { conflictRowAfterRun, conflictSlotBack } from '../_shared/work-modes.ts'
import { OFF_GATE, pauseReason, type HealthGate } from '../_shared/health-gate.ts'
import { dbReadFailure, retryTransientRead } from '../_shared/error-codes.ts'
import { NO_AGENT_UNREADABLE, type noAgentReason } from '../_shared/ai-scan/no-agent.ts'
import type { SafetyVerdict } from '../_shared/safety-stops.ts'
import { settleClosedQueueRows } from '../_shared/merge-queue-settle.ts'
import { OWNER_MERGES_MESSAGE, ownerMergesOnly } from '../_shared/owner-merges.ts'
import { UPKEEP_CONFLICT, UPKEEP_UNREAD, upkeepNeedsPress } from '../_shared/upkeep-link.ts'
import { isUpkeepFix, provenCommits } from '../_shared/upkeep-link-db.ts'

const log = rootLog.child('merge-queue')
const LEASE_MS = 4 * 60_000
const BLOCKED_RECHECKS_PER_TICK = 10

export interface QueueRow {
  id: string
  fix_attempt_id: string
  project_id: string
  repo: string
  pr_number: number
  state: string
  detail: string | null
  head_sha: string | null
  queued_by: string | null
  conflict_agents: number
  cursor_agent_id: string | null
  agent_started_at: string | null
  agent_head_sha: string | null
  /** A local worker lane holds the conflict (ADR 0049); absent before migration 20261027180000. */
  local_claim_id?: string | null
}

const ROW_COLUMNS =
  'id, train_id, fix_attempt_id, project_id, repo, pr_number, state, detail, head_sha, queued_by, conflict_agents, cursor_agent_id, agent_started_at, agent_head_sha, local_claim_id, queued_at, updated_at, claimed_until'

/** Everything that talks to GitHub, Cursor or the merge path; index.ts wires the live ones. */
export interface MergeQueueDeps {
  now?: () => Date
  token: (db: SupabaseClient, attempt: AttemptRow) => Promise<string | null>
  pull: (token: string, ref: GithubRepoRef, n: number) => Promise<PullRequestDetails | null>
  checks: (token: string, ref: GithubRepoRef, sha: string) => Promise<ChecksView>
  updateBranch: (token: string, ref: GithubRepoRef, n: number, headSha: string) => Promise<{ ok: boolean; conflict: boolean; message?: string }>
  /** Commits on `base` that `head` does not have yet (GitHub compare). */
  behindBy: (token: string, ref: GithubRepoRef, base: string, head: string) => Promise<number>
  ready: (token: string, ref: GithubRepoRef, n: number) => Promise<{ ok: boolean; message?: string }>
  merge: typeof gatedMergePullRequest
  finalize: typeof finalizeFixMerge
  cursorKey: (db: SupabaseClient, projectId: string) => Promise<{ ok: true; apiKey: string; model: string | null; keyId?: string | null } | { ok: false; reason: string }>
  /** Marks a Cursor key whose account reached its usage limit (byok_keys.exhausted_until). */
  markKeyUsedUp?: (db: SupabaseClient, keyId: string, reason: string) => Promise<void>
  createAgent: (apiKey: string, input: CreateCursorAgentV1Input) => Promise<{ agentId: string }>
  agentDone: (apiKey: string, agentId: string) => Promise<{ done: boolean; result: string | null }>
  requeueReview: typeof requeueReviewForNewHead
  /**
   * The app lets a PR merge when no CI ran on it (`project_settings.merge_without_ci`,
   * ADR 0083). Absent, or a failed read: it does not.
   */
  mergeWithoutCi?: (db: SupabaseClient, projectId: string) => Promise<boolean>
  /** Release trains (ADR 0044); absent → every app merges PR by PR. */
  train?: Omit<TrainDeps, 'pull' | 'checks' | 'mergeWithoutCi' | 'updateBranch' | 'ready' | 'finalize' | 'requeueReview' | 'now'>
  /**
   * The health gate (ADR 0054, Proposed); absent = off. It can only withhold:
   * a paused app's train tick, a PR's turn, or a new conflict agent waits for
   * a later tick. It never sits around `merge` / `train.trainMerge`.
   */
  healthGate?: HealthGate
  /**
   * "Pause: Coding agents" and the app's safety stops (ADR 0092), asked
   * before a conflict agent starts: it pushes to the PR branch like a fix.
   * Required, so a wiring that forgets it does not compile; no insert
   * trigger stands behind this path. index.ts: safetyCheck(db, p, 'fix').
   */
  safety: (db: SupabaseClient, projectId: string) => Promise<SafetyVerdict>
  /** Whether a person must clean the repo before an agent opens it (ADR 0101). Required, like `safety`. */
  noAgent: typeof noAgentReason
}

export interface AttemptRow {
  id: string
  project_id: string
  report_id: string | null
  agent: string | null
  branch: string | null
  commit_sha: string | null
  pr_url: string | null
  pr_number: number | null
  repo_id: string | null
  summary: string | null
}

async function event(db: SupabaseClient, row: QueueRow, status: 'ok' | 'fail' | 'pending', label: string, detail: string, dedupe: string) {
  const { error } = await db.from('fix_events').insert({
    fix_attempt_id: row.fix_attempt_id,
    project_id: row.project_id,
    kind: 'merge_queue',
    status,
    label,
    detail: detail.slice(0, 500),
    at: new Date().toISOString(),
    dedupe_key: dedupe,
    payload: { repo: row.repo, pr: row.pr_number },
  })
  if (error && (error as { code?: string }).code !== '23505') log.warn('merge-queue event not written', { rowId: row.id, err: error.message })
}

export async function processRow(db: SupabaseClient, row: QueueRow, deps: MergeQueueDeps, opts: { trainMode?: boolean } = {}): Promise<string> {
  const now = deps.now ?? (() => new Date())
  const set = async (patch: Record<string, unknown>) => {
    await db.from('fix_merge_queue').update({ ...patch, updated_at: now().toISOString(), claimed_until: null }).eq('id', row.id)
  }
  const { data: attemptData } = await db
    .from('fix_attempts')
    .select('id, project_id, report_id, agent, branch, commit_sha, pr_url, pr_number, repo_id, summary')
    .eq('id', row.fix_attempt_id)
    .maybeSingle()
  const attempt = attemptData as AttemptRow | null
  if (!attempt?.pr_url) {
    await set({ state: 'removed', detail: 'The fix has no pull request any more.' })
    return 'removed'
  }
  const [owner, repo] = row.repo.split('/')
  const ref: GithubRepoRef = { owner, repo }
  const token = await deps.token(db, attempt)
  if (!token) {
    await set({ state: 'blocked', detail: 'Mushi Mushi has no GitHub access to this repository.' })
    return 'blocked'
  }
  const pull = await deps.pull(token, ref, row.pr_number)
  if (!pull) {
    await set({ state: 'removed', detail: 'GitHub no longer finds this pull request.' })
    return 'removed'
  }
  const head = pull.headSha ?? null

  // A local worker lane holds the conflict (ADR 0049): wait for its push, or
  // free the row when its claim ended without freeing it (the daemon died).
  if (row.state === 'resolving' && row.local_claim_id) {
    return localConflict(db, row, row.local_claim_id, attempt, head, deps, set, now)
  }

  // A conflict agent is working: wait for its push, or give up after a while.
  if (row.state === 'resolving' && row.cursor_agent_id) {
    if (head && head !== row.agent_head_sha) {
      await set({ state: 'waiting', detail: 'The agent pushed a merge; checking it.', head_sha: head, cursor_agent_id: null })
      await event(db, row, 'ok', 'Conflict resolved by an agent', `New head ${head.slice(0, 7)}; the queue continues.`, `mq-resolved:${row.id}:${head}`)
      return 'resolved'
    }
    const key = await deps.cursorKey(db, row.project_id)
    const started = row.agent_started_at ? Date.parse(row.agent_started_at) : now().getTime()
    if (key.ok) {
      const status = await deps.agentDone(key.apiKey, row.cursor_agent_id).catch(() => ({ done: false, result: null }))
      if (status.done) {
        const why = status.result?.split('\n').find((l) => l.trim())?.slice(0, 300) ?? 'The agent finished without pushing a merge.'
        await set({ state: 'blocked', detail: `Merge conflict needs you: ${why}`, cursor_agent_id: null })
        return 'blocked'
      }
    }
    if (now().getTime() - started > CONFLICT_AGENT_TIMEOUT_MS) {
      await set({ state: 'blocked', detail: 'The conflict agent did not push within 90 minutes. Resolve it on GitHub.', cursor_agent_id: null })
      return 'blocked'
    }
    await set({})
    return 'resolving'
  }

  const checks = head ? await deps.checks(token, ref, head) : { pending: 0, failed: [] }
  const mergeWithoutCi = deps.mergeWithoutCi ? await deps.mergeWithoutCi(db, row.project_id).catch(() => false) : false
  const upkeep = await isUpkeepFix(db, attempt)
  if (upkeep && head && !pull.merged && (pull.state ?? 'open') === 'open') {
    // Upkeep goes on only with the commit a person sent on (ADR 0161).
    const proven = row.head_sha ? null : await provenCommits(db, [attempt.id])
    if (!row.head_sha && !proven) {
      await set(row.state === 'blocked' ? {} : { detail: UPKEEP_UNREAD })
      return 'waiting'
    }
    const press = upkeepNeedsPress(row, proven?.get(attempt.id) ?? null, head)
    if (press) {
      await set(press)
      return 'blocked'
    }
  }
  const step = nextQueueStep(
    { state: pull.state, merged: pull.merged, draft: pull.draft, mergeable: pull.mergeable, mergeableState: pull.mergeableState, headSha: head },
    checks,
    { mergeWithoutCi, queuedByPerson: !!row.queued_by && !isAgentAccount(row.queued_by), upkeep },
  )
  // A train app's PR comes here only to have its conflict with main resolved
  // (ADR 0044): anything else sends it back to the next train, so it never
  // merges alone.
  if (opts.trainMode && step.do !== 'resolve' && step.do !== 'done' && step.do !== 'drop') {
    await set({ state: 'queued', detail: 'No longer conflicts with the base branch; it rides the next release train.', cursor_agent_id: null })
    return 'to_train'
  }
  switch (step.do) {
    case 'done':
      await set({ state: 'merged', detail: 'Merged.', merged_at: pull.mergedAt ?? now().toISOString() })
      return 'merged'
    case 'drop':
      await set({ state: 'removed', detail: step.reason })
      return 'removed'
    case 'wait':
      await set({ state: 'waiting', detail: step.reason, head_sha: head })
      return 'waiting'
    case 'blocked': {
      // GitHub reports a PR with red checks as "blocked", not "behind", even
      // when its base moved. When it is behind, update it: the base may now
      // carry the fix (2026-10-23: PRs that failed on a stale SDK or a
      // security audit stayed held after main fixed both). Once updated it is
      // not behind until main moves again, so this cannot loop.
      if (/^CI fail(ed|s)/.test(step.reason) && head && pull.baseRef) {
        const behind = await deps.behindBy(token, ref, pull.baseRef, head).catch(() => 0)
        if (behind > 0) {
          const r = await deps.updateBranch(token, ref, row.pr_number, head)
          if (r.ok) {
            await set({ state: 'waiting', detail: `CI failed on an older base; updated with ${behind} new commit${behind === 1 ? '' : 's'} from ${pull.baseRef} and checking again.`, head_sha: head })
            await event(db, row, 'pending', 'Merge queue: branch updated', 'CI had failed on an older base; GitHub merged the new base into it and CI runs again.', `mq-update:${row.id}:${head}`)
            return 'updated'
          }
          if (r.conflict) return resolve(db, row, attempt, pull, head, deps, set, now)
        }
      }
      await set({ state: 'blocked', detail: step.reason, head_sha: head })
      if (row.state !== 'blocked') await event(db, row, 'fail', 'Merge queue: needs you', step.reason, `mq-blocked:${row.id}:${head}`)
      return 'blocked'
    }
    case 'ready': {
      const r = await deps.ready(token, ref, row.pr_number)
      await set({ state: 'waiting', detail: r.ok ? 'Marked ready for review; checking again.' : `Could not mark it ready: ${r.message ?? 'GitHub refused'}`, head_sha: head })
      return 'waiting'
    }
    case 'update': {
      const r = await deps.updateBranch(token, ref, row.pr_number, head ?? '')
      if (r.ok) {
        await set({ state: 'waiting', detail: 'Updated with the base branch; waiting for CI on the new head.', head_sha: head })
        await event(db, row, 'pending', 'Merge queue: branch updated', 'The branch was behind; GitHub merged the base into it. CI runs on the new head.', `mq-update:${row.id}:${head}`)
        return 'updated'
      }
      if (!r.conflict) {
        await set({ state: 'blocked', detail: `GitHub did not update the branch: ${r.message ?? 'unknown error'}`, head_sha: head })
        return 'blocked'
      }
      return resolve(db, row, attempt, pull, head, deps, set, now)
    }
    case 'resolve':
      return resolve(db, row, attempt, pull, head, deps, set, now)
    case 'merge': {
      const outcome = await deps.merge(db, {
        projectId: row.project_id,
        token,
        ref,
        number: row.pr_number,
        fixAttemptId: row.fix_attempt_id,
        pull: { headSha: head, baseRepoId: pull.baseRepoId ?? null, baseRepoFullName: pull.baseRepoFullName ?? null },
        caller: 'service',
        userId: row.queued_by,
        reason: 'merge_queue',
        expectedHeadSha: head,
        override: false,
        overrideReason: null,
        confirmPendingReview: false,
        authMethod: 'service',
        role: null,
        merge: { mergeMethod: 'squash', commitTitle: attempt.summary ? `fix: ${attempt.summary.slice(0, 72)}` : undefined },
      })
      if (!outcome.ok) {
        // A stale "merge" verdict after an update waits for the re-review
        // (asked for here too; the push webhook asks as well); a fix-first,
        // a hold or no review is held with a reason that says what happens next.
        const r = reviewRefusal(outcome.code, outcome.message, outcome.review, upkeep)
        if (r.requeueReview) {
          await deps.requeueReview(
            db,
            { fixAttemptId: attempt.id, projectId: attempt.project_id, reportId: attempt.report_id, prUrl: attempt.pr_url },
            head,
            now(),
          )
        }
        await set({ state: r.state, detail: r.detail, head_sha: head })
        return r.state
      }
      if (!outcome.result.merged) {
        await set({ state: 'waiting', detail: outcome.result.message ?? 'GitHub did not merge yet; trying again.', head_sha: head })
        return 'waiting'
      }
      await set({ state: 'merged', detail: 'Merged.', merged_at: now().toISOString(), head_sha: head })
      try {
        // R4-2: queued with "Verify it's you": the merge is that person's verified decision. Read on its
        // own, so a database without the column still finalizes (then unverified, as before).
        let queuedProof: string | null = null
        if (row.queued_by) {
          const { data: qp, error: qpErr } = await db.from('fix_merge_queue').select('queued_proof_id').eq('id', row.id).maybeSingle()
          if (!qpErr) queuedProof = (qp as { queued_proof_id?: string | null } | null)?.queued_proof_id ?? null
        }
        await deps.finalize(db as never, {
          id: attempt.id,
          project_id: attempt.project_id,
          report_id: attempt.report_id ?? '',
          agent: attempt.agent,
          branch: attempt.branch,
          commit_sha: head,
          pr_url: attempt.pr_url,
          pr_number: row.pr_number,
          merged_at: null,
        }, {
          prUrl: canonicalPrUrl(attempt.pr_url) ?? attempt.pr_url ?? '',
          prNumber: row.pr_number,
          repository: row.repo,
          actorUserId: row.queued_by,
          source: 'merge_queue',
          ...(row.queued_by ? { decider: deciderFromConsoleSignals(row.queued_by, NO_SIGNALS, queuedProof) } : {}),
        } as never)
      } catch (err) {
        log.warn('finalize after a queued merge failed', { rowId: row.id, err: err instanceof Error ? err.message : String(err) })
      }
      await event(db, row, 'ok', 'Merged from the queue', `Squash-merged ${head?.slice(0, 7) ?? ''} after CI passed.`, `mq-merged:${row.id}`)
      return 'merged'
    }
  }
}

async function localConflict(
  db: SupabaseClient,
  row: QueueRow,
  claimId: string,
  attempt: AttemptRow,
  head: string | null,
  deps: MergeQueueDeps,
  set: (p: Record<string, unknown>) => Promise<void>,
  now: () => Date,
): Promise<string> {
  const at = now().toISOString()
  if (head && head !== row.agent_head_sha) {
    // The lane pushed its merge; its done call may still be on its way. Whoever
    // frees the row first (here or POST /v1/worker/claims/:id/done) re-queues the review.
    const { data: moved } = await db
      .from('fix_merge_queue')
      .update({ state: 'waiting', detail: 'A local worker pushed a merge; checking it.', head_sha: head, local_claim_id: null, updated_at: at, claimed_until: null })
      .eq('id', row.id)
      .eq('local_claim_id', claimId)
      .eq('state', 'resolving')
      .select('id')
    if (moved && (moved as unknown[]).length > 0) {
      await event(db, row, 'ok', 'Conflict resolved by a local worker', `New head ${head.slice(0, 7)}; the queue continues.`, `mq-resolved:${row.id}:${head}`)
      await deps.requeueReview(db, { fixAttemptId: attempt.id, projectId: attempt.project_id, reportId: attempt.report_id, prUrl: attempt.pr_url }, head, now())
    }
    return 'resolved'
  }
  const { data, error } = await db.from('work_claims').select('id, status, lease_until, outcome, failure_kind, detail').eq('id', claimId).maybeSingle()
  const claim = data as { status: string; lease_until: string; outcome: string | null; failure_kind: string | null; detail: string | null } | null
  // Unreadable, or still working inside its lease: wait.
  if (error || (claim && claim.status === 'active' && Date.parse(claim.lease_until) > now().getTime())) {
    await set({})
    return 'resolving_local'
  }
  let outcome = claim?.outcome ?? 'lease_expired'
  let failureKind = claim?.failure_kind ?? 'infra'
  if (!claim || claim.status === 'active') {
    outcome = 'lease_expired'
    failureKind = 'infra'
    if (claim) {
      await db
        .from('work_claims')
        .update({ status: 'expired', outcome: 'lease_expired', failure_kind: 'infra', finished_at: at, updated_at: at, detail: 'The worker stopped renewing its lease (it was stopped, lost its network or crashed).' })
        .eq('id', claimId)
        .eq('status', 'active')
    }
  }
  const patch: Record<string, unknown> = { ...conflictRowAfterRun({ outcome, failureKind, detail: claim?.detail ?? 'its lease ran out', headAfter: null, laneName: 'a local lane' }), updated_at: at, claimed_until: null }
  if (conflictSlotBack(outcome, failureKind) && row.conflict_agents > 0) patch.conflict_agents = row.conflict_agents - 1
  await db.from('fix_merge_queue').update(patch).eq('id', row.id).eq('local_claim_id', claimId).eq('state', 'resolving')
  return 'blocked'
}

async function resolve(
  db: SupabaseClient,
  row: QueueRow,
  attempt: AttemptRow,
  pull: PullRequestDetails,
  head: string | null,
  deps: MergeQueueDeps,
  set: (p: Record<string, unknown>) => Promise<void>,
  now: () => Date,
): Promise<string> {
  // No agent is sent to an upkeep pull request (ADR 0161).
  if (await isUpkeepFix(db, attempt)) {
    await set({ state: 'blocked', detail: UPKEEP_CONFLICT, head_sha: head })
    return 'blocked'
  }
  if (row.conflict_agents >= MAX_CONFLICT_AGENTS) {
    await set({ state: 'blocked', detail: `Merge conflict: ${MAX_CONFLICT_AGENTS} agent runs did not resolve it. Resolve it on GitHub.`, head_sha: head })
    return 'blocked'
  }
  // Stop the line: a conflict agent runs on the follow-up key; while a Health
  // check stops follow-ups for this app, the row waits instead of failing.
  const health = await (deps.healthGate ?? OFF_GATE).check(row.project_id, 'followups')
  if (health.withhold) {
    await set({ detail: `Merge conflict; waits for a conflict agent. ${pauseReason(health)}`.slice(0, 500), head_sha: head })
    return 'conflict_health_paused'
  }
  // A paused app, or an open safety stop: the row waits as it does for the
  // health gate (no agent, no slot used) and starts once the pause lifts.
  const safety = await deps.safety(db, row.project_id)
  if (!safety.allowed) {
    await set({ detail: `Merge conflict; waits for a conflict agent. ${safety.reason}`.slice(0, 500), head_sha: head })
    return 'conflict_paused'
  }
  // A repo a person must clean first: the row waits the same way.
  const noAgent = await deps.noAgent(db, row.project_id)
  if (noAgent !== false) {
    await set({ detail: `Merge conflict; waits for a conflict agent. ${noAgent ?? NO_AGENT_UNREADABLE}`.slice(0, 500), head_sha: head })
    return 'conflict_needs_person'
  }
  // A person's ask for changes is being made on the PR (MB-007): the conflict agent waits, no slot used.
  const asked = await activeAskRefusal(db, [row.fix_attempt_id], null, now())
  if (asked) {
    await set({ detail: 'Merge conflict; waits until the changes a person asked for are in.', head_sha: head })
    return 'conflict_changes_asked'
  }
  const key = await deps.cursorKey(db, row.project_id)
  if (!key.ok) {
    await set({ state: 'blocked', detail: `Merge conflict. ${key.reason}`, head_sha: head })
    return 'blocked'
  }
  // Never Cursor's account default: it may be a cheaper model than the app chose.
  if (!key.model) {
    await set({ state: 'blocked', detail: 'Merge conflict. No model is chosen for review changes or for this app, so no agent starts. Choose one in Settings > AI keys.', head_sha: head })
    return 'blocked'
  }
  const prUrl = canonicalPrUrl(attempt.pr_url) ?? attempt.pr_url!
  const repoUrl = `https://github.com/${row.repo}`
  const agentId = await deterministicCursorAgentId(`merge-queue:${row.id}:${head ?? ''}`)
  try {
    await deps.createAgent(key.apiKey, {
      prompt: conflictPrompt({ prUrl, baseRef: pull.baseRef ?? 'main', headRef: pull.headRef ?? attempt.branch ?? 'the PR branch' }),
      repoUrl,
      prUrl,
      workOnCurrentBranch: true,
      autoCreatePR: false,
      agentId,
      name: `Mushi Mushi merge conflict #${row.pr_number}`,
      model: key.model,
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    if (isCursorKeyLimitError(message)) {
      // The key's account is used up: mark it so the next tick takes another key; the row waits.
      if (key.keyId) await deps.markKeyUsedUp?.(db, key.keyId, message)
      await set({ detail: 'Merge conflict: the Cursor key reached its usage limit; it waits for another key.', head_sha: head })
      return 'key_used_up'
    }
    if (!/agent_id_conflict|already exists/i.test(message)) {
      await set({ state: 'blocked', detail: `Merge conflict; Cursor did not start an agent: ${message.slice(0, 200)}`, head_sha: head })
      return 'blocked'
    }
  }
  await set({
    state: 'resolving',
    detail: 'Merge conflict: a Cursor agent is merging the base branch into the PR.',
    head_sha: head,
    cursor_agent_id: agentId,
    agent_started_at: now().toISOString(),
    agent_head_sha: head,
    conflict_agents: row.conflict_agents + 1,
  })
  await event(db, row, 'pending', 'Merge queue: conflict sent to an agent', 'A Cursor agent is merging the base branch into this PR and resolving the conflict.', `mq-conflict:${row.id}:${head}`)
  return 'resolving'
}

/** Queue rows whose fix is an express one (ADR 0044): it merges alone, as before trains. */
async function expressRowIds(db: SupabaseClient, rows: Array<{ id: string; fix_attempt_id: string }>): Promise<Set<string>> {
  if (!rows.length) return new Set()
  const { data: atts } = await db.from('fix_attempts').select('id, report_id').in('id', rows.map((r) => r.fix_attempt_id))
  const reportIds = ((atts ?? []) as Array<{ report_id: string | null }>).map((a) => a.report_id).filter((x): x is string => !!x)
  const { data: reps } = reportIds.length ? await db.from('reports').select('id, severity, source').in('id', reportIds) : { data: [] }
  const out = new Set<string>()
  for (const r of rows) {
    const rid = ((atts ?? []) as Array<{ id: string; report_id: string | null }>).find((a) => a.id === r.fix_attempt_id)?.report_id
    const rep = ((reps ?? []) as Array<{ id: string; severity: string | null; source: string | null }>).find((x) => x.id === rid)
    if (rep && isExpress(rep)) out.add(r.id)
  }
  return out
}

const IN_PROGRESS: Record<string, number> = { resolving: 0, waiting: 1, queued: 2, blocked: 3 }

/**
 * The PR a repo works on: the one already in progress (a conflict agent, or
 * CI on an updated branch), then the oldest queued. One console request
 * queues a whole app at the same instant, so `queued_at` alone ties and a
 * tick picked a different PR each time: four in CI at once (2026-10-23).
 */
export function queueOrder(a: { state: string; queued_at: string; pr_number: number }, b: { state: string; queued_at: string; pr_number: number }): number {
  return (IN_PROGRESS[a.state] ?? 9) - (IN_PROGRESS[b.state] ?? 9) || (a.queued_at ?? '').localeCompare(b.queued_at ?? '') || a.pr_number - b.pr_number
}

/** Conflict agents running at once in one train repo: each agent's push runs that repo's CI. */
export const CONFLICT_AGENTS_PER_REPO = 2

/**
 * A train app's `resolving` rows (ADR 0044) get their own pass, because the
 * train tick holds the repo on every tick: the single-PR loop skipped them,
 * and from 2026-10-24 to 10-26 fourteen glot.it rows sat in `resolving` with
 * no agent ever started. Every running agent is polled; new ones start,
 * oldest first, while fewer than CONFLICT_AGENTS_PER_REPO run in the repo;
 * the rest wait their turn and say how many are ahead.
 */
export function pickConflictRows<T extends { repo: string; cursor_agent_id: string | null; local_claim_id?: string | null; state: string; queued_at: string; pr_number: number }>(
  rows: T[],
): { work: T[]; inLine: Array<{ row: T; ahead: number }> } {
  const work: T[] = []
  const inLine: Array<{ row: T; ahead: number }> = []
  const byRepo = new Map<string, T[]>()
  for (const r of rows) byRepo.set(r.repo, [...(byRepo.get(r.repo) ?? []), r])
  for (const repoRows of byRepo.values()) {
    // A local worker's conflict (ADR 0049) runs as an agent too: its push runs CI.
    const running = repoRows.filter((r) => r.cursor_agent_id || r.local_claim_id)
    const waiting = repoRows.filter((r) => !r.cursor_agent_id && !r.local_claim_id).sort(queueOrder)
    const free = Math.max(0, CONFLICT_AGENTS_PER_REPO - running.length)
    work.push(...running, ...waiting.slice(0, free))
    waiting.slice(free).forEach((row, i) => inLine.push({ row, ahead: running.length + free + i }))
  }
  return { work, inLine }
}

export async function runMergeQueue(db: SupabaseClient, deps: MergeQueueDeps, projectId?: string): Promise<Record<string, number>> {
  const now = deps.now ?? (() => new Date())
  const gate = deps.healthGate ?? OFF_GATE
  const nowIso = now().toISOString()
  // A read, so one retry on a gateway page is safe. A second outage answer
  // throws TransientDbError: withSentry logs a warn and answers 503, and the
  // next tick tries again (Sentry 7821462678, Cloudflare 521, 2026-10-31).
  const { data, error } = await retryTransientRead(() => {
    let q = db.from('fix_merge_queue').select(ROW_COLUMNS).in('state', ['queued', 'waiting', 'resolving', 'blocked'])
    if (projectId) q = q.eq('project_id', projectId)
    return q.order('queued_at', { ascending: true }).limit(500)
  })
  if (error) throw dbReadFailure('merge-queue read failed', error)
  const tally: Record<string, number> = {}
  const read = (data ?? []) as Array<QueueRow & { claimed_until: string | null; queued_at: string; updated_at: string | null; train_id: string | null }>
  // A PR already closed or merged leaves the queue first, whatever holds its
  // repo's train (a health pause, no token, a PR GitHub no longer returns).
  const settled = await settleClosedQueueRows(db, read, nowIso)
  if (settled.size) tally.settled = settled.size
  const all = read.filter((r) => !settled.has(r.id))
  // A row leased by a tick still running holds its repo.
  const repos = new Set<string>(all.filter((r) => r.claimed_until && r.claimed_until >= nowIso).map((r) => r.repo))
  let rows = all.filter((r) => !r.claimed_until || r.claimed_until < nowIso).sort(queueOrder)
  let conflictRows: typeof rows = []

  // "Only the owner merges" (ADR 0088 amendment): such an app's rows never move, whoever queued them.
  // The row says who merges it; once the owner does, it settles above.
  for (const p of new Set(rows.map((r) => r.project_id))) {
    const rule = await ownerMergesOnly(db, p)
    if (rule === 'off') continue
    // A row an agent is resolving finishes its step; the merge itself is refused either way.
    const still = rows.filter((x) => x.project_id === p && x.state !== 'resolving')
    for (const r of rule === 'on' ? still.filter((x) => x.state !== 'blocked' || x.detail !== OWNER_MERGES_MESSAGE) : []) {
      await db.from('fix_merge_queue').update({ state: 'blocked', detail: OWNER_MERGES_MESSAGE, updated_at: nowIso }).eq('id', r.id).in('state', ['queued', 'waiting', 'blocked'])
    }
    rows = rows.filter((r) => !still.includes(r))
    tally.owner_merges = (tally.owner_merges ?? 0) + 1
  }

  // Release trains (ADR 0044): apps in train mode batch their approved PRs;
  // only express fixes (security advisories, critical bugs) merge alone.
  if (deps.train) {
    const projectIds = [...new Set(rows.map((r) => r.project_id))]
    const { data: settings } = projectIds.length
      ? await db.from('project_settings').select('project_id, release_mode, train_interval_minutes, train_max_members').in('project_id', projectIds)
      : { data: [] }
    const trainProjects = new Map(((settings ?? []) as Array<{ project_id: string; release_mode?: string | null; train_interval_minutes?: number | null; train_max_members?: number | null }>)
      .filter((s) => (s.release_mode ?? 'train') === 'train')
      .map((s) => [s.project_id, trainSettingsFrom(s)]))
    const express = await expressRowIds(db, rows.filter((r) => trainProjects.has(r.project_id)))
    const byRepo = new Map<string, typeof rows>()
    for (const r of rows) if (trainProjects.has(r.project_id) && !express.has(r.id) && r.state !== 'resolving') byRepo.set(r.repo, [...(byRepo.get(r.repo) ?? []), r])
    for (const [repo, repoRows] of byRepo) {
      if (repos.has(repo)) continue
      const lead = repoRows[0]
      // Stop the line: a Health check that stops the train for this app (GitHub
      // access) leaves the repo's rows queued for a later tick.
      if ((await gate.check(lead.project_id, 'train')).withhold) {
        tally.train_health_paused = (tally.train_health_paused ?? 0) + 1
        continue
      }
      const until = new Date(now().getTime() + LEASE_MS).toISOString()
      const { data: claimed } = await db.from('fix_merge_queue').update({ claimed_until: until }).eq('id', lead.id).or(`claimed_until.is.null,claimed_until.lt.${nowIso}`).select('id')
      if (!claimed || (claimed as unknown[]).length === 0) continue
      repos.add(repo)
      let outcome: string
      try {
        const { data: att } = await db.from('fix_attempts').select('id, project_id, report_id, agent, branch, commit_sha, pr_url, pr_number, repo_id, summary').eq('id', lead.fix_attempt_id).maybeSingle()
        const token = att ? await deps.token(db, att as AttemptRow) : null
        outcome = token
          ? await runTrainTick(db, { repo, projectId: lead.project_id, token, rows: repoRows, settings: trainProjects.get(lead.project_id)! }, { ...deps.train, pull: deps.pull, checks: deps.checks, mergeWithoutCi: deps.mergeWithoutCi, updateBranch: deps.updateBranch, ready: deps.ready, finalize: deps.finalize, requeueReview: deps.requeueReview, now })
          : 'no_token'
      } catch (err) {
        log.warn('release train tick failed', { repo, err: err instanceof Error ? err.message : String(err) })
        outcome = 'train_error'
      }
      await db.from('fix_merge_queue').update({ claimed_until: null }).eq('id', lead.id)
      tally[`train_${outcome}`] = (tally[`train_${outcome}`] ?? 0) + 1
    }
    // Train apps keep two things on the single-PR path: express fixes, and
    // PRs a conflict agent is resolving (the train marked them `resolving`).
    // The latter do not share the repo's one-row slot the train just took.
    conflictRows = rows.filter((r) => trainProjects.has(r.project_id) && !express.has(r.id) && r.state === 'resolving')
    rows = rows.filter((r) => !trainProjects.has(r.project_id) || express.has(r.id))
  }
  // One active row per repo, then some blocked re-checks.
  const picked: QueueRow[] = []
  for (const r of rows) {
    if (r.state === 'blocked' || repos.has(r.repo)) continue
    repos.add(r.repo)
    picked.push(r)
  }
  // A blocked row is looked at again only in a repo with nothing else moving,
  // so a re-check that updates its branch never puts a second PR into CI.
  for (const r of rows) {
    if (picked.length >= repos.size + BLOCKED_RECHECKS_PER_TICK) break
    if (r.state !== 'blocked' || repos.has(r.repo)) continue
    repos.add(r.repo)
    picked.push(r)
  }
  const { work: conflictWork, inLine } = pickConflictRows(conflictRows)
  for (const { row, ahead } of inLine) {
    const detail = `Conflicts with the base branch; waits for a free conflict agent (${ahead} ahead in this repo), then rides a release train.`
    if (row.detail !== detail) await db.from('fix_merge_queue').update({ detail, updated_at: nowIso }).eq('id', row.id)
  }
  const trainResolving = new Set(conflictWork.map((r) => r.id))
  for (const row of [...picked, ...conflictWork]) {
    // A PR's turn on the single-PR path is the train's admission for that app;
    // a train app's conflict row is gated where its agent would start (resolve).
    if (!trainResolving.has(row.id) && (await gate.check(row.project_id, 'train')).withhold) {
      tally.health_paused = (tally.health_paused ?? 0) + 1
      continue
    }
    const until = new Date(now().getTime() + LEASE_MS).toISOString()
    // Compare-and-set on the local claim too: a lane that claimed the row after
    // this tick read it (ADR 0049) wins, and this tick leaves the row alone.
    const lease = db
      .from('fix_merge_queue')
      .update({ claimed_until: until })
      .eq('id', row.id)
      .or(`claimed_until.is.null,claimed_until.lt.${nowIso}`)
    const { data: claimed } = await (row.local_claim_id ? lease.eq('local_claim_id', row.local_claim_id) : lease.is('local_claim_id', null)).select('id')
    if (!claimed || (claimed as unknown[]).length === 0) continue
    let outcome: string
    try {
      outcome = await processRow(db, row, deps, { trainMode: trainResolving.has(row.id) })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      log.warn('merge-queue row failed', { rowId: row.id, err: message })
      await db.from('fix_merge_queue').update({ claimed_until: null, detail: `Will retry: ${message.slice(0, 200)}` }).eq('id', row.id)
      outcome = 'error'
    }
    tally[outcome] = (tally[outcome] ?? 0) + 1
  }
  return tally
}
