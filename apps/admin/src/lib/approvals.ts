/**
 * FILE: apps/admin/src/lib/approvals.ts
 * PURPOSE: "Waiting for your OK" (ADR 0088). An API key (MCP, the CLI, a
 *          script) can ask Mushi to merge a fix or start a fix agent; it
 *          waits here until a project member approves or declines it.
 *          Approving runs the action as that person, with every merge gate.
 *
 * Data: GET  /v1/admin/approvals?status=pending|all
 *       POST /v1/admin/approvals/:id/approve { reason? }
 *       POST /v1/admin/approvals/:id/decline { reason? }
 */

import { apiFetchMutate } from './supabase'

export type ApprovalKind = 'fix_merge' | 'fix_dispatch'
export type ApprovalStatus = 'pending' | 'approved' | 'declined' | 'expired' | 'failed'

export interface Approval {
  id: string
  projectId: string
  kind: ApprovalKind
  target: Record<string, unknown>
  summary: string
  status: ApprovalStatus
  requestedBy: { keyPrefix: string | null; userId: string | null; via: string | null }
  approverUserId: string | null
  decidedVia: 'console' | 'slack' | null
  reason: string | null
  result: Record<string, unknown> | null
  createdAt: string
  expiresAt: string
  decidedAt: string | null
}

export const APPROVALS_PATH = '/v1/admin/approvals'

/** What the request asks for, in plain words. */
export function approvalKindLabel(kind: ApprovalKind): string {
  return kind === 'fix_merge' ? 'Merge a fix' : 'Start a fix'
}

/** Who asked: the key's prefix and the tool it said it was. */
export function approvalRequester(a: Approval): string {
  const key = a.requestedBy.keyPrefix ? `key ${a.requestedBy.keyPrefix}…` : 'an API key'
  return a.requestedBy.via ? `${key} (${a.requestedBy.via})` : key
}

/** One line for a decided request: what happened. */
export function approvalOutcomeText(a: Approval): string {
  const result = a.result ?? {}
  switch (a.status) {
    case 'approved':
      if (a.kind === 'fix_merge') return result.merged === true ? 'Approved and merged.' : 'Approved.'
      return result.dispatchId ? 'Approved and started.' : 'Approved.'
    case 'failed': {
      const message = typeof result.message === 'string' && result.message ? result.message : 'Mushi refused it.'
      return `Approved, but not done: ${message}`
    }
    case 'declined':
      return a.reason ? `Declined: ${a.reason}` : 'Declined.'
    case 'expired':
      return 'Expired. Nobody answered within a day, so nothing ran.'
    default:
      return 'Waiting for your OK.'
  }
}

export async function decideApproval(
  id: string,
  decision: 'approve' | 'decline',
  reason: string,
): Promise<{ ok: true; approval: Approval | null } | { ok: false; message: string; approval: Approval | null }> {
  // Each path written out, so the route map (check:surface-parity) sees both.
  const path =
    decision === 'approve'
      ? `/v1/admin/approvals/${encodeURIComponent(id)}/approve`
      : `/v1/admin/approvals/${encodeURIComponent(id)}/decline`
  const res = await apiFetchMutate<{ approval?: Approval }>(path, {
    method: 'POST',
    body: JSON.stringify(reason.trim() ? { reason: reason.trim() } : {}),
  })
  const approval = (res.data as { approval?: Approval } | undefined)?.approval ?? null
  if (res.ok) return { ok: true, approval }
  return { ok: false, message: res.error?.message ?? 'Mushi could not save your answer. Try again.', approval }
}

