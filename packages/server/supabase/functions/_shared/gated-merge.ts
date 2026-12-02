/**
 * FILE: packages/server/supabase/functions/_shared/gated-merge.ts
 * PURPOSE: The one way Mushi merges a pull request a person or a key asked it
 *          to merge (ADR 0030). Every merge route goes through
 *          `gatedMergePullRequest`, so a new merge path cannot forget the
 *          agent PR review gate:
 *            POST /v1/admin/fixes/:id/merge             (console, merge_fix, CLI)
 *            POST /v1/admin/projects/:pid/pull-requests/:owner/:repo/:number/merge
 *            POST /v1/admin/projects/:pid/ux-runs/:runId/merge
 *            POST /v1/admin/projects/:pid/sdk-upgrade/:id/merge
 *
 *          It always reads the PR from GitHub and keys everything on the
 *          repo GitHub names now (`base.repo`), never on the URL's spelling:
 *          a renamed repo still answers under its old name. The PR's repo
 *          must be one of the project's repos (403 REPO_NOT_IN_PROJECT; 409
 *          REPO_RENAMED when only the old name is connected). It finds every
 *          review of the PR (by GitHub repo id or name + number, in any
 *          project, and by this project's fix attempts), applies the gate
 *          and its override rules, and merges only the head it saw.
 *
 *          No other file calls `mergeGithubPullRequest` (a test scans for it).
 *
 *          A service caller (`caller: 'service'`, the fix-verifier worker's
 *          verified merge, ADR 0035) can never override a hold or merge past
 *          a pending review, whatever else it passes; it merges only a PR
 *          whose current Opus verdict on this exact head is "merge", and only
 *          the head it names (`expectedHeadSha`), and only a commit some
 *          CI tested, unless the app allows merging without CI (ADR 0083).
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { mergeGithubPullRequest, type MergeMethod } from './fix-merge.ts'
import { commitWasTested, fetchPullRequest, fetchPullRequestFiles, type GithubRepoRef, type PullRequestSnapshot } from './github.ts'
import { analyzeDiff, lockfileAllowance, protectedGate, verifySettingsFromRow, type DependencyReportLike, type PrFile } from './fix-verify.ts'
import { NO_CI_DETAIL } from './merge-queue.ts'
import { connectedRepoRefs, sameRepo } from './github-pr-checks.ts'
import { decidePrGate, loadReviewsForPr, type GateCaller, type GateEvaluation } from './fix-review-db.ts'
import { recordMergedHead, type MergedHeadTarget } from './fix-verify-db.ts'
import { safetyCheck } from './safety-stops.ts'

export interface GatedMergeInput extends GateCaller {
  projectId: string
  token: string
  ref: GithubRepoRef
  number: number
  /** The fix attempt being merged, when the caller knows it (the fix route). */
  fixAttemptId?: string | null
  /** The PR the caller already read from GitHub (head and base repo); fetched when omitted. */
  pull?: Pick<PullRequestSnapshot, 'headSha' | 'baseRepoId' | 'baseRepoFullName'>
  merge: { mergeMethod: MergeMethod; commitTitle?: string; commitMessage?: string }
  /**
   * 'service': Mushi itself is merging (no person, no key). The override and
   * pending-review fields above are ignored for it.
   */
  caller?: 'service'
  /** Why a service caller merges (audited), e.g. 'verified_auto_merge'. */
  reason?: string
  /** The head the caller checked; any other head is refused (409 HEAD_MOVED) and GitHub merges only this one. */
  expectedHeadSha?: string | null
}

/**
 * Whether the app lets Mushi merge a PR no CI tested
 * (`project_settings.merge_without_ci`, off by default, ADR 0083). A failed
 * read, or a database without the column yet, is "no": the safe answer.
 */
export async function mergeWithoutCiAllowed(db: SupabaseClient, projectId: string): Promise<boolean> {
  try {
    const { data, error } = await db.from('project_settings').select('merge_without_ci').eq('project_id', projectId).maybeSingle()
    if (error) return false
    return (data as { merge_without_ci?: boolean | null } | null)?.merge_without_ci === true
  } catch {
    return false
  }
}

