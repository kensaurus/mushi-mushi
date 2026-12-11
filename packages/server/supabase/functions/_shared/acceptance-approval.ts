/**
 * FILE: packages/server/supabase/functions/_shared/acceptance-approval.ts
 * PURPOSE: The person gate on an acceptance check's approval (D20, tightened by the lead on the
 *          owner's delegation, 2026-12-11). An acceptance check counts for E4 only once "a person
 *          approved it" (`qa_stories.acceptance_approved_by/_at`), so that stamp follows the rule
 *          every person decision already uses (held-fixes.ts "fine", R4-2):
 *            - an AI agent's own account (MUSHI_AGENT_USER_IDS) is refused, 403 AGENT_ACCOUNT;
 *            - a console that reports automation is refused, 403 PERSON_ONLY;
 *            - otherwise a fresh passkey or authenticator check is claimed (person-proof-db.ts),
 *              and without one the approval is refused, 403 PERSON_PROOF_REQUIRED (the console's
 *              "Verify it's you" dialog reads it). An API key (CLI, MCP) never has one.
 *
 *          Every route that writes the stamp asks `stampsAcceptanceApproval` first and runs
 *          `acceptanceApprovalGate` before it writes anything, so a refused request changes nothing.
 *          Making a check never stamps it (test-gen-from-report); the bug page's Approve does.
 */

import type { Context } from 'npm:hono@4'
import { consoleAutomationOf, consoleSignalsOf, isAgentAccount } from './fix-decisions.ts'
import { claimPersonProof, proofRefusalBody } from './person-proof-db.ts'

/** Completes the refusal's words: "A person approves an acceptance check; …". */
export const ACCEPTANCE_APPROVE_ACTION = 'to approve an acceptance check'
/** person_proofs.purpose for this decision. */
export const ACCEPTANCE_APPROVE_PURPOSE = 'acceptance_approve'

/** The story fields that decide whether a write approves it for E4. */
export interface AcceptanceApprovalRow {
  acceptance_check?: boolean | null
  acceptance_approved_at?: string | null
}

/**
 * Does this write stamp a person's approval? Only on an acceptance check nobody approved yet, when
 * the write approves it or turns it on. Other stories, a rejection, turning it off and a check a
 * person approved already never do (the first approval stands).
 */
export function stampsAcceptanceApproval(row: AcceptanceApprovalRow | null | undefined, change: { approve?: boolean; enable?: boolean }): boolean {
  if (!row || row.acceptance_check !== true || row.acceptance_approved_at) return false
  return change.approve === true || change.enable === true
}

export type AcceptanceGateOutcome =
  | { ok: true; proofId: string }
  | { ok: false; status: 403; error: { code: string; message: string; reason?: string } }

/**
 * The gate. Never throws; anything unreadable is a refusal. `body` is the request's JSON (the
 * console sends its automation signals in it); `storyId` is what the one proof covers.
 */
export async function acceptanceApprovalGate(c: Context, db: unknown, body: unknown, storyId: string): Promise<AcceptanceGateOutcome> {
  if (isAgentAccount(c.get('userId') as string | undefined)) {
    return { ok: false, status: 403, error: proofRefusalBody('agent_account', ACCEPTANCE_APPROVE_ACTION) }
  }
  if (consoleAutomationOf(consoleSignalsOf(body, c.req.header('User-Agent'))) !== null) {
    return {
      ok: false,
      status: 403,
      error: { code: 'PERSON_ONLY', message: 'A person approves an acceptance check. This browser reports automation, so Mushi Mushi did not record it.' },
    }
  }
  const proof = await claimPersonProof(c, db, { purpose: ACCEPTANCE_APPROVE_PURPOSE, items: [storyId] })
  if (!proof.ok) return { ok: false, status: 403, error: proofRefusalBody(proof.code, ACCEPTANCE_APPROVE_ACTION) }
  return { ok: true, proofId: proof.proofId }
}
