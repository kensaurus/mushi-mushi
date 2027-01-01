// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * merge-queue release trains (ADR 0044): one tick for one repo in `train`
 * mode. Batches the repo's approved fix PRs into one branch and one pull
 * request, waits for its CI, merges it through the review gate with a merge
 * commit (GitHub then marks every member PR merged) or, where the repo keeps
 * a linear history, a squash (Mushi then closes each member as shipped), and
 * bisects a red train.
 * Kept apart from worker.ts (single-PR merges) and from index.ts (live I/O)
 * so tests drive it with fake GitHub calls.
 */

import { scopeIsOnlyObjection } from '../_shared/scope-decision.ts'
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import type { GithubRepoRef, PullRequestDetails } from '../_shared/github.ts'
import type { finalizeFixMerge } from '../_shared/fix-merge.ts'
import type { gatedTrainMerge, TrainMember } from '../_shared/gated-merge.ts'
import type { requeueReviewForNewHead } from '../_shared/fix-review-db.ts'
import { DRAFT_WAITS_FOR_PERSON, MAX_CONFLICT_AGENTS, NO_CI_DETAIL, checkNameList, failuresOnBase, nothingTested, splitRefusedMembers, type ChecksView } from '../_shared/merge-queue.ts'
import { isAgentAccount } from '../_shared/fix-decisions.ts'
import { FOLLOWUP_MAX_PER_PR } from '../_shared/review-followup.ts'
import { log as rootLog } from '../_shared/logger.ts'
import { errorForLog } from '../_shared/log-error.ts'
import { landed, must } from '../_shared/db-must.ts'
import {
  DEFAULT_TRAIN_INTERVAL_MINUTES,
  DEFAULT_TRAIN_MAX_MEMBERS,
  RED_TRAIN_DETAIL_PREFIX,
  SAME_CONTENT_DETAIL_PREFIX,
  TRAIN_BLOCKED_DETAIL_PREFIX,
  TRAIN_RERUN_DETAIL_PREFIX,
  UPKEEP_RED_DETAIL_PREFIX,
  benchReason,
  bisectTrain,
  isApprovedAtHead,
  isExpress,
  isTrainReady,
  pickTrainMembers,
  shouldRerunTrain,
  trainBranchName,
  trainDue,
  trainMergeGate,
  trainPullRequest,
  type PastTrain,
  type TrainCandidate,
  type TrainCi,
  type TrainMergeMethod,
} from '../_shared/merge-train.ts'
import { UPKEEP_CONFLICT, UPKEEP_FINDINGS, UPKEEP_UNREAD, upkeepNeedsPress, upkeepRedText, upkeepWaitsText } from '../_shared/upkeep-link.ts'
import { askTwice, provenCommits, upkeepAmongFixes } from '../_shared/upkeep-link-db.ts'
import type { upkeepHeld } from '../_shared/upkeep-held.ts'

const log = rootLog.child('merge-train')

/** Drafts marked ready per repo per tick: each one starts a CI run (ADR 0041: one PR per repo in CI). */
const DRAFTS_READIED_PER_TICK = 1
/** A conflicting PR blocked at its head is offered to a conflict agent again after this long. */
const CONFLICT_RECHECK_MS = 60 * 60_000
/** How far back red trains count against a member's head. */
const RED_TRAIN_HISTORY_MS = 7 * 24 * 60 * 60_000

export interface TrainDeps {
  now?: () => Date
  pull: (token: string, ref: GithubRepoRef, n: number) => Promise<PullRequestDetails | null>
  checks: (token: string, ref: GithubRepoRef, sha: string) => Promise<ChecksView>
  /** The app lets a train merge when no CI ran on it (ADR 0083). Absent, or a failed read: it does not. */
  mergeWithoutCi?: (db: SupabaseClient, projectId: string) => Promise<boolean>
  updateBranch: (token: string, ref: GithubRepoRef, n: number, headSha: string) => Promise<{ ok: boolean; conflict: boolean; message?: string }>
  /** Mark a draft PR ready for review, so its CI runs. */
  ready: (token: string, ref: GithubRepoRef, n: number) => Promise<{ ok: boolean; message?: string }>
  branchSha: (token: string, ref: GithubRepoRef, branch: string) => Promise<string | null>
  /** Whether `head` already contains commit `base`. Null when GitHub could not say. */
  containsBase?: (token: string, ref: GithubRepoRef, base: string, head: string) => Promise<boolean | null>
  createBranch: (token: string, ref: GithubRepoRef, branch: string, sha: string) => Promise<boolean>
  /** Merge `head` (a commit) into `branch` server-side. 'conflict' when GitHub cannot. */
  mergeInto: (token: string, ref: GithubRepoRef, branch: string, head: string, message: string) => Promise<{ outcome: 'merged' | 'noop' | 'conflict' | 'error'; sha?: string; message?: string }>
  openPr: (token: string, ref: GithubRepoRef, pr: { head: string; base: string; title: string; body: string }) => Promise<{ number: number } | null>
  /** false when GitHub refused to close it (void from callers that never say). */
  closePr: (token: string, ref: GithubRepoRef, n: number, comment: string) => Promise<boolean | void>
  /** Re-run the failed GitHub Actions runs behind a head's red checks; how many runs were re-queued (0 = none could be). */
  rerunFailed?: (token: string, ref: GithubRepoRef, sha: string) => Promise<number>
  deleteBranch: (token: string, ref: GithubRepoRef, branch: string) => Promise<void>
  /** 'squash' when the base branch must stay linear or merge commits are off; else 'merge'. */
  mergeMethod: (token: string, ref: GithubRepoRef, base: string) => Promise<TrainMergeMethod>
  trainMerge: typeof gatedTrainMerge
  /**
   * ADR 0102: why no train may open on this repo now (a rollback froze it), or
   * null. Absent → never frozen.
   */
  frozen?: (db: SupabaseClient, projectId: string, repo: string, token: string) => Promise<string | null>
  /**
   * ADR 0102: the quality gate on a member's head before it rides. A head with
   * no verdict is checked now; one the gate stops does not ride. Absent → no gate.
   * `detail`: the whole line the row shows instead (ADR 0132: a diff no person read yet).
   */
  quality?: (db: SupabaseClient, m: { fixAttemptId: string; prNumber: number; headSha: string; title: string | null }, token: string, ref: GithubRepoRef) => Promise<{ allowed: boolean; reason: string | null; detail?: string }>
  /** ADR 0161: why upkeep may not ride now (it removes assertions, ADR 0083). Asked only for upkeep. */
  upkeepHeld: typeof upkeepHeld
  finalize: typeof finalizeFixMerge
  requeueReview: typeof requeueReviewForNewHead
}

