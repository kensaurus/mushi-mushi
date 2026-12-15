// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * FILE: packages/server/supabase/functions/_shared/model-router.ts
 * PURPOSE: Which Cursor model plans, writes and reviews one fix (ADR 0140). Nothing here names a
 *          model: the candidates are the live GET /v1/models list, the quality evidence is the
 *          stored benchmark rows (model_router_priors) plus our own outcomes, and the price of
 *          credit comes from each pool's meter.
 *
 *          For each role r and candidate model m on the pool p it bills:
 *            quality  θ_m ~ Beta(α_m, β_m), α = w·μ + wins, β = w·(1 − μ) + losses, where μ is the
 *                     benchmark skill rescaled to our own success rate (priorMean) and w is the
 *                     row's pseudo-count, clamped to [1, 20];
 *            cost     c_m per run, in percent of the pool when the meter has measured runs and a
 *                     price, else in list-price dollars (one unit per pool, never mixed);
 *            λ_p      0 when the pool, at its pace since the cycle began, would reach its reset
 *                     with credit unused; otherwise the smallest price at which the best pick by
 *                     posterior mean costs no more than its share of what is left (solveLambda);
 *            pick     argmax θ_m − λ_p·c_m over candidates that clear the role's quality floor,
 *                     are not of the writer's family (review), and whose cost is known when the
 *                     pool is scarce (ρ > 1).
 *
 *          Pure: no Deno globals, no npm: specifiers, seeded randomness, so vitest runs it.
 */

import { parseCursorModelSpec, type CursorModelInfo } from './cursor-cloud.ts'
import { poolForModel, type CursorPool, type CursorUsage } from './cursor-usage.ts'

export const FIX_ROLES = ['plan', 'write', 'review'] as const
export type FixRole = (typeof FIX_ROLES)[number]
export const isFixRole = (v: unknown): v is FixRole => typeof v === 'string' && (FIX_ROLES as readonly string[]).includes(v)

/** One row of model_router_priors: evidence as published, with where and when. */
export interface RouterPriorRow {
  roles: FixRole[]
  /** Cursor model id the row is about; null for a role-wide row (tokens, floor). */
  model_id: string | null
  /** cursorbench | review_recall | review_precision | usd_per_run | tokens_in | tokens_out | quality_floor_ratio */
  metric: string
  value: number
  /** Pseudo-count the row is worth against our own outcomes (clamped to [1, 20]). */
  weight: number | null
  /** Optional query-form params (`reasoning=high`), validated against /v1/models before use. */
  params: string | null
  source: string
  source_url: string | null
  observed_on: string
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
const DEFAULT_PRIOR_WEIGHT = 10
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
 * A role's benchmark skill per model, in [0, 1]: plan and write read CursorBench (solved share of
 * tasks); review reads the code-review bench as F1 of recall and precision (a reviewer that holds
 * everything has recall without precision, one that passes everything the reverse). The newest
 * observation of each metric wins.
 */
export function benchmarkSkill(role: FixRole, priors: readonly RouterPriorRow[]): Map<string, { skill: number; weight: number; rows: RouterPriorRow[] }> {
  const out = new Map<string, { skill: number; weight: number; rows: RouterPriorRow[] }>()
  const forRole = priors.filter((p) => p.model_id && p.roles.includes(role))
  const ids = [...new Set(forRole.map((p) => p.model_id!.toLowerCase()))]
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
      out.set(id, { skill: (2 * P * R) / (P + R), weight: clampW(Math.max(r.weight ?? 0, p.weight ?? 0) || null), rows: [r, p] })
    } else {
      const b = latest(rows.filter((x) => x.metric === 'cursorbench'))
      if (!b || !(b.value > 0)) continue
      out.set(id, { skill: Math.min(1, b.value / 100), weight: clampW(b.weight), rows: [b] })
    }
  }
  return out
}

/**
 * Prior means on our own scale. A benchmark ranks models; it does not say how often a fix ships
 * here (CursorBench solves 50–70% of its tasks; our fixes pass CI and review far less often). Once
 * at least RESCALE_MIN_OUTCOMES of our own outcomes exist for the role, every skill is multiplied by
 * (our smoothed success rate) / (the outcome-weighted mean skill of the models that produced them),
 * so the benchmark keeps the order and our data sets the level. Clamped to [0.0001, 0.995].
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

// ─────────────────────────────────────────────────────────────────────────────
// Pools: how scarce credit is before the reset
// ─────────────────────────────────────────────────────────────────────────────

const DAY_MS = 86_400_000

export interface PoolPressure {
  state: 'no_reading' | 'at_cap' | 'ok'
  /** Projected use until the reset over what is left: ≤ 1 means credit expires unused. */
  rho: number
  /** Percent points left before the cap. */
  headroom: number
  daysLeft: number
  /** Percent points a day since the cycle began. */
  perDay: number
}