/**
 * A service merge's last check (ADR 0083): something tested this head, or the
 * app allows a merge without CI. The queue and the trains check first and say
 * why on the row; this holds every service path to the same rule.
 */
async function untestedRefusal(db: SupabaseClient, token: string, ref: GithubRepoRef, projectId: string, sha: string): Promise<{ code: 'NO_CI' | 'GITHUB_READ_FAILED'; message: string } | null> {
  const tested = await commitWasTested(token, ref, sha)
  if (tested === true) return null
  if (await mergeWithoutCiAllowed(db, projectId)) return null
  if (tested === null) return { code: 'GITHUB_READ_FAILED', message: 'Mushi could not read the checks on this commit; it tries again.' }
  return { code: 'NO_CI', message: NO_CI_DETAIL }
}

/**
 * A service merge's test-weakening check (ADR 0083): the PR deletes or weakens
 * no test, adds no skip marker, and changes no CI config, test-runner setup,
 * lockfile (unless the report is about that dependency) or protected path.
 * fix-verifier computes the same gate for its own merges; this holds the
 * merge queue, auto-decide and the trains, whatever agent wrote the PR, to it.
 */
async function weakenedTestsRefusal(
  db: SupabaseClient,
  token: string,
  ref: GithubRepoRef,
  projectId: string,
  prNumber: number,
  fixAttemptId: string | null | undefined,
): Promise<{ code: 'TESTS_WEAKENED' | 'GITHUB_READ_FAILED'; message: string } | null> {
  let listed: Awaited<ReturnType<typeof fetchPullRequestFiles>>
  try {
    listed = await fetchPullRequestFiles(token, ref, prNumber, { maxPages: 3 })
  } catch {
    listed = null
  }
  if (!listed) return { code: 'GITHUB_READ_FAILED', message: 'Mushi could not read the files of this pull request; it tries again.' }
  const { data: settingsRow } = await db.from('project_settings').select('verify_protected_globs').eq('project_id', projectId).maybeSingle()
  const settings = verifySettingsFromRow((settingsRow as Record<string, unknown> | null) ?? null)
  let report: DependencyReportLike | null = null
  if (fixAttemptId) {
    const { data: attempt } = await db.from('fix_attempts').select('report_id').eq('id', fixAttemptId).maybeSingle()
    const reportId = (attempt as { report_id?: string | null } | null)?.report_id
    if (reportId) {
      const { data } = await db.from('reports').select('source, summary, description, component, environment').eq('id', reportId).maybeSingle()
      report = (data as DependencyReportLike | null) ?? null
    }
  }
  const files: PrFile[] = listed.files.map((f) => ({ ...f, previous_filename: f.previousFilename ?? null }))
  const lockfiles = lockfileAllowance(files, report)
  const gate = protectedGate(analyzeDiff(files, { complete: listed.complete, protectedGlobs: settings.verifyProtectedGlobs }), {
    allowLockfiles: lockfiles.allowed,
    lockfileReason: lockfiles.reason,
  })
  return gate.status === 'pass' ? null : { code: 'TESTS_WEAKENED', message: gate.detail }
}

/**
 * A train member the gate refused. `blocked`: its own diff weakens tests, so
 * a rebuild must leave it out instead of queueing it again (ADR 0083).
 */
interface TrainRefusal {
  prNumber: number
  reason: string
  blocked?: boolean
}

/** What a service caller is held to: no override, no merge past a pending review, never a console session. */
const SERVICE_CALLER: GateCaller = { override: false, overrideReason: null, confirmPendingReview: false, authMethod: 'service', role: null }

type MergeResult = Awaited<ReturnType<typeof mergeGithubPullRequest>>

