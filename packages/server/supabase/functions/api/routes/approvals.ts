/**
 * FILE: packages/server/supabase/functions/api/routes/approvals.ts
 * PURPOSE: "Waiting for your OK" (ADR 0088). A key asked to merge a fix or to
 *          start a fix agent; a project member reads the request here and
 *          approves or declines it. Approving runs the action as that person
 *          through the same code the console uses (fix-merge-run.ts,
 *          fix-dispatch.ts), so every gate runs again.
 *
 *   GET  /v1/admin/approvals              list (status=pending|all, projectId)
 *   GET  /v1/admin/approvals/:id          one request (a key polls this)
 *   POST /v1/admin/approvals/:id/approve  console only; runs the action
 *   POST /v1/admin/approvals/:id/decline  console only
 *   POST /v1/internal/approvals/:id/approve service role only: Slack's
 *        handler (slack-interactions) after it checked the Slack user is a
 *        linked Mushi member; body { approverUserId, decidedVia: 'slack',
 *        reason? }. The member's role is checked again here.
 *
 * Reading is open to a key with mcp:read on the project, so the agent that
 * asked can see whether a person said yes. Deciding needs a console session:
 * a key can never approve its own request.
 */

import type { Context, Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { adminOrApiKey, jwtAuth, requireServiceRoleAuth } from '../../_shared/auth.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { logAudit } from '../../_shared/audit.ts'
import { log } from '../../_shared/logger.ts'
import {
  ApprovalsUnavailable,
  approvalView,
  canApprove,
  claimApproval,
  declineApproval,
  finishApproval,
  listApprovals,
  loadApproval,
  type ApprovalNextStep,
  type ApprovalRow,
  type ApprovalStatus,
  type FixDispatchTarget,
  type FixMergeTarget,
} from '../../_shared/approvals.ts'
import { callerCanAccessProject, callerProjectIds } from '../shared.ts'
import { runForRequestMethod } from '../../_shared/request-write-scope.ts'
import { runFixMerge } from './fix-merge-run.ts'
import { loadDiffReadView } from '../../_shared/diff-read-db.ts'
import { claimPersonProof, proofRefusalBody } from '../../_shared/person-proof-db.ts'
import { isAgentAccount } from '../../_shared/fix-decisions.ts'
import { ownerMergesOnly } from '../../_shared/quality-gate-read.ts'
import { wantsProof, type ProofOutcome } from '../../_shared/person-proof.ts'
import { runFixDispatch } from './fix-dispatch.ts'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const STATUSES: ReadonlySet<string> = new Set(['pending', 'approved', 'declined', 'expired', 'failed', 'all'])

const unavailable = (c: Context) =>
  c.json({ ok: false, error: { code: 'APPROVALS_UNAVAILABLE', message: 'Requests waiting for an OK could not be read. Try again in a minute.' } }, 503)

/** What the API returns for one approval (camelCase, never the key hash). */
export function toPublicApproval(row: ApprovalRow): Record<string, unknown> {
  return {
    id: row.id,
    projectId: row.project_id,
    kind: row.kind,
    target: row.target,
    summary: row.summary,
    status: row.status,
    requestedBy: {
      keyPrefix: row.requested_by_key_prefix,
      userId: row.requested_by_user_id,
      via: row.requested_via,
    },
    approverUserId: row.approver_user_id,
    decidedVia: row.decided_via,
    reason: row.reason,
    result: row.result,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    decidedAt: row.decided_at,
  }
}

/** Load an approval the caller may see; a Response when not. */
async function approvalForCaller(
  c: Context,
  db: ReturnType<typeof getServiceClient>,
  userId: string,
  id: string,
): Promise<{ row: ApprovalRow; role: string | null } | Response> {
  if (!UUID_RE.test(id)) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Approval not found' } }, 404)
  let row: ApprovalRow | null
  try {
    row = await loadApproval(db, id)
  } catch (err) {
    if (err instanceof ApprovalsUnavailable) return unavailable(c)
    throw err
  }
  if (!row) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Approval not found' } }, 404)
  const access = await callerCanAccessProject(c, db, userId, row.project_id)
  // Same answer as a missing row: do not confirm another project's ids.
  if (!access.allowed) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Approval not found' } }, 404)
  return { row, role: access.role ?? null }
}

/** Run an approved action as the approver; record what happened on the row. */
async function runApproved(c: Context, db: ReturnType<typeof getServiceClient>, row: ApprovalRow, approverUserId: string, proof: ProofOutcome | null = null): Promise<{ status: number; body: Record<string, unknown> }> {
  let status: number
  let body: Record<string, unknown>
  try {
    if (row.kind === 'fix_merge') {
      const t = row.target as unknown as FixMergeTarget
      const answer = await runFixMerge(c, db, {
        fixId: t.fixAttemptId,
        userId: approverUserId,
        authMethod: 'jwt',
        mergeMethod: t.mergeMethod ?? 'squash',
        // A person approved THIS head: GitHub refuses if commits were pushed since.
        expectedHeadSha: t.headSha,
        approvalId: row.id,
        mode: 'act',
        proof,
      })
      status = answer.status
      body = answer.body
    } else {
      const t = row.target as unknown as FixDispatchTarget
      const res = await runFixDispatch(c, {
        userId: approverUserId,
        body: {
          reportId: t.reportId,
          projectId: row.project_id,
          agent: t.agent ?? undefined,
          targetRepoId: t.targetRepoId ?? null,
          cursorModel: t.cursorModel ?? null,
          cursorAutoCreatePR: t.cursorAutoCreatePR ?? null,
          inventoryActionNodeId: t.inventoryActionNodeId ?? undefined,
        },
        mode: 'act',
        approvalId: row.id,
      })
      status = res.status
      body = ((await res.json().catch(() => null)) as Record<string, unknown> | null) ?? {}
    }
  } catch (err) {
    log.error('approval action failed', { approvalId: row.id, kind: row.kind, err: String(err) })
    status = 500
    body = { ok: false, error: { code: 'INTERNAL', message: 'The action failed. Nothing was merged or started.' } }
  }
  const ok = status >= 200 && status < 300 && body.ok === true
  const data = (body.data ?? {}) as Record<string, unknown>
  const error = (body.error ?? {}) as { code?: string; message?: string }
  await finishApproval(
    db,
    row.id,
    ok
      ? {
          ok: true,
          result: row.kind === 'fix_merge'
            ? { merged: data.merged === true || data.alreadyMerged === true, sha: data.sha ?? null }
            : { dispatchId: data.dispatchId ?? null },
        }
      : {
          ok: false,
          code: String(error.code ?? 'FAILED'),
          message: String(error.message ?? 'The action was refused.'),
          // ADR 0132: the live gate found the diff unread; the row says where to read it.
          next: row.kind === 'fix_merge' && DIFF_READ_CODES.has(String(error.code ?? ''))
            ? await diffReadNextStep(db, (row.target as unknown as FixMergeTarget).fixAttemptId).catch(() => null)
            : null,
        },
  ).catch((err) => log.warn('approval outcome not stored', { approvalId: row.id, err: String(err) }))
  return { status, body }
}

/**
 * Approve as `userId` (already checked: a member of the row's project who may
 * approve): claim the row once, audit it, run the action as that person, and
 * answer as the console approve route does.
 */
/** The two refusals a person clears by reading the diff (ADR 0132). */
const DIFF_READ_CODES = new Set(['DIFF_NOT_READ', 'DIFF_READ_UNAVAILABLE'])

/** "Open the diff to review", pointing at the bug whose page holds the fix's merge dialog. */
async function diffReadNextStep(db: ReturnType<typeof getServiceClient>, fixAttemptId: string): Promise<ApprovalNextStep | null> {
  const { data } = await db.from('fix_attempts').select('report_id').eq('id', fixAttemptId).maybeSingle()
  const reportId = (data as { report_id?: string | null } | null)?.report_id
  return reportId ? { label: 'Open the diff to review', reportId, fixAttemptId } : null
}

/**
 * ADR 0132, before the one-time claim: a merge whose diff needs a person's read and has none
 * is answered 409 and the request stays waiting, so the person can read the diff and approve
 * it again. Read from the fix's stored contract; the live gate still runs on approve.
 */
async function diffReadBeforeApprove(c: Context, db: ReturnType<typeof getServiceClient>, row: ApprovalRow, needOut?: { required: boolean }): Promise<Response | null> {
  // A request no longer waiting gets the usual answer from the claim.
  if (row.kind !== 'fix_merge' || approvalView(row).status !== 'pending') return null
  const t = row.target as unknown as FixMergeTarget
  if (!t?.fixAttemptId) return null
  const view = await loadDiffReadView(db, { projectId: row.project_id, attemptIds: [t.fixAttemptId], headSha: t.headSha ?? null }).catch(() => null)
  if (view?.required && needOut) needOut.required = true
  if (!view?.required || view.read) return null
  const next = await diffReadNextStep(db, t.fixAttemptId)
  return c.json(
    {
      ok: false,
      error: {
        code: view.status === 'unavailable' ? 'DIFF_READ_UNAVAILABLE' : 'DIFF_NOT_READ',
        message: `${view.reason ?? 'Open the diff and read it before merging this change.'} This request still waits for your OK.`,
      },
      data: { approval: toPublicApproval(approvalView(row)), next },
    },
    409,
  )
}

async function approveAs(
  c: Context,
  db: ReturnType<typeof getServiceClient>,
  row: ApprovalRow,
  userId: string,
  role: string | null,
  decidedVia: 'console' | 'slack',
  reason: string | null,
  wantProof = false,
): Promise<Response> {
  // A key's merge request waits for a person (ADR 0088); an AI agent's own account is never that person,
  // whatever the risk. Checked before the claim, so the request keeps waiting.
  if (row.kind === 'fix_merge' && isAgentAccount(userId)) {
    const body = proofRefusalBody('agent_account', 'to approve a merge')
    return c.json({ ok: false, error: { ...body, message: `${body.message} This request still waits for a person's OK.` } }, 403)
  }
  // "Only the owner merges": decided before the one-time claim too, so an admin's OK or one from Slack
  // never uses the request up. The owner's fresh proof is asked for below.
  const ownerRule = row.kind === 'fix_merge' ? await ownerMergesOnly(db, row.project_id) : 'off'
  if (ownerRule !== 'off' && role !== 'owner') {
    return c.json({ ok: false, error: { code: 'OWNER_MERGES', message: 'Only the owner merges in this app. This request still waits for their OK.' } }, 403)
  }
  const readNeed = { required: false }
  const unread = await diffReadBeforeApprove(c, db, row, readNeed)
  if (unread) return unread
  // R4-2: approving the merge of a fix ADR 0132 asks a read for is a person's decision: it needs a
  // fresh passkey or authenticator proof from the console (Slack has none), checked before the
  // one-time claim so the request stays waiting. Any other approval without proof runs, unverified.
  const proof = decidedVia === 'console' && row.kind === 'fix_merge' && wantProof
    ? await claimPersonProof(c, db, { purpose: 'approve_merge', items: [row.id, (row.target as unknown as FixMergeTarget)?.fixAttemptId] })
    : null
  if ((readNeed.required || ownerRule !== 'off') && !proof?.ok) {
    const body = proofRefusalBody(proof && !proof.ok ? proof.code : null, ownerRule !== 'off' ? 'to merge in this app' : 'to approve a high-risk merge')
    return c.json({ ok: false, error: { ...body, message: `${body.message} This request still waits for your OK.` } }, 403)
  }
  let claimed: ApprovalRow | null
  try {
    claimed = await claimApproval(db, row.id, { approverUserId: userId, decidedVia, reason })
  } catch (err) {
    if (err instanceof ApprovalsUnavailable) return unavailable(c)
    throw err
  }
  if (!claimed) {
    const now = approvalView(row)
    return c.json(
      { ok: false, error: { code: 'APPROVAL_NOT_PENDING', message: `This request is ${now.status === 'pending' ? 'no longer waiting' : now.status}. Nothing was run.` } },
      409,
    )
  }
  await logAudit(db, claimed.project_id, userId, 'approval.approved', 'approval', claimed.id, {
    kind: claimed.kind,
    target: claimed.target,
    requested_by_key_prefix: claimed.requested_by_key_prefix,
    decided_via: decidedVia,
    reason,
  }).catch(() => null)
  const ran = await runApproved(c, db, claimed, userId, proof)
  const after = await loadApproval(db, claimed.id).catch(() => null)
  return c.json(
    {
      ok: ran.body.ok === true,
      ...(ran.body.ok === true ? {} : { error: ran.body.error }),
      data: { approval: after ? toPublicApproval(after) : toPublicApproval(claimed), outcome: ran.body.data ?? null },
    },
    ran.body.ok === true ? 200 : 409,
  )
}

const reasonOf = (body: { reason?: unknown }): string | null =>
  typeof body.reason === 'string' ? body.reason.trim().slice(0, 500) || null : null

export function registerApprovalsRoutes(app: Hono<{ Variables: Variables }>): void {
  app.get('/v1/admin/approvals', adminOrApiKey({ scope: 'mcp:read' }), async (c) => {
    const userId = c.get('userId') as string
    const db = getServiceClient()
    const statusParam = c.req.query('status') ?? 'pending'
    if (!STATUSES.has(statusParam)) {
      return c.json({ ok: false, error: { code: 'INVALID_STATUS', message: 'status must be pending, approved, declined, expired, failed or all' } }, 400)
    }
    const projectIds = await callerProjectIds(c, db, userId)
    try {
      const rows = await listApprovals(db, projectIds, {
        status: statusParam as ApprovalStatus | 'all',
        limit: Number(c.req.query('limit') ?? 50) || 50,
      })
      return c.json({ ok: true, data: { approvals: rows.map(toPublicApproval) } })
    } catch (err) {
      if (err instanceof ApprovalsUnavailable) return unavailable(c)
      throw err
    }
  })

  app.get('/v1/admin/approvals/:id', adminOrApiKey({ scope: 'mcp:read' }), async (c) => {
    const userId = c.get('userId') as string
    const db = getServiceClient()
    const found = await approvalForCaller(c, db, userId, c.req.param('id')!)
    if (found instanceof Response) return found
    return c.json({ ok: true, data: { approval: toPublicApproval(approvalView(found.row)) } })
  })

  app.post('/v1/admin/approvals/:id/approve', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const db = getServiceClient()
    const found = await approvalForCaller(c, db, userId, c.req.param('id')!)
    if (found instanceof Response) return found
    if (!canApprove(found.role)) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Viewers cannot approve. Ask a project member.' } }, 403)
    }
    const body = (await c.req.json().catch(() => ({}))) as { reason?: unknown; personProof?: unknown }
    return await approveAs(c, db, found.row, userId, found.role, 'console', reasonOf(body), wantsProof(body))
  })

  // Slack (ADR 0093) approves through the service role, naming the linked
  // Mushi member. The member's access and role are checked again here, and
  // the action runs as that member, through the same code as the console.
  app.post('/v1/internal/approvals/:id/approve', async (c) => {
    const denied = requireServiceRoleAuth(c.req.raw)
    if (denied) return denied
    const body = (await c.req.json().catch(() => ({}))) as { approverUserId?: unknown; decidedVia?: unknown; reason?: unknown }
    if (typeof body.approverUserId !== 'string' || !UUID_RE.test(body.approverUserId)) {
      return c.json({ ok: false, error: { code: 'INVALID_APPROVER', message: 'approverUserId must be a Mushi Mushi user id.' } }, 400)
    }
    if (body.decidedVia !== 'slack') {
      return c.json({ ok: false, error: { code: 'INVALID_DECIDED_VIA', message: "decidedVia must be 'slack'." } }, 400)
    }
    const userId = body.approverUserId
    c.set('userId', userId)
    c.set('authMethod', 'jwt')
    // Acting as the approver: their changing request, in the write scope as every sign-in runs it
    // (viewers and guests change nothing; security review r5).
    return await runForRequestMethod(c.req.method, async () => {
      const db = getServiceClient()
      const found = await approvalForCaller(c, db, userId, c.req.param('id')!)
      if (found instanceof Response) return found
      if (!canApprove(found.role)) {
        return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'This member cannot approve: viewers cannot.' } }, 403)
      }
      return await approveAs(c, db, found.row, userId, found.role, 'slack', reasonOf(body))
    })
  })

  app.post('/v1/admin/approvals/:id/decline', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const db = getServiceClient()
    const found = await approvalForCaller(c, db, userId, c.req.param('id')!)
    if (found instanceof Response) return found
    if (!canApprove(found.role)) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Viewers cannot decline. Ask a project member.' } }, 403)
    }
    const body = (await c.req.json().catch(() => ({}))) as { reason?: unknown }
    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 500) || null : null
    let declined: boolean
    try {
      declined = await declineApproval(db, found.row.id, { approverUserId: userId, decidedVia: 'console', reason })
    } catch (err) {
      if (err instanceof ApprovalsUnavailable) return unavailable(c)
      throw err
    }
    if (!declined) {
      return c.json({ ok: false, error: { code: 'APPROVAL_NOT_PENDING', message: 'This request is no longer waiting.' } }, 409)
    }
    await logAudit(db, found.row.project_id, userId, 'approval.declined', 'approval', found.row.id, {
      kind: found.row.kind,
      target: found.row.target,
      requested_by_key_prefix: found.row.requested_by_key_prefix,
      reason,
    }).catch(() => null)
    return c.json({ ok: true, data: { id: found.row.id, status: 'declined' } })
  })
}
