/**
 * FILE: packages/server/supabase/functions/_shared/approvals.ts
 * PURPOSE: A person's OK for an action an API key asked for (ADR 0088).
 *
 * An API key (MCP, the CLI, a script) can ASK Mushi to merge a fix's pull
 * request or to start a fix agent, but it cannot make it happen. The route
 * stores the request here and answers 409 APPROVAL_REQUIRED with a console
 * link. A project member opens "Waiting for your OK", reads what was asked,
 * and approves or declines. Approving runs the action as that person, pinned
 * to what was asked (a merge to the head commit the key saw), with every merge
 * gate run again; the outcome is kept on the row.
 *
 * The only other way past an approval is a signed confirmation from the
 * hosted MCP server after the person accepted an MCP elicitation
 * (person-confirmation.ts).
 *
 * Lifecycle (one row):
 *   pending ──approve──▶ approved (action ran: result { merged | dispatchId })
 *           └─approve──▶ failed   (action refused: result { code, message })
 *           ├─decline──▶ declined
 *           └─time─────▶ expired  (marked when read; never runs after expires_at)
 *
 * One pending row per (project, target_key): asking again returns it.
 * `claimApproval` moves pending → approved in one compare-and-swap, so two
 * clicks (or the console and Slack) run the action once.
 *
 * For other surfaces (Slack, ADR 0088 §Slack): call `claimApproval` with
 * `decidedVia: 'slack'` and the Mushi user the Slack user maps to, then the
 * same executor the console route uses (api/routes/approvals.ts).
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import type { SetupPlan, SetupRow } from './setup-core.ts'

export type ApprovalKind = 'fix_merge' | 'fix_dispatch' | 'settings_setup'
export type ApprovalStatus = 'pending' | 'approved' | 'declined' | 'expired' | 'failed'

export interface FixMergeTarget {
  fixAttemptId: string
  prNumber: number
  repo: string
  /** The PR head the key saw. The merge runs only on this commit. */
  headSha: string | null
  mergeMethod?: 'merge' | 'squash' | 'rebase'
}

export interface FixDispatchTarget {
  reportId: string
  agent?: string | null
  targetRepoId?: string | null
  cursorModel?: string | null
  /** false = branch only, no pull request (`mushi fix --no-auto-pr`). */
  cursorAutoCreatePR?: boolean | null
  inventoryActionNodeId?: string | null
}

/** A one prompt setup (ADR 0170): the rows the person sees. They never change; a new plan is a new request. */
export type SettingsSetupTarget = SetupPlan & { notes: string[] }

/** What a pressed setup did, row by row; `undoneAt` once it was put back. */
export interface SettingsSetupResult {
  rows: SetupRow[]
  undoneAt?: string
}

type ApprovalTarget = FixMergeTarget | FixDispatchTarget | SettingsSetupTarget

export interface ApprovalRow {
  id: string
  project_id: string
  kind: ApprovalKind
  target: Record<string, unknown>
  target_key: string
  summary: string
  requested_by_key_id: string | null
  requested_by_user_id: string | null
  requested_by_key_prefix: string | null
  requested_via: string | null
  status: ApprovalStatus
  approver_user_id: string | null
  decided_via: 'console' | 'slack' | null
  reason: string | null
  result: Record<string, unknown> | null
  created_at: string
  expires_at: string
  decided_at: string | null
}

/** How long a request waits for a person. */
export const APPROVAL_TTL_MS = 24 * 60 * 60_000

export const APPROVAL_COLUMNS =
  'id, project_id, kind, target, target_key, summary, requested_by_key_id, requested_by_user_id, requested_by_key_prefix, requested_via, status, approver_user_id, decided_via, reason, result, created_at, expires_at, decided_at'

/** PostgREST / Postgres codes for "the table does not exist yet". */
const TABLE_MISSING = new Set(['42P01', 'PGRST205'])
const UNIQUE_VIOLATION = '23505'

export class ApprovalsUnavailable extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ApprovalsUnavailable'
  }
}

/** The dedupe key: one pending approval per action. A merge is per head commit. */
export function approvalTargetKey(kind: ApprovalKind, target: ApprovalTarget): string {
  // One waiting plan per app: a newer one replaces it (replaceWaitingSetup).
  if (kind === 'settings_setup') return 'settings_setup'
  if (kind === 'fix_merge') {
    const t = target as FixMergeTarget
    return `fix_merge:${t.fixAttemptId}:${t.headSha ?? 'nohead'}`
  }
  return `fix_dispatch:${(target as FixDispatchTarget).reportId}`
}

/** Who may approve: any project member who is not a viewer. Merges still run every gate. */
export function canApprove(role: string | null | undefined): boolean {
  return role === 'owner' || role === 'admin' || role === 'member'
}

export function isExpired(row: Pick<ApprovalRow, 'status' | 'expires_at'>, now: Date = new Date()): boolean {
  return row.status === 'pending' && Date.parse(row.expires_at) <= now.getTime()
}

