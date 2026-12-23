// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * FILE: packages/server/supabase/functions/_shared/model-router.ts
 * PURPOSE: Which Cursor model plans, writes and reviews one fix, and whether a fix is planned at
 *          all (ADR 0140, amended 2026-12-15: a budgeted optimum, never "the best model because
 *          credit is free"). Nothing here names a model: candidates are the live GET /v1/models
 *          list, quality is stored benchmark evidence plus our own outcomes, cost is the price
 *          catalog or the meter.
 *
 *          The problem is a bandit with knapsacks (Badanidiyuru, Kleinberg, Slivkins 2013,
 *          arXiv:1305.2545): each step picks a model with an unknown success rate and a known cost
 *          from a finite credit budget. Its near-optimal policy is the Lagrangian one:
 *
 *            pick argmax_m  θ_m − λ·c_m      θ_m ~ Beta(α_m, β_m) (Thompson sampling)
 *
 *            λ_opp   the opportunity cost of credit: unused credit rolls over, so a unit of it is
 *                    worth what it buys at the best value for money among the writer candidates,
 *                    max_m p̂_m / c_m. Never 0. A pricier model wins only when its incremental
 *                    cost-effectiveness (p_m − p_e)/(c_m − c_e) reaches λ (the ICER threshold rule).
 *            λ_pace  dual (mirror) descent pacing per pool (Balseiro & Gur 2019; arXiv:2002.10421,
 *                    arXiv:2011.10124): μ ← max(0, μ + η·(c_t/ρ − 1)) after each run's measured
 *                    spend c_t against the pool's share per run ρ; λ_pace = λ_opp·μ. It only raises
 *                    the price when spend runs ahead of the pool's room.
 *            λ       max(λ_opp, λ_pace) for the pool the model bills.
 *
 *          Before the pick: dominated candidates (no better and no cheaper than another) are
 *          dropped (Pareto pruning); an unpriced model is priced at the dearest known cost for the
 *          role and pool (never free); after a failed write on the same report only stronger
 *          models are tried (a cascade: cheap first, FrugalGPT arXiv:2305.05176, RouteLLM
 *          arXiv:2406.18665). The plan step is its own bandit per kind of report: it runs only
 *          when the sampled uplift θ_plan − θ_noplan exceeds λ·c_plan.
 *
 *          Pure: no Deno globals, no npm: specifiers, seeded randomness, so vitest runs it.
 */

import { parseCursorModelSpec, type CursorModelInfo } from './cursor-cloud.ts'
import { poolForModel, type CursorPool, type CursorUsage } from './cursor-usage.ts'
import { compareVersions, isLaterOnLine, parseModelLine } from './model-line.ts'
import { poolPressure } from './model-router-pacing.ts'

export { cycleStart, paceStep, poolPressure, targetSpendPerRun, type PoolPressure } from './model-router-pacing.ts'

export const FIX_ROLES = ['plan', 'write', 'review'] as const
export type FixRole = (typeof FIX_ROLES)[number]
export const isFixRole = (v: unknown): v is FixRole => typeof v === 'string' && (FIX_ROLES as readonly string[]).includes(v)

/** How much a change could hurt (quality-gate.ts riskSeverity): 1 sign-in, payments, data, server; 2 deps, CI, deploy; 3 the rest. */
export type RiskTier = 1 | 2 | 3

/** One row of model_router_priors: evidence as published, with where and when. */
export interface RouterPriorRow {
  roles: FixRole[]
  /** Cursor model id the row is about; null for a role-wide row (tokens, floor, F-beta). */
  model_id: string | null
  metric: string
  value: number
  /** Pseudo-count the row is worth against our own outcomes (clamped to [1, 20]). */
  weight: number | null
  /** Optional query-form params (`reasoning=high`), validated against /v1/models before use. */
  params: string | null
  source: string
  source_url: string | null
  observed_on: string
  /** Set on a copied row: the earlier release of the same line the evidence is about (inheritPriors). */
  inherited_from?: string
}

/** Our own outcomes for one (role, model id): wins and losses in the window. */
export interface RoleOutcome {
  role: FixRole
  model_id: string
  successes: number
  failures: number
}

/** Measured meter cost for one (role, model id): percent of its pool per run. */
export interface MeasuredCost {
  role: FixRole
  model_id: string
  pool: CursorPool
  runs: number
  pct_per_run: number
}

export const PRIOR_WEIGHT_MIN = 1
export const PRIOR_WEIGHT_MAX = 20
const DEFAULT_PRIOR_WEIGHT = 5
/** Pseudo-runs the list-price prior is worth against measured meter cost. */
export const COST_PRIOR_RUNS = 3
/** Our outcomes needed before the benchmark is rescaled to our own success rate. */
export const RESCALE_MIN_OUTCOMES = 10

// ─────────────────────────────────────────────────────────────────────────────
// Models: family, default variant, validated params
// ─────────────────────────────────────────────────────────────────────────────

/** The model's family for the independence rule: `gpt-6.3-astra` → gpt, `cursor-grok-4.6` → grok. */
export function modelFamily(spec: string | null | undefined): string {
  const id = (spec ?? '').split('?')[0]!.trim().toLowerCase().replace(/^cursor-/, '')
  const head = id.split(/[-._\d]/)[0] ?? ''
  return head || id
}

/** The base id of a saved spec (`grok-4.7?reasoning_effort=xhigh` → `grok-4.7`). */
export function modelIdOf(spec: string | null | undefined): string {
  return (spec ?? '').split('?')[0]!.trim().toLowerCase()
}

function findModel(catalog: readonly CursorModelInfo[], id: string): CursorModelInfo | undefined {
  const want = id.toLowerCase()
  return catalog.find((m) => m.id.toLowerCase() === want || (m.aliases ?? []).some((a) => a.toLowerCase() === want))
}

export type SpecCheck = { ok: true; spec: string; modelId: string } | { ok: false; why: string }

/**
 * A model spec checked against the live catalog: the id must be listed and every param must be one
 * that model takes, with a value it lists. Parameter names differ per model (gpt-* `reasoning`,
 * claude `effort`, grok-4.7 `reasoning_effort`), so nothing here knows any of them.
 */
export function validateModelSpec(raw: string, catalog: readonly CursorModelInfo[]): SpecCheck {
  const parsed = parseCursorModelSpec(raw)
  if (!parsed) return { ok: false, why: 'not a model id with plain params' }
  const model = findModel(catalog, parsed.id)
  if (!model) return { ok: false, why: `Cursor does not list ${parsed.id}` }
  for (const p of parsed.params) {
    const def = (model.parameters ?? []).find((d) => d.id === p.id)
    if (!def) return { ok: false, why: `${model.id} takes no ${p.id}` }
    if (!def.values.some((v) => v.value === p.value)) return { ok: false, why: `${model.id} ${p.id} has no ${p.value}` }
  }
  const query = parsed.params.map((p) => `${p.id}=${p.value}`).join('&')
  return { ok: true, spec: query ? `${model.id}?${query}` : model.id, modelId: model.id }
}

/** The spec Cursor marks as the model's default variant (its own params), or the bare id. */
export function defaultVariantSpec(model: CursorModelInfo): string {
  const v = (model.variants ?? []).find((x) => x.isDefault)
  const query = (v?.params ?? []).map((p) => `${p.id}=${p.value}`).join('&')
  return query ? `${model.id}?${query}` : model.id
}

// ─────────────────────────────────────────────────────────────────────────────
// Quality: benchmark skill → Beta prior → posterior → Thompson sample
// ─────────────────────────────────────────────────────────────────────────────

const latest = (rows: RouterPriorRow[]) => [...rows].sort((a, b) => b.observed_on.localeCompare(a.observed_on))[0]

/**
 * The review's F-beta for a risk tier, from the stored role-wide rows (`review_fbeta_tier<n>`):
 * β > 1 counts recall β times over precision (a missed defect in payments costs more than a false
 * alarm), β < 1 the reverse. Without a row: F1.
 */
export function reviewBeta(priors: readonly RouterPriorRow[], tier: RiskTier | null | undefined): number {
  const row = latest(priors.filter((p) => p.model_id === null && p.metric === `review_fbeta_tier${tier ?? 3}`))
  return row && row.value > 0 ? row.value : 1
}

/**
 * A role's benchmark skill per model, in [0, 1]: plan and write read CursorBench (solved share of
 * tasks); review reads the code-review bench as F-beta of recall and precision, β by the change's
 * risk tier. The newest observation of each metric wins.
 */
export function benchmarkSkill(
  role: FixRole,
  priors: readonly RouterPriorRow[],
  tier: RiskTier | null = null,
): Map<string, { skill: number; weight: number; rows: RouterPriorRow[] }> {
  const out = new Map<string, { skill: number; weight: number; rows: RouterPriorRow[] }>()
  const forRole = priors.filter((p) => p.model_id && p.roles.includes(role))
  const ids = [...new Set(forRole.map((p) => p.model_id!.toLowerCase()))]
  const b2 = reviewBeta(priors, tier) ** 2
  for (const id of ids) {
    const rows = forRole.filter((p) => p.model_id!.toLowerCase() === id)
    const clampW = (w: number | null) => Math.min(PRIOR_WEIGHT_MAX, Math.max(PRIOR_WEIGHT_MIN, w ?? DEFAULT_PRIOR_WEIGHT))
    if (role === 'review') {
      const r = latest(rows.filter((x) => x.metric === 'review_recall'))
      const p = latest(rows.filter((x) => x.metric === 'review_precision'))
      if (!r || !p) continue
      const R = r.value / 100
      const P = p.value / 100
      if (!(R > 0 && P > 0)) continue
      out.set(id, { skill: ((1 + b2) * P * R) / (b2 * P + R), weight: clampW(Math.max(r.weight ?? 0, p.weight ?? 0) || null), rows: [r, p] })
    } else {
      const b = latest(rows.filter((x) => x.metric === 'cursorbench'))
      if (!b || !(b.value > 0)) continue
      out.set(id, { skill: Math.min(1, b.value / 100), weight: clampW(b.weight), rows: [b] })
    }
  }
  return out
}

/** The largest context a model offers in Cursor's list (`1m`, `300k`), or null when it lists none. */
function largestContext(info: CursorModelInfo): number | null {
  const sizes = ((info.parameters ?? []).find((p) => p.id === 'context')?.values ?? []).map((v) => {
    const m = /^(\d+(?:\.\d+)?)([km])$/i.exec(v.value)
    return m ? Number(m[1]) * (m[2]!.toLowerCase() === 'm' ? 1_000_000 : 1_000) : 0
  })
  return sizes.length ? Math.max(...sizes) || null : null
}

/**
 * The stored evidence, plus a copy for each listed model that has none of its own for a role and is a
 * later release of a line that does (model-line.ts), so a new release is tried without anyone typing
 * a row. A copy carries the least weight, so our own outcomes replace it within a few runs, and no
 * params: the new model runs its own default variant. `noDearerThan` asks the price list; a dearer or
 * unpriced model, or one with a smaller context, inherits nothing.
 */
export async function inheritPriors(
  priors: readonly RouterPriorRow[],
  catalog: readonly CursorModelInfo[],
  noDearerThan: (next: string, prev: string) => Promise<boolean>,
): Promise<RouterPriorRow[]> {
  const wanted: Array<{ role: FixRole; id: string; prev: string }> = []
  for (const role of FIX_ROLES) {
    const known = [...benchmarkSkill(role, priors).keys()]
    for (const info of catalog) {
      const id = info.id.toLowerCase()
      if (known.includes(id)) continue
      const prev = known
        .filter((k) => isLaterOnLine(id, k))
        .sort((a, b) => compareVersions(parseModelLine(b)!.version, parseModelLine(a)!.version))[0]
      if (!prev) continue
      const before = findModel(catalog, prev)
      const [had, has] = [before ? largestContext(before) : null, largestContext(info)]
      if (had === null || has === null || has >= had) wanted.push({ role, id, prev })
    }
  }
  // Each pair is asked once, all together: a price list that hangs costs one wait, not one per role and model.
  const asked = new Map<string, Promise<boolean>>()
  for (const { id, prev } of wanted) {
    const pair = `${id} ${prev}`
    if (!asked.has(pair)) asked.set(pair, noDearerThan(id, prev))
  }
  const copies: RouterPriorRow[] = []
  for (const { role, id, prev } of wanted) {
    if (!(await asked.get(`${id} ${prev}`))) continue
    for (const p of priors) {
      if (p.model_id?.toLowerCase() !== prev || !p.roles.includes(role)) continue
      copies.push({ ...p, roles: [role], model_id: id, weight: PRIOR_WEIGHT_MIN, params: null, inherited_from: prev })
    }
  }
  return [...priors, ...copies]
}

/**
 * Prior means on our own scale. A benchmark ranks models; it does not say how often a fix ships
 * here. Once at least RESCALE_MIN_OUTCOMES of our own outcomes exist for the role, every skill is
 * multiplied by (our smoothed success rate) / (the outcome-weighted mean skill of the models that
 * produced them): the benchmark keeps the order, our data sets the level. Clamped to [0.0001, 0.995].
 */
export function priorMeans(
  skills: Map<string, { skill: number; weight: number }>,
  outcomes: readonly RoleOutcome[],
): { means: Map<string, number>; scale: number } {
  let n = 0
  let wins = 0
  let skillSum = 0
  for (const o of outcomes) {
    const s = skills.get(o.model_id.toLowerCase())
    if (!s) continue
    const k = o.successes + o.failures
    n += k
    wins += o.successes
    skillSum += k * s.skill
  }
  const scale = n >= RESCALE_MIN_OUTCOMES && skillSum > 0 ? (wins + 1) / (n + 2) / (skillSum / n) : 1
  const means = new Map<string, number>()
  for (const [id, s] of skills) means.set(id, Math.min(0.995, Math.max(0.0001, s.skill * scale)))
  return { means, scale }
}

/** Seeded PRNG (mulberry32): the same seed draws the same samples, so tests pin picks. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function normal(rand: () => number): number {
  // Box–Muller; u1 is kept away from 0.
  const u1 = Math.max(rand(), 1e-12)
  const u2 = rand()
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2)
}

/** Gamma(shape, 1) by Marsaglia–Tsang; shape < 1 by the boost x·U^(1/shape). */
function gamma(shape: number, rand: () => number): number {
  if (shape < 1) return gamma(shape + 1, rand) * Math.pow(Math.max(rand(), 1e-12), 1 / shape)
  const d = shape - 1 / 3
  const c = 1 / Math.sqrt(9 * d)
  for (;;) {
    let x: number
    let v: number
    do {
      x = normal(rand)
      v = 1 + c * x
    } while (v <= 0)
    v = v * v * v
    const u = rand()
    if (u < 1 - 0.0331 * x * x * x * x) return d * v
    if (Math.log(Math.max(u, 1e-300)) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v
  }
}

/** One draw from Beta(α, β). */
export function sampleBeta(alpha: number, beta: number, rand: () => number): number {
  const x = gamma(alpha, rand)
  const y = gamma(beta, rand)
  return x + y > 0 ? x / (x + y) : 0.5
}

function logGamma(x: number): number {
  // Lanczos (g = 7, n = 9).
  const c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7]
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - logGamma(1 - x)
  x -= 1
  let a = c[0]!
  const t = x + 7.5
  for (let i = 1; i < 9; i++) a += c[i]! / (x + i)
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a)
}

