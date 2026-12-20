/**
 * FILE: model-router.test.ts
 * PURPOSE: ADR 0140 (amended 2026-12-15): the router is a budgeted optimum. Pinned here:
 *          λ_opp > 0 always (credit rolls over), an expensive model with a small gain loses to the
 *          most cost-effective one, a model whose ICER reaches λ wins, λ_pace only raises the price,
 *          a dominated model is never picked, an unpriced model is priced pessimistically, the plan
 *          step runs only when its sampled uplift pays for it, a tier-1 review buys recall and a
 *          tier-3 one does not, spend-down's pool hint, the cascade, the family rule, and model
 *          specs checked against a GET /v1/models fixture.
 */
import { describe, expect, it } from 'vitest'
import {
  benchmarkSkill,
  betaQuantile,
  chooseModel,
  creditPriceFromWriters,
  creditPricesByPool,
  cycleStart,
  decidePlan,
  defaultVariantSpec,
  interval90,
  costIn,
  knownCost,
  modelFamily,
  opportunityPrice,
  paceStep,
  paretoFront,
  pessimisticCosts,
  poolPressure,
  priorMeans,
  sampleBeta,
  seededRandom,
  seedOf,
  targetSpendPerRun,
  tierValue,
  validateModelSpec,
  type CostInput,
  type RouterInput,
  type RouterPriorRow,
} from '../../supabase/functions/_shared/model-router.ts'
import type { CursorModelInfo } from '../../supabase/functions/_shared/cursor-cloud.ts'
import type { CursorUsage } from '../../supabase/functions/_shared/cursor-usage.ts'

const model = (id: string, params: Array<[string, string[]]> = [], def: Array<[string, string]> = []): CursorModelInfo => ({
  id,
  parameters: params.map(([pid, values]) => ({ id: pid, values: values.map((value) => ({ value })) })),
  variants: def.length ? [{ params: def.map(([pid, value]) => ({ id: pid, value })), isDefault: true }] : [],
})

// A slice of the live GET /v1/models answer (2026-12-15), shapes as Cursor sends them.
const CATALOG: CursorModelInfo[] = [
  model('grok-4.7', [['context', ['256k', '500k']], ['reasoning_effort', ['low', 'medium', 'high', 'xhigh']], ['fast', ['false', 'true']]], [['context', '500k'], ['reasoning_effort', 'high'], ['fast', 'true']]),
  model('gpt-6.3-astra', [['context', ['272k', '1m']], ['reasoning', ['low', 'medium', 'high', 'xhigh', 'max']], ['fast', ['false', 'true']]], [['context', '1m'], ['reasoning', 'high'], ['fast', 'false']]),
  model('claude-opus-5-5', [['context', ['300k', '1m']], ['effort', ['low', 'medium', 'high', 'xhigh', 'max']]], [['context', '1m'], ['effort', 'medium']]),
  model('claude-sonnet-5-5', [['reasoning_effort', ['high']]], [['reasoning_effort', 'high']]),
  model('gpt-6.1-terra'),
  model('gpt-6.1-sol'),
  model('composer-2.5', [['fast', ['false', 'true']]], [['fast', 'true']]),
]

const row = (roles: RouterPriorRow['roles'], model_id: string | null, metric: string, value: number, weight: number | null = null): RouterPriorRow => ({
  roles, model_id, metric, value, weight, params: null, source: 'test', source_url: null, observed_on: '2026-12-15',
})

