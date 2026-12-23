/**
 * FILE: packages/server/supabase/functions/_shared/llm-budget.ts
 * PURPOSE: Enforce project_settings.monthly_llm_budget_usd (Plan 020 P-2).
 *
 * The budget was stored and drawn on the Costs page, but nothing read it on
 * the call path: a project could spend past it without limit.
 *
 * What counts toward the budget — the same number the Costs page shows as
 * "this month" (api/routes/costs.ts spendMonthUsd):
 *   - every `llm_invocations` row of the project since 00:00 UTC on the 1st,
 *     at its stored cost_usd (priced at write time from the shared price
 *     catalog, _shared/llm-cost.ts), whatever the key: the project's own BYOK keys and the
 *     platform key both count, because the budget is the owner's own cap on
 *     what their app's bugs cost them;
 *   - legacy `llm_cost_usd` ledger rows in the same window.
 * Embeddings (code indexing, search) write llm_invocations rows (stage
 * 'embedding', since 2026-10-04), so they count toward the budget, but they
 * resolve keys with `purpose: 'embedding'` and are never blocked by it.
 *
 * Where it is enforced: `withLlmFailover` / `withAnthropicOrOpenAi` and
 * `resolveLlmKey` for anthropic/openai — the shared path every generation
 * call goes through. Over budget, they throw `LlmBudgetExceededError` before
 * any provider call; the caller records it on the report or job.
 *
 * Failure policy: a budget read that fails throws `LlmBudgetUnavailableError`
 * and the shared path refuses the call (fail closed, ADR 0092): an unread
 * budget is not an unlimited one. Stage 1 triage falls back to heuristics
 * (isStage1LlmUnavailable), so a failed read does not take triage dark.
 *
 * Unpriced calls (cost_usd NULL: the book had no price in force, or could
 * not be reached) stay unpriced on their rows, but the budget does not let
 * them through for free (owner, 2026-12-02: it must hold for every app and
 * for model ids the book does not have yet). Their tokens, summed per model,
 * count at `budgetEstimateUsd` (_shared/llm-cost.ts): the model's own price
 * if the book has it now, else the highest price the book gives that usage
 * on any model Mushi knows from the same provider. That estimate is part of
 * `spendUsd`, so headroom, alerts and `over` all include it, and
 * `unpricedEstimateUsd` says how much. While the book cannot be reached the
 * figure comes from the prices it already put on this app's own calls this
 * month (`ledgerCeilingUsd`). Calls no figure exists for (no such call yet, a
 * self-hosted install without a price source, a call without token counts) are
 * counted in
 * `unestimatedCalls`, named in `unestimatedWhy`, and add no dollars.
 *
 * Pure apart from the injected client and estimator; no Deno globals.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { budgetEstimateUsd, normalizeTokenUsage, providerForModel, type LlmCostInput } from './llm-cost.ts'

/**
 * Same rule as the Costs page: the stored cost, or null when the row is
 * unpriced. A row is never re-priced here: a missing price is not a number.
 */
export function resolveCostUsd(persisted: number | string | null | undefined): number | null {
  if (persisted == null) return null
  const n = Number(persisted)
  return Number.isFinite(n) ? n : null
}

export function utcMonthStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
}

/**
 * The sentence every budget message adds when part of the spend is the
 * estimate for unpriced calls, so "$5.00 of $5.00" can be squared with a
 * Costs page that shows less. Empty when nothing was estimated.
 */
export function unpricedEstimateNote(s: { unpricedEstimateUsd?: number; unpricedCalls?: number; unestimatedCalls?: number }): string {
  const usd = s.unpricedEstimateUsd ?? 0
  if (!(usd > 0)) return ''
  // Only the calls the estimate covers; ones with no figure add nothing.
  const calls = Math.max(0, (s.unpricedCalls ?? 0) - (s.unestimatedCalls ?? 0))
  return ` That includes an estimated $${usd.toFixed(2)} for ${calls} call${calls === 1 ? '' : 's'} not yet priced, counted at the most they could cost by the price book.`
}

