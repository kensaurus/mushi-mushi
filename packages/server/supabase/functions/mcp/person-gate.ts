/**
 * FILE: packages/server/supabase/functions/mcp/person-gate.ts
 * PURPOSE: A person's OK for merge_fix and dispatch_fix over hosted MCP
 *          (ADR 0088).
 *
 * The api refuses to merge a fix or start a fix agent for an API key until a
 * person approves (409 APPROVAL_REQUIRED, _shared/approvals.ts). Two ways a
 * person says yes:
 *
 *   1. In the client. A 2026-07-28 client that declares the `elicitation`
 *      capability gets `input_required` with one question (MRTR). When it
 *      comes back with `accept` + confirm=true and the signed requestState,
 *      this server signs a person confirmation for exactly that action,
 *      target and key (_shared/person-confirmation.ts) and sends it to the
 *      api in X-Mushi-Person-Confirmed. Decline or cancel: nothing runs.
 *   2. In the console. Every other client calls the api as before; the 409
 *      becomes a normal tool result with the console link
 *      (`approvalRequiredData`), and the agent checks it with get_approval.
 *
 * The requestState here carries `kind: 'person_confirm'`, never
 * `purpose: 'person_confirmed'`, so it cannot be replayed as a confirmation.
 * Pure apart from the injected codec and signer, so the retry matrix is unit
 * tested (person-gate.test.ts).
 */

import {
  buildInputRequired,
  describeRequestStateFailure,
  elicitationRequest,
  readInputResponses,
  type InputRequiredResult,
  type RequestStateCodec,
} from '../_shared/mcp-mrtr.ts'

export const PERSON_CONFIRM_KEY = 'confirm'
/** JSON-RPC invalid params, as the voice gate uses for a bad requestState. */
const ERR_INVALID_PARAMS = -32602

export type PersonGateAction = 'fix_merge' | 'fix_dispatch'

export interface PersonGatePayload {
  kind: 'person_confirm'
  action: PersonGateAction
  target: string
  keyId: string
}

export interface PersonGateTarget {
  action: PersonGateAction
  /** fix_merge: the fix attempt id; fix_dispatch: the report id. */
  target: string
  /** The one plain question the person answers. */
  question: string
}

/** merge_fix / dispatch_fix (and their aliases, resolved by the caller) → what a person confirms. */
export function personGateTarget(tool: string, args: Record<string, unknown>): PersonGateTarget | null {
  if (tool === 'merge_fix') {
    const fixId = typeof args.fixId === 'string' && args.fixId ? args.fixId : null
    if (!fixId) return null
    return {
      action: 'fix_merge',
      target: fixId,
      question:
        `Merge the pull request of Mushi Mushi fix ${fixId}? ` +
        'Mushi Mushi still checks the AI review and CI on the latest commit and will not merge if one fails.',
    }
  }
  if (tool === 'dispatch_fix') {
    const reportId = typeof args.reportId === 'string' && args.reportId ? args.reportId : null
    if (!reportId) return null
    return {
      action: 'fix_dispatch',
      target: reportId,
      question: `Start a Mushi Mushi fix agent on report ${reportId}? It writes a branch and opens a draft pull request.`,
    }
  }
  return null
}

/** The client declared the `elicitation` capability (2026-07-28 `_meta` clientCapabilities). */
export function clientDeclaresElicitation(capabilities: Record<string, unknown> | undefined | null): boolean {
  const e = capabilities?.elicitation
  return !!e && typeof e === 'object' && !Array.isArray(e)
}

export const PERSON_CONFIRM_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: { confirm: { type: 'boolean', title: 'Yes, do it' } },
  required: ['confirm'],
}

export type PersonGateOutcome =
  /** Ask the person: send this input_required result. */
  | { kind: 'ask'; result: InputRequiredResult }
  /** The person said yes: call the api with this header value. */
  | { kind: 'confirmed'; confirmation: string }
  /** The person said no: send this result; nothing ran. */
  | { kind: 'declined'; result: Record<string, unknown> }
  /** No signing secret: fall back to the console approval. */
  | { kind: 'unavailable' }
  | { kind: 'error'; code: number; message: string }