const PRIORS: RouterPriorRow[] = [
  row(['plan', 'write'], 'gpt-6.3-astra', 'cursorbench', 67.7, 5),
  row(['plan', 'write'], 'claude-opus-5-5', 'cursorbench', 58.1, 5),
  row(['plan', 'write'], 'gpt-6.1-terra', 'cursorbench', 54.6, 5),
  row(['plan', 'write'], 'claude-sonnet-5-5', 'cursorbench', 54.4, 5),
  row(['plan', 'write'], 'grok-4.7', 'cursorbench', 48.6, 5),
  row(['plan', 'write'], 'composer-2.5', 'cursorbench', 27.7, 5),
  row(['review'], 'gpt-6.3-astra', 'review_recall', 58.8, 2),
  row(['review'], 'gpt-6.3-astra', 'review_precision', 74.2, 2),
  row(['review'], 'claude-sonnet-5-5', 'review_recall', 26.9, 2),
  row(['review'], 'claude-sonnet-5-5', 'review_precision', 83.5, 2),
  row(['review'], 'gpt-6.1-sol', 'review_recall', 31.4, 2),
  row(['review'], 'gpt-6.1-sol', 'review_precision', 92.8, 2),
  row(['plan', 'write', 'review'], null, 'quality_floor_ratio', 0.5),
  row(['review'], null, 'review_fbeta_tier1', 2),
  row(['review'], null, 'review_fbeta_tier2', 1),
  row(['review'], null, 'review_fbeta_tier3', 0.5),
]

const FIRST_MODELS = ['default', 'composer-2.5', 'grok-4.7']
const NOW = new Date('2026-12-15T12:00:00Z')
const usage = (first: number, other: number, resetAt = '2026-12-21T10:03:41Z'): CursorUsage => ({
  at: '2026-12-15T11:50:00Z', first, other, total: null, resetAt, onDemand: { enabled: false, spentCents: 0 }, firstModels: FIRST_MODELS, plan: null,
})
const costs = (o: Record<string, number | null>): Map<string, CostInput> => new Map(Object.entries(o).map(([k, usd]) => [k, { usd, measured: null }]))
// Writer list prices (dollars per run): astra is dear, terra cheap; grok and composer unpriced.
const WRITE_COSTS = costs({ 'gpt-6.3-astra': 12, 'claude-opus-5-5': 6.8, 'gpt-6.1-terra': 3.3, 'grok-4.7': null, 'composer-2.5': null })

const base = (over: Partial<RouterInput> = {}): RouterInput => ({
  role: 'write',
  catalog: CATALOG,
  priors: PRIORS,
  outcomes: [],
  costs: WRITE_COSTS,
  k: { first: null, other: null },
  accounts: [{ keyId: 'kenji', usage: usage(7.5, 1.7), caps: { first: 97, other: 98 } }],
  now: NOW,
  seed: 42,
  draw: 'mean',
  ...over,
})

describe('model specs against the live catalog', () => {
  it('accepts each model with its own parameter names and refuses a borrowed one', () => {
    expect(validateModelSpec('gpt-6.3-astra?reasoning=xhigh', CATALOG)).toEqual({ ok: true, spec: 'gpt-6.3-astra?reasoning=xhigh', modelId: 'gpt-6.3-astra' })
    expect(validateModelSpec('claude-opus-5-5?effort=medium&context=1m', CATALOG).ok).toBe(true)
    expect(validateModelSpec('gpt-6.3-astra?reasoning_effort=high', CATALOG)).toEqual({ ok: false, why: 'gpt-6.3-astra takes no reasoning_effort' })
    expect(validateModelSpec('grok-4.7?reasoning_effort=ultra', CATALOG)).toEqual({ ok: false, why: 'grok-4.7 reasoning_effort has no ultra' })
    expect(validateModelSpec('gpt-9-imaginary', CATALOG)).toEqual({ ok: false, why: 'Cursor does not list gpt-9-imaginary' })
  })

  it("uses the variant Cursor marks as default, and names a family by its first token", () => {
    expect(defaultVariantSpec(CATALOG[0]!)).toBe('grok-4.7?context=500k&reasoning_effort=high&fast=true')
    expect(defaultVariantSpec(CATALOG[4]!)).toBe('gpt-6.1-terra')
    expect(modelFamily('gpt-6.3-astra?reasoning=high')).toBe('gpt')
    expect(modelFamily('cursor-grok-4.6-high')).toBe('grok')
  })
})

