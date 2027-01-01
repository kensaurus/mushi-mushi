/**
 * FILE: packages/server/supabase/functions/_shared/setting-marks-db.ts
 * PURPOSE: The check on a setting that binds agents, and who set it last (ADR 0144, Proposed;
 *          setting-marks.ts says which way loosens).
 *
 *   guardSettings   before the save. A loosening change needs a fresh authenticator check, claimed for
 *                   exactly that change (person_proofs.items). Without one it answers 403
 *                   PERSON_PROOF_REQUIRED with the change, and nothing is saved. An agent's account is
 *                   refused whatever it sends. Someone who has no authenticator yet may still save: the
 *                   setting then reads "not verified". Whether they have one could not be read: refused.
 *   markSettings    after the save: who, when, from what to what, and the proof.
 *   readMarks       what the console shows beside each setting.
 */

import type { Context } from 'npm:hono@4'
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { isAgentAccount } from './fix-decisions.ts'
import { log as rootLog } from './logger.ts'
import { errorForLog } from './log-error.ts'
import { claimPersonProof, personFactors, proofRefusalBody } from './person-proof-db.ts'
import type { SettingChange } from './setting-guard.ts'
import { changeItem, loosens, scopeOf } from './setting-marks.ts'

const log = rootLog.child('setting-marks')
type Db = Pick<SupabaseClient, 'from' | 'rpc'>

const ACTION = 'to let Mushi Mushi do more on its own'

/** The app the change is made on; null for a platform setting (a release flag), which the person owns. */
export type SettingOwner = { projectId: string | null; userId: string }

const scopeIdOf = (c: SettingChange, o: SettingOwner) => (scopeOf(c.key) === 'user' || !o.projectId ? o.userId : o.projectId)

export async function guardSettings(c: Context, db: Db, owner: SettingOwner, changes: readonly SettingChange[]): Promise<{ proofId: string | null } | Response> {
  const loose = changes.filter(loosens)
  if (loose.length === 0) return { proofId: null }
  const refuse = (code: Parameters<typeof proofRefusalBody>[0]) =>
    c.json({ ok: false, error: { ...proofRefusalBody(code, ACTION), changes: loose.map(({ key, part, from, to }) => ({ key, ...(part ? { part } : {}), from, to })) } }, 403)
  if (isAgentAccount(owner.userId)) return refuse('agent_account')
  const proof = await claimPersonProof(c, db, { purpose: 'setting_loosen', items: loose.map((x) => changeItem(scopeIdOf(x, owner), x)) })
  if (proof.ok) return { proofId: proof.proofId }
  // Nothing to check with yet: saved, and shown as not verified.
  const factors = await personFactors(db, owner.userId)
  return factors && factors.length === 0 ? { proofId: null } : refuse(proof.code)
}

/** Best effort: the setting is saved already. A mark that could not be written is removed, so an old "verified" never stands for a new value. */
export async function markSettings(db: Db, owner: SettingOwner, changes: readonly SettingChange[], proofId: string | null): Promise<void> {
  const agent = isAgentAccount(owner.userId)
  for (const x of changes) {
    if (x.from === x.to) continue
    const id = { scope: scopeOf(x.key) === 'user' || !owner.projectId ? 'user' : 'project', scope_id: scopeIdOf(x, owner), key: x.part ? `${x.key}.${x.part}` : x.key }
    const { error } = await db.from('setting_marks').upsert(
      { ...id, from_value: x.from, to_value: x.to, set_by: owner.userId, by_agent: agent, set_at: new Date().toISOString(), proof_id: !agent && loosens(x) ? proofId : null },
      { onConflict: 'scope,scope_id,key' },
    )
    if (error) {
      log.warn('setting mark not stored', { key: id.key, err: errorForLog(error) })
      await db.from('setting_marks').delete().match(id).then(() => undefined, () => undefined)
    }
  }
}

export interface SettingMark {
  setAt: string
  setBy: 'owner' | 'member' | 'agent' | 'unknown'
  verified: boolean
}

/** The marks of an app's settings and its owner's own, by key; null when they could not be read. No entry: never marked, so not verified. */
export async function readMarks(db: Db, projectId: string, ownerId: string | null): Promise<Record<string, SettingMark> | null> {
  const read = (scope: 'project' | 'user', scopeId: string) => db.from('setting_marks').select('key, set_by, by_agent, set_at, proof_id').eq('scope', scope).eq('scope_id', scopeId)
  const [app, person] = await Promise.all([read('project', projectId), ownerId ? read('user', ownerId) : Promise.resolve({ data: [], error: null })])
  if (app.error || person.error) return null
  const out: Record<string, SettingMark> = {}
  for (const r of [...(app.data ?? []), ...(person.data ?? [])] as Array<{ key: string; set_by: string | null; by_agent: boolean; set_at: string; proof_id: string | null }>) {
    out[r.key] = { setAt: r.set_at, setBy: r.by_agent ? 'agent' : !r.set_by ? 'unknown' : r.set_by === ownerId ? 'owner' : 'member', verified: r.proof_id !== null }
  }
  return out
}