export interface PersonGateInput {
  gate: PersonGateTarget
  keyId: string
  /** tools/call params: `requestState` and `inputResponses` are read from here. */
  params: Record<string, unknown>
  codec: RequestStateCodec<PersonGatePayload>
  /** signPersonConfirmation bound to the server's secret; null when none. */
  sign: (input: { action: PersonGateAction; target: string; keyId: string }) => Promise<string | null>
  now?: number
}

function samePayload(p: unknown, want: PersonGatePayload): boolean {
  if (!p || typeof p !== 'object') return false
  const v = p as Record<string, unknown>
  return v.kind === want.kind && v.action === want.action && v.target === want.target && v.keyId === want.keyId
}

/**
 * First call: ask. Second call with a valid requestState for exactly this
 * action, target and key: accept → a signed confirmation; decline, cancel or
 * confirm=false → declined. A requestState that belongs to another gate (the
 * voice gate's, already used) means this question was not asked yet: ask.
 */
export async function evaluatePersonGate(input: PersonGateInput): Promise<PersonGateOutcome> {
  const { gate, keyId, params, codec } = input
  const now = input.now ?? Date.now()
  const want: PersonGatePayload = { kind: 'person_confirm', action: gate.action, target: gate.target, keyId }
  const requestState = params.requestState

  if (requestState !== undefined) {
    const verified = await codec.verify(requestState, now)
    if (!verified.ok) return { kind: 'error', code: ERR_INVALID_PARAMS, message: describeRequestStateFailure(verified.reason) }
    const payload = verified.payload as unknown as Record<string, unknown> | null
    if (payload?.kind === 'person_confirm') {
      if (!samePayload(payload, want)) {
        return {
          kind: 'error',
          code: ERR_INVALID_PARAMS,
          message: 'requestState belongs to another action; call the tool again without it',
        }
      }
      const answer = readInputResponses(params)[PERSON_CONFIRM_KEY]
      if (answer) {
        if (answer.action === 'accept' && answer.content?.confirm === true) {
          const confirmation = await input.sign({ action: gate.action, target: gate.target, keyId })
          return confirmation ? { kind: 'confirmed', confirmation } : { kind: 'unavailable' }
        }
        return { kind: 'declined', result: declinedData(gate) }
      }
      // No answer to our question: ask again with a fresh envelope (the old nonce is spent).
    }
  }

  const state = await codec.sign(want, now)
  return {
    kind: 'ask',
    result: buildInputRequired({ [PERSON_CONFIRM_KEY]: elicitationRequest(gate.question, PERSON_CONFIRM_SCHEMA) }, state),
  }
}

function declinedData(gate: PersonGateTarget): Record<string, unknown> {
  return {
    status: 'declined',
    message:
      gate.action === 'fix_merge'
        ? 'The person did not confirm. Nothing was merged.'
        : 'The person did not confirm. No fix agent was started.',
  }
}

export interface ApprovalSummary {
  id: string
  kind?: string
  status?: string
  summary?: string
  url?: string
  expiresAt?: string
}

/** Read the approval out of a 409 APPROVAL_REQUIRED body's `data`. */
export function approvalFromErrorData(data: unknown): ApprovalSummary | null {
  const a = (data as { approval?: unknown } | null | undefined)?.approval
  if (!a || typeof a !== 'object') return null
  const v = a as Record<string, unknown>
  if (typeof v.id !== 'string' || !v.id) return null
  const str = (x: unknown) => (typeof x === 'string' ? x : undefined)
  return { id: v.id, kind: str(v.kind), status: str(v.status), summary: str(v.summary), url: str(v.url), expiresAt: str(v.expiresAt) }
}

/**
 * The tool result for a request that waits for a person (not an error: the
 * agent did nothing wrong). Shaped to fit merge_fix's and dispatch_fix's
 * output schemas: `status: 'approval_required'` plus the approval.
 */
export function approvalRequiredData(tool: string, approval: ApprovalSummary): Record<string, unknown> {
  const what = tool === 'merge_fix' ? 'merge this pull request' : 'start this fix agent'
  return {
    status: 'approval_required',
    approval,
    message:
      `Waiting for a person's OK. Mushi Mushi will ${what} only after someone on the project approves it` +
      (approval.url ? ` at ${approval.url}` : ' in the Mushi Mushi console (Waiting for your OK)') +
      `. Nothing has run yet. Tell the user, then check it with get_approval (approvalId "${approval.id}").`,
  }
}