/** Continued fraction for the incomplete beta (Numerical Recipes betacf). */
function betacf(a: number, b: number, x: number): number {
  const FPMIN = 1e-300
  let c = 1
  let d = 1 - ((a + b) * x) / (a + 1)
  if (Math.abs(d) < FPMIN) d = FPMIN
  d = 1 / d
  let h = d
  for (let m = 1; m <= 300; m++) {
    const m2 = 2 * m
    let aa = (m * (b - m) * x) / ((a + m2 - 1) * (a + m2))
    d = 1 + aa * d
    if (Math.abs(d) < FPMIN) d = FPMIN
    c = 1 + aa / c
    if (Math.abs(c) < FPMIN) c = FPMIN
    d = 1 / d
    h *= d * c
    aa = (-(a + m) * (a + b + m) * x) / ((a + m2) * (a + m2 + 1))
    d = 1 + aa * d
    if (Math.abs(d) < FPMIN) d = FPMIN
    c = 1 + aa / c
    if (Math.abs(c) < FPMIN) c = FPMIN
    d = 1 / d
    const del = d * c
    h *= del
    if (Math.abs(del - 1) < 3e-14) break
  }
  return h
}

/** Regularized incomplete beta I_x(a, b): the Beta(a, b) CDF at x. */
export function betaCdf(x: number, a: number, b: number): number {
  if (x <= 0) return 0
  if (x >= 1) return 1
  const bt = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x))
  return x < (a + 1) / (a + b + 2) ? (bt * betacf(a, b, x)) / a : 1 - (bt * betacf(b, a, 1 - x)) / b
}

