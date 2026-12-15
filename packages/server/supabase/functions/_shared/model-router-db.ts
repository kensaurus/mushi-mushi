// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * FILE: packages/server/supabase/functions/_shared/model-router-db.ts
 * PURPOSE: The role router's reads and writes (ADR 0140): the release flag, the live model list
 *          (cached a day in model_router_catalog), the stored evidence, our own outcomes, measured
 *          cost, the accounts that may pay, one pick per role, and the decision record.
 *
 *          Which accounts may pay for a run the router starts by itself (a plan or a review): an
 *          active key of the app's pool whose owner turned spend-down on (byok_keys
 *          spend_down_enabled), not used up. A key with spend-down off is never spent by the
 *          router. A person who names the payer for a fix (#1417) is obeyed for that fix's plan.
 *          A writer's key stays the adapter's choice (cursor-keys.ts), as before.
 *
 *          Every read tolerates a database without migration 20261217130000: the router then
 *          has no evidence and says so, and fix-worker falls back to the app's saved model.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { resolveLlmKeys } from './byok.ts'
import { listCursorModelsV1, type CursorModelInfo } from './cursor-cloud.ts'
import { capsOf, storedUsage, type CursorPool, type CursorUsage } from './cursor-usage.ts'
import { priceLlmCall } from './llm-cost.ts'
import { log } from './logger.ts'
import {
  chooseModel,
  isFixRole,
  modelIdOf,
  seedOf,
  validateModelSpec,
  type CostInput,
  type FixRole,
  type MeasuredCost,
  type RoleOutcome,
  type RouterAccount,
  type RouterPick,
  type RouterPriorRow,
} from './model-router.ts'
import { releaseFlagOn } from './rollout.ts'

const rlog = log.child('model-router')

export const FIX_ROLE_ROUTER_FLAG = 'fix_role_router'
/** The live model list is read again after this long. */
export const CATALOG_TTL_MS = 24 * 3_600_000
/** Our own outcomes count from this far back. */
export const OUTCOME_WINDOW_MS = 60 * 86_400_000
/** Measured meter cost counts from this far back. */
export const COST_WINDOW_MS = 30 * 86_400_000

const missing = (e: { code?: string; message?: string } | null | undefined) =>
  !!e && (['42703', '42P01', 'PGRST204', 'PGRST205', 'PGRST202', '42883'].includes(e.code ?? '') || /does not exist|Could not find/i.test(e.message ?? ''))

export async function routerFlagOn(db: SupabaseClient, projectId: string): Promise<boolean> {
  return releaseFlagOn(db, projectId, FIX_ROLE_ROUTER_FLAG).catch(() => false)
}

/** The app's per-role models (null = the optimiser decides). Before the migration: all null. */
export async function readRoleSettings(db: SupabaseClient, projectId: string): Promise<Record<FixRole, string | null>> {
  const { data, error } = await db.from('project_settings').select('fix_plan_model, fix_write_model, fix_review_model').eq('project_id', projectId).maybeSingle()
  const row = (error ? null : data) as { fix_plan_model?: string | null; fix_write_model?: string | null; fix_review_model?: string | null } | null
  const v = (s: string | null | undefined) => (typeof s === 'string' && s.trim() ? s.trim() : null)
  return { plan: v(row?.fix_plan_model), write: v(row?.fix_write_model), review: v(row?.fix_review_model) }
}

/**
 * The live model list: the cached copy when younger than a day, else GET /v1/models on the given
 * key (stored, replacing models Cursor no longer lists). A failed refresh keeps the cached copy.
 */
export async function loadRouterCatalog(db: SupabaseClient, apiKey: string | null, now = new Date(), fetchImpl?: typeof fetch): Promise<CursorModelInfo[]> {
  const { data, error } = await db.from('model_router_catalog').select('model_id, info, fetched_at')
  const rows = (error ? [] : (data ?? [])) as Array<{ model_id: string; info: CursorModelInfo; fetched_at: string }>
  const newest = rows.reduce((t, r) => Math.max(t, Date.parse(r.fetched_at) || 0), 0)
  const cached = rows.map((r) => r.info).filter((m) => m && typeof m.id === 'string')
  if (error && missing(error)) return []
  if (rows.length && now.getTime() - newest < CATALOG_TTL_MS) return cached
  if (!apiKey) return cached
  try {
    const live = await listCursorModelsV1({ apiKey, ...(fetchImpl ? { fetchImpl } : {}) })
    const at = now.toISOString()
    const { error: upErr } = await db.from('model_router_catalog').upsert(live.map((m) => ({ model_id: m.id, info: m, fetched_at: at })), { onConflict: 'model_id' })
    if (!upErr) await db.from('model_router_catalog').delete().lt('fetched_at', at)
    return live
  } catch (err) {
    rlog.warn('Cursor model list not refreshed; using the cached copy', { err: err instanceof Error ? err.message : String(err), cached: cached.length })
    return cached
  }
}

export async function loadRouterPriors(db: SupabaseClient): Promise<RouterPriorRow[]> {
  const { data, error } = await db.from('model_router_priors').select('roles, model_id, metric, value, weight, params, source, source_url, observed_on')
  if (error) return []
  return ((data ?? []) as Array<Record<string, unknown>>).map((r) => ({
    roles: (Array.isArray(r.roles) ? r.roles : []).filter(isFixRole),
    model_id: typeof r.model_id === 'string' ? r.model_id : null,
    metric: String(r.metric),
    value: Number(r.value),
    weight: r.weight === null || r.weight === undefined ? null : Number(r.weight),
    params: typeof r.params === 'string' ? r.params : null,
    source: String(r.source),
    source_url: typeof r.source_url === 'string' ? r.source_url : null,
    observed_on: String(r.observed_on),
  })).filter((r) => Number.isFinite(r.value))
}

export async function loadRouterOutcomes(db: SupabaseClient, now = new Date()): Promise<RoleOutcome[]> {
  const { data, error } = await db.rpc('model_router_outcomes', { p_since: new Date(now.getTime() - OUTCOME_WINDOW_MS).toISOString() })
  if (error) return []
  return ((data ?? []) as Array<{ role: string; model_id: string; successes: number | string; failures: number | string }>)
    .filter((r) => isFixRole(r.role) && typeof r.model_id === 'string' && r.model_id)
    .map((r) => ({ role: r.role as FixRole, model_id: r.model_id, successes: Number(r.successes) || 0, failures: Number(r.failures) || 0 }))
}

/**
 * Measured meter cost per (role, model) and k per pool: pool percent per list-price dollar, over
 * the runs that have both a measured share and a priced prior. Null k: no such run yet.
 */
export async function loadMeasuredCosts(db: SupabaseClient, now = new Date()): Promise<{ measured: MeasuredCost[]; k: Record<CursorPool, number | null> }> {
  const { data, error } = await db
    .from('model_router_decisions')
    .select('role, model_id, pool, measured_pct, cost_usd_prior')
    .not('measured_pct', 'is', null)
    .gte('created_at', new Date(now.getTime() - COST_WINDOW_MS).toISOString())
    .limit(2000)
  if (error) return { measured: [], k: { first: null, other: null } }
  const rows = (data ?? []) as Array<{ role: string; model_id: string; pool: CursorPool | null; measured_pct: number | string; cost_usd_prior: number | string | null }>
  const groups = new Map<string, MeasuredCost & { sum: number }>()
  const kNum: Record<CursorPool, number> = { first: 0, other: 0 }
  const kDen: Record<CursorPool, number> = { first: 0, other: 0 }
  for (const r of rows) {
    if (!isFixRole(r.role) || (r.pool !== 'first' && r.pool !== 'other')) continue
    const pct = Number(r.measured_pct)
    if (!Number.isFinite(pct) || pct < 0) continue
    const key = `${r.role}|${r.model_id.toLowerCase()}|${r.pool}`
    const g = groups.get(key) ?? { role: r.role, model_id: r.model_id.toLowerCase(), pool: r.pool, runs: 0, pct_per_run: 0, sum: 0 }
    g.runs++
    g.sum += pct
    g.pct_per_run = g.sum / g.runs
    groups.set(key, g)
    const usd = r.cost_usd_prior === null ? NaN : Number(r.cost_usd_prior)
    if (Number.isFinite(usd) && usd > 0) {
      kNum[r.pool] += pct
      kDen[r.pool] += usd
    }
  }
  return {
    measured: [...groups.values()].map((g) => ({ role: g.role, model_id: g.model_id, pool: g.pool, runs: g.runs, pct_per_run: g.pct_per_run })),
    k: { first: kDen.first > 0 ? kNum.first / kDen.first : null, other: kDen.other > 0 ? kNum.other / kDen.other : null },
  }
}

const priceCache = new Map<string, { at: number; usd: number | null }>()
const PRICE_TTL_MS = 3_600_000

/**
 * List-price dollars per run for (role, model): a published per-run cost row for the role if one
 * exists, else the role's typical tokens priced by the catalog (priceLlmCall). Null = unpriced:
 * the catalog has no row for the model, and no number is made up for it.
 */
export async function listPriceUsd(role: FixRole, modelId: string, priors: readonly RouterPriorRow[], now = Date.now()): Promise<number | null> {
  const id = modelId.toLowerCase()
  const row = priors.filter((p) => p.metric === 'usd_per_run' && p.model_id?.toLowerCase() === id && p.roles.includes(role)).sort((a, b) => b.observed_on.localeCompare(a.observed_on))[0]
  if (row) return row.value
  const tokens = (metric: string) => priors.filter((p) => p.metric === metric && p.model_id === null && p.roles.includes(role)).sort((a, b) => b.observed_on.localeCompare(a.observed_on))[0]?.value ?? null
  const tin = tokens('tokens_in')
  const tout = tokens('tokens_out')
  if (tin === null || tout === null) return null
  const key = `${role}|${id}|${tin}|${tout}`
  const hit = priceCache.get(key)
  if (hit && now - hit.at < PRICE_TTL_MS) return hit.usd
  const priced = await priceLlmCall({ model: id, inputTokens: tin, outputTokens: tout }).catch(() => null)
  const usd = priced?.costUsd ?? null
  // A transient lookup failure is not cached as unpriced.
  if (!priced?.unpricedReason?.startsWith('price lookup failed')) priceCache.set(key, { at: now, usd })
  return usd
}

interface PoolKey {
  keyId: string
  key: string
  usage: CursorUsage | null
  caps: { first: number; other: number }
}

/**
 * The accounts the router may spend for this app, in the app's key order. `named`: only that key
 * (a person chose who pays for this fix). Otherwise active pool keys with spend-down on, not used
 * up; `prefer` (the writer's payer) goes first when it qualifies. `anyActive` (the writer, whose
 * key the adapter still chooses): every active key, spend-down or not, for pricing only.
 */
export async function routerAccounts(db: SupabaseClient, projectId: string, opts: { named?: string | null; prefer?: string | null; anyActive?: boolean; now?: Date } = {}): Promise<PoolKey[]> {
  const now = opts.now ?? new Date()
  let pool: Array<{ keyId?: string; key: string }> = []
  try {
    pool = await resolveLlmKeys(db, projectId, 'cursor', { ownOnly: true })
  } catch {
    return []
  }
  const ids = [...new Set(pool.map((p) => p.keyId).filter((k): k is string => !!k))]
  if (!ids.length) return []
  const { data, error } = await db
    .from('byok_keys')
    .select('id, status, spend_down_enabled, exhausted_until, usage_reading, usage_cap_first, usage_cap_other')
    .in('id', ids)
  if (error) return []
  const rows = new Map(((data ?? []) as Array<Record<string, unknown>>).map((r) => [String(r.id), r]))
  const keyOf = new Map(pool.filter((p) => p.keyId).map((p) => [p.keyId!, p.key]))
  const usable = (id: string, requireSpendDown: boolean) => {
    const r = rows.get(id)
    if (!r || r.status !== 'active') return false
    if (typeof r.exhausted_until === 'string' && Date.parse(r.exhausted_until) > now.getTime()) return false
    return !requireSpendDown || r.spend_down_enabled === true
  }
  const toKey = (id: string): PoolKey => {
    const r = rows.get(id)!
    return { keyId: id, key: keyOf.get(id)!, usage: storedUsage(r.usage_reading), caps: capsOf(r as { usage_cap_first?: unknown; usage_cap_other?: unknown }) }
  }
  if (opts.named) return ids.includes(opts.named) && usable(opts.named, false) ? [toKey(opts.named)] : []
  const order = opts.prefer && ids.includes(opts.prefer) ? [opts.prefer, ...ids.filter((i) => i !== opts.prefer)] : ids
  return order.filter((id) => usable(id, opts.anyActive !== true)).map(toKey)
}

export type RolePick =
  | (Extract<RouterPick, { ok: true }> & { source: 'optimiser'; usdPrior: number | null; apiKey: string })
  | { ok: true; source: 'setting' | 'override'; role: FixRole; spec: string; modelId: string; keyId: string | null; apiKey: string | null; why: string }
  | { ok: false; role: FixRole; why: string; candidates?: Extract<RouterPick, { ok: false }>['candidates'] }

/**
 * One role's model for one fix: the dispatch's own model, else the app's per-role setting
 * (validated against the live list), else the optimiser. The seed is the attempt and role, so a
 * retried pick draws the same sample.
 */
export async function pickRoleModel(
  db: SupabaseClient,
  input: { projectId: string; role: FixRole; attemptId: string; override?: string | null; namedKeyId?: string | null; preferKeyId?: string | null; anyActive?: boolean; writerModel?: string | null; now?: Date },
): Promise<RolePick> {
  const now = input.now ?? new Date()
  const accounts = await routerAccounts(db, input.projectId, { named: input.namedKeyId ?? null, prefer: input.preferKeyId ?? null, anyActive: input.anyActive === true, now })
  const catalog = await loadRouterCatalog(db, accounts[0]?.key ?? null, now)
  if (input.override) {
    return { ok: true, source: 'override', role: input.role, spec: input.override, modelId: modelIdOf(input.override), keyId: accounts[0]?.keyId ?? null, apiKey: accounts[0]?.key ?? null, why: 'the dispatch named its model' }
  }
  const setting = (await readRoleSettings(db, input.projectId))[input.role]
  if (setting) {
    const checked = catalog.length ? validateModelSpec(setting, catalog) : null
    if (!checked || checked.ok) {
      return { ok: true, source: 'setting', role: input.role, spec: checked?.ok ? checked.spec : setting, modelId: modelIdOf(setting), keyId: accounts[0]?.keyId ?? null, apiKey: accounts[0]?.key ?? null, why: "the app's setting for this role" }
    }
    rlog.warn("app's role model is not valid for Cursor now; the optimiser picks", { projectId: input.projectId, role: input.role, why: checked.why })
  }
  if (!accounts.length) return { ok: false, role: input.role, why: 'no Cursor account may pay for this run' }
  if (!catalog.length) return { ok: false, role: input.role, why: "Cursor's model list could not be read" }
  const [priors, outcomes, measured] = await Promise.all([loadRouterPriors(db), loadRouterOutcomes(db, now), loadMeasuredCosts(db, now)])
  if (!priors.length) return { ok: false, role: input.role, why: 'no stored evidence (migration not applied)' }
  const ids = [...new Set(priors.filter((p) => p.model_id && p.roles.includes(input.role)).map((p) => p.model_id!.toLowerCase()))]
  const costs = new Map<string, CostInput>()
  for (const id of ids) {
    const m = measured.measured.filter((x) => x.role === input.role && x.model_id === id)
    const runs = m.reduce((s, x) => s + x.runs, 0)
    costs.set(id, { usd: await listPriceUsd(input.role, id, priors), measured: runs ? { runs, pct: m.reduce((s, x) => s + x.pct_per_run * x.runs, 0) / runs } : null })
  }
  const routerAccts: RouterAccount[] = accounts.map((a) => ({ keyId: a.keyId, usage: a.usage, caps: a.caps }))
  const pick = chooseModel({
    role: input.role,
    catalog,
    priors,
    outcomes,
    costs,
    k: measured.k,
    accounts: routerAccts,
    writerModel: input.writerModel ?? null,
    now,
    seed: seedOf(`${input.attemptId}:${input.role}`),
  })
  if (!pick.ok) return { ok: false, role: input.role, why: pick.why, candidates: pick.candidates }
  return { ...pick, source: 'optimiser', usdPrior: costs.get(pick.modelId.toLowerCase())?.usd ?? null, apiKey: accounts.find((a) => a.keyId === pick.keyId)!.key }
}

/** Store one pick. Best effort: a failed write never stops the fix. Returns the row id. */
export async function recordRouterDecision(
  db: SupabaseClient,
  row: { projectId: string; attemptId: string | null; reviewId?: string | null; pick: Exclude<RolePick, { ok: false }>; keyId?: string | null; runAgentId?: string | null },
): Promise<string | null> {
  const p = row.pick
  const opt = p.source === 'optimiser' ? p : null
  const record: Record<string, unknown> = {
    project_id: row.projectId,
    fix_attempt_id: row.attemptId,
    fix_review_id: row.reviewId ?? null,
    role: p.role,
    source: p.source,
    model: p.spec.slice(0, 200),
    model_id: p.modelId.slice(0, 100),
    pool: opt?.pool ?? null,
    key_id: row.keyId ?? (opt ? opt.keyId : p.keyId) ?? null,
    lambda: opt?.lambda ?? null,
    rho: opt ? Math.min(opt.rho, 999) : null,
    quality_mean: opt?.mean ?? null,
    quality_sample: opt?.sample ?? null,
    alpha: opt?.alpha ?? null,
    beta: opt?.beta ?? null,
    cost_value: opt?.cost.value ?? null,
    cost_unit: opt?.cost.unit ?? null,
    cost_source: opt?.cost.source ?? null,
    cost_usd_prior: opt?.usdPrior ?? null,
    candidates: opt ? opt.candidates.map((c) => ({ model: c.modelId, pool: c.pool, mean: round(c.mean), sample: round(c.sample), cost: c.cost.value === null ? null : round(c.cost.value), unit: c.cost.unit, lambda: round(c.lambda), score: round(c.score), ...(c.excluded ? { excluded: c.excluded } : {}) })) : [],
    why: opt ? null : (p as { why: string }).why,
    run_agent_id: row.runAgentId ?? null,
  }
  const { data, error } = await db.from('model_router_decisions').insert(record).select('id').single()
  if (error) {
    if (!missing(error)) rlog.warn('router decision not stored', { role: p.role, err: error.message })
    return null
  }
  return (data as { id: string }).id
}

const round = (n: number) => Math.round(n * 10_000) / 10_000

/** A routed run ended: when, and for how long (the weight of its share of the meter). */
export async function markRouterRunFinished(db: SupabaseClient, where: { attemptId: string; role: FixRole; reviewId?: string | null }, durationMs: number | null, now = new Date()): Promise<void> {
  let q = db.from('model_router_decisions').update({ run_finished_at: now.toISOString(), run_duration_ms: durationMs !== null && Number.isFinite(durationMs) ? Math.max(0, Math.round(durationMs)) : null }).eq('fix_attempt_id', where.attemptId).eq('role', where.role).is('run_finished_at', null)
  if (where.reviewId) q = q.eq('fix_review_id', where.reviewId)
  const { error } = await q
  if (error && !missing(error)) rlog.warn('router run end not stored', { ...where, err: error.message })
}