describe('quality and its uncertainty', () => {
  it('keeps the benchmark order but takes the level from our own outcomes', () => {
    const skills = benchmarkSkill('write', PRIORS)
    const { means, scale } = priorMeans(skills, [{ role: 'write', model_id: 'grok-4.7', successes: 1, failures: 35 }])
    expect(scale).toBeCloseTo((2 / 38) / 0.486, 6)
    expect(means.get('gpt-6.3-astra')!).toBeCloseTo(0.677 * scale, 6)
  })

  it('reports a 90% interval that narrows as evidence accrues', () => {
    const [lo, hi] = interval90(2, 8)
    expect(lo).toBeLessThan(0.2)
    expect(hi).toBeGreaterThan(0.2)
    expect(betaQuantile(0.5, 50, 50)).toBeCloseTo(0.5, 3)
    const [lo2, hi2] = interval90(200, 800)
    expect(hi2 - lo2).toBeLessThan(hi - lo)
  })

  it('draws the same Beta sample for the same seed', () => {
    expect(sampleBeta(3, 7, seededRandom(1))).toBe(sampleBeta(3, 7, seededRandom(1)))
    expect(seedOf('a:plan')).not.toBe(seedOf('a:write'))
  })
})

describe('the price of credit', () => {
  it("λ_opp is each pool's best value for money and is never 0, even with credit to spare", () => {
    const input = { catalog: CATALOG, priors: PRIORS, outcomes: [], k: { first: null, other: null }, writeCosts: WRITE_COSTS, usage: usage(1, 1) }
    const by = creditPricesByPool(input)
    // Other models: terra (0.546 / $3.3) buys the most quality per dollar.
    expect(by.other).toBeCloseTo(0.546 / 3.3, 3)
    // Cursor models: nothing priced yet, so equal estimated costs: the best mean per unit (grok).
    expect(by.first).toBeCloseTo(0.486, 3)
    expect(creditPriceFromWriters(input)).toBeGreaterThan(0)
    expect(opportunityPrice([])).toBeGreaterThan(0)
    // A pick with every pool nearly empty still carries a positive λ.
    const p = chooseModel(base({ accounts: [{ keyId: 'k', usage: usage(0.1, 0.1), caps: { first: 97, other: 98 } }] }))
    expect(p.ok && p.lambda).toBeGreaterThan(0)
  })

  it('an expensive model with a small gain loses to the most cost-effective one', () => {
    const p = chooseModel(base({ poolHint: 'other' }))
    expect(p.ok).toBe(true)
    if (!p.ok) return
    // Astra is 0.13 better than terra for $8.70 more: 0.015 per dollar, below λ_opp ≈ 0.165.
    expect(p.modelId).toBe('gpt-6.1-terra')
    const astra = p.candidates.find((c) => c.modelId === 'gpt-6.3-astra')!
    expect(astra.score).toBeLessThan(p.score)
    expect(p.ci[0]).toBeLessThan(p.mean)
    expect(p.ci[1]).toBeGreaterThan(p.mean)
  })

  it('λ_pace only raises the price: an overspent pool makes the cheaper model win harder, never cheaper credit', () => {
    expect(paceStep(0, 0, 2, 1)).toBeGreaterThan(0)
    expect(paceStep(0.5, 3, 0, 1)).toBeGreaterThanOrEqual(0)
    expect(paceStep(0, 3, 0, 1)).toBe(0)
    const calm = chooseModel(base({ poolHint: 'other' }))
    const hot = chooseModel(base({ poolHint: 'other', accounts: [{ keyId: 'kenji', usage: usage(7.5, 1.7), caps: { first: 97, other: 98 }, pacing: { other: 3 } }] }))
    const under = chooseModel(base({ poolHint: 'other', accounts: [{ keyId: 'kenji', usage: usage(7.5, 1.7), caps: { first: 97, other: 98 }, pacing: { other: 0.2 } }] }))
    if (!calm.ok || !hot.ok || !under.ok) throw new Error('no pick')
    expect(hot.lambda).toBeCloseTo(3 * calm.lambdaOpp, 9)
    expect(hot.lambdaPace).toBeGreaterThan(hot.lambdaOpp)
    // Underspend never lowers the price below λ_opp.
    expect(under.lambda).toBe(under.lambdaOpp)
    expect(targetSpendPerRun(20, 4, 2.5)).toBeCloseTo(2, 9)
    expect(targetSpendPerRun(20, 0, 0)).toBe(20)
  })

  it('a dominated model is never chosen, whatever the draw', () => {
    // Opus priced above astra and no better than it: dominated.
    const dear = costs({ 'gpt-6.3-astra': 12, 'claude-opus-5-5': 13, 'gpt-6.1-terra': 3.3, 'grok-4.7': null, 'composer-2.5': null })
    for (let s = 1; s <= 40; s++) {
      const p = chooseModel(base({ draw: 'thompson', seed: s, costs: dear }))
      expect(p.ok && p.modelId).not.toBe('claude-opus-5-5')
      if (p.ok) expect(p.candidates.find((c) => c.modelId === 'claude-opus-5-5')?.excluded).toMatch(/dominated/)
    }
    expect(paretoFront([{ id: 'a', mean: 0.5, cost: 2 }, { id: 'b', mean: 0.4, cost: 3 }, { id: 'c', mean: 0.6, cost: 5 }])).toEqual(new Set(['a', 'c']))
  })

  it('an unpriced model is priced at the dearest known cost for its role and pool, never free', () => {
    const c = pessimisticCosts([
      { id: 'a', pool: 'other', cost: { value: 3, source: 'list_price' } },
      { id: 'b', pool: 'other', cost: { value: 9, source: 'list_price' } },
      { id: 'u', pool: 'other', cost: null },
      { id: 'g', pool: 'first', cost: null },
    ])
    expect(c.get('u')).toEqual({ value: 9, unit: 'usd', source: 'estimated' })
    // Nothing priced on its own pool: every model there costs the same (pools are never mixed).
    expect(c.get('g')).toEqual({ value: 1, unit: 'usd', source: 'estimated' })
    expect(knownCost({ usd: null, measured: null }, 0.1)).toBeNull()
    const blend = knownCost({ usd: 2, measured: { pct: 0.3, runs: 3 } }, 0.1)!
    expect(blend.source).toBe('blend')
    expect(blend.value).toBeCloseTo((3 * 2 + 3 * 3) / 6, 9)
    // In a metered pool's own percent: the measured mean, blended with the list price × k.
    expect(costIn({ usd: null, measured: { pct: 0.4, runs: 2 } }, 'pct', null)).toEqual({ value: 0.4, unit: 'pct', source: 'measured' })
    expect(costIn({ usd: 2, measured: null }, 'pct', null)).toBeNull()
  })

  it('an unknown-cost model is not preferred over a cheaper known one of similar quality', () => {
    // Sonnet (unpriced) and terra (priced $3.3) on the same pool, at similar quality.
    for (let s = 1; s <= 20; s++) {
      const p = chooseModel(base({ poolHint: 'other', draw: 'thompson', seed: s }))
      expect(p.ok && p.modelId).not.toBe('claude-sonnet-5-5')
      if (!p.ok) continue
      const sonnet = p.candidates.find((c) => c.modelId === 'claude-sonnet-5-5')!
      expect(sonnet.cost).toEqual({ value: 12, unit: 'usd', source: 'estimated' })
    }
  })
})