/** The q-quantile of Beta(a, b), by bisection on its CDF. */
export function betaQuantile(q: number, a: number, b: number): number {
  let lo = 0
  let hi = 1
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2
    if (betaCdf(mid, a, b) < q) lo = mid
    else hi = mid
  }
  return (lo + hi) / 2
}

/** The posterior's 90% equal-tailed interval. */
export function interval90(alpha: number, beta: number): [number, number] {
  return [betaQuantile(0.05, alpha, beta), betaQuantile(0.95, alpha, beta)]
}

// ─────────────────────────────────────────────────────────────────────────────
// Cost per run (list-price dollars; measured meter share converted by k)
// ─────────────────────────────────────────────────────────────────────────────

export interface CostInput {
  /** List-price dollars per run from the catalog or a source row; null when unpriced. */
  usd: number | null
  /** The earlier release `usd` is copied from, when it is not this model's own figure (inheritPriors). */
  usdFrom?: string
  /** Measured percent of the pool per run, and over how many runs. */
  measured: { pct: number; runs: number } | null
}

/** A pool's cost unit: its own percent once any routed run on it has been metered, else list-price dollars. */
export type CostUnit = 'pct' | 'usd'

export interface CostEstimate {
  value: number
  unit: CostUnit
  source: 'measured' | 'blend' | 'list_price' | 'estimated'
  /** The earlier release whose per-run figure is in `value`. */
  inheritedFrom?: string
}

