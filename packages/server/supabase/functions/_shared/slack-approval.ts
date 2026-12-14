/**
 * FILE: packages/server/supabase/functions/_shared/slack-approval.ts
 * PURPOSE: "Waiting for your OK" in Slack (ADR 0088 §Slack, ADR 0093 item 6).
 *
 * When a key asks for an action that needs a person (merge a fix, start a fix
 * agent), the project's Slack channel gets a card with Approve and Decline.
 * A click counts only for a Slack user linked to a Mushi member who may
 * approve on that project (slack-identity.ts). The approval row records that
 * member as the approver, with decided_via 'slack'.
 *
 *   Decline: declineApproval here, as the member.
 *   Approve: the API's service-only route claims the row as the member and
 *            runs the same executor the console uses, so every merge gate runs
 *            again (api/routes/approvals.ts, ADR 0088). The route checks the
 *            member's role again.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import {
  ApprovalsUnavailable,
  approvalPagePath,
  approvalView,
  canApprove,
  declineApproval,
  loadApproval,
  type ApprovalRow,
} from './approvals.ts'
import { slackMemberForProject, type MemberRole, type SlackActor, type SlackRefusal } from './slack-identity.ts'
import { AI_PART, withSlackAiBlock } from './ai-text-mark.ts'

/** Roles that may approve: the same rule as the console (approvals.ts canApprove). */
export const SLACK_APPROVER_ROLES: readonly MemberRole[] = (['owner', 'admin', 'member', 'viewer'] as const).filter((r) => canApprove(r))

