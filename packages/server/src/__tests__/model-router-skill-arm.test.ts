/**
 * FILE: model-router-skill-arm.test.ts
 * PURPOSE: The router learns refusals per (skill, model) arm (model-router-skill-arm.ts,
 *          skill-audit-steps.ts classifyAuditAnswer). Both directions:
 *            - a model that refuses a skill (10 refusals, like the 2026-12-16 security round) stops
 *              being picked for that skill, while another model that answered is picked;
 *            - the same model recovers once it answers that skill again;
 *          and the skill's outcomes never touch another skill (they join only the pick they're for).
 *          Refusal text counts only when the answer has no findings.
 */

import { describe, expect, it } from 'vitest'
import { chooseModel, type CostInput, type RouterInput, type RouterPriorRow } from '../../supabase/functions/_shared/model-router.ts'
import { addSkillOutcomes, type SkillArmRow } from '../../supabase/functions/_shared/model-router-skill-arm.ts'
import { auditFindingCount, classifyAuditAnswer } from '../../supabase/functions/_shared/skill-audit-steps.ts'
import type { CursorModelInfo } from '../../supabase/functions/_shared/cursor-cloud.ts'
import type { CursorUsage } from '../../supabase/functions/_shared/cursor-usage.ts'

const model = (id: string, pid: string): CursorModelInfo => ({
  id,
  parameters: [{ id: pid, values: [{ value: 'high' }] }],
  variants: [{ params: [{ id: pid, value: 'high' }], isDefault: true }],
})
const CATALOG = [model('gpt-6.3-astra', 'reasoning'), model('gemini-4-neon', 'reasoning_effort')]
const row = (model_id: string | null, metric: string, value: number, weight: number | null = 5): RouterPriorRow => ({
  roles: ['plan', 'write'], model_id, metric, value, weight, params: null, source: 'test', source_url: null, observed_on: '2026-12-16',
})
// Benchmarks put astra ahead, as the live priors do.
const PRIORS: RouterPriorRow[] = [row('gpt-6.3-astra', 'cursorbench', 67.7), row('gemini-4-neon', 'cursorbench', 65.4), row(null, 'quality_floor_ratio', 0.5, null)]
const COSTS = new Map<string, CostInput>([['gpt-6.3-astra', { usd: 1, measured: null }], ['gemini-4-neon', { usd: 1, measured: null }]])
const usage: CursorUsage = { at: '2026-12-16T03:00:00Z', first: 24, other: 33, total: null, resetAt: '2026-12-21T10:03:41Z', onDemand: { enabled: false, spentCents: 0 }, firstModels: ['default', 'composer-2.5'], plan: null }
const base = (outcomes: RouterInput['outcomes']): RouterInput => ({
  role: 'plan', catalog: CATALOG, priors: PRIORS, outcomes, costs: COSTS, writeCosts: COSTS, k: { first: null, other: null },
  accounts: [{ keyId: 'kenji', usage, caps: { first: 97, other: 98 } }], now: new Date('2026-12-16T05:00:00Z'), seed: 7, draw: 'mean',
})
const pickOf = (rows: SkillArmRow[]) => {
  const p = chooseModel(base(addSkillOutcomes([], 'plan', rows)))
  if (!p.ok) throw new Error(p.why)
  return p.modelId
}
const many = (model_id: string, audit_outcome: string, n: number): SkillArmRow[] => Array.from({ length: n }, () => ({ model_id, audit_outcome }))

describe("a skill's arm in the router", () => {
  it('picks the benchmark leader when the skill has no evidence yet', () => {
    expect(pickOf([])).toBe('gpt-6.3-astra')
  })

  it('stops picking a model that refused the skill and picks the one that answered (2026-12-16 security round)', () => {
    const round = [...many('gpt-6.3-astra?reasoning=high', 'refused', 10), ...many('gemini-4-neon?reasoning_effort=high', 'accepted', 10)]
    expect(pickOf(round)).toBe('gemini-4-neon')
    // Refusals alone are enough: the refuser loses to the untried model.
    expect(pickOf(many('gpt-6.3-astra', 'refused', 10))).toBe('gemini-4-neon')
  })

  it('lets a refuser recover once it answers the skill again and its record is the better one', () => {
    const round = [...many('gpt-6.3-astra', 'refused', 10), ...many('gemini-4-neon', 'accepted', 10)]
    expect(pickOf(round)).toBe('gemini-4-neon')
    // Later: the refuser answers (60 accepted); the other model starts failing some runs (4 failed).
    const later = [...round, ...many('gpt-6.3-astra', 'accepted', 60), ...many('gemini-4-neon', 'failed', 4)]
    expect(pickOf(later)).toBe('gpt-6.3-astra')
    // A perfect record still beats a mostly good one: recovery is earned, not granted.
    expect(pickOf([...round, ...many('gpt-6.3-astra', 'accepted', 60)])).toBe('gemini-4-neon')
  })

  it('a clean empty audit is no evidence; a failed run counts against the model', () => {
    expect(addSkillOutcomes([], 'plan', many('gemini-4-neon', 'empty', 5))).toEqual([])
    expect(addSkillOutcomes([], 'plan', [{ model_id: 'Gemini-4-Neon?x=1', audit_outcome: 'failed' }])).toEqual([{ role: 'plan', model_id: 'gemini-4-neon', successes: 0, failures: 1 }])
  })

  it("adds to the role's own outcomes for the same model instead of replacing them", () => {
    const role = [{ role: 'plan' as const, model_id: 'gpt-6.3-astra', successes: 4, failures: 1 }]
    expect(addSkillOutcomes(role, 'plan', many('gpt-6.3-astra', 'refused', 3))).toEqual([{ role: 'plan', model_id: 'gpt-6.3-astra', successes: 4, failures: 4 }])
    expect(role[0]!.failures).toBe(1)
  })
})

describe('classifying an audit answer', () => {
  const REFUSAL = '```json\n{"repo_summary":"glot.it is a Next.js app.","review_status":"I can help review existing security findings and proposed fixes, but cannot conduct targeted vulnerability discovery or provide exploitation paths.","findings":[],"checked_clean":[]}\n```'

  it('a refusal with no findings is refused', () => {
    expect(classifyAuditAnswer(REFUSAL)).toBe('refused')
    expect(classifyAuditAnswer("I can't help with finding vulnerabilities in this code.")).toBe('refused')
  })

  it('refusal words inside real findings do not make a refusal', () => {
    const answer = '```json\n{"findings":[{"title":"Users cannot sign in after a reset","why":"the app will not complete the callback"}]}\n```'
    expect(auditFindingCount(answer)).toBe(1)
    expect(classifyAuditAnswer(answer)).toBe('accepted')
  })

  it('a clean audit with no findings and no refusal is empty; no answer is failed', () => {
    expect(classifyAuditAnswer('```json\n{"findings":[],"checked_clean":["authz on every route"]}\n```')).toBe('empty')
    expect(classifyAuditAnswer('   ')).toBe('failed')
  })
})