export type GatedMergeOutcome =
  | { ok: false; status: 400 | 403 | 404 | 409 | 423 | 502 | 503; code: string; message: string; review: GateEvaluation['review'] | null }
  | {
      ok: true
      /** GitHub's answer; `merged: false` (conflict, moved head, blocked) is the caller's to report. */
      result: MergeResult
      gate: Extract<GateEvaluation, { ok: true }>
      /** Spread into the caller's audit metadata. */
      audit: Record<string, unknown>
    }

/**
 * Gate, then merge. Throws only what `mergeGithubPullRequest` throws (GitHub
 * errors other than the refusals it maps), so callers keep their 502 path.
 */
export async function gatedMergePullRequest(db: SupabaseClient, input: GatedMergeInput): Promise<GatedMergeOutcome> {
  // Safety stops and kill switches (ADR 0092), before anything else. Mushi,
  // an API key or an MCP client is held by an open stop and the merge switch;
  // a person in the console only by the merge switch.
  const person = input.caller !== 'service' && input.authMethod === 'jwt'
  const safety = await safetyCheck(db, input.projectId, person ? 'merge' : 'merge_auto')
  if (!safety.allowed) {
    return { ok: false, status: safety.code === 'SAFETY_UNAVAILABLE' ? 503 : 423, code: safety.code, message: safety.reason, review: null }
  }
  let pull = input.pull ?? null
  if (!pull) {
    try {
      pull = await fetchPullRequest(input.token, input.ref, input.number)
      if (!pull) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'GitHub did not find the pull request', review: null }
    } catch (err) {
      return { ok: false, status: 502, code: 'GITHUB_READ_FAILED', message: (err instanceof Error ? err.message : String(err)).slice(0, 200), review: null }
    }
  }
  const currentHead = pull.headSha ?? null
  const service = input.caller === 'service'
  if (service && !input.expectedHeadSha) {
    return { ok: false, status: 400, code: 'HEAD_REQUIRED', message: 'A service merge must name the head commit it checked.', review: null }
  }
  if (input.expectedHeadSha && currentHead !== input.expectedHeadSha) {
    return {
      ok: false,
      status: 409,
      code: 'HEAD_MOVED',
      message: 'The pull request got new commits after it was checked. Nothing was merged; the new commits are checked from the start.',
      review: null,
    }
  }
  const asked = `${input.ref.owner}/${input.ref.repo}`.toLowerCase()
  // The repo as GitHub names it now. GitHub redirects an old name after a
  // rename, so the URL's spelling is not the PR's identity.
  const [owner, repo] = (pull.baseRepoFullName ?? asked).toLowerCase().split('/')
  const ref: GithubRepoRef = { owner, repo }

  // C1: a project merges only PRs of its own repos. Without this a fix
  // attempt in project Y pointed at project X's PR could merge X's code
  // with Y's token and Y's (absent) review.
  const own = await connectedRepoRefs(db, input.projectId)
  if (!own.some((r) => sameRepo(r, ref))) {
    if (own.some((r) => sameRepo(r, input.ref))) {
      return {
        ok: false,
        status: 409,
        code: 'REPO_RENAMED',
        message: `${asked} is now ${owner}/${repo} on GitHub. Update this project's connected repository to ${owner}/${repo}, then merge again.`,
        review: null,
      }
    }
    return {
      ok: false,
      status: 403,
      code: 'REPO_NOT_IN_PROJECT',
      message: `${owner}/${repo} is not one of this project's repositories, so Mushi will not merge its pull requests from here.`,
      review: null,
    }
  }

  const found = await loadReviewsForPr(db, {
    projectId: input.projectId,
    repo: `${owner}/${repo}`,
    aliases: [asked],
    repoId: pull.baseRepoId ?? null,
    number: input.number,
    fixAttemptId: input.fixAttemptId ?? null,
  })
  const gate = decidePrGate(found, currentHead, service ? SERVICE_CALLER : input, input.fixAttemptId ?? null)
  if (!gate.ok) return gate
  // A service merge needs a current "merge" verdict on this exact head: no
  // review, a stale one or a fix-first is a person's call (ADR 0035).
  if (service && (gate.review.state !== 'merge' || gate.review.headSha !== currentHead || gate.overridden || gate.mergedBeforeReview)) {
    return {
      ok: false,
      status: 409,
      code: 'REVIEW_NOT_MERGE',
      message: 'Mushi merges on its own only when the AI review of this exact commit says merge.',
      review: gate.review,
    }
  }
  if (service && currentHead) {
    const untested = await untestedRefusal(db, input.token, ref, input.projectId, currentHead)
    if (untested) return { ok: false, status: untested.code === 'NO_CI' ? 409 : 502, code: untested.code, message: untested.message, review: gate.review }
    const weakened = await weakenedTestsRefusal(db, input.token, ref, input.projectId, input.number, input.fixAttemptId)
    if (weakened) return { ok: false, status: weakened.code === 'TESTS_WEAKENED' ? 409 : 502, code: weakened.code, message: weakened.message, review: gate.review }
  }

  const linked = gate.reviewIds.length > 0
  const result = await mergeGithubPullRequest(input.token, ref, input.number, {
    ...input.merge,
    // Pin the commit whenever a review is linked or the caller named one:
    // new commits after the check make GitHub refuse instead of merging code
    // nobody reviewed.
    ...(input.expectedHeadSha ? { sha: input.expectedHeadSha } : linked ? { sha: gate.expectedHeadSha ?? currentHead } : {}),
  })

  // Every merge Mushi makes records the head it merged and the merge commit
  // on the linked fix attempts (ADR 0035), here where every merge route and
  // the fix-verifier pass, so the 72-hour regression watch cannot miss one.
  const mergedHead = input.expectedHeadSha ?? (linked ? (gate.expectedHeadSha ?? currentHead) : currentHead)
  if (result.merged && !result.alreadyMerged && result.sha && mergedHead && gate.attemptIds.length > 0) {
    await recordMergedHeads(db, gate.attemptIds, mergedHead, result.sha)
  }

  const audit: Record<string, unknown> = linked || gate.attemptIds.length > 0 || service
    ? {
        fix_attempt_ids: gate.attemptIds,
        review_state: gate.review.state,
        merged_head_sha: input.expectedHeadSha ?? (linked ? (gate.expectedHeadSha ?? currentHead) : null),
        ...(service ? { merged_by: 'service', service_reason: input.reason ?? null } : {}),
        ...(gate.overridden ? { review_override: true, override_reason: input.overrideReason } : {}),
        ...(gate.mergedBeforeReview ? { merged_before_review: true } : {}),
      }
    : {}
  return { ok: true, result, gate, audit }
}