/**
 * One model's cost per run in its pool's unit, or null when nothing prices it in that unit. In
 * percent: the measured mean, blended with the list price converted by k (pool percent per dollar,
 * fitted from runs that have both) when k exists. In dollars: the list price, or the measured cost
 * converted by k.
 */
export function costIn(c: CostInput, unit: CostUnit, k: number | null): CostEstimate | null {
  const hasK = k !== null && k > 0
  const meas = c.measured && c.measured.runs > 0 ? c.measured : null
  const from = c.usdFrom ? { inheritedFrom: c.usdFrom } : {}
  const blend = (prior: number, m: number) => (COST_PRIOR_RUNS * prior + meas!.runs * m) / (COST_PRIOR_RUNS + meas!.runs)
  if (unit === 'pct') {
    if (meas && c.usd !== null && hasK) return { value: blend(c.usd * k!, meas.pct), unit, source: 'blend', ...from }
    if (meas) return { value: meas.pct, unit, source: 'measured' }
    if (c.usd !== null && c.usd > 0 && hasK) return { value: c.usd * k!, unit, source: 'list_price', ...from }
    return null
  }
  if (meas && hasK && c.usd !== null) return { value: blend(c.usd, meas.pct / k!), unit, source: 'blend', ...from }
  if (meas && hasK) return { value: meas.pct / k!, unit, source: 'measured' }
  if (c.usd !== null && c.usd > 0) return { value: c.usd, unit, source: 'list_price', ...from }
  return null
}

/** @deprecated-free alias for dollars, kept for the console preview and tests. */
export function knownCost(c: CostInput, k: number | null): CostEstimate | null {
  return costIn(c, 'usd', k)
}

/**
 * Costs for one pool's candidates, an unpriced model never free: it takes the dearest known cost on
 * its pool; with nothing priced on the pool every candidate costs the same (1, "estimated"), so
 * quality and the pool's own price decide. Each pool is in its own unit, so pools are never mixed.
 */
export function pessimisticCosts(cands: ReadonlyArray<{ id: string; pool: CursorPool; cost: CostEstimate | null }>, units?: Record<CursorPool, CostUnit>): Map<string, CostEstimate> {
  const out = new Map<string, CostEstimate>()
  for (const c of cands) {
    if (c.cost) {
      out.set(c.id, c.cost)
      continue
    }
    const same = cands.filter((k) => k.pool === c.pool && k.cost !== null)
    const unit = units?.[c.pool] ?? same[0]?.cost?.unit ?? 'usd'
    out.set(c.id, { value: same.length ? Math.max(...same.map((k) => k.cost!.value)) : 1, unit, source: 'estimated' })
  }
  return out
}

