/**
 * FILE: packages/server/supabase/functions/_shared/ai-scan/token-report.ts
 * PURPOSE: Where an app's model tokens go, and what would cut them (ADR 0101,
 *          the token part). Pure: rows of llm_invocations in, a report out.
 *
 * Per stage (the step that called the model): calls, spend, input tokens
 * (median and p95), how much input was read from the prompt cache, the
 * models used and the failure rate. Then plain suggestions, each tied to the
 * number that triggered it:
 *   - cache_low: long prompts, little read from cache (prompt caching);
 *   - oversized: some calls send far more context than usual (trim it);
 *   - smaller_model: short answers from a top model (try a smaller one on the
 *     stage's golden set first, ADR 0089; never switched automatically);
 *   - failing: many calls fail, and each retry pays its input again.
 * No model, no guesses about prices: spend is the recorded cost_usd.
 */

export interface LlmRow {
  stage: string | null
  function_name: string | null
  used_model: string | null
  status: string | null
  input_tokens: number | null
  output_tokens: number | null
  cache_read_input_tokens: number | null
  cache_creation_input_tokens: number | null
  cost_usd: number | string | null
}

export type TokenSuggestionKind = 'cache_low' | 'oversized' | 'smaller_model' | 'failing'

export interface TokenSuggestion {
  kind: TokenSuggestionKind
  stage: string
  text: string
}

export interface StageUsage {
  stage: string
  calls: number
  costUsd: number
  /** Share of the window's spend, 0..1. */
  share: number
  inputMedian: number
  inputP95: number
  outputMedian: number
  /** Input tokens read from the cache over all input tokens, 0..1; null when nothing was recorded. */
  cacheReadRate: number | null
  failRate: number
  models: string[]
}

export interface TokenReport {
  calls: number
  costUsd: number
  stages: StageUsage[]
  suggestions: TokenSuggestion[]
}

/** Thresholds, named so the tests and the docs can quote them. */
export const TOKEN_RULES = {
  minCalls: 20,
  cacheMinMedianInput: 2_000,
  cacheMaxReadRate: 0.1,
  oversizedRatio: 3,
  oversizedMinP95: 20_000,
  smallAnswerTokens: 300,
  failRate: 0.1,
} as const

/** Model ids that are a provider's top tier (a smaller sibling exists). */
const TOP_MODEL = /\b(opus|gpt-5(?:\.\d+)?(?!-(?:mini|nano))|o3(?!-mini)|gemini-[\d.]+-pro|grok-[\d.]+(?!-(?:mini|fast)))\b/i

function num(v: unknown): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : 0
  return Number.isFinite(n) ? n : 0
}

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))
  return sorted[i]
}

const fmt = (n: number) => (n >= 10_000 ? `${Math.round(n / 1000)}k` : String(Math.round(n)))
const pct = (r: number) => `${Math.round(r * 100)}%`

export function tokenReport(rows: readonly LlmRow[]): TokenReport {
  const by = new Map<string, LlmRow[]>()
  for (const r of rows) {
    const stage = (r.stage || r.function_name || 'other').slice(0, 80)
    const list = by.get(stage) ?? []
    list.push(r)
    by.set(stage, list)
  }
  const totalCost = rows.reduce((s, r) => s + num(r.cost_usd), 0)
  const stages: StageUsage[] = []
  const suggestions: TokenSuggestion[] = []
  for (const [stage, list] of by) {
    const inputs = list.map((r) => num(r.input_tokens) + num(r.cache_read_input_tokens) + num(r.cache_creation_input_tokens)).sort((a, b) => a - b)
    const outputs = list.map((r) => num(r.output_tokens)).sort((a, b) => a - b)
    const cacheRead = list.reduce((s, r) => s + num(r.cache_read_input_tokens), 0)
    const allInput = inputs.reduce((s, n) => s + n, 0)
    const cacheKnown = list.some((r) => r.cache_read_input_tokens !== null || r.cache_creation_input_tokens !== null)
    const cost = list.reduce((s, r) => s + num(r.cost_usd), 0)
    const failed = list.filter((r) => r.status !== 'success').length
    const models = [...new Set(list.map((r) => r.used_model).filter((m): m is string => !!m))].sort()
    const u: StageUsage = {
      stage,
      calls: list.length,
      costUsd: Math.round(cost * 10_000) / 10_000,
      share: totalCost > 0 ? cost / totalCost : 0,
      inputMedian: quantile(inputs, 0.5),
      inputP95: quantile(inputs, 0.95),
      outputMedian: quantile(outputs, 0.5),
      cacheReadRate: cacheKnown && allInput > 0 ? cacheRead / allInput : null,
      failRate: list.length ? failed / list.length : 0,
      models,
    }
    stages.push(u)
    if (u.calls < TOKEN_RULES.minCalls) continue
    if (u.inputMedian >= TOKEN_RULES.cacheMinMedianInput && (u.cacheReadRate ?? 0) < TOKEN_RULES.cacheMaxReadRate) {
      suggestions.push({ kind: 'cache_low', stage, text: `${stage}: prompts are long (median ${fmt(u.inputMedian)} tokens) and ${u.cacheReadRate === null ? 'no cache use is recorded' : `only ${pct(u.cacheReadRate)} is read from the cache`}. Put the fixed part of the prompt first and turn on prompt caching; cached input costs a fraction of fresh input.` })
    }
    if (u.inputP95 >= TOKEN_RULES.oversizedMinP95 && u.inputP95 >= TOKEN_RULES.oversizedRatio * Math.max(1, u.inputMedian)) {
      suggestions.push({ kind: 'oversized', stage, text: `${stage}: some calls send far more context than usual (p95 ${fmt(u.inputP95)} tokens against a median of ${fmt(u.inputMedian)}). Trim what goes in: long logs, whole files, repeated history.` })
    }
    const top = models.filter((m) => TOP_MODEL.test(m))
    if (top.length && u.outputMedian > 0 && u.outputMedian <= TOKEN_RULES.smallAnswerTokens) {
      suggestions.push({ kind: 'smaller_model', stage, text: `${stage}: answers are short (median ${fmt(u.outputMedian)} tokens) but come from ${top.join(', ')}. Try a smaller model on this stage's golden set first; switch only if it passes.` })
    }
    if (u.failRate >= TOKEN_RULES.failRate) {
      suggestions.push({ kind: 'failing', stage, text: `${stage}: ${pct(u.failRate)} of calls fail, and each retry pays for its input again. Fix the cause before tuning anything else.` })
    }
  }
  stages.sort((a, b) => b.costUsd - a.costUsd || b.calls - a.calls)
  const order = new Map(stages.map((s, i) => [s.stage, i]))
  suggestions.sort((a, b) => (order.get(a.stage) ?? 0) - (order.get(b.stage) ?? 0))
  return { calls: rows.length, costUsd: Math.round(totalCost * 10_000) / 10_000, stages: stages.slice(0, 30), suggestions: suggestions.slice(0, 20) }
}
