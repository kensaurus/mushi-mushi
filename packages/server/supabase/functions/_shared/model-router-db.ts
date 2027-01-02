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

import { addSkillOutcomes, type SkillArmRow } from './model-router-skill-arm.ts'
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { resolveLlmKeys } from './byok.ts'
import { listCursorModelsV1, type CursorModelInfo } from './cursor-cloud.ts'
import { canReach, loadCursorReach } from './cursor-repo-reach.ts'
import { capsOf, storedUsage, type CursorPool, type CursorUsage } from './cursor-usage.ts'
import { noDearerModel, priceLlmCall } from './llm-cost.ts'
import { log } from './logger.ts'
import { errorForLog } from './log-error.ts'
import {
  chooseModel,
  decidePlan,
  inheritPriors,
  isFixRole,
  modelFamily,
  modelIdOf,
  seededRandom,
  seedOf,
  validateModelSpec,
  priceOf,
  type CostEstimate,
  type CostInput,
  type CostUnit,
  type FixRole,
  type MeasuredCost,
  type PlanArms,
  type PlanDecision,
  type RiskTier,
  type RoleOutcome,
  type RouterAccount,
  type RouterPick,
  type RouterPriorRow,
  type TierValue,
} from './model-router.ts'
import { diagnosisMethodOf, strataSourceOf, type StrataReportRow } from './fix-outcome-strata.ts'
import { releaseFlagOn } from './rollout.ts'
import { readRows } from './paged-read.ts'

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
    rlog.warn('Cursor model list not refreshed; using the cached copy', { err: errorForLog(err), cached: cached.length })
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

/** The evidence with new releases on their line's evidence (inheritPriors), checked against the price list. */
export const withInheritedPriors = (priors: readonly RouterPriorRow[], catalog: readonly CursorModelInfo[]): Promise<RouterPriorRow[]> =>
  inheritPriors(priors, catalog, (next, prev) => noDearerModel(next, prev))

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
  const read = (known: boolean) => readRows('model_router_decisions', (count) => {
    const q = db
      .from('model_router_decisions')
      .select('role, model_id, pool, measured_pct, cost_usd_prior', { count })
      .not('measured_pct', 'is', null)
      // Only runs that ended: a running run's share is still growing.
      .not('run_finished_at', 'is', null)
      .gte('created_at', new Date(now.getTime() - COST_WINDOW_MS).toISOString())
    // A noted share is not a price: the run's end is unknown, or it shared a window with such a run.
    return known ? q.is('measure_note', null) : q
  })
  let { data, error } = await read(true)
  // Before migration 20261218270000 there is no note column.
  if (error) ({ data, error } = await read(false))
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

/** The newest published per-run cost of (role, model): its own row, or one copied from the release before it. */
function runCostRow(role: FixRole, id: string, priors: readonly RouterPriorRow[]): RouterPriorRow | undefined {
  return priors.filter((p) => p.metric === 'usd_per_run' && p.model_id?.toLowerCase() === id && p.roles.includes(role)).sort((a, b) => b.observed_on.localeCompare(a.observed_on))[0]
}

/**
 * List-price dollars per run for (role, model): a published per-run cost row for the role if one
 * exists, else the role's typical tokens priced by the catalog (priceLlmCall). Null = unpriced:
 * the catalog has no row for the model, and no number is made up for it.
 */
