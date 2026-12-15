/**
 * FILE: model-router.test.ts
 * PURPOSE: ADR 0140, the role router's math: the shadow price of credit at its extremes (credit
 *          that expires unused vs a pool that runs out early), Thompson picks with fixed seeds,
 *          the reviewer-family rule, the quality floor, and model specs checked against a
 *          GET /v1/models fixture (parameter names differ per model and are never assumed).
 */
import { describe, expect, it } from 'vitest'
import {
  benchmarkSkill,
  chooseModel,
  cycleStart,
  defaultVariantSpec,
  modelFamily,
  poolCosts,
  poolPressure,
  priorMeans,
  sampleBeta,
  seededRandom,
  seedOf,
  solveLambda,
  validateModelSpec,
  type RouterInput,
  type RouterPriorRow,
} from '../../supabase/functions/_shared/model-router.ts'
import type { CursorModelInfo } from '../../supabase/functions/_shared/cursor-cloud.ts'
import type { CursorUsage } from '../../supabase/functions/_shared/cursor-usage.ts'

// A slice of the live GET /v1/models answer (2026-12-15), shapes as Cursor sends them.
const CATALOG: CursorModelInfo[] = [
  { id: 'grok-4.7', parameters: [{ id: 'context', values: [{ value: '256k' }, { value: '500k' }] }, { id: 'reasoning_effort', values: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }, { value: 'xhigh' }] }, { id: 'fast', values: [{ value: 'false' }, { value: 'true' }] }], variants: [{ params: [{ id: 'context', value: '500k' }, { id: 'reasoning_effort', value: 'high' }, { id: 'fast', value: 'true' }], isDefault: true }] },
  { id: 'gpt-6.3-astra', parameters: [{ id: 'context', values: [{ value: '272k' }, { value: '1m' }] }, { id: 'reasoning', values: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }, { value: 'xhigh' }, { value: 'max' }] }, { id: 'fast', values: [{ value: 'false' }, { value: 'true' }] }], variants: [{ params: [{ id: 'context', value: '1m' }, { id: 'reasoning', value: 'high' }, { id: 'fast', value: 'false' }], isDefault: true }] },
  { id: 'claude-opus-5-5', parameters: [{ id: 'context', values: [{ value: '300k' }, { value: '1m' }] }, { id: 'effort', values: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }, { value: 'xhigh' }, { value: 'max' }] }], variants: [{ params: [{ id: 'context', value: '1m' }, { id: 'effort', value: 'medium' }], isDefault: true }] },
  { id: 'claude-sonnet-5-5', parameters: [{ id: 'reasoning_effort', values: [{ value: 'high' }] }], variants: [{ params: [{ id: 'reasoning_effort', value: 'high' }], isDefault: true }] },
  { id: 'gemini-4-neon', parameters: [{ id: 'reasoning_effort', values: [{ value: 'high' }] }], variants: [{ params: [{ id: 'reasoning_effort', value: 'high' }], isDefault: true }] },
  { id: 'composer-2.5', parameters: [{ id: 'fast', values: [{ value: 'false' }, { value: 'true' }] }], variants: [{ params: [{ id: 'fast', value: 'true' }], isDefault: true }] },
  { id: 'gpt-6.1-sol', parameters: [], variants: [] },
]

const row = (roles: RouterPriorRow['roles'], model_id: string | null, metric: string, value: number, weight: number | null = null): RouterPriorRow => ({
  roles, model_id, metric, value, weight, params: null, source: 'test', source_url: null, observed_on: '2026-12-15',
})

const PRIORS: RouterPriorRow[] = [
  row(['plan', 'write'], 'gpt-6.3-astra', 'cursorbench', 67.7),
  row(['plan', 'write'], 'gemini-4-neon', 'cursorbench', 65.4),
  row(['plan', 'write'], 'claude-opus-5-5', 'cursorbench', 58.1),
  row(['plan', 'write'], 'grok-4.7', 'cursorbench', 48.6),
  row(['plan', 'write'], 'composer-2.5', 'cursorbench', 27.7),
  row(['review'], 'gpt-6.3-astra', 'review_recall', 58.8, 6),
  row(['review'], 'gpt-6.3-astra', 'review_precision', 74.2, 6),
  row(['review'], 'claude-opus-5-5', 'review_recall', 29.8, 6),
  row(['review'], 'claude-opus-5-5', 'review_precision', 75.3, 6),
  row(['review'], 'claude-sonnet-5-5', 'review_recall', 26.9, 6),
  row(['review'], 'claude-sonnet-5-5', 'review_precision', 83.5, 6),
  row(['plan', 'write', 'review'], null, 'quality_floor_ratio', 0.5),
]