describe('review by risk tier', () => {
  const REVIEW_COSTS = costs({ 'gpt-6.3-astra': 4.21, 'claude-sonnet-5-5': 0.54, 'gpt-6.1-sol': 0.86 })
  const review = (tier: 1 | 2 | 3) => chooseModel(base({ role: 'review', costs: REVIEW_COSTS, writeCosts: WRITE_COSTS, tier, writerModel: 'claude-opus-5-5?effort=medium' }))

  it('a tier-3 review picks a cheaper high-precision reviewer over the dear high-recall one', () => {
    const t3 = review(3)
    expect(t3.ok && t3.modelId).toBe('gpt-6.1-sol')
    expect(t3.ok && t3.cost.value).toBeLessThan(4.21)
  })

  it('the tier sets how recall counts: tier 1 weighs it, tier 3 weighs precision', () => {
    const s1 = benchmarkSkill('review', PRIORS, 1)
    const s3 = benchmarkSkill('review', PRIORS, 3)
    // Astra (recall 58.8) leads sol (recall 31.4) far more at tier 1 than at tier 3.
    expect(s1.get('gpt-6.3-astra')!.skill - s1.get('gpt-6.1-sol')!.skill).toBeGreaterThan(s3.get('gpt-6.3-astra')!.skill - s3.get('gpt-6.1-sol')!.skill)
  })

  it('a model whose incremental cost-effectiveness reaches λ wins over the cheaper one', () => {
    // Two reviewers: b is $1 dearer and 0.30 better. Its ICER (0.30 per dollar) is above λ_opp (~0.165).
    const priors = [...PRIORS.filter((p) => p.metric !== 'review_recall' && p.metric !== 'review_precision'),
      row(['review'], 'claude-sonnet-5-5', 'review_recall', 30, 20), row(['review'], 'claude-sonnet-5-5', 'review_precision', 30, 20),
      row(['review'], 'gpt-6.1-sol', 'review_recall', 60, 20), row(['review'], 'gpt-6.1-sol', 'review_precision', 60, 20)]
    const p = chooseModel(base({ role: 'review', priors, costs: costs({ 'claude-sonnet-5-5': 0.5, 'gpt-6.1-sol': 1.5 }), writeCosts: WRITE_COSTS, tier: 2 }))
    if (!p.ok) throw new Error('no pick')
    const cheap = p.candidates.find((c) => c.modelId === 'claude-sonnet-5-5')!
    const icer = (p.mean - cheap.mean) / (p.cost.value - cheap.cost.value)
    expect(p.modelId).toBe('gpt-6.1-sol')
    expect(icer).toBeGreaterThanOrEqual(p.lambdaOpp)
  })

  it('V_tier comes from regressions: a high-harm tier raises it and can flip the pick to the higher-recall reviewer', () => {
    // Synthetic outcomes: tier-1 fixes came back far more often than the rest.
    const counts = { 1: { n: 200, harmed: 190 }, 2: { n: 400, harmed: 2 }, 3: { n: 400, harmed: 2 } }
    const v1 = tierValue(1, counts)
    expect(v1.source).toBe('regressions')
    expect(v1.n).toBe(200)
    // harm_all = 194/1000; shrunk harm_1 = (190 + 20·0.194)/220; V = 1 + (shrunk − all)/all.
    const all = 194 / 1000
    expect(v1.v).toBeCloseTo(1 + ((190 + 20 * all) / 220 - all) / all, 9)
    const plain = review(1)
    const weighted = chooseModel(base({ role: 'review', costs: REVIEW_COSTS, writeCosts: WRITE_COSTS, tier: 1, writerModel: 'claude-opus-5-5?effort=medium', value: v1.v }))
    expect(plain.ok && plain.modelId).not.toBe('gpt-6.3-astra')
    expect(weighted.ok && weighted.modelId).toBe('gpt-6.3-astra')
    // A low-harm tier is floored at 1: review is never worth less than plain quality.
    expect(tierValue(3, counts)).toEqual({ v: 1, n: 400, source: 'regressions' })
  })

  it('V_tier stays 1 with too few outcomes in the tier, or no harm at all', () => {
    expect(tierValue(1, { 1: { n: 29, harmed: 29 }, 3: { n: 500, harmed: 1 } })).toEqual({ v: 1, n: 29, source: 'too_few_outcomes' })
    expect(tierValue(2, {})).toEqual({ v: 1, n: 0, source: 'too_few_outcomes' })
    expect(tierValue(1, { 1: { n: 40, harmed: 0 }, 2: { n: 40, harmed: 0 } })).toEqual({ v: 1, n: 40, source: 'no_harm_observed' })
    // V = 1 is exactly the unweighted pick.
    const one = chooseModel(base({ role: 'review', costs: REVIEW_COSTS, writeCosts: WRITE_COSTS, tier: 1, writerModel: 'claude-opus-5-5?effort=medium', value: 1 }))
    expect(one.ok && one.modelId).toBe(review(1).ok && (review(1) as { modelId: string }).modelId)
  })

  it('never picks a reviewer of the writer family', () => {
    const p = chooseModel(base({ role: 'review', costs: REVIEW_COSTS, writeCosts: WRITE_COSTS, tier: 1, writerModel: 'gpt-6.1-terra' }))
    expect(p.ok && p.family).toBe('claude')
    expect(p.candidates.find((c) => c.modelId === 'gpt-6.3-astra')?.excluded).toBe('same family as the writer (gpt)')
  })
})