export interface TrainQueueRow {
  id: string
  fix_attempt_id: string
  project_id: string
  repo: string
  pr_number: number
  state: string
  queued_at: string
  queued_by: string | null
  train_id: string | null
  /** Conflict agents already run on this PR (the single-PR path caps it). */
  conflict_agents?: number
  /** Why a blocked row is blocked, the head it was blocked at, and when that last changed. */
  detail?: string | null
  head_sha?: string | null
  updated_at?: string | null
}

interface TrainRow {
  id: string
  project_id: string
  repo: string
  branch: string
  base_ref: string
  pr_number: number | null
  head_sha: string | null
  state: string
  members: Array<TrainMember & { rowId: string }>
  attempt: number
  created_at: string
  detail?: string | null
  updated_at?: string | null
  /** Times the failed checks were re-run before the train was judged red. */
  ci_reruns?: number | null
}

export interface TrainSettings {
  intervalMinutes: number
  maxMembers: number
}

export function trainSettingsFrom(row: { train_interval_minutes?: number | null; train_max_members?: number | null } | null): TrainSettings {
  return {
    intervalMinutes: row?.train_interval_minutes ?? DEFAULT_TRAIN_INTERVAL_MINUTES,
    maxMembers: row?.train_max_members ?? DEFAULT_TRAIN_MAX_MEMBERS,
  }
}

const TRAIN_COLUMNS = 'id, project_id, repo, branch, base_ref, pr_number, head_sha, state, members, attempt, created_at, detail, updated_at, ci_reruns'

/**
 * The rows a per-tick note would change. A waiting PR's state and words are
 * usually the same as last tick, and every tick rewrote them anyway (~60
 * no-op PATCHes an hour on 2026-11-29). A row whose every patched field
 * already holds the value is left alone.
 * @internal Exported for tests.
 */
export function rowsToRewrite(rows: ReadonlyArray<Record<string, unknown> & { id: string }>, ids: readonly string[], patch: Record<string, unknown>): string[] {
  const byId = new Map(rows.map((r) => [r.id, r]))
  return ids.filter((id) => {
    const row = byId.get(id)
    if (!row) return true
    return Object.entries(patch).some(([k, v]) => (row[k] ?? null) !== (v ?? null))
  })
}

/**
 * Queue rows: logged, not thrown. Every path that writes them already changed GitHub or the train,
 * and the next tick reconciles a row left behind (a member no longer riding rebuilds its train).
 */
async function setRows(db: SupabaseClient, ids: string[], patch: Record<string, unknown>) {
  if (!ids.length) return
  const result = await db.from('fix_merge_queue').update({ ...patch, updated_at: new Date().toISOString(), claimed_until: null }).in('id', ids)
  landed(result, 'merge queue rows', log, { rows: ids.length, state: patch.state ?? null })
}

/**
 * A train's state change (abandoned, failed, a CI re-run counted): thrown when it does not land, so
 * the tick stops before it moves the members. Carrying on left the train `testing` in the database
 * while its members were requeued or bisected, and a bisect opened a second active train for the
 * repo. runMergeQueue catches the throw for this repo (train_error); the next tick finds the train
 * still active, reads its PR, and takes the same path again.
 */
async function setTrainState(db: SupabaseClient, trainId: string, patch: Record<string, unknown>) {
  must(await db.from('release_trains').update(patch).eq('id', trainId), `release train ${trainId} -> ${String(patch.state ?? 'ci re-run')}`)
}

/** A train's status line (detail, head): logged, not thrown. The next tick writes it again. */
async function setTrainNote(db: SupabaseClient, trainId: string, patch: Record<string, unknown>) {
  landed(await db.from('release_trains').update(patch).eq('id', trainId), 'release train note', log, { trainId })
}

async function trainEvent(db: SupabaseClient, rows: Array<{ fix_attempt_id: string; project_id: string; repo: string; pr_number: number }>, status: 'ok' | 'fail' | 'pending', label: string, detail: string, dedupe: string) {
  for (const r of rows) {
    const { error } = await db.from('fix_events').insert({
      fix_attempt_id: r.fix_attempt_id,
      project_id: r.project_id,
      kind: 'merge_queue',
      status,
      label,
      detail: detail.slice(0, 500),
      at: new Date().toISOString(),
      dedupe_key: `${dedupe}:${r.fix_attempt_id}`,
      payload: { repo: r.repo, pr: r.pr_number },
    })
    if (error && (error as { code?: string }).code !== '23505') log.warn('train event not written', { err: errorForLog(error) })
  }
}

/** The train's members as queue rows (for events). */
function memberRows(train: TrainRow) {
  return train.members.map((m) => ({ fix_attempt_id: m.fixAttemptId, project_id: train.project_id, repo: train.repo, pr_number: m.prNumber }))
}

/**
 * Build and open a train from `members` (already picked). Members GitHub
 * cannot merge into the branch are left for the next train.
 */