const FIRST_MODELS = ['default', 'composer-2.5', 'grok-4.7']
const NOW = new Date('2026-12-15T12:00:00Z')
const usage = (first: number, other: number, resetAt: string): CursorUsage => ({
  at: '2026-12-15T11:50:00Z', first, other, total: null, resetAt, onDemand: { enabled: false, spentCents: 0 }, firstModels: FIRST_MODELS, plan: null,
})

const base = (over: Partial<RouterInput> = {}): RouterInput => ({
  role: 'write',
  catalog: CATALOG,
  priors: PRIORS,
  outcomes: [],
  costs: new Map(),
  k: { first: null, other: null },
  accounts: [{ keyId: 'kenji', usage: usage(7.5, 1.7, '2026-12-21T10:03:41Z'), caps: { first: 97, other: 98 } }],
  now: NOW,
  seed: 42,
  ...over,
})

describe('model specs against the live catalog', () => {
  it('accepts each model with its own parameter names and refuses a borrowed one', () => {
    expect(validateModelSpec('gpt-6.3-astra?reasoning=xhigh', CATALOG)).toEqual({ ok: true, spec: 'gpt-6.3-astra?reasoning=xhigh', modelId: 'gpt-6.3-astra' })
    expect(validateModelSpec('claude-opus-5-5?effort=high&context=1m', CATALOG).ok).toBe(true)
    expect(validateModelSpec('grok-4.7?reasoning_effort=xhigh&context=500k', CATALOG).ok).toBe(true)
    // grok's name on gpt, gpt's on claude: refused, never passed to Cursor.
    expect(validateModelSpec('gpt-6.3-astra?reasoning_effort=high', CATALOG)).toEqual({ ok: false, why: 'gpt-6.3-astra takes no reasoning_effort' })
    expect(validateModelSpec('claude-opus-5-5?reasoning=high', CATALOG).ok).toBe(false)
    expect(validateModelSpec('grok-4.7?reasoning_effort=ultra', CATALOG)).toEqual({ ok: false, why: 'grok-4.7 reasoning_effort has no ultra' })
    expect(validateModelSpec('gpt-9-imaginary', CATALOG)).toEqual({ ok: false, why: 'Cursor does not list gpt-9-imaginary' })
    expect(validateModelSpec('grok-4.7?x', CATALOG).ok).toBe(false)
  })

  it("uses the variant Cursor marks as default when no params are given", () => {
    expect(defaultVariantSpec(CATALOG[0]!)).toBe('grok-4.7?context=500k&reasoning_effort=high&fast=true')
    expect(defaultVariantSpec(CATALOG[6]!)).toBe('gpt-6.1-sol')
  })

  it('names a family by its first token', () => {
    expect(modelFamily('gpt-6.3-astra?reasoning=high')).toBe('gpt')
    expect(modelFamily('gpt-6.1-sol')).toBe('gpt')
    expect(modelFamily('claude-sonnet-5-5')).toBe('claude')
    expect(modelFamily('cursor-grok-4.6-high')).toBe('grok')
    expect(modelFamily('composer-2.5')).toBe('composer')
  })
})

describe('quality priors', () => {
  it('reads CursorBench for plan and write, and F1 of recall and precision for review', () => {
    const w = benchmarkSkill('write', PRIORS)
    expect(w.get('gpt-6.3-astra')!.skill).toBeCloseTo(0.677)
    expect(w.has('claude-sonnet-5-5')).toBe(false)
    const r = benchmarkSkill('review', PRIORS)
    expect(r.get('gpt-6.3-astra')!.skill).toBeCloseTo((2 * 0.742 * 0.588) / (0.742 + 0.588), 6)
    expect(r.get('claude-sonnet-5-5')!.weight).toBe(6)
  })

  it('keeps the benchmark order but takes the level from our own outcomes', () => {
    const skills = benchmarkSkill('write', PRIORS)
    const { means: raw } = priorMeans(skills, [])
    expect(raw.get('gpt-6.3-astra')).toBeCloseTo(0.677)
    // 36 grok runs with 1 success: our level is far below CursorBench's.
    const { means, scale } = priorMeans(skills, [{ role: 'write', model_id: 'grok-4.7', successes: 1, failures: 35 }])
    expect(scale).toBeCloseTo((2 / 38) / 0.486, 6)
    expect(means.get('gpt-6.3-astra')!).toBeCloseTo(0.677 * scale, 6)
    expect(means.get('gpt-6.3-astra')! > means.get('grok-4.7')!).toBe(true)
    // Fewer than 10 outcomes: no rescale.
    expect(priorMeans(skills, [{ role: 'write', model_id: 'grok-4.7', successes: 1, failures: 3 }]).scale).toBe(1)
  })

  it('draws the same Beta sample for the same seed, and its mean converges', () => {
    const a = sampleBeta(3, 7, seededRandom(1))
    const b = sampleBeta(3, 7, seededRandom(1))
    expect(a).toBe(b)
    const rand = seededRandom(7)
    let sum = 0
    for (let i = 0; i < 4000; i++) sum += sampleBeta(3, 7, rand)
    expect(sum / 4000).toBeCloseTo(0.3, 1)
    // Small shapes (below 1) still land in [0, 1].
    const x = sampleBeta(0.2, 0.4, seededRandom(3))
    expect(x).toBeGreaterThanOrEqual(0)
    expect(x).toBeLessThanOrEqual(1)
  })
})