/** The row as the API returns it: expired pending rows read as expired. */
export function approvalView(row: ApprovalRow, now: Date = new Date()): ApprovalRow {
  return isExpired(row, now) ? { ...row, status: 'expired' } : row
}

export interface RequestApprovalInput {
  projectId: string
  kind: ApprovalKind
  target: ApprovalTarget
  summary: string
  keyId: string | null
  keyPrefix: string | null
  userId: string | null
  via: string | null
  now?: Date
}

/**
 * Store a request for a person's OK, or return the one already waiting for
 * the same action. Throws ApprovalsUnavailable when it cannot be stored: the
 * caller must refuse the action, never run it.
 */
export async function requestApproval(db: SupabaseClient, input: RequestApprovalInput): Promise<{ approval: ApprovalRow; created: boolean }> {
  const now = input.now ?? new Date()
  const targetKey = approvalTargetKey(input.kind, input.target)
  const existing = await pendingFor(db, input.projectId, targetKey, now)
  if (existing) return { approval: existing, created: false }
  const { data, error } = await db
    .from('approvals')
    .insert({
      project_id: input.projectId,
      kind: input.kind,
      target: input.target,
      target_key: targetKey,
      summary: input.summary.slice(0, 300) || 'Approve this action',
      requested_by_key_id: input.keyId,
      requested_by_user_id: input.userId,
      requested_by_key_prefix: input.keyPrefix ? input.keyPrefix.slice(0, 20) : null,
      requested_via: input.via ? input.via.slice(0, 40) : null,
      status: 'pending',
      created_at: now.toISOString(),
      expires_at: new Date(now.getTime() + APPROVAL_TTL_MS).toISOString(),
    })
    .select(APPROVAL_COLUMNS)
    .single()
  if (error) {
    const code = String((error as { code?: string }).code ?? '')
    // Two requests raced to the same action: the other one's row is the answer.
    if (code === UNIQUE_VIOLATION) {
      const raced = await pendingFor(db, input.projectId, targetKey, now)
      if (raced) return { approval: raced, created: false }
    }
    throw new ApprovalsUnavailable(TABLE_MISSING.has(code) ? 'approvals table missing' : error.message)
  }
  return { approval: data as ApprovalRow, created: true }
}

/** The pending, unexpired approval for an action; an expired one is marked expired. */
async function pendingFor(db: SupabaseClient, projectId: string, targetKey: string, now: Date): Promise<ApprovalRow | null> {
  const { data, error } = await db
    .from('approvals')
    .select(APPROVAL_COLUMNS)
    .eq('project_id', projectId)
    .eq('target_key', targetKey)
    .eq('status', 'pending')
    .maybeSingle()
  if (error) {
    const code = String((error as { code?: string }).code ?? '')
    throw new ApprovalsUnavailable(TABLE_MISSING.has(code) ? 'approvals table missing' : error.message)
  }
  const row = (data as ApprovalRow | null) ?? null
  if (row && isExpired(row, now)) {
    await markExpired(db, row.id)
    return null
  }
  return row
}

async function markExpired(db: SupabaseClient, id: string): Promise<void> {
  await db.from('approvals').update({ status: 'expired' }).eq('id', id).eq('status', 'pending')
}

/** The app's waiting setup plan gives way to a newer one: it can no longer be pressed. `only`: that plan and no other. */
export async function replaceWaitingSetup(db: SupabaseClient, projectId: string, only?: string): Promise<void> {
  const waiting = db
    .from('approvals')
    .update({ status: 'expired', result: { replaced: true } })
    .eq('project_id', projectId)
    .eq('kind', 'settings_setup')
    .eq('status', 'pending')
  const { error } = await (only ? waiting.eq('id', only) : waiting)
  if (error) throw new ApprovalsUnavailable(error.message)
}

/** Mark a pressed setup as undone, once. False when somebody else did it first. */
export async function claimSetupUndo(db: SupabaseClient, row: ApprovalRow, now: Date = new Date()): Promise<boolean> {
  const { data, error } = await db
    .from('approvals')
    .update({ result: { ...(row.result ?? {}), undoneAt: now.toISOString() } })
    .eq('id', row.id)
    .eq('kind', 'settings_setup')
    .eq('status', 'approved')
    .is('result->>undoneAt', null)
    .select('id')
  if (error) throw new ApprovalsUnavailable(error.message)
  return Array.isArray(data) && data.length > 0
}

/** Store what a setup's press or undo did to each row. */
export async function saveSetupResult(db: SupabaseClient, id: string, result: SettingsSetupResult): Promise<void> {
  const { error } = await db.from('approvals').update({ result }).eq('id', id).eq('kind', 'settings_setup')
  if (error) throw new ApprovalsUnavailable(error.message)
}