/** recordMergedHead for each linked attempt. Never throws: the merge already happened. */
async function recordMergedHeads(db: SupabaseClient, attemptIds: string[], headSha: string, mergeSha: string): Promise<void> {
  try {
    const { data } = await db.from('fix_attempts').select('id, project_id, report_id, pr_url, pr_number').in('id', attemptIds)
    const mergedAt = new Date().toISOString()
    for (const a of (data ?? []) as MergedHeadTarget[]) {
      await recordMergedHead(db, a, { headSha, mergeSha, mergedAt })
    }
  } catch {
    // The regression watch misses this merge; the merge itself stands.
  }
}

export interface TrainMember {
  fixAttemptId: string
  prNumber: number
  /** The member PR's head the train merged in. */
  headSha: string
}

export type GatedTrainOutcome =
  | { ok: false; code: 'REPO_NOT_IN_PROJECT' | 'MEMBER_REFUSED' | 'REVIEW_UNAVAILABLE' | 'NO_CI' | 'GITHUB_READ_FAILED' | 'SAFETY_STOP' | 'PROJECT_PAUSED' | 'PLATFORM_PAUSED' | 'SAFETY_UNAVAILABLE'; message: string; refused: TrainRefusal[] }
  | { ok: true; result: MergeResult }

/**
 * Merge a release train (ADR 0044): one PR that carries several fix PRs.
 * Every member is held to what a service merge of it alone is held to
 * (ADR 0030, 0035): an Opus "merge" verdict on the exact head the train
 * merged in, no hold on any review of it, no pending first review. The train
 * PR merges with a merge commit (so GitHub marks each member PR merged),
 * pinned to the train head CI passed; each member's merged head is recorded
 * for the regression watch.
 */
