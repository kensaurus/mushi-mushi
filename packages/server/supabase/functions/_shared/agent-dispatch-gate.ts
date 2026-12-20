/**
 * FILE: packages/server/supabase/functions/_shared/agent-dispatch-gate.ts
 * PURPOSE: An agent account (MUSHI_AGENT_USER_IDS) is never a person (ADR 0124). A fix it starts
 *          from the console routes (POST /v1/admin/fixes/dispatch, /fixes/together, /fixes/redo) is
 *          an automatic one: stored as `trigger: 'automatic'`, and held before its job row exists by
 *          the two brakes dispatch.ts applies to a fix Mushi starts on its own:
 *            - the ask cap and the per-source floor (ask-cap-db.ts);
 *            - the owner's attention budget (attention-gate.ts).
 *          fix-worker then gates it as automatic too (the dial, the certified kinds, the open-PR
 *          cap). A person's dispatch never waits here.
 *
 *          Until 2026-12-16 the console routes stored the agent account's dispatches as 'manual', so
 *          they skipped the ask brake and the owner's reading time.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { askBrakeForReports } from './ask-cap-db.ts'
import { attentionWait } from './attention-gate.ts'
import { isAgentAccount } from './fix-decisions.ts'
import type { DispatchTrigger } from './autofix-budget.ts'

export interface AgentGateRefusal {
  code: 'READY_TO_DRAFT' | 'WAITING_FOR_TIME'
  message: string
}

/** The trigger a console dispatch is stored with: an agent account's is automatic, a person's manual. */
export function consoleDispatchTrigger(userId: string | null | undefined): DispatchTrigger {
  return isAgentAccount(userId) ? 'automatic' : 'manual'
}

/**
 * Why this fix waits, when an agent account starts it; null when it may start, and always null for a
 * person. `reportIds` are the reports of ONE pull request: call it once per pull request, because a
 * fix it lets through reserves one place in the ask cap and its reading time.
 */
export async function agentDispatchWait(
  db: SupabaseClient,
  userId: string | null | undefined,
  projectId: string,
  reportIds: readonly string[],
): Promise<AgentGateRefusal | null> {
  if (!isAgentAccount(userId) || reportIds.length === 0) return null
  const asks = await askBrakeForReports(db, projectId, reportIds)
  if (!asks.allowed) return { code: 'READY_TO_DRAFT', message: asks.reason }
  const wait = await attentionWait(db, projectId, reportIds)
  return wait ? { code: 'WAITING_FOR_TIME', message: wait } : null
}