export async function loadApproval(db: SupabaseClient, id: string): Promise<ApprovalRow | null> {
  const { data, error } = await db.from('approvals').select(APPROVAL_COLUMNS).eq('id', id).maybeSingle()
  if (error) throw new ApprovalsUnavailable(error.message)
  return (data as ApprovalRow | null) ?? null
}

/** Approvals of these projects, newest first. `status: 'pending'` leaves out expired ones. */
export async function listApprovals(
  db: SupabaseClient,
  projectIds: string[],
  opts: { status?: ApprovalStatus | 'all'; limit?: number; now?: Date } = {},
): Promise<ApprovalRow[]> {
  if (projectIds.length === 0) return []
  const now = opts.now ?? new Date()
  let q = db.from('approvals').select(APPROVAL_COLUMNS).in('project_id', projectIds)
  if (opts.status && opts.status !== 'all') q = q.eq('status', opts.status)
  const { data, error } = await q.order('created_at', { ascending: false }).limit(Math.min(Math.max(opts.limit ?? 50, 1), 200))
  if (error) throw new ApprovalsUnavailable(error.message)
  const rows = ((data ?? []) as ApprovalRow[]).map((r) => approvalView(r, now))
  return opts.status === 'pending' ? rows.filter((r) => r.status === 'pending') : rows
}

/**
 * pending → approved in one compare-and-swap. Null when someone else decided
 * it first, it expired, or it does not exist: the action must not run.
 */
export async function claimApproval(
  db: SupabaseClient,
  id: string,
  by: { approverUserId: string; decidedVia: 'console' | 'slack'; reason?: string | null; now?: Date },
): Promise<ApprovalRow | null> {
  const now = by.now ?? new Date()
  const { data, error } = await db
    .from('approvals')
    .update({
      status: 'approved',
      approver_user_id: by.approverUserId,
      decided_via: by.decidedVia,
      decided_at: now.toISOString(),
      ...(by.reason ? { reason: by.reason.slice(0, 500) } : {}),
    })
    .eq('id', id)
    .eq('status', 'pending')
    .gt('expires_at', now.toISOString())
    .select(APPROVAL_COLUMNS)
    .maybeSingle()
  if (error) throw new ApprovalsUnavailable(error.message)
  return (data as ApprovalRow | null) ?? null
}

/** pending → declined. False when it was no longer pending. */
export async function declineApproval(
  db: SupabaseClient,
  id: string,
  by: { approverUserId: string; decidedVia: 'console' | 'slack'; reason?: string | null; now?: Date },
): Promise<boolean> {
  const now = by.now ?? new Date()
  const { data, error } = await db
    .from('approvals')
    .update({
      status: 'declined',
      approver_user_id: by.approverUserId,
      decided_via: by.decidedVia,
      decided_at: now.toISOString(),
      reason: by.reason ? by.reason.slice(0, 500) : null,
    })
    .eq('id', id)
    .eq('status', 'pending')
    .select('id')
  if (error) throw new ApprovalsUnavailable(error.message)
  return Array.isArray(data) && data.length > 0
}

/**
 * What a person does next when the action was refused for a reason they can clear
 * (ADR 0132: read the diff). The console shows it as one link on the row.
 */
export interface ApprovalNextStep {
  label: string
  /** The bug whose page holds the fix's merge dialog and its diff. */
  reportId: string
  fixAttemptId: string
}

/** Record what the approved action did. A refused action turns the row `failed`. */
export async function finishApproval(
  db: SupabaseClient,
  id: string,
  outcome: { ok: true; result: Record<string, unknown> } | { ok: false; code: string; message: string; next?: ApprovalNextStep | null },
): Promise<void> {
  const patch = outcome.ok
    ? { result: outcome.result }
    : { status: 'failed', result: { code: outcome.code, message: outcome.message.slice(0, 500), ...(outcome.next ? { next: outcome.next } : {}) } }
  await db.from('approvals').update(patch).eq('id', id).eq('status', 'approved')
}

/** The console page for one approval. */
export function approvalPagePath(id: string): string {
  return `approvals?id=${encodeURIComponent(id)}`
}

/** What an API-key caller gets back: 409 APPROVAL_REQUIRED, the link, and how to follow it. */
export function approvalRequiredBody(approval: ApprovalRow, url: string, action: string): Record<string, unknown> {
  return {
    ok: false,
    error: {
      code: 'APPROVAL_REQUIRED',
      message:
        `A person must OK this before Mushi Mushi will ${action}. Open ${url} (Waiting for your OK) and approve it. ` +
        `It waits until ${approval.expires_at}. Check it with GET /v1/admin/approvals/${approval.id}.`,
    },
    data: {
      status: 'approval_required',
      approval: {
        id: approval.id,
        kind: approval.kind,
        status: approval.status,
        summary: approval.summary,
        url,
        expiresAt: approval.expires_at,
      },
    },
  }
}