/**
 * Outcomes of its own, in one role, after which a model on inherited evidence is judged like any
 * other. Until then neither the quality floor nor its line's earlier releases can shut it out: with
 * one, a good model that fails first is out for good. Its own results already lower its draws.
 */
export const INHERITED_TRIAL_OUTCOMES = 5

/**
 * Pareto pruning: the ids no other candidate beats on both quality and cost (ties are kept). A model
 * on inherited evidence with fewer than INHERITED_TRIAL_OUTCOMES results (`onTrial`) beats nobody, and
 * no earlier release of its line beats it: they share one benchmark, and a new model that could never
 * run would never get a result of its own.
 */
export function paretoFront<T extends { id: string; mean: number; cost: number; onTrial?: boolean }>(cands: readonly T[]): Set<string> {
  const keep = new Set<string>()
  for (const a of cands) {
    const dominated = cands.some((b) => b.id !== a.id && !b.onTrial && !(a.onTrial && isLaterOnLine(a.id, b.id)) && b.mean >= a.mean && b.cost <= a.cost && (b.mean > a.mean || b.cost < a.cost))
    if (!dominated) keep.add(a.id)
  }
  return keep
}

/** The opportunity cost of credit: the most quality a dollar buys, max p̂/c. Positive by construction. */
export function opportunityPrice(cands: ReadonlyArray<{ mean: number; cost: number }>): number {
  const ratios = cands.filter((c) => c.cost > 0 && c.mean > 0).map((c) => c.mean / c.cost)
  return ratios.length ? Math.max(...ratios) : Number.MIN_VALUE
}

// ─────────────────────────────────────────────────────────────────────────────
// The pick
// ─────────────────────────────────────────────────────────────────────────────

export interface RouterAccount {
  keyId: string
  usage: CursorUsage | null
  caps: { first: number; other: number }
  /** Pacing multiplier μ per pool (model_router_pacing); absent = 0. */
  pacing?: { first?: number; other?: number }
}

export interface RouterInput {
  role: FixRole
  catalog: readonly CursorModelInfo[]
  priors: readonly RouterPriorRow[]
  outcomes: readonly RoleOutcome[]
  /** Per model id, for this role: list-price dollars per run and measured meter cost. */
  costs: ReadonlyMap<string, CostInput>
  /** Per model id, for the writer role (λ_opp is the writer's value for money). Defaults to `costs`. */
  writeCosts?: ReadonlyMap<string, CostInput>
  /** Pool percent per list-price dollar, per pool; null until runs with both exist. */
  k: { first: number | null; other: number | null }
  /** Each pool's cost unit (percent once metered, else dollars). Default dollars. */
  units?: Record<CursorPool, CostUnit>
  /** The accounts that may pay, best first. One account when a person named the payer. */
  accounts: readonly RouterAccount[]
  /** The writer's model, for review: a reviewer of the same family is never picked. */
  writerModel?: string | null
  /** The change's risk tier, for review (β of its F-beta). */
  tier?: RiskTier | null
  /**
   * Review: what a correct verdict is worth on this tier, against plain quality (tierValue below).
   * It multiplies the sampled quality before λ·cost is taken off. Default 1.
   */
  value?: number | null
  /** Only models that bill this pool (spend-down's hint; an audit's pool furthest behind pace). */
  poolHint?: CursorPool | null
  /**
   * Never a model of this family (any role): a verification of another model's answer must come from
   * a different family, like a review from the writer's. No candidate outside it: no pick, with that reason.
   */
  avoidFamily?: string | null
  /** Models that already failed this report: only stronger models are tried (the cascade). */
  failedModels?: readonly string[]
  now: Date
  seed: number
  /** 'mean' scores on posterior means (tests and the console preview); default Thompson. */
  draw?: 'thompson' | 'mean'
}

export interface RouterCandidate {
  modelId: string
  spec: string
  family: string
  pool: CursorPool
  keyId: string
  alpha: number
  beta: number
  mean: number
  ci: [number, number]
  sample: number
  cost: CostEstimate
  lambda: number
  lambdaOpp: number
  lambdaPace: number
  score: number
  /** The earlier release its benchmark evidence is copied from (inheritPriors). */
  inheritedFrom?: string
  excluded?: string
}

export type RouterPick =
  | ({ ok: true; role: FixRole; scale: number; candidates: RouterCandidate[] } & Omit<RouterCandidate, 'excluded'>)
  | { ok: false; role: FixRole; why: string; candidates: RouterCandidate[] }

const roleFloor = (role: FixRole, priors: readonly RouterPriorRow[]): number => {
  const row = latest(priors.filter((p) => p.metric === 'quality_floor_ratio' && p.model_id === null && p.roles.includes(role)))
  return row ? Math.min(1, Math.max(0, row.value)) : 0
}

interface Posterior {
  id: string
  info: CursorModelInfo
  alpha: number
  beta: number
  mean: number
  spec: string
  inheritedFrom?: string
  /** On inherited evidence, with fewer than INHERITED_TRIAL_OUTCOMES of its own. */
  onTrial?: boolean
}

