/**
 * FILE: packages/server/supabase/functions/_shared/prompt-rollout.ts
 * PURPOSE: The one call that gives a prompt version traffic or activates it
 *          (ADR 0089): approve_prompt_rollout checks the actor's role, ties the
 *          golden-set result to the exact content hash and writes the audit row.
 *
 * Kept tiny on purpose. Prompt Lab's PATCH (api) and the approve route
 * (api-loop) both call it; api must not import the golden-set eval core.
 */
import type { getServiceClient } from './db.ts'

type Db = ReturnType<typeof getServiceClient>

export interface PromptRolloutArgs {
  promptVersionId: string
  actorId: string
  action: 'traffic' | 'activate'
  trafficPct: number | null
  evalRunId: string | null
  overrideReason: string | null
  proposalId: string | null
}

export interface PromptRolloutAnswer {
  status: 200 | 400 | 403 | 404 | 409
  body: { ok: true; data: unknown } | { ok: false; error: { code: string; message: string } }
}

/** Postgres error from approve_prompt_rollout → an HTTP status. */
function rpcErrorStatus(code: string | undefined): 400 | 403 | 404 | 409 {
  if (code === '42501') return 403
  if (code === 'P0002') return 404
  if (code === '22023') return 409
  return 400
}

/** Calls approve_prompt_rollout; a refusal is passed on in the database's own words. */
export async function approvePromptRollout(db: Db, args: PromptRolloutArgs): Promise<PromptRolloutAnswer> {
  const { data, error } = await db.rpc('approve_prompt_rollout', {
    p_prompt_version_id: args.promptVersionId,
    p_actor_id: args.actorId,
    p_action: args.action,
    p_traffic_pct: args.trafficPct,
    p_eval_run_id: args.evalRunId,
    p_override_reason: args.overrideReason,
    p_proposal_id: args.proposalId,
  })
  if (error) {
    return {
      status: rpcErrorStatus(error.code),
      body: { ok: false, error: { code: error.code === '42501' ? 'NEEDS_APPROVAL' : 'ROLLOUT_REFUSED', message: error.message } },
    }
  }
  return { status: 200, body: { ok: true, data } }
}