describe('spend-down pool hint and the cascade', () => {
  it("with spend-down's pool hint the optimiser picks within that pool", () => {
    const first = chooseModel(base({ poolHint: 'first' }))
    expect(first.ok && first.pool).toBe('first')
    expect(first.ok && ['grok-4.7', 'composer-2.5']).toContain(first.ok ? first.modelId : '')
    const other = chooseModel(base({ poolHint: 'other' }))
    expect(other.ok && other.pool).toBe('other')
  })

  it('after a failed write, only a stronger model is tried; with none left, the normal pick stands', () => {
    const p = chooseModel(base({ failedModels: ['gpt-6.1-terra?reasoning=medium'] }))
    expect(p.ok && p.modelId).not.toBe('gpt-6.1-terra')
    if (p.ok) expect(p.mean).toBeGreaterThan(p.candidates.find((c) => c.modelId === 'gpt-6.1-terra')!.mean)
    const top = chooseModel(base({ failedModels: ['gpt-6.3-astra'] }))
    expect(top.ok).toBe(true)
  })

  it('says why when nothing can be picked', () => {
    expect(chooseModel(base({ catalog: [] }))).toMatchObject({ ok: false, why: 'no listed model has evidence for this role' })
    expect(chooseModel(base({ accounts: [] }))).toMatchObject({ ok: false, why: 'no Cursor account may pay' })
    const atCap = chooseModel(base({ accounts: [{ keyId: 'k', usage: usage(97.5, 98.5), caps: { first: 97, other: 98 } }] }))
    expect(atCap.ok).toBe(false)
  })
})