describe('the shadow price of credit', () => {
  it('is 0 when the pool will reach its reset with credit unused', () => {
    // kensaurus "Cursor models" on 2026-12-15: 76.2% used, reset 12-19, cap 97.
    const p = poolPressure(usage(76.2, 26.1, '2026-12-19T07:24:42Z'), 'first', 97, NOW)
    expect(p.state).toBe('ok')
    expect(p.rho).toBeLessThan(1)
    expect(solveLambda([{ mean: 0.6, cost: 4 }, { mean: 0.3, cost: 1 }], p.rho)).toBe(0)
  })

  it('rises when the pool would hit its cap early, until the pick costs its share', () => {
    // 90% used 10 days into the cycle with 20 days left: far over pace.
    const p = poolPressure(usage(90, 0, '2027-01-05T12:00:00Z'), 'first', 97, NOW)
    expect(p.rho).toBeGreaterThan(10)
    const cands = [{ mean: 0.6, cost: 4 }, { mean: 0.5, cost: 2 }, { mean: 0.3, cost: 1 }]
    // rho 2: spend half of 4 → the 2-cost model; λ is the breakpoint between the first two.
    expect(solveLambda(cands, 2)).toBeCloseTo((0.6 - 0.5) / (4 - 2), 9)
    // rho 4: only the cheapest fits.
    expect(solveLambda(cands, 4)).toBeCloseTo((0.5 - 0.3) / (2 - 1), 9)
    // Over-subscribed past the cheapest: no quality draw in [0, 1] may pay for the smallest gap (1).
    expect(solveLambda(cands, 100)).toBeCloseTo(1, 9)
    // A single known cost leaves nothing to trade: λ 0.
    expect(solveLambda([{ mean: 0.6, cost: 4 }], 100)).toBe(0)
    // Unknown costs give no price: λ stays 0 and the caller decides.
    expect(solveLambda([{ mean: 0.6, cost: null }], 5)).toBe(0)
  })

  it('reads at cap and no reading as such', () => {
    expect(poolPressure(usage(97.5, 0, '2026-12-21T00:00:00Z'), 'first', 97, NOW).state).toBe('at_cap')
    expect(poolPressure(null, 'first', 97, NOW).state).toBe('no_reading')
    expect(cycleStart('2026-12-19T07:24:42Z').toISOString()).toBe('2026-11-19T07:24:42.000Z')
  })

  it('keeps one cost unit per pool: percent with k, dollars without, never mixed', () => {
    const inputs = new Map([
      ['a', { usd: 2, measured: { pct: 0.5, runs: 3 } }],
      ['b', { usd: null, measured: { pct: 0.2, runs: 2 } }],
      ['c', { usd: 1, measured: null }],
    ])
    const pct = poolCosts(inputs, 0.1)
    expect(pct.get('a')).toEqual({ value: (3 * 0.2 + 3 * 0.5) / 6, unit: 'pct', source: 'blend' })
    expect(pct.get('b')).toEqual({ value: 0.2, unit: 'pct', source: 'measured' })
    expect(pct.get('c')).toEqual({ value: 0.1, unit: 'pct', source: 'list_price' })
    const usd = poolCosts(inputs, null)
    expect(usd.get('b')).toEqual({ value: null, unit: 'usd', source: 'unknown' })
    expect(usd.get('c')).toEqual({ value: 1, unit: 'usd', source: 'list_price' })
  })
})

