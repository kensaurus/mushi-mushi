/**
 * FILE: packages/server/supabase/functions/_shared/setting-guard.ts
 * PURPOSE: The check on a setting that binds agents (ADR 0144), asked from the functions that have no
 *          upload room for it (api, api-ext, api-loop). api-repo decides (setting-marks-db.ts):
 *
 *   askSettingGuard   before the save. The person's own sign-in goes with the call, so the authenticator
 *                     check is theirs and is claimed once. A refusal comes back as it is; no answer is a
 *                     refusal too.
 *   sendSettingMarks  after the save: who set it, when, and the proof. Service role.
 */

import type { Context } from 'npm:hono@4'
// The types live here, not in setting-marks.ts: an import of a type still ships its whole file.
export type SettingKey =
  | 'attention_budget'
  | 'backlog_share'
  | 'promise_target_high'
  | 'promise_target_other'
  | 'decide_for_me'
  | 'merge_without_ci'
  | 'owner_merges_only'
  | 'bounty_redemptions'
  | 'gift_card_budget'
  | 'ready_local_drafts'
  | 'north_star_baseline'
  | 'release_ring'
  | 'release_flag'
  | 'ai_budget'
  | 'upkeep_worker'

export type SettingValue = string | number | boolean | null

export interface SettingChange {
  key: SettingKey
  /** Which one, where a key has several: a spend limit's column, a release flag's name. */
  part?: string
  from: SettingValue
  to: SettingValue
}

export const SETTING_GUARD_PATH = '/v1/internal/setting-guard'
export const SETTING_MARKS_PATH = '/v1/internal/setting-marks'

const call = (path: string, authorization: string, body: unknown): Promise<Response> =>
  fetch(`${(Deno.env.get('SUPABASE_URL') ?? '').replace(/\/+$/, '')}/functions/v1/api-repo${path}`, {
    method: 'POST',
    headers: { Authorization: authorization, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8_000),
  })

export async function askSettingGuard(c: Context, projectId: string | null, changes: readonly SettingChange[]): Promise<{ proofId: string | null } | Response> {
  if (changes.every((x) => x.from === x.to)) return { proofId: null }
  try {
    const res = await call(SETTING_GUARD_PATH, c.req.header('Authorization') ?? '', { projectId, changes })
    const j = (await res.json()) as { ok?: boolean; data?: { proofId?: string | null }; error?: unknown }
    if (res.ok && j.ok && j.data) return { proofId: j.data.proofId ?? null }
    if (res.status === 403 && j.error) return c.json({ ok: false, error: j.error }, 403)
  } catch {
    // No answer: refused below.
  }
  return c.json({ ok: false, error: { code: 'GUARD_UNAVAILABLE', message: 'Mushi Mushi could not check this change, so nothing was saved. Try again.' } }, 503)
}

/** Best effort: the setting is saved already, and one with no mark reads "not verified". */
export async function sendSettingMarks(projectId: string | null, userId: string, changes: readonly SettingChange[], proofId: string | null): Promise<void> {
  if (changes.every((x) => x.from === x.to)) return
  await call(SETTING_MARKS_PATH, `Bearer ${Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''}`, { projectId, userId, changes, proofId }).then((r) => r.body?.cancel(), () => undefined)
}