async function buildTrain(
  db: SupabaseClient,
  args: { token: string; ref: GithubRepoRef; repo: string; projectId: string; baseRef: string; members: TrainCandidate[]; attempt: number; skippedBefore: number },
  deps: TrainDeps,
): Promise<string> {
  const now = (deps.now ?? (() => new Date()))()
  const baseSha = await deps.branchSha(args.token, args.ref, args.baseRef)
  if (!baseSha) return 'no_base'
  const branch = trainBranchName(now)
  if (!(await deps.createBranch(args.token, args.ref, branch, baseSha))) return 'branch_failed'
  const merged: TrainCandidate[] = []
  const conflicted: TrainCandidate[] = []
  let head = baseSha
  for (const m of args.members) {
    const r = await deps.mergeInto(args.token, args.ref, branch, m.headSha!, `Merge #${m.prNumber} into the release train`)
    if (r.outcome === 'merged' || r.outcome === 'noop') {
      merged.push(m)
      if (r.sha) head = r.sha
    } else conflicted.push(m)
  }
  if (conflicted.length) {
    await setRows(db, conflicted.map((c) => c.rowId), { state: 'queued', train_id: null, detail: 'Conflicts with the other fixes in this release train; it goes in a later one.' })
  }
  if (!merged.length) {
    await deps.deleteBranch(args.token, args.ref, branch)
    return 'all_conflicted'
  }
  const lines = await Promise.all(
    merged.map(async (m) => ({ prNumber: m.prNumber, title: (await deps.pull(args.token, args.ref, m.prNumber))?.title ?? null, reportId: null })),
  )
  const method = await deps.mergeMethod(args.token, args.ref, args.baseRef)
  const pr = trainPullRequest({ members: lines, attempt: args.attempt, skipped: args.skippedBefore + conflicted.length, now, method })
  const opened = await deps.openPr(args.token, args.ref, { head: branch, base: args.baseRef, title: pr.title, body: pr.body })
  if (!opened) {
    await deps.deleteBranch(args.token, args.ref, branch)
    return 'pr_failed'
  }
  const members = merged.map((m) => ({ rowId: m.rowId, fixAttemptId: m.fixAttemptId, prNumber: m.prNumber, headSha: m.headSha! }))
  const { data: train, error } = await db
    .from('release_trains')
    .insert({ project_id: args.projectId, repo: args.repo, branch, base_ref: args.baseRef, pr_number: opened.number, head_sha: head, state: 'testing', members, attempt: args.attempt, detail: `${merged.length} fixes; CI is running.` })
    .select('id')
    .maybeSingle()
  if (error || !train) {
    log.warn('release train row not written', { repo: args.repo, err: error ? errorForLog(error) : undefined })
    return 'row_failed'
  }
  const trainId = (train as { id: string }).id
  await setRows(db, members.map((m) => m.rowId), { state: 'waiting', train_id: trainId, detail: `In release train #${opened.number} with ${merged.length - 1} other fix${merged.length === 2 ? '' : 'es'}; CI runs once for all of them.` })
  await trainEvent(db, memberRows({ ...(train as object), project_id: args.projectId, repo: args.repo, members } as TrainRow), 'pending', 'Release train started', `PR #${opened.number} carries ${merged.length} fixes; CI runs once.`, `train-start:${trainId}`)
  return 'started'
}

async function finishMerged(db: SupabaseClient, train: TrainRow, mergeSha: string | null, deps: TrainDeps, squash?: { token: string; ref: GithubRepoRef }) {
  const now = new Date().toISOString()
  // Logged, not thrown: GitHub has merged the train, so the members' bookkeeping below must still
  // run. A train row left `testing` is merged again next tick (its PR reads merged) and rewritten.
  landed(
    await db.from('release_trains').update({ state: 'merged', merged_at: now, merge_sha: mergeSha, updated_at: now, detail: `Merged ${train.members.length} fixes.` }).eq('id', train.id),
    'release train -> merged',
    log,
    { trainId: train.id },
  )
  await setRows(db, train.members.map((m) => m.rowId), { state: 'merged', merged_at: now, detail: `Merged in release train #${train.pr_number}.` })
  const { data: attempts } = await db
    .from('fix_attempts')
    .select('id, project_id, report_id, agent, branch, commit_sha, pr_url, pr_number, merged_at')
    .in('id', train.members.map((m) => m.fixAttemptId))
  for (const a of (attempts ?? []) as Array<Record<string, unknown>>) {
    try {
      await deps.finalize(db as never, a as never, { prUrl: String(a.pr_url ?? ''), prNumber: a.pr_number as number, repository: train.repo, source: 'merge_queue' } as never)
    } catch (err) {
      log.warn('finalize after a train merge failed', { trainId: train.id, err: errorForLog(err) })
    }
  }
  // A squash leaves the member PRs open: close each as shipped, after finalize
  // marked it merged (the closed-unmerged bookkeeping skips merged attempts).
  if (squash) {
    for (const m of train.members) {
      await deps.closePr(squash.token, squash.ref, m.prNumber, `Shipped in release train #${train.pr_number}${mergeSha ? ` (${mergeSha.slice(0, 7)})` : ''}: its commits are on the base branch.`)
    }
  }
  await trainEvent(db, memberRows(train), 'ok', 'Merged in a release train', `Release train #${train.pr_number} merged ${train.members.length} fixes as one release.`, `train-merged:${train.id}`)
}