export async function listPriceUsd(role: FixRole, modelId: string, priors: readonly RouterPriorRow[], now = Date.now()): Promise<number | null> {
  const id = modelId.toLowerCase()
  const row = runCostRow(role, id, priors)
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
 * The keys whose last repo list has none of the app's linked repos: every agent they start for it
 * would fail. A key that was never listed, or an app with no linked repo, holds nothing back.
 */
async function keysThatSeeNoRepo(db: SupabaseClient, projectId: string, ids: string[]): Promise<Set<string>> {
  const reach = await loadCursorReach(db, ids)
  if (!reach.size) return new Set()
  const { data } = await db.from('project_repos').select('repo_url').eq('project_id', projectId)
  const repos = ((data ?? []) as Array<{ repo_url: string | null }>).map((r) => r.repo_url)
  return new Set(repos.length ? ids.filter((id) => repos.every((url) => canReach(reach.get(id) ?? null, url) === false)) : [])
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
  const blind = opts.named ? new Set<string>() : await keysThatSeeNoRepo(db, projectId, ids)
  const usable = (id: string, requireSpendDown: boolean) => {
    const r = rows.get(id)
    if (!r || r.status !== 'active' || blind.has(id)) return false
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
  | (Extract<RouterPick, { ok: true }> & { source: 'optimiser'; usdPrior: number | null; apiKey: string; why?: string })
  | { ok: true; source: 'setting' | 'override'; role: FixRole; spec: string; modelId: string; keyId: string | null; apiKey: string | null; why: string; lambda?: number; cost?: CostEstimate }
  | { ok: false; role: FixRole; why: string; candidates?: Extract<RouterPick, { ok: false }>['candidates'] }

/** One skill's arm outcomes for a role (read-only skill steps), in the outcome window; none before the migration. */
export async function loadSkillArm(db: SupabaseClient, role: FixRole, skillSlug: string, now = new Date()): Promise<SkillArmRow[]> {
  const { data, error } = await db
    .from('model_router_decisions')
    .select('model_id, audit_outcome')
    .eq('role', role)
    .eq('skill_slug', skillSlug)
    .not('audit_outcome', 'is', null)
    .gte('created_at', new Date(now.getTime() - OUTCOME_WINDOW_MS).toISOString())
    .limit(500)
  if (error) return []
  return (data ?? []) as SkillArmRow[]
}

/** The pacing multiplier μ per (key, pool); none read (or before the migration): 0. */
export async function loadPacing(db: SupabaseClient, keyIds: readonly string[]): Promise<Map<string, { first?: number; other?: number }>> {
  const out = new Map<string, { first?: number; other?: number }>()
  if (!keyIds.length) return out
  const { data, error } = await db.from('model_router_pacing').select('key_id, pool, mu').in('key_id', [...keyIds])
  if (error) return out
  for (const r of (data ?? []) as Array<{ key_id: string; pool: CursorPool; mu: number | string }>) {
    const cur = out.get(r.key_id) ?? {}
    cur[r.pool] = Math.max(0, Number(r.mu) || 0)
    out.set(r.key_id, cur)
  }
  return out
}

/**
 * The models that already failed this report (the cascade): earlier Cursor Cloud attempts that
 * failed, ended with no pull request, got a hold or fix-first review, or a red CI.
 */
export async function failedModelsForReport(db: SupabaseClient, reportId: string, exceptAttemptId: string): Promise<string[]> {
  const { data, error } = await db
    .from('fix_attempts')
    .select('id, status, pr_url, check_run_conclusion, llm_model')
    .eq('report_id', reportId)
    .eq('agent', 'cursor_cloud')
    .neq('id', exceptAttemptId)
    .not('llm_model', 'is', null)
    .limit(20)
  if (error || !data?.length) return []
  const rows = data as Array<{ id: string; status: string; pr_url: string | null; check_run_conclusion: string | null; llm_model: string }>
  const { data: reviews } = await db.from('fix_reviews').select('fix_attempt_id, verdict').in('fix_attempt_id', rows.map((r) => r.id))
  const held = new Set(((reviews ?? []) as Array<{ fix_attempt_id: string; verdict: string | null }>).filter((r) => r.verdict === 'hold' || r.verdict === 'fix_first').map((r) => r.fix_attempt_id))
  return [...new Set(rows
    .filter((r) => r.status === 'failed' || (r.status === 'completed' && !r.pr_url) || r.check_run_conclusion === 'failure' || r.check_run_conclusion === 'timed_out' || held.has(r.id))
    .map((r) => modelIdOf(r.llm_model)))]
}

async function roleCosts(role: FixRole, priors: readonly RouterPriorRow[], measured: MeasuredCost[]): Promise<Map<string, CostInput>> {
  const ids = [...new Set(priors.filter((p) => p.model_id && p.roles.includes(role)).map((p) => p.model_id!.toLowerCase()))]
  const costs = new Map<string, CostInput>()
  for (const id of ids) {
    const m = measured.filter((x) => x.role === role && x.model_id === id)
    const runs = m.reduce((s, x) => s + x.runs, 0)
    const usdFrom = runCostRow(role, id, priors)?.inherited_from
    costs.set(id, { usd: await listPriceUsd(role, id, priors), ...(usdFrom ? { usdFrom } : {}), measured: runs ? { runs, pct: m.reduce((s, x) => s + x.pct_per_run * x.runs, 0) / runs } : null })
  }
  return costs
}

export interface PickInput {
  projectId: string
  role: FixRole
  attemptId: string
  override?: string | null
  namedKeyId?: string | null
  preferKeyId?: string | null
  anyActive?: boolean
  writerModel?: string | null
  /** Review: the change's risk tier. */
  tier?: RiskTier | null
  /** Review: what a verdict on this tier is worth (model-router.ts tierValue; model-router-harm.ts). */
  tierValue?: TierValue | null
  /** Spend-down's pool hint: only models billing it. */
  poolHint?: CursorPool | null
  /** Write: the report, for the cascade (models that already failed it). */
  reportId?: string | null
  /** Price this model (one an app's setting fixed) instead of picking: its λ and cost. */
  priceModel?: string | null
  /** A read-only skill step: that skill's own arm outcomes join the role's (model-router-skill-arm.ts). */
  skillSlug?: string | null
  /** Never a model of this family (a verification of another model's answer). Overrides a setting or override of that family. */
  avoidFamily?: string | null
  now?: Date
}

/** An app's role model as it will run: checked against Cursor's list when there is one. */
const settingSpec = (setting: string, catalog: readonly CursorModelInfo[]) => (catalog.length ? validateModelSpec(setting, catalog) : { ok: true as const, spec: setting })

/**
 * What a dialog can say about the writer's model before the fix starts, by pickRoleModel's own order.
 * `setting`: the app fixed it. `mushi`: the optimiser draws it when the fix starts (the draw needs the
 * attempt), so `model` is only what the last fix ran. `app`: no router, the app's saved Cursor model.
 */
export async function writerModelAhead(db: SupabaseClient, projectId: string, saved: string | null, now = new Date()): Promise<{ modelBy: 'setting' | 'mushi' | 'app'; model: string | null }> {
  if (!(await routerFlagOn(db, projectId))) return { modelBy: 'app', model: saved }
  const setting = (await readRoleSettings(db, projectId)).write
  if (setting) {
    const checked = settingSpec(setting, await loadRouterCatalog(db, null, now))
    if (checked.ok) return { modelBy: 'setting', model: checked.spec }
  }
  const { data } = await db.from('fix_attempts').select('llm_model').eq('project_id', projectId).eq('agent', 'cursor_cloud').not('llm_model', 'is', null).order('created_at', { ascending: false }).limit(1).maybeSingle()
  return { modelBy: 'mushi', model: (data as { llm_model?: string | null } | null)?.llm_model ?? null }
}

/**
 * One role's model for one fix: the dispatch's own model, else the app's per-role setting
 * (validated against the live list), else the optimiser (model-router.ts). The seed is the attempt
 * and role, so a retried pick draws the same sample.
 */
export async function pickRoleModel(db: SupabaseClient, input: PickInput): Promise<RolePick> {
  const now = input.now ?? new Date()
  const accounts = await routerAccounts(db, input.projectId, { named: input.namedKeyId ?? null, prefer: input.preferKeyId ?? null, anyActive: input.anyActive === true, now })
  const catalog = await loadRouterCatalog(db, accounts[0]?.key ?? null, now)
  const avoid = input.avoidFamily ? input.avoidFamily.trim().toLowerCase() || null : null
  if (input.override && !input.priceModel && !(avoid && modelFamily(input.override) === avoid)) {
    return { ok: true, source: 'override', role: input.role, spec: input.override, modelId: modelIdOf(input.override), keyId: accounts[0]?.keyId ?? null, apiKey: accounts[0]?.key ?? null, why: 'the dispatch named its model' }
  }
  const saved = input.priceModel ? null : (await readRoleSettings(db, input.projectId))[input.role]
  // A saved model of the avoided family is passed over for the optimiser, never used.
  const setting = saved && avoid && modelFamily(saved) === avoid ? null : saved
  if (setting) {
    const checked = settingSpec(setting, catalog)
    if (checked.ok) {
      return { ok: true, source: 'setting', role: input.role, spec: checked.spec, modelId: modelIdOf(setting), keyId: accounts[0]?.keyId ?? null, apiKey: accounts[0]?.key ?? null, why: "the app's setting for this role" }
    }
    rlog.warn("app's role model is not valid for Cursor now; the optimiser picks", { projectId: input.projectId, role: input.role, why: checked.why })
  }
  if (!accounts.length) return { ok: false, role: input.role, why: 'no Cursor account may pay for this run' }
  if (!catalog.length) return { ok: false, role: input.role, why: "Cursor's model list could not be read" }
  const [storedPriors, roleOutcomes, measured, pacing, skillRows] = await Promise.all([loadRouterPriors(db), loadRouterOutcomes(db, now), loadMeasuredCosts(db, now), loadPacing(db, accounts.map((a) => a.keyId)), input.skillSlug ? loadSkillArm(db, input.role, input.skillSlug, now) : Promise.resolve([])])
  const outcomes = skillRows.length ? addSkillOutcomes(roleOutcomes, input.role, skillRows) : roleOutcomes
  if (!storedPriors.length) return { ok: false, role: input.role, why: 'no stored evidence (migration not applied)' }
  const priors = await withInheritedPriors(storedPriors, catalog)
  const costs = await roleCosts(input.role, priors, measured.measured)
  const writeCosts = input.role === 'write' ? costs : await roleCosts('write', priors, measured.measured)
  const failedModels = input.role === 'write' && input.reportId ? await failedModelsForReport(db, input.reportId, input.attemptId).catch(() => []) : []
  const routerAccts: RouterAccount[] = accounts.map((a) => ({ keyId: a.keyId, usage: a.usage, caps: a.caps, pacing: pacing.get(a.keyId) ?? {} }))
  // A pool is priced in its own percent once any routed run on it has been metered (ADR 0140).
  const units: Record<CursorPool, CostUnit> = {
    first: measured.measured.some((m) => m.pool === 'first') ? 'pct' : 'usd',
    other: measured.measured.some((m) => m.pool === 'other') ? 'pct' : 'usd',
  }
  const routerInput = { role: input.role, catalog, priors, outcomes, costs, writeCosts, k: measured.k, units, accounts: routerAccts, now }
  // An app's setting fixed the model: price it all the same, for the plan step's threshold.
  if (input.priceModel) {
    const priced = priceOf({ ...routerInput, seed: 0 }, input.priceModel)
    return priced
      ? { ok: true, source: 'setting', role: input.role, spec: input.priceModel, modelId: modelIdOf(input.priceModel), keyId: accounts[0]!.keyId, apiKey: accounts[0]!.key, why: "the app's setting for this role", lambda: priced.lambda, cost: priced.cost }
      : { ok: false, role: input.role, why: 'the set model has no evidence for this role' }
  }
  const pick = chooseModel({
    role: input.role,
    catalog,
    priors,
    outcomes,
    costs,
    writeCosts,
    k: measured.k,
    units,
    accounts: routerAccts,
    writerModel: input.writerModel ?? null,
    tier: input.tier ?? null,
    value: input.tierValue?.v ?? null,
    poolHint: input.poolHint ?? null,
    avoidFamily: avoid,
    failedModels,
    now,
    seed: seedOf(`${input.attemptId}:${input.role}`),
  })
  if (!pick.ok) return { ok: false, role: input.role, why: pick.why, candidates: pick.candidates }
  const tv = input.role === 'review' ? input.tierValue : null
  const why = [
    ...(pick.inheritedFrom ? [`evidence${pick.cost.inheritedFrom ? ' and cost per run' : ''} inherited from ${pick.inheritedFrom}`] : []),
    ...(tv ? [`V_tier ${tv.v.toFixed(2)} (tier ${input.tier ?? 3}, n ${tv.n}, ${tv.source.replace(/_/g, ' ')})`] : []),
  ].join('; ')
  return {
    ...pick,
    source: 'optimiser',
    usdPrior: costs.get(pick.modelId.toLowerCase())?.usd ?? null,
    apiKey: accounts.find((a) => a.keyId === pick.keyId)!.key,
    ...(why ? { why } : {}),
  }
}

/** Per kind of report: fix outcomes with and without a plan (model_router_plan_arms), cached a minute. */
let armsCache: { at: number; rows: Map<string, PlanArms> } | null = null
export async function loadPlanArms(db: SupabaseClient, kind: string, now = new Date()): Promise<PlanArms> {
  if (!armsCache || now.getTime() - armsCache.at > 60_000) {
    const { data, error } = await db.rpc('model_router_plan_arms', { p_since: new Date(now.getTime() - OUTCOME_WINDOW_MS).toISOString() })
    const rows = new Map<string, PlanArms>()
    if (!error) {
      for (const r of (data ?? []) as Array<{ kind: string; with_plan: boolean; successes: number | string; failures: number | string }>) {
        const cur = rows.get(r.kind) ?? { withPlan: { successes: 0, failures: 0 }, withoutPlan: { successes: 0, failures: 0 } }
        cur[r.with_plan ? 'withPlan' : 'withoutPlan'] = { successes: Number(r.successes) || 0, failures: Number(r.failures) || 0 }
        rows.set(r.kind, cur)
      }
    }
    armsCache = { at: now.getTime(), rows }
  }
  return armsCache.rows.get(kind) ?? { withPlan: { successes: 0, failures: 0 }, withoutPlan: { successes: 0, failures: 0 } }
}

/** The app's plan step setting: 'on', 'off', or null (the optimiser). Before the migration: null. */
export async function readPlanMode(db: SupabaseClient, projectId: string): Promise<'on' | 'off' | null> {
  const { data, error } = await db.from('project_settings').select('fix_plan_mode').eq('project_id', projectId).maybeSingle()
  const v = error ? null : (data as { fix_plan_mode?: unknown } | null)?.fix_plan_mode
  return v === 'on' || v === 'off' ? v : null
}

/** A report's kind (ADR 0134): how it was diagnosed × where it came from. */
export function reportKindOf(report: Record<string, unknown>): string {
  return `${diagnosisMethodOf(report as StrataReportRow)}:${strataSourceOf(report.source as string | null | undefined)}`
}

/**
 * Whether this fix gets a plan step: the plan bandit for its kind of report against the planner's
 * credit (λ of its pool × its cost). A planner an app's setting fixed is priced the same way
 * (pickRoleModel priceModel), never at 0.
 */
export async function decidePlanStep(
  db: SupabaseClient,
  input: { projectId: string; attemptId: string; report: Record<string, unknown>; planPick: Exclude<RolePick, { ok: false }>; namedKeyId?: string | null; poolHint?: CursorPool | null },
): Promise<PlanDecision & { kind: string; lambda: number; planCost: number }> {
  const kind = reportKindOf(input.report)
  const [arms, mode] = await Promise.all([loadPlanArms(db, kind), readPlanMode(db, input.projectId)])
  let p: Exclude<RolePick, { ok: false }> = input.planPick
  if (p.source !== 'optimiser' && p.lambda === undefined) {
    const priced = await pickRoleModel(db, { projectId: input.projectId, role: 'plan', attemptId: input.attemptId, priceModel: p.spec, namedKeyId: input.namedKeyId ?? null, poolHint: input.poolHint ?? null })
    if (priced.ok) p = priced
  }
  // Unpriced even so (no evidence for the set model): the plan step never looks free.
  const lambda = p.lambda ?? Number.POSITIVE_INFINITY
  const planCost = p.cost?.value ?? 1
  const d = decidePlan(arms, lambda, planCost, seededRandom(seedOf(`${input.attemptId}:plan-step`)), mode)
  return { ...d, kind, lambda, planCost }
}

/**
 * A review follow-up's writer (ADR 0140): on the router's apps, a `write` pick through the
 * optimiser, paid by the follow-up's own key and limited to the pool the fix's dispatch was sent to
 * spend (its `spend_down_pool`). Null when the router is off for the app or nothing could be picked:
 * the follow-up then runs the model it would have run before.
 */
export async function routeFollowupWriter(
  db: SupabaseClient,
  input: { projectId: string; attemptId: string; reportId: string | null; keyId: string; now?: Date },
): Promise<Exclude<RolePick, { ok: false }> | null> {
  if (!(await routerFlagOn(db, input.projectId))) return null
  const { data } = await db
    .from('fix_dispatch_jobs')
    .select('dispatch_metadata')
    .eq('fix_attempt_id', input.attemptId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  const hint = ((data as { dispatch_metadata?: Record<string, unknown> | null } | null)?.dispatch_metadata ?? {}).spend_down_pool
  const pick = await pickRoleModel(db, {
    projectId: input.projectId,
    role: 'write',
    attemptId: input.attemptId,
    namedKeyId: input.keyId,
    poolHint: hint === 'first' || hint === 'other' ? hint : null,
    reportId: input.reportId,
    ...(input.now ? { now: input.now } : {}),
  })
  if (!pick.ok) {
    log.child('model-router').info('No routed follow-up writer; the saved model runs', { attemptId: input.attemptId, why: pick.why })
    return null
  }
  return pick
}

/** Store one pick. Best effort: a failed write never stops the fix. Returns the row id. */
export async function recordRouterDecision(
  db: SupabaseClient,
  row: {
    projectId: string
    attemptId: string | null
    reviewId?: string | null
    pick: Exclude<RolePick, { ok: false }>
    keyId?: string | null
    runAgentId?: string | null
    reportKind?: string | null
    tier?: RiskTier | null
    plan?: { ran: boolean; uplift: number; threshold: number } | null
  },
): Promise<string | null> {
  const p = row.pick
  const opt = p.source === 'optimiser' ? p : null
  const base: Record<string, unknown> = {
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
    quality_mean: opt?.mean ?? null,
    quality_sample: opt?.sample ?? null,
    alpha: opt?.alpha ?? null,
    beta: opt?.beta ?? null,
    cost_value: opt?.cost.value ?? null,
    // A pool once metered is priced in its own percent, else list-price dollars (ADR 0140).
    cost_unit: opt ? opt.cost.unit : null,
    cost_usd_prior: opt?.usdPrior ?? null,
    candidates: opt
      ? opt.candidates.map((c) => ({ model: c.modelId, pool: c.pool, mean: round(c.mean), ci: [round(c.ci[0]), round(c.ci[1])], sample: round(c.sample), cost: round(c.cost.value), unit: c.cost.unit, cost_source: c.cost.source, ...(c.cost.inheritedFrom ? { cost_inherited_from: c.cost.inheritedFrom } : {}), lambda: round(c.lambda), score: round(c.score), ...(c.inheritedFrom ? { inherited_from: c.inheritedFrom } : {}), ...(c.excluded ? { excluded: c.excluded } : {}) }))
      : [],
    why: (opt ? opt.why ?? null : (p as { why: string }).why)?.slice(0, 300) ?? null,
    run_agent_id: row.runAgentId ?? null,
  }
  // Columns of migration 20261217140000; dropped once if the database does not have them yet.
  const extra: Record<string, unknown> = {
    cost_source: opt?.cost.source ?? null,
    lambda_opp: opt?.lambdaOpp ?? null,
    lambda_pace: opt?.lambdaPace ?? null,
    ci_low: opt ? opt.ci[0] : null,
    ci_high: opt ? opt.ci[1] : null,
    report_kind: row.reportKind ?? null,
    risk_tier: row.tier ?? null,
    plan_ran: row.plan ? row.plan.ran : null,
    plan_uplift: row.plan ? row.plan.uplift : null,
    plan_threshold: row.plan && Number.isFinite(row.plan.threshold) ? row.plan.threshold : null,
    run_started_at: row.runAgentId ? new Date().toISOString() : null,
  }
  let res = await db.from('model_router_decisions').insert({ ...base, ...extra }).select('id').single()
  if (res.error && missing(res.error)) res = await db.from('model_router_decisions').insert({ ...base, cost_source: extra.cost_source === 'estimated' ? 'unknown' : extra.cost_source }).select('id').single()
  if (res.error) {
    if (!missing(res.error)) rlog.warn('router decision not stored', { role: p.role, err: errorForLog(res.error) })
    return null
  }
  return (res.data as { id: string }).id
}

/** A routed run started (the writer after its plan step): its agent, key and start time. */
export async function markRouterRunStarted(db: SupabaseClient, decisionId: string, agentId: string, keyId: string | null): Promise<void> {
  const at = new Date().toISOString()
  let r = await db.from('model_router_decisions').update({ run_agent_id: agentId, key_id: keyId, run_started_at: at }).eq('id', decisionId)
  if (r.error && missing(r.error)) r = await db.from('model_router_decisions').update({ run_agent_id: agentId, key_id: keyId }).eq('id', decisionId)
}

const round = (n: number) => Math.round(n * 10_000) / 10_000

export { markRouterRunFinished } from './model-router-run.ts'
