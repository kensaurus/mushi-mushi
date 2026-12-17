/**
 * FILE: packages/server/supabase/functions/_shared/loosen-rule.ts
 * PURPOSE: The one question asked before a rule that binds agents is made looser: may this caller do it?
 *          Tightening one never asks, so the brake is always a click away.
 *
 *          Today: only an owner, and never an AI agent's own account. A check that it is really the
 *          owner (their passkey or authenticator, bound to this change) belongs here, in this function,
 *          so every rule gets it at once.
 */

import { isAgentAccount } from './fix-decisions.ts'

/** The settings this guards. Add one here when its route calls `loosenRefusal`. */
export type GuardedRule = 'owner_merges_only'

const WORDS: Readonly<Record<GuardedRule, string>> = {
  owner_merges_only: 'let anyone but the owner merge in this app',
}

/** Why this caller may not loosen the rule; null when they may. */
export async function loosenRefusal(input: { rule: GuardedRule; projectId: string; userId: string | null; role: string | null | undefined }): Promise<{ code: string; message: string } | null> {
  if (isAgentAccount(input.userId)) return { code: 'AGENT_ACCOUNT', message: "Only an owner can change this; this account is an agent's." }
  if (input.role !== 'owner') return { code: 'FORBIDDEN', message: `Only an owner can ${WORDS[input.rule]}.` }
  return null
}