describe('the plan step', () => {
  const arms = (ws: number, wf: number, os: number, of: number) => ({ withPlan: { successes: ws, failures: wf }, withoutPlan: { successes: os, failures: of } })

  it('is skipped when the sampled uplift does not pay for it', () => {
    // The kind's fixes ship as often with a plan as without (strong evidence), and the plan costs credit.
    for (let s = 1; s <= 20; s++) {
      const d = decidePlan(arms(300, 700, 300, 700), 0.165, 1.36, seededRandom(s))
      expect(d.run).toBe(false)
      expect(d.threshold).toBeCloseTo(0.165 * 1.36, 9)
    }
  })

  it('runs when a plan clearly lifts this kind of fix, and follows the app setting', () => {
    const d = decidePlan(arms(80, 20, 20, 80), 0.165, 1.36, seededRandom(3))
    expect(d.run).toBe(true)
    expect(decidePlan(arms(0, 0, 0, 0), 0.165, 1.36, seededRandom(1), 'off').run).toBe(false)
    expect(decidePlan(arms(0, 100, 100, 0), 0.165, 1.36, seededRandom(1), 'on').run).toBe(true)
  })
})

describe('pool pressure', () => {
  it('reads room, days left and pace; at cap and no reading as such', () => {
    const p = poolPressure(usage(76.2, 26.1, '2026-12-19T07:24:42Z'), 'first', 97, NOW)
    expect(p.state).toBe('ok')
    expect(p.headroom).toBeCloseTo(20.8, 6)
    expect(poolPressure(usage(97.5, 0), 'first', 97, NOW).state).toBe('at_cap')
    expect(poolPressure(null, 'first', 97, NOW).state).toBe('no_reading')
    expect(cycleStart('2026-12-19T07:24:42Z').toISOString()).toBe('2026-11-19T07:24:42.000Z')
  })
})
