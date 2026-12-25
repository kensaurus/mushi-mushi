/**
 * FILE: packages/server/supabase/functions/_shared/ci-attempt-sync.ts
 * PURPOSE: What GitHub says about one fix attempt: is its pull request open, merged or closed, and
 *          how did its CI end. Used by `ci-sync` (one attempt, asked for from the console) and by
 *          the attempts step of the pass (`ci-step`, ci-steps.ts). See ci-sync/index.ts.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { log as rootLog } from './logger.ts'
import {
  fetchLatestCheckRun,
  fetchPullRequest,
  installationIdForAttempt,
  parseGithubRepoUrl,
  resolveProjectGithubToken,
  type CheckRunSnapshot,
  type GithubRepoRef,
} from './github.ts'
import { finalizeFixClosedUnmerged, finalizeFixMerge } from './fix-merge.ts'
import { findFoldingPr, shipCheckClosedFix, type ShipAttemptRow } from './fix-release-ship.ts'
import { ShipGithub } from './release-ship-github.ts'
import { prConflictColumns, prLifecycleFrom, type PrLifecycle } from './fix-loop-status.ts'
import { ciGithub, refreshFixCiInfra } from './ci-jobs.ts'
import type { FixCiInfra } from './ci-infra.ts'

const log = rootLog.child('ci-sync')
/** The mergeable-state write failed once in this instance (migration 20261215130100 not applied yet). */
let mergeStateWarned = false

/**
 * How soon the sweep re-reads an open PR. GitHub pull_request webhooks do not
 * reach Mushi today (2026-10-02: no deliveries in the function logs), so this
 * poll is the only way a merge or close is noticed. It was 1 h; report
 * 469f6962 stayed 'fixing' 47 minutes after the close-handling deploy because
 * of it.
 */
export const SWEEP_REVISIT_MS = 15 * 60_000
/**
 * An attempt older than OLD_ATTEMPT_AGE_MS is re-read hourly instead (BL-256):
 * 37 of 49 open attempts were 7-30 days old on 2026-11-28 and were swept as
 * often as fresh ones. A PR still open after a week rarely changes; when it
 * merges, the next hourly visit (or a console refresh) records it.
 */
const OLD_ATTEMPT_AGE_MS = 7 * 24 * 3600_000
const OLD_ATTEMPT_REVISIT_MS = 60 * 60_000

/**
 * One PostgREST `or` group: still open (or never read) AND either young or
 * not visited for an hour. Two `.or()` calls would send two `or` params; the
 * single group keeps both conditions in one tree.
 */
export function sweepDueFilter(nowMs: number): string {
  const youngSince = new Date(nowMs - OLD_ATTEMPT_AGE_MS).toISOString()
  const oldCutoff = new Date(nowMs - OLD_ATTEMPT_REVISIT_MS).toISOString()
  return `and(or(pr_state.is.null,pr_state.in.(open,draft)),or(created_at.gte."${youngSince}",updated_at.lt."${oldCutoff}"))`
}

export interface FixAttemptRow {
  id: string
  project_id: string
  report_id: string
  agent: string | null
  branch: string | null
  commit_sha: string | null
  pr_number: number | null
  pr_url: string | null
  pr_state: PrLifecycle | null
  merged_at: string | null
  repo_id: string | null
  created_at: string | null
  completed_at: string | null
}

export const ATTEMPT_COLUMNS =
  'id, project_id, report_id, agent, branch, commit_sha, pr_number, pr_url, pr_state, merged_at, repo_id, created_at, completed_at'

/**
 * The webhook is the fast path for PR lifecycle, but it drops (App not
 * subscribed, URL unregistered). Without this poll a PR closed unmerged left
 * the attempt "awaiting merge" and the report in 'fixing' forever.
 */
async function syncPrLifecycle(
  db: SupabaseClient,
  token: string,
  ref: GithubRepoRef,
  attempt: FixAttemptRow,
): Promise<{ state: PrLifecycle; headSha: string | null } | null> {
  const prNumber = attempt.pr_number ?? Number(attempt.pr_url?.match(/\/pull\/(\d+)/)?.[1] ?? NaN)
  if (!Number.isFinite(prNumber)) return null
  const pr = await fetchPullRequest(token, ref, prNumber)
  if (!pr) return null
  const state = prLifecycleFrom(pr)
  // Cloud agents (Cursor, GitHub) report only a PR URL. Without pr_number the
  // console cannot merge, and without a commit the CI read never ran.
  if (attempt.pr_number == null || (!attempt.commit_sha && pr.headSha)) {
    await db.from('fix_attempts').update({
      pr_number: attempt.pr_number ?? prNumber,
      ...(!attempt.commit_sha && pr.headSha ? { commit_sha: pr.headSha } : {}),
    }).eq('id', attempt.id)
  }
  if (state === 'merged') {
    if (!attempt.merged_at) {
      await finalizeFixMerge(db, attempt, {
        prUrl: attempt.pr_url!,
        prNumber,
        repository: `${ref.owner}/${ref.repo}`,
        mergedAt: pr.mergedAt ?? null,
        source: 'ci_sync',
      })
    }
  } else if (state === 'closed') {
    await finalizeFixClosedUnmerged(db, attempt, {
      prNumber,
      closedAt: pr.closedAt ?? null,
      source: 'ci_sync',
      // Folded into a batch PR that lists the report? Then it stays in Fixing (F8).
      findFold: () => findFoldingPr(new ShipGithub((u, i) => fetch(u, i), token, 6), { ...attempt, pr_number: prNumber }, new Date()),
    })
    // Closed because its change shipped inside a release PR? Then it is merged
    // (owner's release flow; #1214 shipped in #1217, live walk 2026-12-01).
    await shipCheckClosedFix(db, new ShipGithub((u, i) => fetch(u, i), token, 30), attempt, { now: new Date() })
  } else if (attempt.pr_state !== state) {
    await db.from('fix_attempts').update({ pr_state: state }).eq('id', attempt.id)
  }
  const conflict = prConflictColumns(state, pr)
  if (conflict) {
    // Its own write: before migration 20261215130100 the columns are missing, and the error must
    // not touch the lifecycle or CI writes. Owner's live walk 2026-12-09 (F4).
    const { error } = await db.from('fix_attempts').update(conflict).eq('id', attempt.id)
    // Once per instance: before the migration every open attempt would warn on every sweep.
    if (error && !mergeStateWarned) {
      mergeStateWarned = true
      log.warn('pr mergeable state not saved', { attemptId: attempt.id, error: error.message })
    }
  }
  return { state, headSha: pr.headSha ?? null }
}