describe('chooseModel', () => {
  it('picks for quality when credit expires unused, and the same seed picks the same model', () => {
    const a = chooseModel(base())
    const b = chooseModel(base())
    expect(a.ok && b.ok).toBe(true)
    if (!a.ok || !b.ok) return
    expect(a.spec).toBe(b.spec)
    expect(a.lambda).toBe(0)
    // composer (27.7) is under half the best mean: left out by the floor.
    expect(a.candidates.find((c) => c.modelId === 'composer-2.5')?.excluded).toBe('below the quality floor')
    expect(['gpt-6.3-astra', 'gemini-4-neon', 'claude-opus-5-5', 'grok-4.7']).toContain(a.modelId)
  })

  it('explores: different seeds can pick different models while the evidence is thin', () => {
    const picks = new Set<string>()
    for (let s = 1; s <= 60; s++) {
      const p = chooseModel(base({ seed: s }))
      if (p.ok) picks.add(p.modelId)
    }
    expect(picks.size).toBeGreaterThan(1)
  })

  it('exploits: a model that keeps failing here stops being picked', () => {
    const outcomes = [
      { role: 'write' as const, model_id: 'gpt-6.3-astra', successes: 0, failures: 60 },
      { role: 'write' as const, model_id: 'gemini-4-neon', successes: 0, failures: 60 },
      { role: 'write' as const, model_id: 'claude-opus-5-5', successes: 30, failures: 30 },
      { role: 'write' as const, model_id: 'grok-4.7', successes: 0, failures: 60 },
    ]
    for (let s = 1; s <= 20; s++) {
      const p = chooseModel(base({ seed: s, outcomes }))
      expect(p.ok && p.modelId).toBe('claude-opus-5-5')
    }
  })

  it('never picks a reviewer of the writer family', () => {
    for (let s = 1; s <= 30; s++) {
      const p = chooseModel(base({ role: 'review', writerModel: 'gpt-6.3-astra?reasoning=high', seed: s }))
      expect(p.ok).toBe(true)
      if (!p.ok) continue
      expect(p.family).not.toBe('gpt')
      expect(p.candidates.find((c) => c.modelId === 'gpt-6.3-astra')?.excluded).toBe('same family as the writer (gpt)')
    }
    const claudeWriter = chooseModel(base({ role: 'review', writerModel: 'claude-opus-5-5?effort=medium' }))
    expect(claudeWriter.ok && claudeWriter.modelId).toBe('gpt-6.3-astra')
  })

  it('makes cheaper models win when a pool runs out early', () => {
    // Other pool far over pace; first pool (grok, composer) has room.
    const scarce: RouterInput['accounts'] = [{ keyId: 'k', usage: usage(10, 90, '2027-01-05T12:00:00Z'), caps: { first: 97, other: 98 } }]
    const costs = new Map([
      ['gpt-6.3-astra', { usd: 4.2, measured: null }],
      ['gemini-4-neon', { usd: 3, measured: null }],
      ['claude-opus-5-5', { usd: 0.7, measured: null }],
      ['grok-4.7', { usd: null, measured: null }],
    ])
    const outcomes = [{ role: 'write' as const, model_id: 'grok-4.7', successes: 0, failures: 200 }]
    const p = chooseModel(base({ accounts: scarce, costs, outcomes, seed: 5 }))
    expect(p.ok).toBe(true)
    if (!p.ok) return
    const astra = p.candidates.find((c) => c.modelId === 'gpt-6.3-astra')!
    expect(astra.lambda).toBeGreaterThan(0)
    expect(p.modelId).toBe('claude-opus-5-5')
    expect(p.lambda).toBeGreaterThan(0)
  })

  it('leaves out an unknown cost while credit is scarce, and an account at its cap', () => {
    const atCap: RouterInput['accounts'] = [{ keyId: 'k', usage: usage(97.5, 98.5, '2027-01-05T12:00:00Z'), caps: { first: 97, other: 98 } }]
    const p = chooseModel(base({ accounts: atCap }))
    expect(p.ok).toBe(false)
    const scarce: RouterInput['accounts'] = [{ keyId: 'k', usage: usage(10, 90, '2027-01-05T12:00:00Z'), caps: { first: 97, other: 98 } }]
    const q = chooseModel(base({ accounts: scarce, costs: new Map([['claude-opus-5-5', { usd: 0.7, measured: null }]]) }))
    expect(q.ok).toBe(true)
    if (!q.ok) return
    expect(q.candidates.find((c) => c.modelId === 'gemini-4-neon')?.excluded).toBe('cost unknown while credit is scarce')
  })

  it('takes the account where the model scores best', () => {
    const accounts: RouterInput['accounts'] = [
      { keyId: 'full', usage: usage(97.5, 98.5, '2026-12-19T00:00:00Z'), caps: { first: 97, other: 98 } },
      { keyId: 'room', usage: usage(7, 2, '2026-12-21T00:00:00Z'), caps: { first: 97, other: 98 } },
    ]
    const p = chooseModel(base({ accounts }))
    expect(p.ok && p.keyId).toBe('room')
  })

  it('says why when nothing can be picked', () => {
    expect(chooseModel(base({ catalog: [] }))).toMatchObject({ ok: false, why: 'no listed model has evidence for this role' })
    expect(chooseModel(base({ accounts: [] }))).toMatchObject({ ok: false, why: 'no Cursor account may pay' })
  })

  it('seeds from text deterministically', () => {
    expect(seedOf('attempt-1:plan')).toBe(seedOf('attempt-1:plan'))
    expect(seedOf('attempt-1:plan')).not.toBe(seedOf('attempt-1:write'))
  })
})