export async function gatedTrainMerge(
  db: SupabaseClient,
  input: { projectId: string; token: string; ref: GithubRepoRef; trainPr: number; trainHeadSha: string; members: TrainMember[]; commitTitle?: string; mergeMethod?: 'merge' | 'squash' },
): Promise<GatedTrainOutcome> {
  // A train is Mushi merging on its own (ADR 0092).
  const safety = await safetyCheck(db, input.projectId, 'merge_auto')
  if (!safety.allowed) return { ok: false, code: safety.code, message: safety.reason, refused: [] }
  const own = await connectedRepoRefs(db, input.projectId)
  if (!own.some((r) => sameRepo(r, input.ref))) {
    return { ok: false, code: 'REPO_NOT_IN_PROJECT', message: `${input.ref.owner}/${input.ref.repo} is not one of this project's repositories.`, refused: [] }
  }
  const refused: TrainRefusal[] = []
  for (const m of input.members) {
    const found = await loadReviewsForPr(db, {
      projectId: input.projectId,
      repo: `${input.ref.owner}/${input.ref.repo}`.toLowerCase(),
      aliases: [],
      repoId: null,
      number: m.prNumber,
      fixAttemptId: m.fixAttemptId,
    })
    const gate = decidePrGate(found, m.headSha, SERVICE_CALLER, m.fixAttemptId)
    if (!gate.ok) {
      if (gate.code === 'REVIEW_UNAVAILABLE') return { ok: false, code: 'REVIEW_UNAVAILABLE', message: gate.message, refused: [] }
      refused.push({ prNumber: m.prNumber, reason: gate.message })
      continue
    }
    if (gate.review.state !== 'merge' || gate.review.headSha !== m.headSha || gate.overridden || gate.mergedBeforeReview) {
      refused.push({ prNumber: m.prNumber, reason: 'The AI review of this exact commit does not say merge.' })
      continue
    }
    // Each member's own diff, so a dependency fix keeps its lockfile (ADR 0083).
    const weakened = await weakenedTestsRefusal(db, input.token, input.ref, input.projectId, m.prNumber, m.fixAttemptId)
    if (weakened?.code === 'GITHUB_READ_FAILED') return { ok: false, code: weakened.code, message: weakened.message, refused: [] }
    if (weakened) refused.push({ prNumber: m.prNumber, reason: weakened.message, blocked: true })
  }
  if (refused.length) {
    return { ok: false, code: 'MEMBER_REFUSED', message: `${refused.length} pull request${refused.length === 1 ? '' : 's'} in the train no longer pass the review gate.`, refused }
  }
  const untested = await untestedRefusal(db, input.token, input.ref, input.projectId, input.trainHeadSha)
  if (untested) return { ok: false, code: untested.code, message: untested.message, refused: [] }
  const result = await mergeGithubPullRequest(input.token, input.ref, input.trainPr, {
    // A merge commit lets GitHub mark every member merged; a linear-history repo takes a squash (the caller closes the members).
    mergeMethod: input.mergeMethod ?? 'merge',
    sha: input.trainHeadSha,
    ...(input.commitTitle ? { commitTitle: input.commitTitle } : {}),
  })
  if (result.merged && !result.alreadyMerged && result.sha) {
    try {
      const { data } = await db.from('fix_attempts').select('id, project_id, report_id, pr_url, pr_number').in('id', input.members.map((m) => m.fixAttemptId))
      const mergedAt = new Date().toISOString()
      for (const a of (data ?? []) as MergedHeadTarget[]) {
        const head = input.members.find((m) => m.fixAttemptId === a.id)?.headSha
        if (head) await recordMergedHead(db, a, { headSha: head, mergeSha: result.sha, mergedAt })
      }
    } catch {
      // The regression watch misses these merges; the merge itself stands.
    }
  }
  return { ok: true, result }
}