/** A head still queued / running this long gets its jobs read (is a runner missing?). */
const PENDING_INFRA_CHECK_MS = 10 * 60_000
/** GitHub calls one head may spend: 1 run list + ≤5 job lists + ≤3 annotations. */
const CI_INFRA_CALLS_PER_HEAD = 9
const GREEN = new Set(['success', 'neutral', 'skipped'])
const RED = new Set(['failure', 'cancelled', 'timed_out', 'stale'])

/**
 * Is the fix broken, or is the test machine? (Plan 022, ADR 0033.) For a
 * head that is not green, read its jobs and the check-run annotations,
 * store them in ci_jobs and return the verdict for `fix_attempts.ci_infra`.
 * A green head returns null (clears the column). undefined = leave the
 * stored verdict alone: still running and young, or GitHub could not be
 * read (no Actions: read on the token).
 */
async function readCiInfra(
  db: SupabaseClient,
  token: string,
  repo: string,
  attempt: FixAttemptRow,
  headSha: string,
  snapshot: CheckRunSnapshot,
): Promise<FixCiInfra | null | undefined> {
  const conclusion = (snapshot.conclusion ?? '').toLowerCase()
  if (GREEN.has(conclusion)) return null
  const pending = !conclusion && (snapshot.status === 'in_progress' || snapshot.status === 'queued')
  if (!RED.has(conclusion) && !pending) return undefined
  if (pending) {
    const since = Date.parse(attempt.completed_at ?? attempt.created_at ?? '')
    if (!Number.isFinite(since) || Date.now() - since < PENDING_INFRA_CHECK_MS) return undefined
  }
  try {
    const gh = ciGithub(token, CI_INFRA_CALLS_PER_HEAD)
    const out = await refreshFixCiInfra(db, gh, { projectId: attempt.project_id, repo, headSha, now: new Date() })
    return out.read ? out.verdict : undefined
  } catch (err) {
    log.warn('CI job read failed', { attemptId: attempt.id, error: err instanceof Error ? err.message : String(err) })
    return undefined
  }
}

/** Read one attempt's pull request and CI from GitHub and store what they say. */
export async function syncOne(
  db: SupabaseClient,
  attempt: FixAttemptRow,
): Promise<{ ok: boolean; reason?: string; snapshot?: CheckRunSnapshot; prState?: PrLifecycle | null; stamped?: boolean }> {
  if (!attempt.pr_url) return { ok: false, reason: 'no_pr_url' }

  const ref = parseGithubRepoUrl(attempt.pr_url.split('/pull/')[0])
  if (!ref) return { ok: false, reason: 'unparseable_pr_url' }

  const installationId = await installationIdForAttempt(db, attempt)
  const token = await resolveProjectGithubToken(db, attempt.project_id, installationId)
  if (!token) return { ok: false, reason: 'no_github_token' }

  // Separate try: a failed PR read (403 / 5xx) must not also skip the
  // check-run backfill below, which predates the lifecycle sync.
  let prState: PrLifecycle | null = null
  let headSha: string | null = null
  try {
    const pr = await syncPrLifecycle(db, token, ref, attempt)
    prState = pr?.state ?? null
    headSha = pr?.headSha ?? null
  } catch (err) {
    log.warn('pull request fetch failed', {
      attemptId: attempt.id,
      error: err instanceof Error ? err.message : String(err),
    })
  }

  try {
    // The PR head, not the first fix commit: a branch update or a pushed
    // follow-up (lockfile refresh) reruns CI on a new head.
    const sha = headSha ?? attempt.commit_sha
    if (!sha) return { ok: prState != null, reason: 'no_commit_sha', prState }
    const snapshot = await fetchLatestCheckRun(token, ref, sha)
    if (!snapshot) return { ok: prState != null, reason: 'check_runs_404', prState }
    const ciInfra = await readCiInfra(db, token, `${ref.owner}/${ref.repo}`, attempt, sha, snapshot)
    const { error: writeErr } = await db.from('fix_attempts').update({
      check_run_status: snapshot.status,
      check_run_conclusion: snapshot.conclusion,
      check_run_updated_at: new Date().toISOString(),
      ...(ciInfra !== undefined ? { ci_infra: ciInfra } : {}),
    }).eq('id', attempt.id)
    // trg_fix_attempts_updated_at stamps updated_at on this write, which is
    // what moves the row to the back of the sweep queue.
    return { ok: true, snapshot, prState, stamped: !writeErr }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    log.warn('check-runs fetch failed', { attemptId: attempt.id, error: msg })
    return { ok: false, reason: msg, prState }
  }
}

/** The token a release check reads GitHub with: the App installation of the PR's repo, else the stored token. */
export function shipToken(db: SupabaseClient) {
  return async (attempt: ShipAttemptRow): Promise<string | null> => {
    const installationId = await installationIdForAttempt(db, attempt)
    return await resolveProjectGithubToken(db, attempt.project_id, installationId)
  }
}
