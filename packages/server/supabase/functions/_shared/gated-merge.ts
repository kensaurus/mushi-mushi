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
 *          Every caller (console, API key, MCP, service) is held to the same
 *          gates (ADR 0088), on the exact head it merges:
 *            - for a fix PR, an AI review verdict on this head (none, a stale
 *              one or one still running is refused), and no hold on any
 *              review (a person's own PR has no AI review to wait for);
 *            - CI ran on this head and passed (required checks when the base
 *              branch names them; "Merge without CI" lets an untested head
 *              through, never a failing one);
 *            - the diff weakens no test and touches no protected path.
 *            - for a fix PR, the quality gate (ADR 0102) in block mode: its
 *              verdict on this head is ship or a person approved it, and no
 *              rollback froze merges on the repo.
 *            - for a fold or release PR (Mushi report lines), each listed
 *              member's ADR 0132 read and, for one the AI review held, a
 *              person's decision on its head (D22, 2026-12-10); neither is
 *              overridable.
 *          Only a person in the console who is an owner or admin can merge
 *          past a failed gate, with a reason that goes to the audit log
 *          (`override` + `overrideReason`). An API key or MCP never can.
 *
 *          An AI agent's own account (MUSHI_AGENT_USER_IDS) signs in to the console
 *          like a person and is never one here: it overrides nothing, and it
 *          merges only an AI fix whose quality gate says ship on the exact head
 *          being merged (agentAccountRefusal below, ADR 0088 amendment).
 *
 *          In an app where "Only the owner merges" is on, nothing but an owner's own
 *          merge passes, and it needs their fresh proof; no verdict, role or reason
 *          gets past it (ownerOnlyRefusal below, ADR 0088 amendment).
 *
 *          A service caller (`caller: 'service'`, the fix-verifier worker's
 *          verified merge, ADR 0035) never overrides anything; it also needs
 *          the verdict to be "merge" and names the head it checked
 *          (`expectedHeadSha`).
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { mergeGithubPullRequest, type MergeMethod } from './fix-merge.ts'
import { commitWasTested, fetchPullRequest, fetchPullRequestDetails, fetchPullRequestFiles, readCommitChecks, type GithubRepoRef, type PullRequestSnapshot } from './github.ts'
import { diffReadGateForFold, diffReadGateForPr } from './diff-read-db.ts'
import { foldHeldRefusal } from './hold-decisions-db.ts'
import { analyzeDiff, lockfileAllowance, protectedGate, verifySettingsFromRow, type DependencyReportLike, type PrFile } from './fix-verify.ts'
import { NO_CI_DETAIL, checkNameList, checksView, nothingTested } from './merge-queue.ts'
import { connectedRepoRefs, requiredChecks, sameRepo } from './github-pr-checks.ts'
import { decidePrGate, loadReviewsForPr, type GateCaller, type GateEvaluation } from './fix-review-db.ts'
import { overrideRefusal } from './fix-review.ts'
import { recordMergedHead, type MergedHeadTarget } from './fix-verify-db.ts'
import { safetyCheck } from './safety-stops.ts'
import { activeFreezes, freezeMessage, readQualityMode, readStoredVerdict } from './quality-gate-read.ts'
import { OWNER_MERGES_MESSAGE, ownerMergesOnly } from './owner-merges.ts'
import { isAgentAccount } from './fix-decisions.ts'
import { UPKEEP_PERSON_ONLY } from './upkeep-link.ts'
import { isUpkeepFixId } from './upkeep-link-db.ts'
import { mushiCheckMergeRefusals } from './pr-check-read.ts'
import { activeAskRefusal } from './person-changes-db.ts'
import { type ProofRefusal } from './person-proof.ts'
import { proofRefusalBody } from './person-proof-db.ts'
import { log as rootLog } from './logger.ts'

const glog = rootLog.child('gated-merge')

export interface GatedMergeInput extends GateCaller {
  projectId: string
  token: string
  ref: GithubRepoRef
  number: number
  /**
   * Whose merge this is: the console user, the key's owner, or for a service merge the account that
   * queued it (null when Mushi queued it itself). Required, so a new merge route cannot forget it:
   * an AI agent's account is held to a `ship` verdict here, whatever route it came through.
   */
  userId: string | null
  /** The fix attempt being merged, when the caller knows it (the fix route). */
  fixAttemptId?: string | null
  /** The PR the caller already read from GitHub (head and base repo); fetched when omitted. */
  pull?: Pick<PullRequestSnapshot, 'headSha' | 'baseRepoId' | 'baseRepoFullName'> & { baseRef?: string | null }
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
  /**
   * Run every gate and stop before the merge (ADR 0088): an API key's merge
   * request is checked first, so a request a gate already refuses never
   * waits for a person. The answer carries `checkedOnly: true`.
   */
  checkOnly?: boolean
  /**
   * The caller wrote this PR's description and it folds in no Mushi fix (an
   * SDK upgrade, a UX run's PR), so the fold read is skipped (ADR 0132). The
   * Pull requests page never sets it: a person's PR may be a fold.
   */
  listsNoFixes?: boolean
  /**
   * R4-2 (lead, on the owner's delegation, 2026-12-10): the console person proved it is them with a
   * fresh passkey or authenticator verification for this merge (person-proof-db.ts). A console merge
   * that ADR 0132 asks a person's diff read for also needs it: the read (a minute's console view) is
   * something an agent driving the owner's browser can produce; the proof is not.
   */
  personVerified?: boolean
  /** Why the claim was refused, for the message (person-proof.ts ProofRefusal). */
  personProofRefusal?: ProofRefusal | null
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
  if (tested === null) return { code: 'GITHUB_READ_FAILED', message: 'Mushi Mushi could not read the checks on this commit; it tries again.' }
  return { code: 'NO_CI', message: NO_CI_DETAIL }
}

/**
 * A service merge's test-weakening check (ADR 0083): the PR deletes or weakens
 * no test, adds no skip marker, and changes no CI config, test-runner setup,
 * lockfile (unless the report is about that dependency) or protected path.
 * fix-verifier computes the same gate for its own merges; this holds the
 * merge queue, auto-decide and the trains, whatever agent wrote the PR, to it.
 */
export async function weakenedTestsRefusal(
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
  if (!listed) return { code: 'GITHUB_READ_FAILED', message: 'Mushi Mushi could not read the files of this pull request; it tries again.' }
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
 * Every merge's CI check (ADR 0088): CI ran on this exact head and passed.
 * When the base branch names required checks only those hold (as GitHub
 * does); otherwise every check but ADVISORY_CHECKS does. A head nothing
 * tested passes only when the app allows a merge without CI (ADR 0083); a
 * failing or running check never does.
 */
async function ciRefusal(
  db: SupabaseClient,
  token: string,
  ref: GithubRepoRef,
  projectId: string,
  sha: string,
  baseRef: string | null | undefined,
): Promise<GateFailure | null> {
  const read = await readCommitChecks(token, ref, sha)
  if (!read) return { code: 'GITHUB_READ_FAILED', message: 'Mushi Mushi could not read the checks on this commit; it tries again.', overridable: false }
  const required = baseRef ? new Set(await requiredChecks(token, ref, baseRef).catch(() => [] as string[])) : new Set<string>()
  const view = checksView(read.runs, required, read.statuses)
  if (view.failed.length > 0) {
    return { code: 'CI_FAILED', message: `CI failed on this commit: ${checkNameList(view.failed)}. Fix it, or have an owner or admin merge anyway with a reason.`, overridable: true }
  }
  if (view.stopped?.length) {
    return { code: 'CI_PENDING', message: `CI did not finish on this commit: ${checkNameList(view.stopped)} stopped without a result (cancelled, stale or skipped). Re-run it; it merges once it passes.`, overridable: true }
  }
  if (view.pending > 0) {
    return { code: 'CI_PENDING', message: `CI is still running on this commit (${view.pending} check${view.pending === 1 ? '' : 's'} left). Merge once it passes.`, overridable: true }
  }
  if (nothingTested(view) && !(await mergeWithoutCiAllowed(db, projectId))) {
    return { code: 'NO_CI', message: NO_CI_DETAIL, overridable: true }
  }
  return null
}

/**
 * The quality gate on a fix PR head (ADR 0102), read-only: a rollback freeze
 * on the repo, then the stored verdict of this head in block mode. The paths
 * where Mushi merges on its own (merge queue, trains, verified merge) evaluate
 * the head first, so for them no stored verdict means not checked: refused.
 * A person (console, or an API key whose request waits for a person's
 * approval, ADR 0088) is the "you" a needs-you waits for, and with no stored
 * verdict their merge is their own review; a stored hold still stops them. Every refusal is overridable by a console owner/admin with a reason;
 * a service caller never overrides. A failed read refuses too.
 */
async function qualityGateRefusals(
  db: SupabaseClient,
  input: {
    projectId: string
    token: string
    ref: GithubRepoRef
    attemptId: string | null
    headSha: string
    /** Mushi merging on its own (merge queue, train, verified merge): it needs a stored ship or approval. */
    service?: boolean
  },
): Promise<GateFailure[]> {
  const out: GateFailure[] = []
  try {
    const frozen = await activeFreezes(db, {
      projectId: input.projectId,
      repo: `${input.ref.owner}/${input.ref.repo}`,
      isMerged: async (url) => {
        const m = /\/pull\/(\d+)/.exec(url)
        if (!m) return null
        const p = await fetchPullRequest(input.token, input.ref, Number(m[1]))
        return p ? p.merged : null
      },
      now: new Date(),
    })
    if (frozen[0]) out.push({ code: 'RELEASE_FROZEN', message: freezeMessage(frozen[0]), overridable: true })
    if (!input.attemptId) return out
    const mode = await readQualityMode(db, input.projectId)
    if (mode !== 'block') return out
    const stored = await readStoredVerdict(db, input.attemptId, input.headSha)
    if (stored?.approvedAt || stored?.verdict === 'ship') return out
    const why = stored?.reasons[0] ?? 'no reason recorded'
    if (stored?.verdict === 'hold') {
      out.push({ code: 'QUALITY_HOLD', message: `Not merged: the quality gate holds it: ${why} Approve it on the fix, or have an owner or admin merge anyway with a reason.`, overridable: true })
    } else if (!input.service) {
      return out
    } else if (stored?.verdict === 'needs_you') {
      out.push({ code: 'QUALITY_NEEDS_YOU', message: `Not merged on its own: a person looks first: ${why}`, overridable: true })
    } else {
      out.push({ code: 'QUALITY_NOT_CHECKED', message: 'Not merged on its own: the quality gate has not checked this commit yet.', overridable: true })
    }
  } catch (err) {
    out.push({ code: 'QUALITY_UNAVAILABLE', message: `The quality gate could not be read (${(err instanceof Error ? err.message : String(err)).slice(0, 120)}); it tries again.`, overridable: true })
  }
  return out
}

/**
 * An AI agent's own account merges only what the quality gate says to ship, on
 * the exact head being merged. It never stands in for the person a "needs you"
 * waits for, so needs-you, hold, no verdict and a verdict on an older commit all
 * refuse, whatever the app's gate mode, and nothing overrides it. A pull request
 * that is no AI fix has no verdict, so it refuses too. `personApprovalCounts` is
 * for the queue and the trains: Mushi merges there, and a person who approved this
 * head decided it (readStoredVerdict ignores an agent account's approval).
 */
async function agentAccountRefusal(
  db: SupabaseClient,
  input: { attemptId: string | null; headSha: string; personApprovalCounts: boolean },
): Promise<GateFailure | null> {
  const refuse = (why: string): GateFailure => ({
    code: 'AGENT_NEEDS_SHIP',
    message: `Not merged: ${why} An AI agent's account merges only a commit the quality gate says to ship. A person merges this one.`,
    overridable: false,
  })
  if (!input.attemptId) return refuse('this pull request is not a fix Mushi Mushi checked.')
  // Upkeep (ADR 0161) goes on only when a person sends it on, whatever its verdict.
  if (await isUpkeepFixId(db, input.attemptId)) return { code: 'PERSON_ONLY', message: UPKEEP_PERSON_ONLY, overridable: false }
  try {
    const stored = await readStoredVerdict(db, input.attemptId, input.headSha)
    if (stored?.verdict === 'ship' || (input.personApprovalCounts && stored?.approvedAt)) return null
    if (!stored) return refuse('the quality gate has not checked this exact commit.')
    const why = stored.reasons[0] ?? 'no reason recorded'
    return refuse(stored.verdict === 'needs_you' ? `a person looks first: ${why}` : `the quality gate holds it: ${why}`)
  } catch (err) {
    return refuse(`the quality gate could not be read (${(err instanceof Error ? err.message : String(err)).slice(0, 120)}).`)
  }
}

/**
 * "Only the owner merges": null when this merge may go on. Anything but a console session of an owner
 * who just proved it is them is refused: Mushi's own merges, an admin, an API key (a person confirmed in
 * their client or not), an agent's account. A key's request still passes (`checkOnly`): it merges nothing
 * and asks the owner.
 */
async function ownerOnlyRefusal(db: SupabaseClient, input: GatedMergeInput, person: boolean): Promise<{ code: string; message: string } | null> {
  const rule = await ownerMergesOnly(db, input.projectId)
  if (rule === 'off' || input.checkOnly) return null
  if (rule === 'unread') return { code: 'OWNER_RULE_UNAVAILABLE', message: 'Mushi Mushi could not read who may merge in this app, so it merged nothing. Try again in a minute.' }
  if (!person || input.role !== 'owner') return { code: 'OWNER_MERGES', message: OWNER_MERGES_MESSAGE }
  if (input.personVerified === true) return null
  return proofRefusalBody(input.personProofRefusal, 'to merge in this app')
}

/** One gate that refused, and whether a console owner/admin may merge past it with a reason. */
export interface GateFailure {
  code: string
  message: string
  overridable: boolean
}

/**
 * The AI review gate every caller gets (ADR 0088): a finished verdict about
 * this exact head. "No review", "skipped", "failed" and "about an older
 * commit" all refuse; a person can merge past it from the console.
 */
function reviewOnHeadRefusal(review: GateEvaluation['review'] | null, currentHead: string | null): GateFailure | null {
  if (!review || !review.verdict || review.state === 'not_reviewed' || review.state === 'skipped' || review.state === 'failed' || review.state === 'queued') {
    return {
      code: 'REVIEW_MISSING',
      message: 'No AI review has finished on this pull request, so Mushi Mushi will not merge it. Start a review from the fix, or have an owner or admin merge anyway with a reason.',
      overridable: true,
    }
  }
  if (review.stale || (currentHead && review.headSha && review.headSha !== currentHead)) {
    return {
      code: 'REVIEW_STALE',
      message: 'The AI review is about an older commit. Wait for the review of the new commits, or have an owner or admin merge anyway with a reason.',
      overridable: true,
    }
  }
  return null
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
  | {
      ok: false
      status: 400 | 403 | 404 | 409 | 423 | 502 | 503
      code: string
      message: string
      review: GateEvaluation['review'] | null
      /** Every gate that refused this head (ADR 0088). */
      gates?: GateFailure[]
      /** A console owner/admin may merge past them with `override` + `overrideReason`. */
      overridable?: boolean
    }
  | {
      ok: true
      /** GitHub's answer; `merged: false` (conflict, moved head, blocked) is the caller's to report. */
      result: MergeResult
      gate: Extract<GateEvaluation, { ok: true }>
      /** Spread into the caller's audit metadata. */
      audit: Record<string, unknown>
      /** `checkOnly`: every gate passed on `checkedHead`; nothing was merged. */
      checkedOnly?: true
      checkedHead?: string | null
    }

/**
 * Gate, then merge. Throws only what `mergeGithubPullRequest` throws (GitHub
 * errors other than the refusals it maps), so callers keep their 502 path.
 */
export async function gatedMergePullRequest(db: SupabaseClient, input: GatedMergeInput): Promise<GatedMergeOutcome> {
  // Safety stops and kill switches (ADR 0092), before anything else. Mushi,
  // an API key or an MCP client is held by an open stop and the merge switch;
  // a person in the console only by the merge switch.
  const agentAccount = isAgentAccount(input.userId)
  const person = input.caller !== 'service' && input.authMethod === 'jwt' && !agentAccount
  const safety = await safetyCheck(db, input.projectId, person ? 'merge' : 'merge_auto')
  if (!safety.allowed) {
    return { ok: false, status: safety.code === 'SAFETY_UNAVAILABLE' ? 503 : 423, code: safety.code, message: safety.reason, review: null }
  }
  const ownerOnly = await ownerOnlyRefusal(db, input, person)
  if (ownerOnly) return { ok: false, status: ownerOnly.code === 'OWNER_RULE_UNAVAILABLE' ? 503 : 409, code: ownerOnly.code, message: ownerOnly.message, review: null, overridable: false }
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
      message: `${owner}/${repo} is not one of this project's repositories, so Mushi Mushi will not merge its pull requests from here.`,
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
  // Only a console owner or admin is ever offered the override.
  const canOverride = person && (input.role === 'owner' || input.role === 'admin')
  const gate = decidePrGate(found, currentHead, service ? SERVICE_CALLER : agentAccount ? { ...input, override: false, confirmPendingReview: false } : input, input.fixAttemptId ?? null)
  if (!gate.ok) {
    return { ...gate, overridable: canOverride && (gate.code === 'REVIEW_HOLD' || gate.code === 'REVIEW_PENDING') }
  }
  // A service merge needs a current "merge" verdict on this exact head: no
  // review, a stale one or a fix-first is a person's call (ADR 0035).
  if (service && (gate.review.state !== 'merge' || gate.review.headSha !== currentHead || gate.overridden || gate.mergedBeforeReview)) {
    return {
      ok: false,
      status: 409,
      code: 'REVIEW_NOT_MERGE',
      message: 'Mushi Mushi merges on its own only when the AI review of this exact commit says merge.',
      review: gate.review,
    }
  }
  // The gates every caller gets (ADR 0088), all on the head being merged.
  const failures: GateFailure[] = []
  // The AI review gate is for code Mushi's agents wrote: a fix PR (a fix
  // attempt or a review names it). A person's own PR merged from the Pull
  // requests page, or an SDK upgrade, has no AI review to wait for; the
  // person who clicks merge is its reviewer, and CI and the test checks
  // still hold. An API key can merge only fixes, so a key always gets it.
  const agentPr = input.fixAttemptId != null || gate.attemptIds.length > 0 || found.rows.length > 0
  if (!service && agentPr) {
    const unreviewed = reviewOnHeadRefusal(gate.review, currentHead)
    if (unreviewed) failures.push(unreviewed)
  }
  // checkOnly asks a person for their OK, so a "needs you" has to reach them; the merge itself runs as whoever approves.
  if (agentAccount && currentHead && !input.checkOnly) {
    const refusal = await agentAccountRefusal(db, { attemptId: input.fixAttemptId ?? gate.attemptIds[0] ?? null, headSha: currentHead, personApprovalCounts: service })
    if (refusal) failures.push(refusal)
  }
  // A person's ask for changes is being worked on (MB-007): the old commit does not merge meanwhile.
  const changes = await activeAskRefusal(db, [...(input.fixAttemptId ? [input.fixAttemptId] : []), ...gate.attemptIds], `https://github.com/${owner}/${repo}/pull/${input.number}`)
  if (changes) failures.push(changes)
  if (currentHead) {
    const ci = await ciRefusal(db, input.token, ref, input.projectId, currentHead, pull.baseRef)
    if (ci) failures.push(ci)
    const weakened = await weakenedTestsRefusal(db, input.token, ref, input.projectId, input.number, input.fixAttemptId)
    if (weakened) failures.push({ ...weakened, overridable: weakened.code === 'TESTS_WEAKENED' })
    // "Mushi check" on every PR (ADR 0116): its hold in block mode, and no CI change merged by Mushi on its own.
    failures.push(...(await mushiCheckMergeRefusals(db, {
      projectId: input.projectId,
      repo: `${owner}/${repo}`,
      number: input.number,
      headSha: currentHead,
      service: service || agentAccount,
      files: async () => (await fetchPullRequestFiles(input.token, ref, input.number, { maxPages: 30 }).catch(() => null))?.files.map((f) => f.filename) ?? null,
    }).catch((err) => [{ code: 'MUSHI_CHECK_HOLD' as const, message: `Mushi check could not be read (${(err instanceof Error ? err.message : String(err)).slice(0, 120)}); it tries again.`, overridable: false }])))
    // The quality gate (ADR 0102) for code Mushi's agents wrote; a person's own PR has none.
    if (agentPr) {
      failures.push(...(await qualityGateRefusals(db, {
        projectId: input.projectId,
        token: input.token,
        ref,
        attemptId: input.fixAttemptId ?? gate.attemptIds[0] ?? null,
        headSha: currentHead,
        service,
      })))
    }
    // ADR 0132: a high-risk AI fix merges only after a person read its diff, on every
    // path and for every caller; never overridable. An API key's request is checked
    // without it (`checkOnly`): the person who approves it runs this gate as themselves.
    if (!input.checkOnly) {
      const readNeed = { required: false }
      const unread = agentPr
        ? await diffReadGateForPr(db, {
          projectId: input.projectId,
          token: input.token,
          ref,
          prNumber: input.number,
          attemptIds: [...(input.fixAttemptId ? [input.fixAttemptId] : []), ...gate.attemptIds],
          headSha: currentHead,
          needOut: readNeed,
          // R4-2: Mushi merging on its own (the queue, the verified merge) needs a verified read; so does an agent's account.
          verifiedOnly: service || agentAccount,
        })
        : input.listsNoFixes ? null : await foldDiffReadRefusal(db, input, ref, readNeed)
      if (unread) failures.push(unread)
      // R4-2: a person merging such a change from the console proves it is them. Service merges
      // (the queue, trains, the verified merge) act on the recorded read alone, as ADR 0132 says.
      else if (readNeed.required && !service && input.authMethod === 'jwt' && (agentAccount || input.personVerified !== true)) {
        const refusal = proofRefusalBody(agentAccount ? 'agent_account' : input.personProofRefusal, 'to merge a high-risk fix')
        failures.push({ code: refusal.code, message: refusal.message, overridable: false })
      }
    }
  } else {
    failures.push({ code: 'GITHUB_READ_FAILED', message: 'GitHub did not say which commit this pull request is on, so Mushi Mushi cannot check it; it tries again.', overridable: false })
  }
  const hard = failures.find((f) => !f.overridable)
  if (hard) {
    return { ok: false, status: hard.code === 'GITHUB_READ_FAILED' ? 502 : 409, code: hard.code, message: hard.message, review: gate.review, gates: failures, overridable: false }
  }
  let gateOverrides: string[] = []
  if (failures.length > 0) {
    if (service || agentAccount || !input.override) {
      const first = failures[0]!
      return { ok: false, status: 409, code: first.code, message: first.message, review: gate.review, gates: failures, overridable: canOverride }
    }
    const refusal = overrideRefusal({ authMethod: input.authMethod, role: input.role, reason: input.overrideReason })
    if (refusal) return { ok: false, ...refusal, review: gate.review, gates: failures, overridable: false }
    gateOverrides = failures.map((f) => f.code)
  }

  // The gates ran on currentHead: pin GitHub's merge to it, so commits pushed
  // after the check make GitHub refuse instead of merging unchecked code.
  const mergedHead = input.expectedHeadSha ?? currentHead
  if (input.checkOnly) {
    return { ok: true, result: { merged: false, alreadyMerged: false } as MergeResult, gate, audit: {}, checkedOnly: true, checkedHead: mergedHead }
  }
  const result = await mergeGithubPullRequest(input.token, ref, input.number, {
    ...input.merge,
    ...(mergedHead ? { sha: mergedHead } : {}),
  })

  // Every merge Mushi makes records the head it merged and the merge commit
  // on the linked fix attempts (ADR 0035), here where every merge route and
  // the fix-verifier pass, so the 72-hour regression watch cannot miss one.
  if (result.merged && !result.alreadyMerged && result.sha && mergedHead && gate.attemptIds.length > 0) {
    await recordMergedHeads(db, gate.attemptIds, mergedHead, result.sha)
  }

  // Every merge is audited with the head it merged and how it passed the gates.
  const audit: Record<string, unknown> = {
    fix_attempt_ids: gate.attemptIds,
    review_state: gate.review.state,
    merged_head_sha: mergedHead,
    auth_method: service ? 'service' : (input.authMethod ?? null),
    ...(service ? { merged_by: 'service', service_reason: input.reason ?? null } : {}),
    ...(gate.overridden ? { review_override: true, override_reason: input.overrideReason } : {}),
    ...(gate.mergedBeforeReview ? { merged_before_review: true, override_reason: input.overrideReason } : {}),
    ...(gateOverrides.length > 0 ? { gate_overrides: gateOverrides, override_reason: input.overrideReason } : {}),
  }
  return { ok: true, result, gate, audit }
}

/**
 * A fold or release PR merged through Mushi (the Pull requests page): each
 * Mushi fix it lists that needs a read needs its own (ADR 0132), and each one
 * the AI review held needs a person's decision on its head (D22 as changed by
 * the lead, on the owner's delegation, 2026-12-10; hold-decisions-db.ts). A PR
 * whose description GitHub cannot give is refused: Mushi cannot tell what it carries.
 */
async function foldDiffReadRefusal(db: SupabaseClient, input: GatedMergeInput, ref: GithubRepoRef, needOut?: { required: boolean }): Promise<GateFailure | null> {
  let body: string | null = null
  try {
    const details = await fetchPullRequestDetails(input.token, ref, input.number)
    if (!details) return { code: 'GITHUB_READ_FAILED', message: 'GitHub did not return this pull request, so Mushi Mushi cannot tell which fixes it carries; it tries again.', overridable: false }
    body = details.body ?? null
  } catch {
    return { code: 'GITHUB_READ_FAILED', message: 'Mushi Mushi could not read this pull request\'s description, so it cannot tell which fixes it carries; it tries again.', overridable: false }
  }
  return (await diffReadGateForFold(db, { projectId: input.projectId, token: input.token, ref, prNumber: input.number, body, needOut }))
    ?? (await foldHeldRefusal(db, { projectId: input.projectId, prNumber: input.number, body }))
}

/** recordMergedHead for each linked attempt. Never throws: the merge already happened. */
async function recordMergedHeads(db: SupabaseClient, attemptIds: string[], headSha: string, mergeSha: string): Promise<void> {
  try {
    const { data } = await db.from('fix_attempts').select('id, project_id, report_id, pr_url, pr_number').in('id', attemptIds)
    const mergedAt = new Date().toISOString()
    for (const a of (data ?? []) as MergedHeadTarget[]) {
      await recordMergedHead(db, a, { headSha, mergeSha, mergedAt })
    }
  } catch (err) {
    // The regression watch misses this merge; the merge itself stands.
    glog.warn('merged head not recorded; the regression watch misses this merge', {
      attemptIds, mergeSha, err: err instanceof Error ? err.message : String(err),
    })
  }
}

export interface TrainMember {
  fixAttemptId: string
  prNumber: number
  /** The member PR's head the train merged in. */
  headSha: string
}

/** The members an AI agent's account put in the queue; null when the queue cannot be read (the train waits). */
async function agentQueuedMembers(db: SupabaseClient, attemptIds: string[]): Promise<Set<string> | null> {
  const { data, error } = await db.from('fix_merge_queue').select('fix_attempt_id, queued_by').in('fix_attempt_id', attemptIds)
  if (error) return null
  return new Set(((data ?? []) as Array<{ fix_attempt_id: string; queued_by: string | null }>).filter((r) => isAgentAccount(r.queued_by)).map((r) => r.fix_attempt_id))
}

export type GatedTrainOutcome =
  | { ok: false; code: 'REPO_NOT_IN_PROJECT' | 'MEMBER_REFUSED' | 'REVIEW_UNAVAILABLE' | 'NO_CI' | 'CI_FAILED' | 'CI_PENDING' | 'GITHUB_READ_FAILED' | 'SAFETY_STOP' | 'PROJECT_PAUSED' | 'PLATFORM_PAUSED' | 'SAFETY_UNAVAILABLE' | 'RELEASE_FROZEN' | 'QUALITY_UNAVAILABLE' | 'MUSHI_CHECK' | 'OWNER_MERGES'; message: string; refused: TrainRefusal[] }
  | { ok: true; result: MergeResult }

/**
 * Merge a release train (ADR 0044): one PR that carries several fix PRs.
 * Every member is held to what a service merge of it alone is held to
 * (ADR 0030, 0035): an Opus "merge" verdict on the exact head the train
 * merged in, no hold on any review of it, no pending first review. The train
 * PR merges with a merge commit (so GitHub marks each member PR merged),
 * pinned to the train head CI passed; each member's merged head is recorded
 * for the regression watch. The train head itself gets the CI check every
 * other merge gets (ADR 0088): passed, not only tested.
 */
export async function gatedTrainMerge(
  db: SupabaseClient,
  input: { projectId: string; token: string; ref: GithubRepoRef; trainPr: number; trainHeadSha: string; members: TrainMember[]; commitTitle?: string; mergeMethod?: 'merge' | 'squash'; /** The train PR's base branch, so its required checks are the ones that hold. */ baseRef?: string | null },
): Promise<GatedTrainOutcome> {
  // A train is Mushi merging on its own (ADR 0092).
  const safety = await safetyCheck(db, input.projectId, 'merge_auto')
  if (!safety.allowed) return { ok: false, code: safety.code, message: safety.reason, refused: [] }
  if ((await ownerMergesOnly(db, input.projectId)) !== 'off') return { ok: false, code: 'OWNER_MERGES', message: OWNER_MERGES_MESSAGE, refused: [] }
  const own = await connectedRepoRefs(db, input.projectId)
  if (!own.some((r) => sameRepo(r, input.ref))) {
    return { ok: false, code: 'REPO_NOT_IN_PROJECT', message: `${input.ref.owner}/${input.ref.repo} is not one of this project's repositories.`, refused: [] }
  }
  const agentQueued = await agentQueuedMembers(db, input.members.map((m) => m.fixAttemptId))
  if (!agentQueued) return { ok: false, code: 'QUALITY_UNAVAILABLE', message: 'Mushi Mushi could not read who queued these fixes; it tries again.', refused: [] }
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
    const changes = await activeAskRefusal(db, [m.fixAttemptId], `https://github.com/${input.ref.owner}/${input.ref.repo}/pull/${m.prNumber}`)
    if (changes) {
      refused.push({ prNumber: m.prNumber, reason: changes.message, blocked: true })
      continue
    }
    // Each member's own diff, so a dependency fix keeps its lockfile (ADR 0083).
    const weakened = await weakenedTestsRefusal(db, input.token, input.ref, input.projectId, m.prNumber, m.fixAttemptId)
    if (weakened?.code === 'GITHUB_READ_FAILED') return { ok: false, code: weakened.code, message: weakened.message, refused: [] }
    if (weakened) {
      refused.push({ prNumber: m.prNumber, reason: weakened.message, blocked: true })
      continue
    }
    // The quality gate (ADR 0102) on each member's own head (the tick checked it when it
    // picked the member); a train has no person to override it.
    const quality = await qualityGateRefusals(db, {
      projectId: input.projectId,
      token: input.token,
      ref: input.ref,
      attemptId: m.fixAttemptId,
      headSha: m.headSha,
      service: true,
    })
    const unavailable = quality.find((f) => f.code === 'QUALITY_UNAVAILABLE')
    if (unavailable) return { ok: false, code: 'QUALITY_UNAVAILABLE', message: unavailable.message, refused: [] }
    if (agentQueued.has(m.fixAttemptId)) {
      const refusal = await agentAccountRefusal(db, { attemptId: m.fixAttemptId, headSha: m.headSha, personApprovalCounts: true })
      if (refusal) {
        refused.push({ prNumber: m.prNumber, reason: refusal.message, blocked: true })
        continue
      }
    }
    const frozen = quality.find((f) => f.code === 'RELEASE_FROZEN')
    if (frozen) return { ok: false, code: 'RELEASE_FROZEN', message: frozen.message, refused: [] }
    const held = quality.find((f) => f.code === 'QUALITY_HOLD' || f.code === 'QUALITY_NEEDS_YOU' || f.code === 'QUALITY_NOT_CHECKED')
    if (held) {
      refused.push({ prNumber: m.prNumber, reason: held.message, blocked: true })
      continue
    }
    // ADR 0132: a high-risk member rides only after a person read its diff at the head the train carries.
    // R4-2: a train is Mushi merging on its own, so only a person's verified decision counts.
    const unread = await diffReadGateForPr(db, {
      projectId: input.projectId,
      token: input.token,
      ref: input.ref,
      prNumber: m.prNumber,
      attemptIds: [m.fixAttemptId],
      headSha: m.headSha,
      verifiedOnly: true,
    })
    if (unread) refused.push({ prNumber: m.prNumber, reason: unread.message, blocked: true })
  }
  if (refused.length) {
    return { ok: false, code: 'MEMBER_REFUSED', message: `${refused.length} pull request${refused.length === 1 ? '' : 's'} in the train no longer pass the review gate.`, refused }
  }
  const untested = await untestedRefusal(db, input.token, input.ref, input.projectId, input.trainHeadSha)
  if (untested) return { ok: false, code: untested.code, message: untested.message, refused: [] }
  // Tested is not green: a failed or running check on the train head refuses it too. A service caller never overrides.
  const ci = await ciRefusal(db, input.token, input.ref, input.projectId, input.trainHeadSha, input.baseRef ?? null)
  if (ci) return { ok: false, code: ci.code as 'NO_CI' | 'CI_FAILED' | 'CI_PENDING' | 'GITHUB_READ_FAILED', message: ci.message, refused: [] }
  // ADR 0116: the train PR itself: no CI or workflow change merged on its own, and its Mushi check in block mode.
  const mushi = await mushiCheckMergeRefusals(db, {
    projectId: input.projectId,
    repo: `${input.ref.owner}/${input.ref.repo}`,
    number: input.trainPr,
    headSha: input.trainHeadSha,
    service: true,
    files: async () => (await fetchPullRequestFiles(input.token, input.ref, input.trainPr, { maxPages: 30 }).catch(() => null))?.files.map((f) => f.filename) ?? null,
  }).catch(() => [{ code: 'MUSHI_CHECK_HOLD' as const, message: 'Mushi check could not be read; the train waits.', overridable: false }])
  if (mushi[0]) return { ok: false, code: 'MUSHI_CHECK', message: mushi[0].message, refused: [] }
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
    } catch (err) {
      // The regression watch misses these merges; the merge itself stands.
      glog.warn('train merged heads not recorded; the regression watch misses these merges', {
        trainPr: input.trainPr, mergeSha: result.sha, err: err instanceof Error ? err.message : String(err),
      })
    }
  }
  return { ok: true, result }
}