/** One call's tokens by the kinds the price book rates apart, and its whole prompt. */
interface CallTokens {
  kinds: [input: number, output: number, cacheRead: number, cacheWrite: number]
  prompt: number
}

function callTokens(c: LlmCostInput): CallTokens {
  const t = normalizeTokenUsage(providerForModel(c.model), c)
  return { kinds: [t.uncachedInput, c.outputTokens ?? 0, t.cacheRead, t.cacheWrite], prompt: t.totalInput }
}

/**
 * The most `usage` can cost, from calls of the same model the price book
 * already priced: no token kind can cost more each than a whole call that used
 * it, divided by how many it used, so the lowest such quotient is a ceiling on
 * that kind's rate. Only calls with a prompt at least as long as
 * `longestPrompt` count, because a longer prompt can move to a dearer tier.
 * Null when a kind has no such call, or no tokens were counted: then there is no
 * figure. Holds no price of its own. Pure; exported for tests.
 */
export function ledgerCeilingUsd(
  usage: LlmCostInput,
  longestPrompt: number,
  priced: ReadonlyArray<LlmCostInput & { costUsd: number }>,
): number | null {
  const peers = priced.filter((p) => p.costUsd > 0).map((p) => ({ ...callTokens(p), costUsd: p.costUsd })).filter((p) => p.prompt >= longestPrompt)
  let usd: number | null = null
  for (const [kind, used] of callTokens(usage).kinds.entries()) {
    if (used <= 0) continue
    const rates = peers.filter((p) => p.kinds[kind]! > 0).map((p) => p.costUsd / p.kinds[kind]!)
    if (rates.length === 0) return null
    usd = (usd ?? 0) + used * Math.min(...rates)
  }
  return usd
}

export class LlmBudgetExceededError extends Error {
  readonly code = 'LLM_BUDGET_EXCEEDED'
  constructor(
    readonly projectId: string,
    readonly spendUsd: number,
    readonly budgetUsd: number,
    readonly resetsAt: string,
    note = '',
  ) {
    super(
      `llm_budget_exceeded: this project has spent $${spendUsd.toFixed(2)} of its $${budgetUsd.toFixed(2)} ` +
        `monthly LLM budget, so Mushi Mushi stopped calling the model. Raise the budget on the Costs page, ` +
        `or it resets on ${resetsAt.slice(0, 10)}.${note}`,
    )
    this.name = 'LlmBudgetExceededError'
  }
}

export class LlmBudgetUnavailableError extends Error {
  readonly code = 'LLM_BUDGET_UNAVAILABLE'
  constructor(what: string, detail: string) {
    super(
      `llm_budget_unavailable: Mushi Mushi could not read this app's AI budget (${what}: ${detail}), so it did not call the model. ` +
        `Try again in a minute; if it keeps happening, check Health.`,
    )
    this.name = 'LlmBudgetUnavailableError'
  }
}

export interface LlmBudgetState {
  budgetUsd: number | null
  /**
   * Spend counted against the budget this UTC month: priced calls plus the
   * conservative estimate for unpriced ones. Counting stops once priced
   * spend reaches the budget.
   */
  spendUsd: number
  /** Calls this month the book could not price (counted up to where spend counting stopped). */
  unpricedCalls: number
  /** Input + output tokens of those calls. */
  unpricedTokens: number
  /** The part of spendUsd that is an estimate for unpriced calls. */
  unpricedEstimateUsd: number
  /** Unpriced calls no estimate exists for; they add no dollars. */
  unestimatedCalls: number
  /** Model and stored reason of those calls, one line per model, for the log. */
  unestimatedWhy?: string[]
  over: boolean
  resetsAt: string
}

const PAGE = 1000

