// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * FILE: packages/server/supabase/functions/_shared/model-router-skill-arm.ts
 * PURPOSE: A skill's own arm in the role router (ADR 0140): a read-only skill step (an audit) is a
 *          plan-role pick, and how each model did on THAT skill is added to the role's outcomes for
 *          the pick. A refusal or a failed run is a failure, an answer is a success, a clean empty
 *          audit is no evidence. Thompson sampling then stops drawing a model that refuses the skill
 *          (security discovery), and a model that starts answering recovers as its successes add up.
 *          Data, not a list: no model is named here. Pure.
 */

import type { FixRole, RoleOutcome } from './model-router.ts'

export interface SkillArmRow {
  model_id: string
  audit_outcome: string | null
}

/** The role's outcomes plus this skill's arm outcomes, per model. */
export function addSkillOutcomes(outcomes: readonly RoleOutcome[], role: FixRole, rows: readonly SkillArmRow[]): RoleOutcome[] {
  const add = new Map<string, { s: number; f: number }>()
  for (const r of rows) {
    const id = (r.model_id ?? '').split('?')[0]!.trim().toLowerCase()
    if (!id) continue
    const cur = add.get(id) ?? { s: 0, f: 0 }
    if (r.audit_outcome === 'accepted') cur.s++
    else if (r.audit_outcome === 'refused' || r.audit_outcome === 'failed') cur.f++
    else continue
    add.set(id, cur)
  }
  if (!add.size) return [...outcomes]
  const out = outcomes.map((o) => ({ ...o }))
  for (const [id, c] of add) {
    const hit = out.find((o) => o.role === role && o.model_id.toLowerCase() === id)
    if (hit) {
      hit.successes += c.s
      hit.failures += c.f
    } else out.push({ role, model_id: id, successes: c.s, failures: c.f })
  }
  return out
}
