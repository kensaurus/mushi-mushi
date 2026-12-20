/**
 * FILE: packages/server/supabase/functions/api/routes/fix-merge-run.ts
 * PURPOSE: Merge one fix attempt's pull request (POST /v1/admin/fixes/:id/merge),
 *          shared by the route and by an approved approval (ADR 0088).
 *
 * `mode: 'act'` merges through the one gated merge (_shared/gated-merge.ts),
 * then runs the post-merge bookkeeping the pull_request.merged webhook runs
 * (merged_at, report → fixed, reporter notification, fix.applied plugins).
 *
 * `mode: 'ask'` is an API key's request: it runs every gate without merging
 * (a refusal is answered at once), stores an approval pinned to the head the
 * gates passed (_shared/approvals.ts) and answers 409 APPROVAL_REQUIRED with
 * the console link. Nothing merges until a person
 * approves; the approval then calls this with `mode: 'act'`, the approver's
 * session and `expectedHeadSha`, so every gate runs again on that head.
 */

import type { Context } from 'npm:hono@4'
import type { getServiceClient } from '../../_shared/db.ts'
import { logAudit } from '../../_shared/audit.ts'
import { requireAudit } from '../../_shared/audit-required.ts'
import { finalizeFixMerge, parsePrRepoRef, type MergeMethod } from '../../_shared/fix-merge.ts'
import { consoleAutomationOf, deciderFromConsoleSignals, isAgentAccount, markMergeOverReview, type ConsoleSignals, type Decider } from '../../_shared/fix-decisions.ts'
import { type ProofOutcome } from '../../_shared/person-proof.ts'
import { proofRefusalBody } from '../../_shared/person-proof-db.ts'
import { recordVerifiedReads } from '../../_shared/verified-read.ts'
import { gatedMergePullRequest } from '../../_shared/gated-merge.ts'
import { installationIdForAttempt, resolveProjectGithubToken } from '../../_shared/github.ts'
import { GithubAppScopeError, githubJobScope } from '../../_shared/github-job-scope.ts'
import { ApprovalsUnavailable, approvalPagePath, approvalRequiredBody, requestApproval } from '../../_shared/approvals.ts'
import { consolePageUrl } from '../../_shared/console-page-url.ts'
import { notifyApprovalInSlack } from '../../_shared/slack-approval.ts'
import { sendBotMessage } from '../../_shared/slack.ts'
import { runInBackground } from '../../_shared/background.ts'
import { callerCanAccessProject } from '../shared.ts'

type Db = ReturnType<typeof getServiceClient>

export interface FixMergeRequest {
  fixId: string
  /** The person (or the key's owner) the merge is done for. */
  userId: string
  authMethod: string | null | undefined
  mergeMethod?: MergeMethod
  override?: boolean
  overrideReason?: string | null
  /** An approval pins the merge to the head the key asked about. */
  expectedHeadSha?: string | null
  /** The approval this merge runs for (audited). */
  approvalId?: string | null
  /** How a person confirmed a key's merge without the console (audited). */
  confirmedVia?: 'mcp_elicitation' | null
  mode: 'act' | 'ask'
  /** For 'ask': the key that asked. */
  key?: { id: string | null; prefix: string | null; via: string | null }
  /** What the console's request says about its browser (ADR 0124; every signal since release 9). */
  consoleSignals?: ConsoleSignals
  /**
   * The person's proof for this merge (R4-2), claimed by the route when the console sent
   * `personProof: true` after "Verify it's you"; null or absent: no proof.
   */
  proof?: ProofOutcome | null
}

/**
 * Who decided this merge (ADR 0124): a verified person in the console (R4-2: a fresh passkey or
 * authenticator proof), an unverified console, an automated console, or an automated client when
 * an API key asked for it.
 */
export function mergeDeciderOf(req: Pick<FixMergeRequest, 'authMethod' | 'userId' | 'consoleSignals' | 'proof'>): Decider {
  return req.authMethod === 'jwt'
    ? deciderFromConsoleSignals(req.userId, req.consoleSignals ?? { declared: false, reported: null, userAgent: null }, req.proof?.ok ? req.proof.proofId : null)
    : { kind: 'external', evidence: 'console_automation', userId: req.userId }
}