/** The cycle start: one calendar month before the reset (Cursor plans reset monthly). */
export function cycleStart(resetAt: string): Date {
  const d = new Date(resetAt)
  d.setUTCMonth(d.getUTCMonth() - 1)
  return d
}

/**
 * How scarce one pool of one account is (a fresh reading only, ADR 0109). The pace is the average
 * since the cycle began (a 10-minute pair of readings is noise), floored at one day. On-demand
 * billing on lowers the cap by a point, as keyRoom does.
 */
export function poolPressure(u: CursorUsage | null, pool: CursorPool, cap: number, now: Date): PoolPressure {
  const none: PoolPressure = { state: 'no_reading', rho: 0, headroom: 0, daysLeft: 0, perDay: 0 }
  if (!u || !u.resetAt) return none
  const used = pool === 'first' ? (u.first ?? u.total) : (u.other ?? u.total)
  if (used === null) return none
  const effCap = cap - (u.onDemand?.enabled ? 1 : 0)
  const headroom = effCap - used
  const reset = Date.parse(u.resetAt)
  const daysLeft = Math.max(0, (reset - now.getTime()) / DAY_MS)
  const elapsed = Math.max(1, (now.getTime() - cycleStart(u.resetAt).getTime()) / DAY_MS)
  const perDay = used / elapsed
  if (headroom <= 0) return { state: 'at_cap', rho: Infinity, headroom, daysLeft, perDay }
  return { state: 'ok', rho: (perDay * daysLeft) / headroom, headroom, daysLeft, perDay }
}

/**
 * The shadow price of a pool's credit (Lagrange multiplier of "spend ≤ what is left"). With
 * ρ ≤ 1 the budget does not bind and λ = 0: unused credit is lost at the reset, so the best model
 * costs nothing extra. With ρ > 1 the pool must spend 1/ρ of its pace: λ is the smallest price at
 * which argmax (μ − λ·c) over the known-cost candidates costs at most c₀/ρ, c₀ being the cost of the
 * best candidate by mean. The argmax changes only at the pairwise breakpoints (μᵢ − μⱼ)/(cᵢ − cⱼ),
 * so the answer is one of them. If even the cheapest cannot get there, λ is the price that picks it.
 */
export function solveLambda(cands: ReadonlyArray<{ mean: number; cost: number | null }>, rho: number): number {
  if (!(rho > 1)) return 0
  const known = cands.filter((c): c is { mean: number; cost: number } => typeof c.cost === 'number' && Number.isFinite(c.cost) && c.cost > 0)
  if (known.length === 0) return 0
  const pick = (lambda: number) => known.reduce((best, c) => (c.mean - lambda * c.cost > best.mean - lambda * best.cost + 1e-12 || (Math.abs(c.mean - lambda * c.cost - (best.mean - lambda * best.cost)) <= 1e-12 && c.cost < best.cost) ? c : best))
  const c0 = pick(0).cost
  const target = c0 / rho
  const breaks = new Set<number>([0])
  for (const a of known) for (const b of known) if (a.cost > b.cost && a.mean > b.mean) breaks.add((a.mean - b.mean) / (a.cost - b.cost))
  const sorted = [...breaks].sort((x, y) => x - y)
  for (const l of sorted) if (pick(l).cost <= target + 1e-12) return l
  // Over-subscribed: even the cheapest spends more than the share. The constraint then binds past
  // every choice, so λ is set where no draw of quality (a number in [0, 1]) can pay for any cost
  // above the cheapest: 1 / (smallest cost gap above it), or the last breakpoint if larger.
  const cheapest = Math.min(...known.map((c) => c.cost))
  const gaps = known.map((c) => c.cost - cheapest).filter((g) => g > 1e-12)
  const hard = gaps.length ? 1 / Math.min(...gaps) : 0
  return Math.max(sorted[sorted.length - 1]!, hard)
}

// ─────────────────────────────────────────────────────────────────────────────
// Cost per run
// ─────────────────────────────────────────────────────────────────────────────