/** One tick of the active train, if any. */
async function tickTrain(db: SupabaseClient, train: TrainRow, token: string, ref: GithubRepoRef, settings: TrainSettings, deps: TrainDeps): Promise<string> {
  const now = new Date().toISOString()
  const pr = train.pr_number ? await deps.pull(token, ref, train.pr_number) : null
  if (!pr) {
    await setTrainState(db, train.id, { state: 'abandoned', updated_at: now, detail: 'The train PR is gone.' })
    await setRows(db, train.members.map((m) => m.rowId), { state: 'queued', train_id: null, detail: null })
    return 'abandoned'
  }
  if (pr.merged) {
    await finishMerged(db, train, null, deps)
    return 'merged'
  }
  if (pr.state && pr.state !== 'open') {
    await setTrainState(db, train.id, { state: 'abandoned', updated_at: now, detail: 'The train PR was closed.' })
    await setRows(db, train.members.map((m) => m.rowId), { state: 'queued', train_id: null, detail: 'Its release train was closed; it goes in the next one.' })
    return 'abandoned'
  }
  // A member taken out of the queue (or closed) must not ride: rebuild without it.
  const { data: live } = await db.from('fix_merge_queue').select('id, state, train_id').in('id', train.members.map((m) => m.rowId))
  const riding = new Set(((live ?? []) as Array<{ id: string; state: string; train_id: string | null }>).filter((r) => r.train_id === train.id && r.state === 'waiting').map((r) => r.id))
  const left = train.members.filter((m) => !riding.has(m.rowId))
  if (left.length) {
    await deps.closePr(token, ref, train.pr_number!, `Rebuilding this train: ${left.map((m) => `#${m.prNumber}`).join(', ')} left the merge queue.`)
    await deps.deleteBranch(token, ref, train.branch)
    await setTrainState(db, train.id, { state: 'abandoned', updated_at: now, detail: `${left.map((m) => `#${m.prNumber}`).join(', ')} left the queue.` })
    await setRows(db, train.members.filter((m) => riding.has(m.rowId)).map((m) => m.rowId), { state: 'queued', train_id: null, detail: null })
    return 'rebuild'
  }
  const head = pr.headSha ?? train.head_sha
  if ((pr.mergeableState ?? '').toLowerCase() === 'behind' && head) {
    const r = await deps.updateBranch(token, ref, train.pr_number!, head)
    await setTrainNote(db, train.id, { updated_at: now, detail: r.ok ? 'Updated with the base branch; CI runs again.' : `Could not update the train: ${r.message ?? 'GitHub refused'}` })
    return 'updated'
  }
  const checks = head ? await deps.checks(token, ref, head) : { pending: 1, failed: [] }
  if (checks.pending > 0 || pr.mergeable == null) {
    await setTrainNote(db, train.id, { updated_at: now, head_sha: head, detail: `CI is running for ${train.members.length} fixes (${checks.pending} check${checks.pending === 1 ? '' : 's'} left).` })
    return 'testing'
  }
  if (checks.failed.length) return redTrain(db, train, token, ref, checks.failed, settings, deps, head)
  // Nothing tested the train (ADR 0083): it waits for CI, or for the app to
  // allow merging without it. It holds its repo like any running train;
  // rebuilding it would only open the same untested train again.
  if (nothingTested(checks) && !(deps.mergeWithoutCi ? await deps.mergeWithoutCi(db, train.project_id).catch(() => false) : false)) {
    await setTrainNote(db, train.id, { updated_at: now, head_sha: head, detail: NO_CI_DETAIL })
    return 'testing'
  }
  const gate = trainMergeGate({ mergeableState: pr.mergeableState, detail: train.detail, updatedAt: train.updated_at, now: deps.now?.() ?? new Date() })
  if (gate === 'hold') {
    await setTrainNote(db, train.id, { updated_at: now, detail: `${TRAIN_BLOCKED_DETAIL_PREFIX} a required check did not pass (a cancelled run reads as no failure). Re-run CI on #${train.pr_number}, or it is rebuilt in 30 minutes.` })
    return 'testing'
  }
  if (gate === 'wait') return 'testing'
  if (gate === 'abandon') {
    await deps.closePr(token, ref, train.pr_number!, 'Rebuilding this train: GitHub would not merge it, and its required checks were not re-run.')
    await deps.deleteBranch(token, ref, train.branch)
    await setTrainState(db, train.id, { state: 'abandoned', updated_at: now, detail: 'GitHub blocked the merge; its required checks did not pass.' })
    await setRows(db, train.members.map((m) => m.rowId), { state: 'queued', train_id: null, detail: null })
    return 'rebuild'
  }
  const method = await deps.mergeMethod(token, ref, train.base_ref)
  const outcome = await deps.trainMerge(db, {
    mergeMethod: method,
    projectId: train.project_id,
    token,
    ref,
    trainPr: train.pr_number!,
    trainHeadSha: head!,
    baseRef: train.base_ref,
    members: train.members.map(({ fixAttemptId, prNumber, headSha }) => ({ fixAttemptId, prNumber, headSha })),
    commitTitle: pr.title ?? undefined,
  })
  if (!outcome.ok) {
    if (outcome.code === 'REVIEW_UNAVAILABLE') return 'testing'
    // Nothing tested the train head, its CI failed or is still running at merge time (the next
    // tick sees a red train), its checks could not be read, a rollback froze the repo,
    // or the quality gate could not run (ADR 0102): wait, never rebuild.
    if (outcome.code === 'NO_CI' || outcome.code === 'CI_FAILED' || outcome.code === 'CI_PENDING' || outcome.code === 'GITHUB_READ_FAILED' || outcome.code === 'RELEASE_FROZEN' || outcome.code === 'QUALITY_UNAVAILABLE') {
      await setTrainNote(db, train.id, { updated_at: now, detail: outcome.message })
      return 'testing'
    }
    // A member lost its approval (a new commit, a hold): rebuild without it.
    await deps.closePr(token, ref, train.pr_number!, `Rebuilding this train: ${outcome.refused.map((r) => `#${r.prNumber}`).join(', ')} no longer pass the review gate.`)
    await deps.deleteBranch(token, ref, train.branch)
    await setTrainState(db, train.id, { state: 'abandoned', updated_at: now, detail: outcome.message })
    const split = splitRefusedMembers(train.members, outcome.refused)
    await setRows(db, split.requeue, { state: 'queued', train_id: null, detail: null })
    // A member whose own diff weakens tests is held, or every rebuild would take it again (ADR 0083).
    for (const b of split.blocked) await setRows(db, [b.rowId], { state: 'blocked', train_id: null, detail: b.detail })
    return 'rebuild'
  }
  if (!outcome.result.merged) {
    await setTrainNote(db, train.id, { updated_at: now, detail: outcome.result.message ?? 'GitHub did not merge the train yet; trying again.' })
    return 'testing'
  }
  await finishMerged(db, train, outcome.result.sha ?? null, deps, method === 'squash' ? { token, ref } : undefined)
  return 'merged'
}

/** A red train: bisect, or hold the member that failed alone. */
async function redTrain(db: SupabaseClient, train: TrainRow, token: string, ref: GithubRepoRef, failed: string[], settings: TrainSettings, deps: TrainDeps, head?: string | null): Promise<string> {
  const now = new Date().toISOString()
  // Checks that fail on the base branch too are not the members' fault:
  // bisecting would split a healthy train and hold an innocent fix.
  const baseSha = await deps.branchSha(token, ref, train.base_ref)
  if (baseSha && failuresOnBase(failed, await deps.checks(token, ref, baseSha))) {
    const why = `${train.base_ref} is red too (${checkNameList(failed)}); the train waits for it to pass.`
    await deps.closePr(token, ref, train.pr_number!, `${why} No pull request in it is blamed; they ride the next train.`)
    await deps.deleteBranch(token, ref, train.branch)
    await setTrainState(db, train.id, { state: 'failed', updated_at: now, detail: why })
    await setRows(db, train.members.map((m) => m.rowId), { state: 'queued', train_id: null, detail: why })
    await trainEvent(db, memberRows(train), 'pending', 'Release train waits for the base branch', why, `train-base-red:${train.id}`)
    return 'base_red'
  }
  const names = checkNameList(failed)
  // First red result: re-run the failed runs once before blaming any member.
  // A runner that could not install a browser, or a page scanned before it
  // hydrated, is not the members' code (SBC #1299, glot #949/#954, 2026-11-12).
  if (head && deps.rerunFailed && shouldRerunTrain(train.ci_reruns)) {
    const rerun = await deps.rerunFailed(token, ref, head).catch(() => 0)
    if (rerun > 0) {
      await setTrainState(db, train.id, { ci_reruns: (train.ci_reruns ?? 0) + 1, updated_at: now, detail: `${TRAIN_RERUN_DETAIL_PREFIX} ${names}.` })
      return 'rerun'
    }
  }
  // Upkeep never holds a fix back (ADR 0161): the fixes go again without it before any of them is looked at.
  const { data: agents, error: agentsError } = await askTwice('fixes in a red train', () => db.from('fix_attempts').select('id, agent').in('id', train.members.map((m) => m.fixAttemptId)))
  if (agentsError) {
    await setTrainNote(db, train.id, { updated_at: now, detail: `CI failed: ${names}. Mushi Mushi could not read the fixes in this train just now. It looks again on its next run.` })
    return 'testing'
  }
  // A link that cannot be read counts as upkeep: the fixes go on.
  const { upkeep } = await upkeepAmongFixes(db, (agents ?? []) as Array<{ id: string; agent: string | null }>)
  if (upkeep.size) return redWithUpkeep(db, train, token, ref, names, upkeep, deps)
  const why = `CI failed: ${names}.`
  const { retry, deferred, failedAlone } = bisectTrain(train.members)
  // Same content: the head already contains the base this train was judged
  // against, and the failing checks ran and passed there. Green CI on a
  // head that does not contain that base is not this case.
  if (failedAlone && await sameContentAlreadyPassed(token, ref, baseSha, failedAlone.headSha, failed, deps)) {
    const same = `${SAME_CONTENT_DETAIL_PREFIX} ${names}. The pull request already contains the newest ${train.base_ref}, and those checks passed there. It waits for a new commit in it or on ${train.base_ref} (base ${baseSha}).`
    await deps.closePr(token, ref, train.pr_number!, `${same} No pull request in it is blamed.`)
    await deps.deleteBranch(token, ref, train.branch)
    await setTrainState(db, train.id, { state: 'failed', updated_at: now, detail: same })
    await setRows(db, [failedAlone.rowId], { state: 'queued', train_id: null, detail: same })
    await trainEvent(db, [{ fix_attempt_id: failedAlone.fixAttemptId, project_id: train.project_id, repo: train.repo, pr_number: failedAlone.prNumber }], 'pending', 'Release train: same content already passed', same, `train-same:${train.id}`)
    return 'same_content'
  }
  await deps.closePr(token, ref, train.pr_number!, `${why} Mushi Mushi retries part of this train to find the pull request that breaks it.`)
  await deps.deleteBranch(token, ref, train.branch)
  await setTrainState(db, train.id, { state: 'failed', updated_at: now, detail: `${RED_TRAIN_DETAIL_PREFIX} ${names}.` })
  if (failedAlone) {
    // Stays out of trains at this head (benchReason reads this train back).
    await setRows(db, [failedAlone.rowId], { state: 'blocked', train_id: null, head_sha: failedAlone.headSha, detail: `${why} It failed alone in a release train; a CI-repair agent may fix it.` })
    await trainEvent(db, [{ fix_attempt_id: failedAlone.fixAttemptId, project_id: train.project_id, repo: train.repo, pr_number: failedAlone.prNumber }], 'fail', 'Release train: this fix breaks CI', why, `train-alone:${train.id}`)
    return 'held'
  }
  await setRows(db, deferred.map((m) => m.rowId), { state: 'queued', train_id: null, detail: 'Its release train failed CI; it goes in a later one while Mushi Mushi finds the cause.' })
  return buildTrain(db, { token, ref, repo: train.repo, projectId: train.project_id, baseRef: train.base_ref, members: ridersAgain(train, retry), attempt: train.attempt + 1, skippedBefore: deferred.length }, deps)
}

/**
 * Whether a lone member's head is the same content the train tested: it
 * already contains `baseSha`, and every check that failed on the train ran
 * and passed on that head. A failed or missing compare call is not proof.
 */
async function sameContentAlreadyPassed(token: string, ref: GithubRepoRef, baseSha: string | null, headSha: string, failed: string[], deps: TrainDeps): Promise<boolean> {
  if (!baseSha || !deps.containsBase || !failed.length) return false
  const contains = await deps.containsBase(token, ref, baseSha, headSha).catch(() => null)
  if (contains !== true) return false
  const own = await deps.checks(token, ref, headSha).catch(() => null)
  if (!own || own.pending > 0 || !own.ran) return false
  const ran = new Set(own.ran)
  const failedOwn = new Set(own.failed)
  return failed.every((n) => ran.has(n) && !failedOwn.has(n))
}

/** Members of a red train that go again in the next one. */
function ridersAgain(train: TrainRow, members: TrainRow['members']): TrainCandidate[] {
  return members.map((m) => ({
    rowId: m.rowId,
    fixAttemptId: m.fixAttemptId,
    prNumber: m.prNumber,
    queuedAt: train.created_at,
    headSha: m.headSha,
    verdict: 'merge',
    verdictHead: m.headSha,
    held: false,
    prOpen: true,
    severity: null,
    source: null,
    // Each was admitted green; the retry tests them together again.
    draft: false,
    ci: 'green',
    benched: null,
  }))
}

/** A red train with upkeep in it: the upkeep waits for a person, and the fixes go again without it. */
async function redWithUpkeep(db: SupabaseClient, train: TrainRow, token: string, ref: GithubRepoRef, names: string, upkeep: Set<string>, deps: TrainDeps): Promise<string> {
  const fixes = train.members.filter((m) => !upkeep.has(m.fixAttemptId))
  const text = upkeepWaitsText(names, fixes.length === 0)
  await deps.closePr(token, ref, train.pr_number!, `CI failed: ${names}. ${fixes.length ? 'The fixes go again without the upkeep first.' : 'It held only upkeep, which waits for a person.'}`)
  await deps.deleteBranch(token, ref, train.branch)
  await setTrainState(db, train.id, { state: 'failed', updated_at: new Date().toISOString(), detail: `${UPKEEP_RED_DETAIL_PREFIX} ${names}.` })
  for (const m of train.members.filter((x) => upkeep.has(x.fixAttemptId))) {
    await setRows(db, [m.rowId], { state: 'blocked', train_id: null, queued_by: null, head_sha: m.headSha, detail: text })
    await trainEvent(db, [{ fix_attempt_id: m.fixAttemptId, project_id: train.project_id, repo: train.repo, pr_number: m.prNumber }], 'fail', 'Release train: goes on without this upkeep', text, `train-upkeep:${train.id}`)
  }
  if (!fixes.length) return 'held'
  return buildTrain(db, { token, ref, repo: train.repo, projectId: train.project_id, baseRef: train.base_ref, members: ridersAgain(train, fixes), attempt: train.attempt + 1, skippedBefore: train.members.length - fixes.length }, deps)
}

/**
 * One tick for a repo in train mode. `rows` are its active queue rows (not
 * express). Returns what happened.
 */
export async function runTrainTick(
  db: SupabaseClient,
  args: { repo: string; projectId: string; token: string; rows: TrainQueueRow[]; settings: TrainSettings },
  deps: TrainDeps,
): Promise<string> {
  const now = (deps.now ?? (() => new Date()))()
  const [owner, name] = args.repo.split('/')
  const ref: GithubRepoRef = { owner, repo: name }
  const { data: active } = await db.from('release_trains').select(TRAIN_COLUMNS).eq('repo', args.repo).in('state', ['building', 'testing']).limit(1).maybeSingle()
  if (active) return tickTrain(db, active as TrainRow, args.token, ref, args.settings, deps)

  // Who could ride: each row's PR now, and its latest Opus verdict.
  const candidates: TrainCandidate[] = []
  /** Why an approved PR does not ride this time (ADR 0044 amendment 2026-10-26). */
  const notes = new Map<string, { state: 'queued' | 'blocked'; detail: string }>()
  let baseRef: string | null = null
  const ids = args.rows.map((r) => r.fix_attempt_id)
  const [{ data: reviews }, { data: attempts, error: attemptsError }, { data: past }] = await Promise.all([
    db.from('fix_reviews').select('fix_attempt_id, verdict, head_sha, status, completed_at, created_at, needs_human_decision').in('fix_attempt_id', ids),
    askTwice('fixes in the merge queue', () => db.from('fix_attempts').select('id, report_id, agent').in('id', ids)),
    db.from('release_trains').select('pr_number, detail, members, created_at').eq('repo', args.repo).eq('state', 'failed').order('created_at', { ascending: false }).limit(200),
  ])
  if (attemptsError) {
    // A blocked row already says what it waits for.
    const detail = 'Mushi Mushi could not read this fix just now. It looks again on its next run.'
    await setRows(db, args.rows.filter((r) => r.state !== 'blocked' && r.detail !== detail).map((r) => r.id), { detail })
    return 'fixes_unread'
  }
  // Only the rows that call themselves upkeep are asked about: a fix never waits because of upkeep (ADR 0161).
  const { upkeep, unread } = await upkeepAmongFixes(db, (attempts ?? []) as Array<{ id: string; agent: string | null }>)
  // Before the queue has looked at a row, the commit a person sent on is the one the run proved.
  const fresh = args.rows.filter((r) => upkeep.has(r.fix_attempt_id) && !unread.has(r.fix_attempt_id) && !r.head_sha).map((r) => r.fix_attempt_id)
  const proven = await provenCommits(db, fresh)
  if (!proven) for (const id of fresh) unread.add(id)
  const saysUnread: string[] = []
  const since = new Date(now.getTime() - RED_TRAIN_HISTORY_MS).toISOString()
  const history = ((past ?? []) as Array<PastTrain & { created_at: string }>).filter((t) => t.created_at >= since)
  const reportIds = ((attempts ?? []) as Array<{ id: string; report_id: string | null }>).map((a) => a.report_id).filter((x): x is string => !!x)
  const { data: reports } = reportIds.length ? await db.from('reports').select('id, severity, source').in('id', reportIds) : { data: [] }

  // The base branch's checks and the follow-up rounds used, read once and only when needed.
  let baseView: Promise<ChecksView | null> | null = null
  const baseChecks = (base: string) =>
    (baseView ??= (async () => {
      const sha = await deps.branchSha(args.token, ref, base)
      return sha ? await deps.checks(args.token, ref, sha) : null
    })())
  let rounds: Promise<Map<string, number>> | null = null
  const roundsUsed = async (fixAttemptId: string) => {
    rounds ??= (async () => {
      const { data } = await db.from('fix_review_followups').select('fix_attempt_id, cursor_agent_id').in('fix_attempt_id', ids)
      const m = new Map<string, number>()
      for (const f of (data ?? []) as Array<{ fix_attempt_id: string; cursor_agent_id: string | null }>) {
        if (f.cursor_agent_id) m.set(f.fix_attempt_id, (m.get(f.fix_attempt_id) ?? 0) + 1)
      }
      return m
    })()
    return (await rounds).get(fixAttemptId) ?? 0
  }
  /** CI on a head: only green rides; a red base is not the PR's fault; no runs while the base has some = not started. */
  const headCi = async (head: ChecksView, base: string | null): Promise<{ ci: TrainCi; failed: string[] }> => {
    if (head.pending > 0) return { ci: 'pending', failed: [] }
    const noRuns = head.failed.length === 0 && head.ran !== undefined && head.ran.length === 0
    if (!head.failed.length && !noRuns) return { ci: 'green', failed: [] }
    const b = base ? await baseChecks(base) : null
    if (noRuns) return { ci: b && (b.pending > 0 || b.failed.length > 0 || (b.ran?.length ?? 0) > 0) ? 'pending' : 'green', failed: [] }
    // A red base names only the checks that fail there; the rest are aggregators of them.
    if (b && failuresOnBase(head.failed, b)) return { ci: 'base_red', failed: head.failed.filter((n) => b.failed.includes(n)) }
    return { ci: 'red', failed: head.failed }
  }
  let readied = 0
  const titles = new Map<string, string | null>()
  let benchBase: Promise<string | null> | null = null
  const benchBaseSha = (base: string | null) => {
    if (!base) return Promise.resolve(null)
    return (benchBase ??= deps.branchSha(args.token, ref, base))
  }

  for (const r of args.rows) {
    const pull = await deps.pull(args.token, ref, r.pr_number)
    if (!pull) continue
    baseRef ??= pull.baseRef ?? null
    titles.set(r.id, (pull as { title?: string | null }).title ?? null)
    // The latest completed review decides; a queued or running one means a re-review is on its way.
    const mine = ((reviews ?? []) as Array<{ fix_attempt_id: string; verdict: string | null; head_sha: string | null; status: string; completed_at: string | null; created_at: string }>).filter((x) => x.fix_attempt_id === r.fix_attempt_id)
    const rev = mine.filter((x) => x.status === 'completed').sort((a, b) => (b.completed_at ?? b.created_at).localeCompare(a.completed_at ?? a.created_at))[0]
    const reviewing = mine.some((x) => x.status === 'queued' || x.status === 'running')
    const att = ((attempts ?? []) as Array<{ id: string; report_id: string | null }>).find((a) => a.id === r.fix_attempt_id)
    const rep = ((reports ?? []) as Array<{ id: string; severity: string | null; source: string | null }>).find((x) => x.id === att?.report_id)
    const c: TrainCandidate = {
      rowId: r.id,
      fixAttemptId: r.fix_attempt_id,
      prNumber: r.pr_number,
      queuedAt: r.queued_at,
      headSha: pull.headSha ?? null,
      verdict: rev?.verdict ?? null,
      verdictHead: rev?.head_sha ?? null,
      held: rev?.verdict === 'hold',
      personDecides: scopeIsOnlyObjection(rev as never),
      prOpen: !pull.merged && (pull.state ?? 'open') === 'open',
      severity: rep?.severity ?? null,
      source: rep?.source ?? null,
      draft: !!pull.draft,
      ci: 'unknown',
      benched: null,
      upkeep: upkeep.has(r.fix_attempt_id),
    }
    if (pull.merged) {
      await setRows(db, [r.id], { state: 'merged', detail: 'Merged.', merged_at: now.toISOString() })
      continue
    }
    if (!c.prOpen) {
      await setRows(db, [r.id], { state: 'removed', detail: 'The pull request was closed without merging.' })
      continue
    }
    if (unread.has(r.fix_attempt_id)) {
      if (r.state !== 'blocked') saysUnread.push(r.id)
      continue
    }
    // Upkeep goes on only with the commit a person sent on, and after a red train only when they do so again (ADR 0161).
    const press = c.upkeep && c.headSha ? upkeepNeedsPress(r, proven?.get(r.fix_attempt_id) ?? null, c.headSha) : null
    if (press) {
      if (press.state) await setRows(db, [r.id], press)
      continue
    }
    // It conflicts with main itself, not with the other members: no train can
    // take it until a conflict agent merges main into it (the single-PR path,
    // at most MAX_CONFLICT_AGENTS runs per PR; past that it stays held).
    if ((pull.mergeableState ?? '').toLowerCase() === 'dirty' || pull.mergeable === false) {
      // A conflict agent could not start at this very head (follow-ups off, no
      // key, Cursor refused; resolve() wrote "Merge conflict…"): leave it for
      // an hour instead of sending it back to `resolving` every other tick.
      const blockedHere = r.state === 'blocked' && (r.detail ?? '').startsWith('Merge conflict') && !!r.head_sha &&
        r.head_sha === pull.headSha && now.getTime() - Date.parse(r.updated_at ?? '') < CONFLICT_RECHECK_MS
      if (blockedHere) continue
      if (c.upkeep) {
        await setRows(db, [r.id], { state: 'blocked', head_sha: c.headSha, detail: UPKEEP_CONFLICT })
        continue
      }
      if ((r.conflict_agents ?? 0) < MAX_CONFLICT_AGENTS) {
        await setRows(db, [r.id], { state: 'resolving', cursor_agent_id: null, detail: 'Conflicts with the base branch; a Cursor agent merges it in, then it rides a release train.' })
      } else if (r.state !== 'blocked') {
        await setRows(db, [r.id], { state: 'blocked', detail: `Merge conflict: ${MAX_CONFLICT_AGENTS} agent runs did not resolve it. Resolve it on GitHub.` })
      }
      continue
    }
    // An approved PR got a new commit: ask Opus to review the new head.
    if (c.verdict === 'merge' && c.headSha && c.verdictHead !== c.headSha && !reviewing) {
      const { data: a } = await db.from('fix_attempts').select('id, project_id, report_id, pr_url').eq('id', r.fix_attempt_id).maybeSingle()
      const at = a as { id: string; project_id: string; report_id: string; pr_url: string } | null
      if (at) await deps.requeueReview(db, { fixAttemptId: at.id, projectId: at.project_id, reportId: at.report_id, prUrl: at.pr_url }, c.headSha, now)
    }
    // Approved at its head: it rides only when its own CI is green, so one
    // red PR cannot sink a train, and a member a red train already found
    // guilty at this head does not ride again until it has a new commit.
    if (isApprovedAtHead(c)) {
      const sameWait = history.some((t) => (t.detail ?? '').startsWith(SAME_CONTENT_DETAIL_PREFIX) && t.members.some((m) => m.rowId === r.id && m.headSha === c.headSha))
      c.benched = benchReason(history, r.id, c.headSha, sameWait ? await benchBaseSha(pull.baseRef ?? null) : undefined)
      if (c.benched) {
        notes.set(r.id, { state: 'blocked', detail: c.benched })
      } else if (c.draft && (!r.queued_by || isAgentAccount(r.queued_by))) {
        notes.set(r.id, { state: 'queued', detail: DRAFT_WAITS_FOR_PERSON })
      } else if (c.draft) {
        let detail = 'A draft runs no CI. Mushi Mushi marks one draft ready per tick; it rides a release train once its CI is green.'
        if (readied < DRAFTS_READIED_PER_TICK) {
          readied++
          const res = await deps.ready(args.token, ref, r.pr_number)
          detail = res.ok
            ? 'Marked ready for review so its CI runs; it rides a release train once CI is green.'
            : `A draft runs no CI, and Mushi Mushi could not mark it ready: ${(res.message ?? 'GitHub refused').slice(0, 200)}`
        }
        notes.set(r.id, { state: 'queued', detail })
      } else {
        const { ci, failed } = await headCi(await deps.checks(args.token, ref, c.headSha!), pull.baseRef ?? null)
        c.ci = ci
        const names = checkNameList(failed)
        if (ci === 'pending') {
          notes.set(r.id, { state: 'queued', detail: 'CI is running on its latest commit; it rides a release train once CI is green.' })
        } else if (ci === 'base_red') {
          const base = pull.baseRef ?? 'The base branch'
          notes.set(r.id, { state: 'queued', detail: `${base} is red too (${names}); it rides a release train once ${base} passes.` })
        } else if (ci === 'red') {
          notes.set(r.id, {
            state: 'blocked',
            detail: c.upkeep ? upkeepRedText(names) : (await roundsUsed(r.fix_attempt_id)) >= FOLLOWUP_MAX_PER_PR
              ? `CI fails on its own commit (${names}) and both follow-up rounds are used. Fix it on GitHub; it rides a release train once its CI is green.`
              : `CI fails on its own commit (${names}). With review follow-ups on, a CI-repair agent fixes it; it rides a release train once its CI is green.`,
          })
        }
      }
    }
    candidates.push(c)
  }
  let members = pickTrainMembers(candidates, args.settings.maxMembers)
  // The quality gate (ADR 0102) on each member's head: a held or needs-you head waits for a person.
  if (deps.quality && members.length) {
    const kept: TrainCandidate[] = []
    for (const m of members) {
      const q = await deps.quality(db, { fixAttemptId: m.fixAttemptId, prNumber: m.prNumber, headSha: m.headSha!, title: titles.get(m.rowId) ?? null }, args.token, ref)
        .catch((err: unknown) => ({ allowed: false, reason: `the quality gate could not run (${(err instanceof Error ? err.message : String(err)).slice(0, 120)})` }))
      if (q.allowed) kept.push(m)
      else notes.set(m.rowId, { state: 'blocked', detail: ('detail' in q && q.detail ? q.detail : `Approved by the AI review, but ${q.reason ?? 'the quality gate stopped it'}. Approve it on the fix to let it ride.`).slice(0, 500) })
    }
    members = kept
  }
  // Upkeep that the merge would refuse stays out before the train is put together (ADR 0161).
  for (const m of members.filter((x) => x.upkeep)) {
    const held = await deps.upkeepHeld(db, { projectId: args.projectId, fixAttemptId: m.fixAttemptId, prNumber: m.prNumber }, args.token, ref)
    if (!held) continue
    notes.set(m.rowId, { state: held.wait ? 'queued' : 'blocked', detail: held.detail.slice(0, 500) })
    members = members.filter((x) => x !== m)
  }
  // A rolled-back release froze this repo (ADR 0102): no train opens until its revert merges or a person lifts it.
  let frozen = false
  if (deps.frozen && members.length) {
    const why = await deps.frozen(db, args.projectId, args.repo, args.token)
    if (why) {
      frozen = true
      for (const m of members) notes.set(m.rowId, { state: 'queued', detail: why })
      members = []
    }
  }
  const { data: last } = await db.from('release_trains').select('created_at').eq('repo', args.repo).order('created_at', { ascending: false }).limit(1).maybeSingle()
  const due = trainDue({
    activeTrain: false,
    lastTrainAt: (last as { created_at?: string } | null)?.created_at ?? null,
    now,
    intervalMinutes: args.settings.intervalMinutes,
    readyCount: members.length,
    maxMembers: args.settings.maxMembers,
  })
  // Each waiting PR says why it waits; rows with the same words are written together.
  const byNote = new Map<string, { patch: Record<string, unknown>; ids: string[] }>()
  for (const c of candidates) {
    if (members.some((m) => m.rowId === c.rowId) || isExpress(c)) continue
    const patch = notes.get(c.rowId) ?? { detail: w0(c) }
    const key = JSON.stringify(patch)
    byNote.set(key, { patch, ids: [...(byNote.get(key)?.ids ?? []), c.rowId] })
  }
  if (saysUnread.length) byNote.set(UPKEEP_UNREAD, { patch: { detail: UPKEEP_UNREAD }, ids: saysUnread })
  const rowsNow = args.rows as unknown as Array<Record<string, unknown> & { id: string }>
  for (const { patch, ids: rowIds } of byNote.values()) await setRows(db, rowsToRewrite(rowsNow, rowIds, patch), patch)
  if (frozen) return 'frozen'
  if (!due || !baseRef) {
    const waiting = { state: 'queued', detail: 'Approved; waits for the next release train.' }
    if (members.length) await setRows(db, rowsToRewrite(rowsNow, members.map((m) => m.rowId), waiting), waiting)
    return members.length ? 'waiting_for_window' : 'nothing_ready'
  }
  return buildTrain(db, { token: args.token, ref, repo: args.repo, projectId: args.projectId, baseRef, members, attempt: 1, skippedBefore: Math.max(0, candidates.filter(isTrainReady).length - members.length) }, deps)
}

function w0(c: TrainCandidate): string {
  if (c.held) return 'The AI review says do not merge this commit. Open the fix to read why; only you can override it.'
  if (c.personDecides) return 'A person decides: the AI review only says it changes more than the report asked for. Merge it yourself, or ask for changes.'
  if (c.verdict === 'fix_first' && c.upkeep) return UPKEEP_FINDINGS
  if (c.verdict === 'fix_first') return 'The AI review asked for changes; a follow-up agent works on its findings, then it can ride a release train.'
  if (c.verdict === 'merge' && c.verdictHead !== c.headSha) return 'The AI review is checking the latest commit; it rides a release train once the verdict is merge.'
  if (!c.verdict) return 'Waiting for its AI review before it can ride a release train.'
  return 'Waits for the next release train.'
}