/** The 403 a gated merge answers without a person's proof, or to an agent's account (the console's dialog reads `reason`). */
function proofRequiredAnswer(req: Pick<FixMergeRequest, 'proof' | 'userId'>, action: string): RouteAnswer {
  const code = isAgentAccount(req.userId) ? 'agent_account' : req.proof && !req.proof.ok ? req.proof.code : null
  return { status: 403, body: { ok: false, error: proofRefusalBody(code, action) } }
}

export interface RouteAnswer {
  status: 200 | 400 | 403 | 404 | 409 | 423 | 502 | 503
  body: Record<string, unknown>
}

const MERGE_METHODS: ReadonlySet<string> = new Set(['merge', 'squash', 'rebase'])

export function mergeMethodOf(v: unknown): MergeMethod {
  return typeof v === 'string' && MERGE_METHODS.has(v) ? (v as MergeMethod) : 'squash'
}

export async function runFixMerge(c: Context, db: Db, req: FixMergeRequest): Promise<RouteAnswer> {
  const { data: attempt, error: fetchErr } = await db
    .from('fix_attempts')
    .select('id, project_id, report_id, agent, branch, commit_sha, pr_url, pr_number, merged_at, pr_state, repo_id, summary')
    .eq('id', req.fixId)
    .maybeSingle()
  if (fetchErr) return { status: 503, body: { ok: false, error: { code: 'DB_ERROR', message: 'Could not read the fix. Try again.' } } }
  if (!attempt) return { status: 404, body: { ok: false, error: { code: 'NOT_FOUND', message: 'Fix not found' } } }

  const access = await callerCanAccessProject(c, db, req.userId, attempt.project_id)
  if (!access.allowed) return { status: 403, body: { ok: false, error: { code: 'FORBIDDEN', message: 'Not a member of this project' } } }
  if (access.role === 'viewer') {
    return { status: 403, body: { ok: false, error: { code: 'FORBIDDEN', message: 'Viewers cannot merge.' } } }
  }

  // "Merge anyway" (an override with a reason) is a person's decision (D22, lead 2026-12-10): a console
  // driven by automation, or one whose signals conflict, never makes it. An API key never overrides at all.
  // R4-2: and only with a fresh passkey or authenticator proof, which an agent in the owner's browser lacks.
  if (req.mode === 'act' && req.override === true) {
    if (req.authMethod !== 'jwt' || consoleAutomationOf(req.consoleSignals ?? { declared: false, reported: null, userAgent: null }) !== null) {
      return { status: 403, body: { ok: false, error: { code: 'PERSON_ONLY', message: 'A person merges past the review. This browser reports automation, so Mushi Mushi did not merge.' } } }
    }
    if (mergeDeciderOf(req).kind !== 'person') return proofRequiredAnswer(req, 'to merge past the review')
  }

  if (attempt.merged_at || attempt.pr_state === 'merged') {
    // Asking to merge a merged PR is not a request a person needs to approve.
    const { reportStatus } = await finalizeFixMerge(db, attempt, {
      prUrl: attempt.pr_url!,
      prNumber: attempt.pr_number,
      actorUserId: req.userId,
      decider: mergeDeciderOf(req),
    })
    return { status: 200, body: { ok: true, data: { alreadyMerged: true, reportId: attempt.report_id, reportStatus } } }
  }

  if (!attempt.pr_url || !attempt.pr_number) {
    return { status: 409, body: { ok: false, error: { code: 'NO_PR', message: 'This fix has no open pull request to merge' } } }
  }
  const ref = parsePrRepoRef(attempt.pr_url)
  if (!ref) {
    return { status: 400, body: { ok: false, error: { code: 'INVALID_PR_URL', message: 'Could not parse GitHub repo from PR URL' } } }
  }

  // R4-2: a person who verified for this merge (or approval) decided this fix at its head: a verified
  // read the merge queue and trains accept too, should this merge stop short (red CI, a conflict).
  if (req.mode === 'act' && req.proof?.ok && mergeDeciderOf(req).kind === 'person') {
    await recordVerifiedReads(db as never, { attemptIds: [attempt.id], proofId: req.proof.proofId, userId: req.userId, via: req.approvalId ? 'approve' : 'merge' })
  }

  const installationId = await installationIdForAttempt(db, attempt)
  // A token limited to the PR's repo and the merge's permissions (ADR 0088).
  const token = await resolveProjectGithubToken(db, attempt.project_id, installationId, {
    scope: githubJobScope('merge', `${ref.owner}/${ref.repo}`),
  }).catch((err) => (err instanceof GithubAppScopeError ? err : Promise.reject(err)))
  if (token instanceof GithubAppScopeError) {
    return { status: 409, body: { ok: false, error: { code: token.code, message: token.message } } }
  }
  if (!token) {
    return {
      status: 409,
      body: { ok: false, error: { code: 'GITHUB_NOT_CONNECTED', message: 'Connect GitHub (App or PAT) before merging from the console' } },
    }
  }

  // ADR 0030 / 0088: every gate, through the one gated merge every merge
  // route uses: reviews, CI on the head, tests, the override rules, and a
  // merge pinned to the head the gates saw. An API key's request ('ask') runs
  // the same gates first and stops before the merge, so a request a gate
  // already refuses (a hold, red CI, a review still running) is answered now
  // instead of waiting for a person.
  // Audit first (ADR 0090): a merge runs only once its record is written.
  // A key's request ('ask') merges nothing; the merge it leads to, run by the
  // person who approves it, writes this row then.
  const mergeAudit = {
    pr_number: attempt.pr_number,
    method: req.mergeMethod ?? 'squash',
    override: req.override === true,
    ...(req.approvalId ? { approval_id: req.approvalId } : {}),
    ...(req.confirmedVia ? { confirmed_via: req.confirmedVia } : {}),
  }
  if (req.mode === 'act') {
    const refused = await requireAudit(c, db, {
      projectId: attempt.project_id,
      actorId: req.userId,
      action: 'fix.merge',
      resourceType: 'fix_attempt',
      resourceId: attempt.id,
      metadata: { stage: 'requested', ...mergeAudit },
    })
    // requireAudit answers 503 AUDIT_UNAVAILABLE; nothing merges.
    if (refused) return { status: 503, body: (await refused.json()) as Record<string, unknown> }
  }
  const auditFailed = (code: string) =>
    req.mode === 'act'
      ? logAudit(db, attempt.project_id, req.userId, 'fix.merge', 'fix_attempt', attempt.id, { stage: 'failed', outcome: 'failed', code, ...mergeAudit }).catch(() => null)
      : null

  let outcome: Awaited<ReturnType<typeof gatedMergePullRequest>>
  try {
    outcome = await gatedMergePullRequest(db, {
      projectId: attempt.project_id,
      token,
      ref,
      number: attempt.pr_number,
      fixAttemptId: attempt.id,
      userId: req.userId,
      override: req.mode === 'act' && req.override === true,
      overrideReason: req.mode === 'act' ? req.overrideReason ?? null : null,
      confirmPendingReview: false,
      authMethod: req.authMethod,
      role: access.role,
      expectedHeadSha: req.expectedHeadSha ?? null,
      checkOnly: req.mode === 'ask',
      // R4-2: a console merge ADR 0132 asks a read for also needs the person's proof (gated-merge.ts).
      personVerified: req.authMethod === 'jwt' && mergeDeciderOf(req).kind === 'person',
      personProofRefusal: isAgentAccount(req.userId) ? 'agent_account' : req.proof && !req.proof.ok ? req.proof.code : null,
      merge: {
        mergeMethod: req.mergeMethod ?? 'squash',
        commitTitle: attempt.summary ? `fix: ${String(attempt.summary).slice(0, 72)}` : undefined,
      },
    })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    await auditFailed('GITHUB_MERGE_FAILED')
    return { status: 502, body: { ok: false, error: { code: 'GITHUB_MERGE_FAILED', message: msg } } }
  }
  if (!outcome.ok) {
    await auditFailed(outcome.code)
    return {
      status: outcome.status === 404 ? 404 : outcome.status,
      body: {
        ok: false,
        error: { code: outcome.code, message: outcome.message },
        data: { review: outcome.review, gates: outcome.gates ?? [], overridable: outcome.overridable === true },
      },
    }
  }

  if (req.mode === 'ask') {
    // Pin the approval to the head the gates just passed: a person approves
    // THAT code, and the merge re-runs every gate on it.
    const headSha = outcome.checkedHead ?? null
    if (!headSha) {
      return { status: 502, body: { ok: false, error: { code: 'GITHUB_READ_FAILED', message: 'Mushi Mushi could not read the pull request on GitHub. Try again in a minute.' } } }
    }
    try {
      const { approval, created } = await requestApproval(db, {
        projectId: attempt.project_id,
        kind: 'fix_merge',
        target: { fixAttemptId: attempt.id, prNumber: attempt.pr_number, repo: `${ref.owner}/${ref.repo}`, headSha, mergeMethod: req.mergeMethod ?? 'squash' },
        summary: `Merge PR #${attempt.pr_number} in ${ref.owner}/${ref.repo}${attempt.summary ? `: ${String(attempt.summary).slice(0, 160)}` : ''}`,
        keyId: req.key?.id ?? null,
        keyPrefix: req.key?.prefix ?? null,
        userId: req.userId,
        via: req.key?.via ?? null,
      })
      if (created) {
        runInBackground(notifyApprovalInSlack(db, approval, { send: sendBotMessage, adminBaseUrl: Deno.env.get('ADMIN_BASE_URL') }), 'approval-slack-card')
      }
      return { status: 409, body: approvalRequiredBody(approval, consolePageUrl(approvalPagePath(approval.id)), 'merge this pull request') }
    } catch (err) {
      if (err instanceof ApprovalsUnavailable) {
        return { status: 503, body: { ok: false, error: { code: 'APPROVALS_UNAVAILABLE', message: 'Mushi Mushi could not store the request for approval, so it did not merge. Try again in a minute.' } } }
      }
      throw err
    }
  }

  const { result: mergeResult, gate } = outcome
  const review = gate.review

  if (!mergeResult.merged && !mergeResult.alreadyMerged) {
    await auditFailed(mergeResult.headMoved ? 'HEAD_MOVED' : 'NOT_MERGEABLE')
    return {
      status: 409,
      body: { ok: false, error: { code: mergeResult.headMoved ? 'HEAD_MOVED' : 'NOT_MERGEABLE', message: mergeResult.message ?? 'GitHub rejected the merge' } },
    }
  }

  const { justMerged, reportStatus } = await finalizeFixMerge(db, attempt, {
    prUrl: attempt.pr_url,
    prNumber: attempt.pr_number,
    repository: `${ref.owner}/${ref.repo}`,
    actorUserId: req.userId,
    decider: mergeDeciderOf(req),
    // A fresh merge happened just now; an already-merged PR keeps GitHub's time.
    mergedAt: mergeResult.alreadyMerged ? mergeResult.mergedAt ?? null : null,
  })

  // A person merged past the AI review's hold or "fix first": the ADR 0124 record says so, with the reason.
  if (gate.overridden && justMerged && mergeDeciderOf(req).kind === 'person') {
    await markMergeOverReview(db, attempt.id, req.overrideReason ?? '')
  }

  await logAudit(db, attempt.project_id, req.userId, 'fix.merge', 'fix_attempt', attempt.id, {
    stage: 'merged',
    report_id: attempt.report_id,
    pr_number: attempt.pr_number,
    review_state: review.state,
    ...outcome.audit,
    ...(req.approvalId ? { approval_id: req.approvalId } : {}),
    ...(req.confirmedVia ? { confirmed_via: req.confirmedVia } : {}),
  }).catch(() => null)

  return {
    status: 200,
    body: {
      ok: true,
      data: {
        merged: true,
        alreadyMerged: mergeResult.alreadyMerged,
        justMerged,
        reportId: attempt.report_id,
        reportStatus,
        sha: mergeResult.sha ?? null,
        review: { state: review.state, label: review.label, overridden: gate.overridden },
      },
    },
  }
}