export interface CostInput {
  /** List-price dollars per run from the catalog or a source row; null when unpriced. */
  usd: number | null
  /** Measured percent of the pool per run, and over how many runs. */
  measured: { pct: number; runs: number } | null
}

export interface CostEstimate {
  value: number | null
  unit: 'pct' | 'usd'
  source: 'measured' | 'blend' | 'list_price' | 'unknown'
}

/**
 * One pool's costs in one unit. With k (pool percent per list-price dollar, fitted from runs that
 * have both) every cost is in percent: a measured mean, shrunk towards the priced prior by
 * COST_PRIOR_RUNS pseudo-runs. Without k, list-price dollars; a model with only a meter reading and
 * no price is then unknown (the two units are never mixed).
 */
export function poolCosts(inputs: ReadonlyMap<string, CostInput>, k: number | null): Map<string, CostEstimate> {
  const out = new Map<string, CostEstimate>()
  for (const [id, c] of inputs) {
    if (k !== null && k > 0) {
      const prior = c.usd !== null ? c.usd * k : null
      if (c.measured && c.measured.runs > 0) {
        if (prior === null) out.set(id, { value: c.measured.pct, unit: 'pct', source: 'measured' })
        else out.set(id, { value: (COST_PRIOR_RUNS * prior + c.measured.runs * c.measured.pct) / (COST_PRIOR_RUNS + c.measured.runs), unit: 'pct', source: 'blend' })
      } else out.set(id, prior === null ? { value: null, unit: 'pct', source: 'unknown' } : { value: prior, unit: 'pct', source: 'list_price' })
    } else {
      out.set(id, c.usd === null ? { value: null, unit: 'usd', source: 'unknown' } : { value: c.usd, unit: 'usd', source: 'list_price' })
    }
  }
  return out
}

// ─────────────────────────────────────────────────────────────────────────────
// The pick
// ─────────────────────────────────────────────────────────────────────────────

export interface RouterAccount {
  keyId: string
  usage: CursorUsage | null
  caps: { first: number; other: number }
}

export interface RouterInput {
  role: FixRole
  catalog: readonly CursorModelInfo[]
  priors: readonly RouterPriorRow[]
  outcomes: readonly RoleOutcome[]
  /** Per model id: list-price dollars per run (null = unpriced) and measured meter cost. */
  costs: ReadonlyMap<string, CostInput>
  /** Pool percent per list-price dollar, per pool; null until runs with both exist. */
  k: { first: number | null; other: number | null }
  /** The accounts that may pay, best first. One account when a person named the payer. */
  accounts: readonly RouterAccount[]
  /** The writer's model, for review: a reviewer of the same family is never picked. */
  writerModel?: string | null
  now: Date
  seed: number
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
  sample: number
  cost: CostEstimate
  lambda: number
  rho: number
  score: number
  excluded?: string
}

export type RouterPick =
  | {
      ok: true
      role: FixRole
      spec: string
      modelId: string
      family: string
      pool: CursorPool
      keyId: string
      mean: number
      sample: number
      alpha: number
      beta: number
      cost: CostEstimate
      lambda: number
      rho: number
      score: number
      /** Up to 6 candidates, best first, with why each lost or was left out. */
      candidates: RouterCandidate[]
      scale: number
    }
  | { ok: false; role: FixRole; why: string; candidates: RouterCandidate[] }

const roleFloor = (role: FixRole, priors: readonly RouterPriorRow[]): number => {
  const row = latest(priors.filter((p) => p.metric === 'quality_floor_ratio' && p.model_id === null && p.roles.includes(role)))
  return row ? Math.min(1, Math.max(0, row.value)) : 0
}

/**
 * The model for one role. Candidates are the live models with a prior for the role; each is priced
 * on the pool it bills on each account that may pay, and the account where it scores best carries
 * it. Excluded, with the reason kept: the writer's family (review), below the role's floor (a
 * fraction of the best posterior mean), an account at its cap, an unknown cost while credit is
 * scarce. Thompson sampling: the draw explores, the posterior exploits.
 */
