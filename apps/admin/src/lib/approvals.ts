/**
 * FILE: apps/admin/src/lib/approvals.ts
 * PURPOSE: "Waiting for your OK" (ADR 0088). An API key (MCP, the CLI, a
 *          script) can ask Mushi to merge a fix or start a fix agent; it
 *          waits here until a project member approves or declines it.
 *          Approving runs the action as that person, with every merge gate.
 *
 * Data: GET  /v1/admin/approvals?status=pending|all
 *       POST /v1/admin/approvals/:id/approve { reason?, personProof? }
 *       POST /v1/admin/approvals/:id/decline { reason? }
 *       POST /v1/admin/approvals/:id/undo     a pressed setup plan goes back (lib/setupPlan.ts)
 *
 * R4-2 (the lead's decision, on the owner's delegation, 2026-12-10): approving the merge of a fix
 * that needs a person's read of its diff needs "Verify it's you" too. The server answers 403
 * PERSON_PROOF_REQUIRED before it uses the approval, so the console asks and sends it again with
 * `personProof: true`; the request keeps waiting meanwhile.
 */

import { setupOutcomeText } from './setupPlan'
import { apiFetchMutate } from './supabase'

export type ApprovalKind = 'fix_merge' | 'fix_dispatch' | 'settings_setup'
type ApprovalStatus = 'pending' | 'approved' | 'declined' | 'expired' | 'failed'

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
  if (kind === 'settings_setup') return 'Change settings'
  return kind === 'fix_merge' ? 'Merge a fix' : 'Start a fix'
}

/** Who asked: the key's prefix and the tool it said it was. */
export function approvalRequester(a: Approval): string {
  const key = a.requestedBy.keyPrefix ? `key ${a.requestedBy.keyPrefix}…` : 'an API key'
  return a.requestedBy.via ? `${key} (${a.requestedBy.via})` : key
}

/** A setup plan: an agent's, or a signed-in person's own (no key asked), from Ask Mushi or the questions in Set up. */
export function setupAskedBy(a: Approval): string {
  if (a.requestedBy.keyPrefix === null && a.requestedBy.via === 'ask-mushi') return 'From Ask Mushi'
  return a.requestedBy.keyPrefix === null ? 'From the questions in Set up' : `Settings your agent suggests · asked by ${approvalRequester(a)}`
}

/** One line for a decided request: what happened. */
export function approvalOutcomeText(a: Approval): string {
  const result = a.result ?? {}
  switch (a.status) {
    case 'approved':
      if (a.kind === 'settings_setup') return setupOutcomeText(a)
      if (a.kind === 'fix_merge') return result.merged === true ? 'Approved and merged.' : 'Approved.'
      return result.dispatchId ? 'Approved and started.' : 'Approved.'
    case 'failed': {
      const message = typeof result.message === 'string' && result.message ? result.message : 'Mushi Mushi refused it.'
      return `Approved, but not done: ${message}`
    }
    case 'declined':
      return a.reason ? `Declined: ${a.reason}` : 'Declined.'
    case 'expired':
      if (result.replaced === true) return 'A newer plan came, so this one can no longer be used.'
      return 'Expired. Nobody answered within a day, so nothing ran.'
    default:
      return 'Waiting for your OK.'
  }
}

/** What to do next when a merge was refused for a reason a person clears (ADR 0132: read the diff). */
export interface ApprovalNextStep {
  label: string
  reportId: string
}

function nextStepOf(raw: unknown): ApprovalNextStep | null {
  const n = raw as { label?: unknown; reportId?: unknown } | null | undefined
  return n && typeof n.label === 'string' && typeof n.reportId === 'string' ? { label: n.label, reportId: n.reportId } : null
}

/** The next step stored on a request the gate refused after it was approved. */
export function approvalNextStep(a: Approval): ApprovalNextStep | null {
  return a.status === 'failed' ? nextStepOf(a.result?.next) : null
}

export async function decideApproval(
  id: string,
  decision: 'approve' | 'decline',
  reason: string,
  personProof = false,
  /** A setup plan: the rows the person left in. */
  only?: string[],
): Promise<
  | { ok: true; approval: Approval | null }
  | { ok: false; message: string; approval: Approval | null; next: ApprovalNextStep | null; code?: string; reason?: string }
> {
  // Each path written out, so the route map (check:surface-parity) sees both.
  const path =
    decision === 'approve'
      ? `/v1/admin/approvals/${encodeURIComponent(id)}/approve`
      : `/v1/admin/approvals/${encodeURIComponent(id)}/decline`
  const res = await apiFetchMutate<{ approval?: Approval; next?: unknown }>(path, {
    method: 'POST',
    body: JSON.stringify({ ...(reason.trim() ? { reason: reason.trim() } : {}), ...(personProof && decision === 'approve' ? { personProof: true } : {}), ...(only && decision === 'approve' ? { only } : {}) }),
  })
  const data = res.data as { approval?: Approval; next?: unknown } | undefined
  const approval = data?.approval ?? null
  if (res.ok) return { ok: true, approval }
  return {
    ok: false,
    message: res.error?.message ?? 'Mushi Mushi could not save your answer. Try again.',
    approval,
    next: nextStepOf(data?.next),
    ...(res.error?.code ? { code: res.error.code } : {}),
    ...(res.error?.reason ? { reason: res.error.reason } : {}),
  }
}