export const APPROVE_ACTION = 'approval_approve'
export const DECLINE_ACTION = 'approval_decline'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function esc(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** The card for one approval: what was asked, who asked, Approve / Decline. */
export function buildApprovalBlocks(approval: ApprovalRow, adminBaseUrl: string | null | undefined): unknown[] {
  const base = (adminBaseUrl ?? '').replace(/\/+$/, '')
  const pageUrl = /^https?:\/\//.test(base) ? `${base}/${approvalPagePath(approval.id)}` : null
  const who = approval.requested_by_key_prefix ? `key \`${esc(approval.requested_by_key_prefix)}\`` : 'an API key'
  const via = approval.requested_via ? ` (${esc(approval.requested_via)})` : ''
  const verb = approval.kind === 'fix_merge' ? 'Merge' : 'Start'
  const elements: unknown[] = [
    {
      type: 'button',
      style: 'primary',
      text: { type: 'plain_text', text: verb, emoji: true },
      action_id: `${APPROVE_ACTION}:${approval.id}`,
      value: approval.id,
      confirm: {
        title: { type: 'plain_text', text: 'Approve this?' },
        text: { type: 'mrkdwn', text: `${esc(approval.summary)}\nIt runs as you, and every check runs again.` },
        confirm: { type: 'plain_text', text: verb },
        deny: { type: 'plain_text', text: 'Cancel' },
      },
    },
    {
      type: 'button',
      text: { type: 'plain_text', text: 'Decline', emoji: true },
      action_id: `${DECLINE_ACTION}:${approval.id}`,
      value: approval.id,
    },
  ]
  if (pageUrl) {
    elements.push({ type: 'button', text: { type: 'plain_text', text: 'Open in Mushi Mushi', emoji: true }, url: pageUrl, action_id: `open_approval:${approval.id}` })
  }
  const blocks: unknown[] = [
    { type: 'section', text: { type: 'mrkdwn', text: `*Waiting for your OK:* ${esc(approval.summary)}` } },
    { type: 'context', elements: [{ type: 'mrkdwn', text: `Asked by ${who}${via}. Waits until ${esc(approval.expires_at.slice(0, 16).replace('T', ' '))} UTC. Only linked Mushi Mushi members can answer.` }] },
    { type: 'actions', block_id: `mushi_approval_${approval.id}`, elements },
  ]
  // A merge request quotes the fix agent's own summary after "Merge PR #n in
  // owner/repo: " (fix-merge-run.ts), so the card says an AI wrote it.
  return approval.kind === 'fix_merge' && /^Merge PR #\d+ in [^:]+: ./.test(approval.summary) ? withSlackAiBlock(blocks, AI_PART.fix_summary) : blocks
}

export interface NotifyDeps {
  send: (opts: { text: string; blocks: unknown[]; channel?: string; db: unknown; projectId: string }) => Promise<{ ok: boolean }>
  adminBaseUrl: string | null | undefined
}

/**
 * Post the approval card to the project's Slack channel. Best-effort: a
 * project without Slack, or a failed post, never blocks the request (the
 * console page always lists it). A project with no channel of its own gets no
 * card: the sender's env fallback channel belongs to the deployment, not to
 * the project.
 */
export async function notifyApprovalInSlack(db: SupabaseClient, approval: ApprovalRow, deps: NotifyDeps): Promise<boolean> {
  try {
    const { data } = await db.from('project_settings').select('slack_channel_id').eq('project_id', approval.project_id).maybeSingle()
    const channel = (data as { slack_channel_id?: string | null } | null)?.slack_channel_id?.trim()
    if (!channel) return false
    const res = await deps.send({
      text: `Waiting for your OK: ${approval.summary}`,
      blocks: buildApprovalBlocks(approval, deps.adminBaseUrl),
      channel,
      db,
      projectId: approval.project_id,
    })
    return res.ok
  } catch {
    return false
  }
}

export type ApproveRunner = (approvalId: string, approverUserId: string) => Promise<{ status: number; body: Record<string, unknown> }>

export type SlackDecision =
  | { ok: true; decision: 'approve' | 'decline'; approverUserId: string; projectId: string; text: string }
  | { ok: false; refusal?: { reason: SlackRefusal; message: string }; projectId?: string; text: string }

/** Approve or decline one approval for a Slack click; runs only for a linked member who may approve. */
export async function decideApprovalFromSlack(
  db: SupabaseClient,
  input: { approvalId: string; decision: 'approve' | 'decline'; actor: SlackActor; now?: Date },
  deps: { approve: ApproveRunner },
): Promise<SlackDecision> {
  const now = input.now ?? new Date()
  if (!UUID_RE.test(input.approvalId)) return { ok: false, text: ':x: That request is not valid.' }
  let row: ApprovalRow | null
  try {
    row = await loadApproval(db, input.approvalId)
  } catch (err) {
    if (err instanceof ApprovalsUnavailable) return { ok: false, text: ':x: Mushi Mushi could not read that request right now. Try again in a minute.' }
    throw err
  }
  if (!row) return { ok: false, text: ':x: That request no longer exists.' }

  const member = await slackMemberForProject(db, input.actor, row.project_id, SLACK_APPROVER_ROLES)
  if (!member.ok) return { ok: false, refusal: { reason: member.reason, message: member.message }, projectId: row.project_id, text: `:no_entry: ${member.message}` }

  const view = approvalView(row, now)
  if (view.status !== 'pending') {
    return { ok: false, projectId: row.project_id, text: `:information_source: This request is already ${view.status}. Nothing was done.` }
  }

  if (input.decision === 'decline') {
    let declined: boolean
    try {
      declined = await declineApproval(db, row.id, { approverUserId: member.userId, decidedVia: 'slack', now })
    } catch {
      return { ok: false, projectId: row.project_id, text: ':x: Mushi Mushi could not record that right now. Nothing was done.' }
    }
    return declined
      ? { ok: true, decision: 'decline', approverUserId: member.userId, projectId: row.project_id, text: `:wastebasket: *Declined* by <@${input.actor.slackUserId}>. Nothing will run.` }
      : { ok: false, projectId: row.project_id, text: ':information_source: Someone already answered this request. Nothing was done.' }
  }

  let answer: { status: number; body: Record<string, unknown> }
  try {
    answer = await deps.approve(row.id, member.userId)
  } catch {
    return { ok: false, projectId: row.project_id, text: ':x: Mushi Mushi could not run that right now. Nothing was merged or started.' }
  }
  const ok = answer.status >= 200 && answer.status < 300 && answer.body.ok === true
  if (!ok) {
    const err = (answer.body.error ?? {}) as { message?: string }
    return { ok: false, projectId: row.project_id, text: `:x: Not done: ${esc(String(err.message ?? 'the action was refused.'))}` }
  }
  return {
    ok: true,
    decision: 'approve',
    approverUserId: member.userId,
    projectId: row.project_id,
    text: `:white_check_mark: *Approved* by <@${input.actor.slackUserId}>: ${esc(row.summary)}`,
  }
}

/** The API's service-only approve route (api/routes/approvals.ts). */
export function internalApproveUrl(supabaseUrl: string | null | undefined, approvalId: string): string | null {
  const base = (supabaseUrl ?? '').replace(/\/+$/, '')
  if (!/^https?:\/\//.test(base) || !UUID_RE.test(approvalId)) return null
  return `${base}/functions/v1/api/v1/internal/approvals/${approvalId}/approve`
}

/** An ApproveRunner that calls the API with the service key, as the linked member. */
export function apiApproveRunner(supabaseUrl: string | null | undefined, serviceKey: string | null | undefined, fetchImpl: typeof fetch = fetch): ApproveRunner {
  return async (approvalId, approverUserId) => {
    const url = internalApproveUrl(supabaseUrl, approvalId)
    if (!url || !serviceKey) throw new Error('approve route not configured')
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${serviceKey}` },
      body: JSON.stringify({ approverUserId, decidedVia: 'slack' }),
    })
    const body = ((await res.json().catch(() => null)) as Record<string, unknown> | null) ?? {}
    return { status: res.status, body }
  }
}