export function chooseModel(input: RouterInput): RouterPick {
  const { role, catalog, priors, outcomes, now } = input
  const rand = seededRandom(input.seed)
  const skills = benchmarkSkill(role, priors)
  const { means: priorMean, scale } = priorMeans(skills, outcomes.filter((o) => o.role === role))
  const byId = new Map(outcomes.filter((o) => o.role === role).map((o) => [o.model_id.toLowerCase(), o]))
  const writerFamily = input.writerModel ? modelFamily(input.writerModel) : null

  // Candidate models: listed live AND with a prior for this role.
  const models = [...skills.keys()].map((id) => ({ id, info: findModel(catalog, id) })).filter((m): m is { id: string; info: CursorModelInfo } => !!m.info)
  if (models.length === 0) return { ok: false, role, why: 'no listed model has evidence for this role', candidates: [] }
  if (input.accounts.length === 0) return { ok: false, role, why: 'no Cursor account may pay', candidates: [] }

  const posterior = models.map((m) => {
    const s = skills.get(m.id)!
    const mu = priorMean.get(m.id)!
    const o = byId.get(m.id)
    const alpha = s.weight * mu + (o?.successes ?? 0)
    const beta = s.weight * (1 - mu) + (o?.failures ?? 0)
    // The row's params when they validate against the live entry, else Cursor's default variant.
    const paramRow = s.rows.find((r) => r.params)
    const fromRow = paramRow ? validateModelSpec(`${m.info.id}?${paramRow.params}`, catalog) : null
    const spec = fromRow?.ok ? fromRow.spec : defaultVariantSpec(m.info)
    return { id: m.id, info: m.info, alpha, beta, mean: alpha / (alpha + beta), sample: sampleBeta(alpha, beta, rand), spec }
  })
  const bestMean = Math.max(...posterior.map((p) => p.mean))
  const floor = roleFloor(role, priors) * bestMean

  // Each account's pools: pressure, then λ over that pool's candidates (by mean, known cost).
  const all: RouterCandidate[] = []
  for (const acct of input.accounts) {
    const fresh = acct.usage && now.getTime() - Date.parse(acct.usage.at) <= 40 * 60_000 ? acct.usage : null
    const poolOf = (spec: string) => poolForModel(spec, fresh)
    const pools: CursorPool[] = ['first', 'other']
    const costs = new Map<CursorPool, Map<string, CostEstimate>>()
    const pressure = new Map<CursorPool, PoolPressure>()
    const lambda = new Map<CursorPool, number>()
    for (const pool of pools) {
      const inPool = posterior.filter((p) => poolOf(p.spec) === pool)
      const inputs = new Map(inPool.map((p) => [p.id, input.costs.get(p.id) ?? { usd: null, measured: null }]))
      const c = poolCosts(inputs, input.k[pool])
      costs.set(pool, c)
      const pr = poolPressure(fresh, pool, pool === 'first' ? acct.caps.first : acct.caps.other, now)
      pressure.set(pool, pr)
      const eligible = inPool.filter((p) => p.mean >= floor && (!writerFamily || role !== 'review' || modelFamily(p.spec) !== writerFamily))
      lambda.set(pool, pr.state === 'ok' ? solveLambda(eligible.map((p) => ({ mean: p.mean, cost: c.get(p.id)!.value })), pr.rho) : 0)
    }
    for (const p of posterior) {
      const pool = poolOf(p.spec)
      const cost = costs.get(pool)!.get(p.id)!
      const pr = pressure.get(pool)!
      const l = lambda.get(pool)!
      const family = modelFamily(p.spec)
      let excluded: string | undefined
      if (role === 'review' && writerFamily && family === writerFamily) excluded = `same family as the writer (${family})`
      else if (p.mean < floor) excluded = 'below the quality floor'
      else if (pr.state === 'at_cap') excluded = `its pool (${pool}) is at its cap`
      else if (pr.state === 'ok' && pr.rho > 1 && cost.value === null) excluded = 'cost unknown while credit is scarce'
      const score = p.sample - (l > 0 && cost.value !== null ? l * cost.value : 0)
      all.push({ modelId: p.info.id, spec: p.spec, family, pool, keyId: acct.keyId, alpha: p.alpha, beta: p.beta, mean: p.mean, sample: p.sample, cost, lambda: l, rho: Number.isFinite(pr.rho) ? pr.rho : 999, score, ...(excluded ? { excluded } : {}) })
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
  return {
    ok: true,
    role,
    spec: win.spec,
    modelId: win.modelId,
    family: win.family,
    pool: win.pool,
    keyId: win.keyId,
    mean: win.mean,
    sample: win.sample,
    alpha: win.alpha,
    beta: win.beta,
    cost: win.cost,
    lambda: win.lambda,
    rho: win.rho,
    score: win.score,
    candidates: shown,
    scale,
  }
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
