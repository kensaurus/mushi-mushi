/**
 * FILE: packages/server/supabase/functions/_shared/attention-gate.ts
 * PURPOSE: The attention budget's gate where fixes start (dispatch.ts, the lane claim in
 *          api/routes/work.ts), behind the release flag `attention_budget` (ring 0). Kept tiny on
 *          purpose: dispatch.ts ships in api, api-ext and api-loop, which sit at their upload
 *          budgets. Here: the flag and whether the app's owner set a weekly reading time. With none
 *          set (every app until its owner sets one) nothing waits and nothing else is asked. With one
 *          set, one call to api-repo (POST /v1/internal/attention-verdict, service role) reads the debt,
 *          records a wait for Home and decides (attention-budget-db.ts, the one computation Home and
 *          Promises show). A budget or a call that cannot be read makes the fix wait, with the reason.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { releaseFlagOn } from './rollout.ts'

/** The internal route api-repo answers on. */
export const ATTENTION_VERDICT_PATH = '/v1/internal/attention-verdict'

/** What the gate needs back: null lets the fix start; a string is why it waits. */
export type AttentionAsk = (body: { projectId: string; reportIds: string[]; reserve: boolean }) => Promise<string | null>

const UNREACHABLE = 'Waiting for your time: Mushi Mushi could not add up what waits for you to read, so it starts no fix that is likely to need you now. It tries again on the next run.'

const askApiRepo: AttentionAsk = async (body) => {
  const url = (Deno.env.get('SUPABASE_URL') ?? '').replace(/\/+$/, '')
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
  try {
    const res = await fetch(`${url}/functions/v1/api-repo${ATTENTION_VERDICT_PATH}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5_000),
    })
    const j = (await res.json().catch(() => null)) as { ok?: boolean; data?: { wait?: string | null } } | null
    return res.ok && j?.ok && j.data ? (j.data.wait ?? null) : UNREACHABLE
  } catch {
    return UNREACHABLE
  }
}

let ask: AttentionAsk = askApiRepo

/** @internal Tests only: answer in-process instead of asking api-repo. */
export function setAttentionAsk(fn: AttentionAsk | null): void {
  ask = fn ?? askApiRepo
}

/** 'off': nothing to decide (no flag, no owner, no budget); 'ask': a budget is set; 'unread': it could not be read. */
async function gateStep(db: SupabaseClient, projectId: string): Promise<'off' | 'ask' | 'unread'> {
  if (!(await releaseFlagOn(db, projectId, 'attention_budget').catch(() => false))) return 'off'
  const p = await db.from('projects').select('owner_id').eq('id', projectId).maybeSingle()
  const owner = (p.data as { owner_id?: string | null } | null)?.owner_id
  if (p.error) return 'unread'
  if (!owner) return 'off'
  const b = await db.from('owner_attention_budgets').select('weekly_minutes').eq('user_id', owner).maybeSingle()
  // Before the migration the table is missing: no budget is set anywhere yet.
  if (b.error) return (b.error as { code?: string }).code === '42P01' ? 'off' : 'unread'
  return typeof (b.data as { weekly_minutes?: unknown } | null)?.weekly_minutes === 'number' ? 'ask' : 'off'
}

/**
 * Why this automatic fix waits for the owner's time, or null to start it. Off without the flag. Several
 * report ids are one fix (one pull request): its reading time is reserved once.
 */
export async function attentionWait(db: SupabaseClient, projectId: string, reportId: string | readonly string[]): Promise<string | null> {
  const step = await gateStep(db, projectId)
  if (step === 'off') return null
  return step === 'unread' ? UNREACHABLE : ask({ projectId, reportIds: typeof reportId === 'string' ? [reportId] : [...reportId], reserve: true })
}

/** A lane's own picks: all wait (with why) or none; `started()` reserves a claimed pick's reading time. */
export async function attentionForLane(db: SupabaseClient, projectId: string, reportIds: string[]): Promise<{ reason: string | null; started: () => void }> {
  const step = reportIds.length === 0 ? 'off' : await gateStep(db, projectId)
  if (step === 'off') return { reason: null, started: () => {} }
  // Only the pick the lane would have claimed is recorded as waiting: Home counts fixes, not polls.
  const reason = step === 'unread' ? UNREACHABLE : await ask({ projectId, reportIds: reportIds.slice(0, 1), reserve: false })
  return { reason, started: () => void ask({ projectId, reportIds: [], reserve: true }).catch(() => null) }
}

/** The report's fix started: it no longer waits (Home's "Waiting for your time"). Best effort. */
export async function clearAttentionWait(db: SupabaseClient, projectId: string, reportId: string): Promise<void> {
  if (!(await releaseFlagOn(db, projectId, 'attention_budget').catch(() => false))) return
  await db.from('attention_waits').delete().eq('project_id', projectId).eq('report_id', reportId).then(() => undefined, () => undefined)
}
