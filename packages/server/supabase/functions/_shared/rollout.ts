/**
 * FILE: packages/server/supabase/functions/_shared/rollout.ts
 * PURPOSE: Is a release flag on for this app? (ADR 0122.)
 *
 *            stage off       never
 *            stage ring0     only when the app's release_ring is 0
 *            stage everyone  always
 *
 *          The stage is the operator's release_flags row when there is one,
 *          else the stage in rollout-flags.ts. A feature that stays with the
 *          operators (operator-flags.ts) is ring0 or off, on an operator's app
 *          only; no row opens it to everyone. Fails toward today's
 *          behaviour: an unknown flag, an unread ring or an unread override
 *          all read as "off" for ring 0 and keep the code's stage only when it
 *          is "everyone" (a change already shipped to everyone stays shipped).
 *
 *          `flagOn` is pure; `releaseFlagOn` reads the two rows (cached for a
 *          minute per isolate).
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { OPERATOR_FLAGS } from './operator-flags.ts'
import { RELEASE_FLAGS, type ReleaseStage } from './rollout-flags.ts'
import { isOperatorProject } from './operator-gate.ts'

export type ReleaseRing = 0 | 1

/** A flag from either list, as every reader sees it. */
export interface KnownFlag {
  name: string
  description: string
  /** The stage in code: always ring0 for a feature that stays with the operators. */
  stage: ReleaseStage
  /** In ring 0, only on an app a Mushi operator owns. */
  ownerOnly: boolean
  /** Set for a release flag; null for a feature that stays with the operators. */
  removeBy: string | null
  /** Set only for a feature that stays with the operators (operator-flags.ts). */
  operators: { why: string; opensWhen: string } | null
}

/** Every flag of both lists. */
export const KNOWN_FLAGS: readonly KnownFlag[] = [
  ...RELEASE_FLAGS.map((f) => ({ name: f.name, description: f.description, stage: f.stage, ownerOnly: f.ownerOnly === true, removeBy: f.removeBy, operators: null })),
  ...OPERATOR_FLAGS.map((f) => ({ name: f.name, description: f.description, stage: 'ring0' as const, ownerOnly: true, removeBy: null, operators: { why: f.why, opensWhen: f.opensWhen } })),
]

export function knownFlag(name: string): KnownFlag | undefined {
  return KNOWN_FLAGS.find((f) => f.name === name)
}

/** Pure: the stage a flag has with this release_flags row. A row never opens an operators' feature to everyone. */
export function stageWithRow(flag: KnownFlag, row: ReleaseStage | null | undefined): ReleaseStage {
  if (!row) return flag.stage
  return flag.operators && row === 'everyone' ? 'ring0' : row
}

/** Pure: the flag's answer for an app in `ring` (null = the ring could not be read). */
export function flagOn(stage: ReleaseStage | null | undefined, ring: ReleaseRing | null): boolean {
  if (stage === 'everyone') return true
  if (stage === 'ring0') return ring === 0
  return false
}

/** Pure: a project_settings.release_ring value, or null when it is not 0 or 1. */
export function parseRing(value: unknown): ReleaseRing | null {
  return value === 0 || value === 1 ? value : null
}

const CACHE_MS = 60_000
let overrides: { at: number; rows: Map<string, ReleaseStage> } | null = null

/** Test hook: forget the cached overrides. */
export function resetRolloutCache(): void {
  overrides = null
}

async function stageOf(db: SupabaseClient, name: string, now: number): Promise<ReleaseStage | null> {
  const code = knownFlag(name)
  if (!code) return null
  if (!overrides || now - overrides.at > CACHE_MS) {
    const { data, error } = await db.from('release_flags').select('name, stage')
    // An unread override keeps only what already reached everyone.
    if (error) return code.stage === 'everyone' ? 'everyone' : null
    overrides = { at: now, rows: new Map((data ?? []).map((r: { name: string; stage: ReleaseStage }) => [r.name, r.stage])) }
  }
  return stageWithRow(code, overrides.rows.get(name))
}

/**
 * The flag's stage on its own, for a question with no app behind it (a new account has no ring,
 * ADR 0128). Null for an unknown flag or an unread override (nothing already shipped to everyone
 * is pulled back: an unread override keeps `everyone`).
 */
export async function releaseFlagStage(db: SupabaseClient, name: string, now = Date.now()): Promise<ReleaseStage | null> {
  return stageOf(db, name, now)
}

/** Is `name` on for this app? */
export async function releaseFlagOn(db: SupabaseClient, projectId: string, name: string, now = Date.now()): Promise<boolean> {
  const stage = await stageOf(db, name, now)
  if (stage !== 'ring0') return flagOn(stage, null)
  const { data, error } = await db.from('project_settings').select('release_ring').eq('project_id', projectId).maybeSingle()
  if (!flagOn(stage, error ? null : parseRing((data as { release_ring?: unknown } | null)?.release_ring))) return false
  // Any app's admin can opt into ring 0: an ownerOnly flag also needs an operator's app.
  return !knownFlag(name)?.ownerOnly || (await isOperatorProject(db, projectId))
}