function posteriors(role: FixRole, input: Pick<RouterInput, 'catalog' | 'priors' | 'outcomes' | 'tier'>): { list: Posterior[]; scale: number } {
  const skills = benchmarkSkill(role, input.priors, role === 'review' ? (input.tier ?? 3) : null)
  const roleOutcomes = input.outcomes.filter((o) => o.role === role)
  const { means: priorMean, scale } = priorMeans(skills, roleOutcomes)
  const byId = new Map(roleOutcomes.map((o) => [o.model_id.toLowerCase(), o]))
  const list: Posterior[] = []
  for (const id of skills.keys()) {
    const info = findModel(input.catalog, id)
    if (!info) continue
    const s = skills.get(id)!
    const mu = priorMean.get(id)!
    const o = byId.get(id)
    const alpha = s.weight * mu + (o?.successes ?? 0)
    const beta = s.weight * (1 - mu) + (o?.failures ?? 0)
    const from = s.rows.find((r) => r.inherited_from)?.inherited_from
    // The row's params when they validate against the live entry, else Cursor's default variant.
    const paramRow = s.rows.find((r) => r.params)
    const fromRow = paramRow ? validateModelSpec(`${info.id}?${paramRow.params}`, input.catalog) : null
    list.push({ id, info, alpha, beta, mean: alpha / (alpha + beta), spec: fromRow?.ok ? fromRow.spec : defaultVariantSpec(info), ...(from ? { inheritedFrom: from, onTrial: (o?.successes ?? 0) + (o?.failures ?? 0) < INHERITED_TRIAL_OUTCOMES } : {}) })
  }
  return { list, scale }
}

/**
 * λ_opp per pool: the best value for money among the writer candidates that bill that pool
 * (posterior means; costs in the pool's unit, known or pessimistic; above the writer floor; Pareto
 * front). The writer's success is the value every role serves, so the pool's price holds for plan,
 * write and review. One multiplier per budget (per pool), as in bandits with knapsacks.
 */
export function creditPricesByPool(
  input: Pick<RouterInput, 'catalog' | 'priors' | 'outcomes' | 'k' | 'units'> & { writeCosts: ReadonlyMap<string, CostInput>; usage: CursorUsage | null },
): Record<CursorPool, number | null> {
  const { list } = posteriors('write', { ...input, tier: null })
  const out: Record<CursorPool, number | null> = { first: null, other: null }
  if (!list.length) return out
  const floor = roleFloor('write', input.priors) * Math.max(...list.map((p) => p.mean))
  const units = input.units ?? { first: 'usd', other: 'usd' }
  const withPool = list.map((p) => {
    const pool = poolForModel(p.spec, input.usage)
    return { p, id: p.id, pool, cost: costIn(input.writeCosts.get(p.id) ?? { usd: null, measured: null }, units[pool], input.k[pool]) }
  })
  const costs = pessimisticCosts(withPool, units)
  for (const pool of ['first', 'other'] as const) {
    const eligible = withPool.filter((w) => w.pool === pool && w.p.mean >= floor).map((w) => ({ id: w.id, mean: w.p.mean, cost: costs.get(w.id)!.value }))
    if (!eligible.length) continue
    const front = paretoFront(eligible)
    out[pool] = opportunityPrice(eligible.filter((e) => front.has(e.id)))
  }
  return out
}

/** One price for both pools (the larger), for callers with one number: never 0. */
export function creditPriceFromWriters(input: Parameters<typeof creditPricesByPool>[0]): number {
  const by = creditPricesByPool(input)
  const known = [by.first, by.other].filter((x): x is number => x !== null)
  return known.length ? Math.max(...known) : Number.MIN_VALUE
}

/**
 * The model for one role. Each candidate is priced on the pool it bills on each account that may
 * pay; the account where it scores best carries it. Left out, with the reason kept: the writer's
 * family (review), under the role's floor, a pool at its cap, outside spend-down's pool, no stronger
 * than a model that already failed this report, and then, among those left, dominated.
 */