/**
 * Read the budget and this month's spend. No budget → no spend query, unless
 * `alertUsd` is given: then spend is counted up to that line for the monthly
 * alert (ADR 0092), `budgetUsd` stays null and `over` stays false.
 * Throws LlmBudgetUnavailableError on any failed read.
 */
export async function readLlmBudgetState(
  db: SupabaseClient,
  projectId: string,
  now: Date = new Date(),
  estimate: (call: LlmCostInput) => Promise<number | null> = budgetEstimateUsd,
  alertUsd: number | null = null,
): Promise<LlmBudgetState> {
  const monthStart = utcMonthStart(now)
  const resetsAt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString()

  const { data: settings, error: settingsErr } = await db
    .from('project_settings')
    .select('monthly_llm_budget_usd')
    .eq('project_id', projectId)
    .maybeSingle()
  if (settingsErr) throw new LlmBudgetUnavailableError('budget', settingsErr.message)
  const raw = (settings as { monthly_llm_budget_usd?: unknown } | null)?.monthly_llm_budget_usd
  const budgetUsd = raw == null ? null : Number(raw)
  const hasBudget = budgetUsd != null && Number.isFinite(budgetUsd)
  const alertLine = alertUsd != null && Number.isFinite(alertUsd) && alertUsd > 0 ? alertUsd : null
  if (!hasBudget && alertLine == null) {
    return { budgetUsd: null, spendUsd: 0, unpricedCalls: 0, unpricedTokens: 0, unpricedEstimateUsd: 0, unestimatedCalls: 0, over: false, resetsAt }
  }
  // Where counting may stop: the cap, else the alert line.
  const limit = hasBudget ? (budgetUsd as number) : (alertLine as number)

  const since = monthStart.toISOString()
  let spendUsd = 0
  let unpricedCalls = 0
  let unpricedTokens = 0
  // Unpriced usage summed per model: one estimate per model, not per row.
  const unpriced = new Map<string, { usage: LlmCostInput; calls: number; longestPrompt: number; reason: string | null }>()
  // Priced calls per model: the figure to fall back on while the book is unreachable.
  const priced = new Map<string, Array<LlmCostInput & { costUsd: number }>>()
  // Unpriced calls that stored no tokens: any estimate would be $0 and look covered.
  const uncounted = new Map<string, { calls: number; reason: string | null }>()
  for (let from = 0; spendUsd < limit; from += PAGE) {
    const { data, error } = await db
      .from('llm_invocations')
      .select('used_model, input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens, cost_usd, price_source, unpriced_reason')
      .eq('project_id', projectId)
      .gte('created_at', since)
      .order('created_at', { ascending: true })
      .range(from, from + PAGE - 1)
    if (error) throw new LlmBudgetUnavailableError('llm_invocations', error.message)
    const rows = (data ?? []) as Array<{
      used_model: string | null
      input_tokens: number | null
      output_tokens: number | null
      cache_read_input_tokens?: number | null
      cache_creation_input_tokens?: number | null
      cost_usd: number | null
      price_source?: string | null
      unpriced_reason?: string | null
    }>
    for (const r of rows) {
      const cost = resolveCostUsd(r.cost_usd)
      const model = r.used_model ?? ''
      const call: LlmCostInput = {
        model,
        inputTokens: r.input_tokens,
        outputTokens: r.output_tokens,
        cacheReadTokens: r.cache_read_input_tokens,
        cacheWriteTokens: r.cache_creation_input_tokens,
      }
      if (cost === null) {
        unpricedCalls++
        if (callTokens(call).kinds.every((n) => n <= 0)) {
          const u = uncounted.get(model) ?? { calls: 0, reason: r.unpriced_reason ?? null }
          u.calls++
          uncounted.set(model, u)
          continue
        }
        unpricedTokens += (r.input_tokens ?? 0) + (r.output_tokens ?? 0)
        const u = unpriced.get(model) ?? { usage: { model, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, at: now }, calls: 0, longestPrompt: 0, reason: null }
        u.usage.inputTokens! += r.input_tokens ?? 0
        u.usage.outputTokens! += r.output_tokens ?? 0
        u.usage.cacheReadTokens! += r.cache_read_input_tokens ?? 0
        u.usage.cacheWriteTokens! += r.cache_creation_input_tokens ?? 0
        u.calls++
        u.longestPrompt = Math.max(u.longestPrompt, callTokens(call).prompt)
        u.reason ??= r.unpriced_reason ?? null
        unpriced.set(model, u)
      } else {
        spendUsd += cost
        // A provider's own charge can carry a discount, so it is no ceiling.
        if (cost > 0 && r.price_source !== 'vendor_actual') {
          const seen = priced.get(model) ?? []
          seen.push({ ...call, costUsd: cost })
          priced.set(model, seen)
        }
      }
    }
    if (rows.length < PAGE) break
  }
  if (spendUsd < limit) {
    const { data, error } = await db
      .from('llm_cost_usd')
      .select('cost_usd')
      .eq('project_id', projectId)
      .gte('occurred_at', since)
    if (error) throw new LlmBudgetUnavailableError('llm_cost_usd', error.message)
    for (const r of (data ?? []) as Array<{ cost_usd: number | null }>) spendUsd += Number(r.cost_usd ?? 0)
  }

  let unpricedEstimateUsd = 0
  let unestimatedCalls = 0
  const unestimatedWhy: string[] = []
  const noFigure = (model: string | null | undefined, g: { calls: number; reason: string | null }) => {
    unestimatedCalls += g.calls
    unestimatedWhy.push(`${model || 'no model id'}: ${g.reason ?? 'no reason stored'}`.slice(0, 200))
  }
  for (const [model, g] of uncounted) noFigure(model, g)
  if (spendUsd < limit) {
    const groups = [...unpriced.values()]
    const estimates = await Promise.all(groups.map((g) => estimate(g.usage).catch(() => null)))
    groups.forEach((g, i) => {
      const fromBook = estimates[i]
      const usd = typeof fromBook === 'number' && Number.isFinite(fromBook)
        ? fromBook
        : ledgerCeilingUsd(g.usage, g.longestPrompt, priced.get(g.usage.model ?? '') ?? [])
      if (usd === null) {
        noFigure(g.usage.model, g)
      } else {
        unpricedEstimateUsd += usd
      }
    })
    spendUsd += unpricedEstimateUsd
  }

  return { budgetUsd: hasBudget ? budgetUsd : null, spendUsd, unpricedCalls, unpricedTokens, unpricedEstimateUsd, unestimatedCalls, unestimatedWhy, over: hasBudget && spendUsd >= (budgetUsd as number), resetsAt }
}

/** Per-isolate cache: the hot path (fast-filter, every report) reads at most once a minute per project. */
const CACHE_TTL_MS = 60_000
const cache = new Map<string, { state: LlmBudgetState; at: number }>()

export function resetLlmBudgetCache(): void {
  cache.clear()
}

/** Throws LlmBudgetExceededError when the project is at or over its budget. */
export async function assertLlmBudget(
  db: SupabaseClient,
  projectId: string,
  now: Date = new Date(),
): Promise<LlmBudgetState> {
  const hit = cache.get(projectId)
  let state: LlmBudgetState
  if (hit && now.getTime() - hit.at < CACHE_TTL_MS) {
    state = hit.state
  } else {
    state = await readLlmBudgetState(db, projectId, now)
    cache.set(projectId, { state, at: now.getTime() })
  }
  if (state.over && state.budgetUsd != null) {
    throw new LlmBudgetExceededError(projectId, state.spendUsd, state.budgetUsd, state.resetsAt, unpricedEstimateNote(state))
  }
  return state
}

/** Providers whose calls are LLM generations the budget covers. */
export function isBudgetedProvider(provider: string): boolean {
  return provider === 'anthropic' || provider === 'openai' || provider === 'openrouter'
}