export function chooseModel(input: RouterInput): RouterPick {
  const { role, now } = input
  const rand = seededRandom(input.seed)
  const { list, scale } = posteriors(role, input)
  if (list.length === 0) return { ok: false, role, why: 'no listed model has evidence for this role', candidates: [] }
  if (input.accounts.length === 0) return { ok: false, role, why: 'no Cursor account may pay', candidates: [] }
  const writerFamily = input.writerModel ? modelFamily(input.writerModel) : null
  const avoid = input.avoidFamily ? input.avoidFamily.trim().toLowerCase() || null : null
  // A review's worth on this tier (tierValue); other roles score plain quality.
  const value = role === 'review' && typeof input.value === 'number' && Number.isFinite(input.value) && input.value >= 1 ? input.value : 1
  const freshOf = (a: RouterAccount) => (a.usage && now.getTime() - Date.parse(a.usage.at) <= 40 * 60_000 ? a.usage : null)
  const firstUsage = freshOf(input.accounts[0]!)
  const units = input.units ?? { first: 'usd', other: 'usd' }
  const byPool = creditPricesByPool({ catalog: input.catalog, priors: input.priors, outcomes: input.outcomes, k: input.k, units, writeCosts: input.writeCosts ?? input.costs, usage: firstUsage })
  // A pool with no writer candidate takes the other pool's price (never 0, never free).
  const fallback = Math.max(byPool.first ?? 0, byPool.other ?? 0) || Number.MIN_VALUE
  const lambdaOppOf = (pool: CursorPool) => byPool[pool] ?? fallback

  const bestMean = Math.max(...list.map((p) => p.mean))
  const floor = roleFloor(role, input.priors) * bestMean
  const failed = new Set((input.failedModels ?? []).map((m) => modelIdOf(m)))
  const failedBest = Math.max(-1, ...list.filter((p) => failed.has(p.id)).map((p) => p.mean))
  const draws = new Map(list.map((p) => [p.id, input.draw === 'mean' ? p.mean : sampleBeta(p.alpha, p.beta, rand)]))
  const cis = new Map(list.map((p) => [p.id, interval90(p.alpha, p.beta)]))

  const all: RouterCandidate[] = []
  for (const acct of input.accounts) {
    const fresh = freshOf(acct)
    const withPool = list.map((p) => {
      const pool = poolForModel(p.spec, fresh)
      return { p, pool, cost: costIn(input.costs.get(p.id) ?? { usd: null, measured: null }, units[pool], input.k[pool]) }
    })
    const costs = pessimisticCosts(withPool.map((w) => ({ id: w.p.id, pool: w.pool, cost: w.cost })), units)
    const CASCADE = 'no stronger than a model that already failed this report'
    const rows = withPool.map(({ p, pool }) => {
      const pr = poolPressure(fresh, pool, pool === 'first' ? acct.caps.first : acct.caps.other, now)
      const family = modelFamily(p.spec)
      let excluded: string | undefined
      if (avoid && family === avoid) excluded = `same family as the answer it checks (${family})`
      else if (role === 'review' && writerFamily && family === writerFamily) excluded = `same family as the writer (${family})`
      else if (p.mean < floor && !p.onTrial) excluded = 'below the quality floor'
      else if (pr.state === 'at_cap') excluded = `its pool (${pool}) is at its cap`
      else if (input.poolHint && pool !== input.poolHint) excluded = `not on the ${input.poolHint} pool spend-down chose`
      else if (failed.size && (failed.has(p.id) || p.mean <= failedBest)) excluded = CASCADE
      return { p, pool, family, excluded }
    })
    // The cascade only narrows: when nothing stronger is left, the normal pick stands.
    if (failed.size && !rows.some((r) => !r.excluded)) for (const r of rows) if (r.excluded === CASCADE) r.excluded = undefined
    // Pareto pruning among the models still allowed, within each pool (each in its own unit): one no
    // better and no cheaper than another is out.
    for (const pool of ['first', 'other'] as const) {
      const allowed = rows.filter((r) => !r.excluded && r.pool === pool)
      const front = paretoFront(allowed.map((r) => ({ id: r.p.id, mean: r.p.mean, cost: costs.get(r.p.id)!.value, onTrial: r.p.onTrial })))
      for (const r of allowed) if (!front.has(r.p.id)) r.excluded = 'dominated: another model is at least as good for less'
    }
    for (const r of rows) {
      const cost = costs.get(r.p.id)!
      const lambdaOpp = lambdaOppOf(r.pool)
      const lambdaPace = lambdaOpp * Math.max(0, acct.pacing?.[r.pool] ?? 0)
      const lambda = Math.max(lambdaOpp, lambdaPace)
      const sample = draws.get(r.p.id)!
      all.push({ modelId: r.p.info.id, spec: r.p.spec, family: r.family, pool: r.pool, keyId: acct.keyId, alpha: r.p.alpha, beta: r.p.beta, mean: r.p.mean, ci: cis.get(r.p.id)!, sample, cost, lambda, lambdaOpp, lambdaPace, score: value * sample - lambda * cost.value, ...(r.p.inheritedFrom ? { inheritedFrom: r.p.inheritedFrom } : {}), ...(r.excluded ? { excluded: r.excluded } : {}) })
    }
  }

  // Each model on the account where it scores best (the account order breaks ties).
  const bestPerModel = new Map<string, RouterCandidate>()
  for (const c of all) {
    const cur = bestPerModel.get(c.modelId)
    const better = !cur || (cur.excluded && !c.excluded) || (!!cur.excluded === !!c.excluded && c.score > cur.score + 1e-12)
    if (better) bestPerModel.set(c.modelId, c)
  }
  const ranked = [...bestPerModel.values()].sort((a, b) => (a.excluded ? 1 : 0) - (b.excluded ? 1 : 0) || b.score - a.score)
  const shown = ranked.slice(0, 6)
  const win = ranked.find((c) => !c.excluded)
  if (!win) return { ok: false, role, why: ranked[0]?.excluded ?? 'no candidate', candidates: shown }
  return { ok: true, role, scale, candidates: shown, ...win }
}

// ─────────────────────────────────────────────────────────────────────────────
// What a review is worth per risk tier, from regressions (never a typed number)
// ─────────────────────────────────────────────────────────────────────────────

/** Merged fixes of one risk tier whose 30 days have passed, and how many of them came back. */
export interface TierHarmCount {
  n: number
  harmed: number
}

export interface TierValue {
  /** The weight on review quality for this tier; never below 1. */
  v: number
  /** This tier's merged fixes counted. */
  n: number
  source: 'regressions' | 'too_few_outcomes' | 'no_harm_observed'
}

/** The Beta-style prior's pseudo-count that pulls a tier's harm rate toward the overall rate. */
const TIER_VALUE_PSEUDO_COUNT = 20
/** Below this many outcomes in a tier, its weight stays 1 (plain quality). */
const TIER_VALUE_MIN_N = 30

/**
 * V_tier = 1 + (harm_tier − harm_all) / harm_all, with harm the rate at which merged AI fixes of the
 * tier regressed, were reverted or reopened within 30 days. harm_tier is shrunk toward harm_all with
 * a pseudo-count of 20, and V is floored at 1, so a review is never worth less than plain quality.
 * Under 30 outcomes in the tier, V = 1.
 */
export function tierValue(tier: RiskTier, counts: Partial<Record<RiskTier, TierHarmCount>>): TierValue {
  const all = ([1, 2, 3] as const).reduce((s, t) => ({ n: s.n + (counts[t]?.n ?? 0), harmed: s.harmed + (counts[t]?.harmed ?? 0) }), { n: 0, harmed: 0 })
  const mine = counts[tier] ?? { n: 0, harmed: 0 }
  if (mine.n < TIER_VALUE_MIN_N) return { v: 1, n: mine.n, source: 'too_few_outcomes' }
  const harmAll = all.harmed / all.n
  if (!(harmAll > 0)) return { v: 1, n: mine.n, source: 'no_harm_observed' }
  const shrunk = (mine.harmed + TIER_VALUE_PSEUDO_COUNT * harmAll) / (mine.n + TIER_VALUE_PSEUDO_COUNT)
  return { v: Math.max(1, 1 + (shrunk - harmAll) / harmAll), n: mine.n, source: 'regressions' }
}

/**
 * The price of one given model for a role (a model an app's setting fixed, which the optimiser did
 * not pick): λ = max(λ_opp, λ_pace) of the pool it bills on the first account, and its cost in that
 * pool's unit, known or pessimistic. Null when the model is not listed with evidence for the role.
 */
export function priceOf(input: RouterInput, modelId: string): { lambda: number; cost: CostEstimate; pool: CursorPool } | null {
  const id = modelIdOf(modelId)
  const { list } = posteriors(input.role, input)
  const acct = input.accounts[0]
  if (!acct || !list.some((p) => p.id === id)) return null
  const fresh = acct.usage && input.now.getTime() - Date.parse(acct.usage.at) <= 40 * 60_000 ? acct.usage : null
  const units = input.units ?? { first: 'usd', other: 'usd' }
  const withPool = list.map((p) => {
    const pool = poolForModel(p.spec, fresh)
    return { id: p.id, pool, cost: costIn(input.costs.get(p.id) ?? { usd: null, measured: null }, units[pool], input.k[pool]) }
  })
  const costs = pessimisticCosts(withPool, units)
  const me = withPool.find((w) => w.id === id)!
  const by = creditPricesByPool({ catalog: input.catalog, priors: input.priors, outcomes: input.outcomes, k: input.k, units, writeCosts: input.writeCosts ?? input.costs, usage: fresh })
  const opp = by[me.pool] ?? (Math.max(by.first ?? 0, by.other ?? 0) || Number.MIN_VALUE)
  return { lambda: Math.max(opp, opp * Math.max(0, acct.pacing?.[me.pool] ?? 0)), cost: costs.get(id)!, pool: me.pool }
}

// ─────────────────────────────────────────────────────────────────────────────
// The plan step: a two-armed bandit per kind of report
// ─────────────────────────────────────────────────────────────────────────────

export interface PlanArms {
  withPlan: { successes: number; failures: number }
  withoutPlan: { successes: number; failures: number }
}

export interface PlanDecision {
  run: boolean
  /** Sampled fix success with and without a plan (Beta(1,1) priors plus this kind's outcomes). */
  thetaWith: number
  thetaWithout: number
  uplift: number
  /** λ·c_plan: what the plan step's credit is worth. */
  threshold: number
  why: string
}

/**
 * Run the plan step iff θ_with − θ_without > λ·c_plan, each θ a Thompson draw from Beta(1 + wins,
 * 1 + losses) of this kind of report's fixes with and without a plan. The app can force it on or
 * off (`fix_plan_mode`).
 */
export function decidePlan(arms: PlanArms, lambda: number, planCost: number, rand: () => number, mode: 'on' | 'off' | null = null): PlanDecision {
  const thetaWith = sampleBeta(1 + arms.withPlan.successes, 1 + arms.withPlan.failures, rand)
  const thetaWithout = sampleBeta(1 + arms.withoutPlan.successes, 1 + arms.withoutPlan.failures, rand)
  const uplift = thetaWith - thetaWithout
  const threshold = lambda * planCost
  if (mode === 'on') return { run: true, thetaWith, thetaWithout, uplift, threshold, why: "the app's setting: always plan" }
  if (mode === 'off') return { run: false, thetaWith, thetaWithout, uplift, threshold, why: "the app's setting: never plan" }
  const run = uplift > threshold
  return { run, thetaWith, thetaWithout, uplift, threshold, why: run ? 'the sampled uplift beats the plan step’s cost' : 'the sampled uplift does not pay for the plan step' }
}

/** A seed from text (attempt id + role), so a retried pick draws the same sample. */
export function seedOf(text: string): number {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}
