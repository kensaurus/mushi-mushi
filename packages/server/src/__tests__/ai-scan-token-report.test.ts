/**
 * The token report (ADR 0101): per-stage use from llm_invocations rows, and
 * suggestions that fire only past their named thresholds.
 */
import { describe, expect, it } from 'vitest'
import { TOKEN_RULES, tokenReport, type LlmRow } from '../../supabase/functions/_shared/ai-scan/token-report.ts'

const row = (over: Partial<LlmRow> = {}): LlmRow => ({
  stage: 'classify',
  function_name: 'classify-report',
  used_model: 'claude-haiku-5-5',
  status: 'success',
  input_tokens: 1000,
  output_tokens: 100,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
  cost_usd: 0.001,
  ...over,
})
const many = (n: number, over: Partial<LlmRow> | ((i: number) => Partial<LlmRow>)) => Array.from({ length: n }, (_, i) => row(typeof over === 'function' ? over(i) : over))
const kinds = (rows: LlmRow[]) => tokenReport(rows).suggestions.map((s) => `${s.kind}:${s.stage}`)

describe('tokenReport', () => {
  it('groups by stage, ranks by spend, and computes median, p95 and the cache read rate', () => {
    const r = tokenReport([...many(10, { stage: 'judge', cost_usd: '0.01', input_tokens: 500, cache_read_input_tokens: 500 }), ...many(5, { stage: 'classify', cost_usd: 0.001 })])
    expect(r.calls).toBe(15)
    expect(r.stages.map((s) => s.stage)).toEqual(['judge', 'classify'])
    expect(r.stages[0]).toMatchObject({ calls: 10, inputMedian: 1000, cacheReadRate: 0.5, models: ['claude-haiku-5-5'] })
    expect(r.stages[0].share).toBeCloseTo(0.1 / 0.105, 5)
  })

  it('suggests caching for long prompts barely read from cache, not for short or cached ones', () => {
    expect(kinds(many(TOKEN_RULES.minCalls, { input_tokens: 5000 }))).toEqual(['cache_low:classify'])
    expect(kinds(many(TOKEN_RULES.minCalls, { input_tokens: 1000, cache_read_input_tokens: 4000 }))).toEqual([])
    expect(kinds(many(TOKEN_RULES.minCalls, { input_tokens: 500 }))).toEqual([])
    // Below the call minimum nothing is suggested.
    expect(kinds(many(TOKEN_RULES.minCalls - 1, { input_tokens: 5000 }))).toEqual([])
  })

  it('flags oversized context only when p95 is both large and far above the median', () => {
    const rows = many(40, (i) => ({ input_tokens: i >= 37 ? 60_000 : 1000, cache_read_input_tokens: 600 }))
    expect(kinds(rows)).toEqual(['oversized:classify'])
    expect(kinds(many(40, (i) => ({ input_tokens: i >= 37 ? 9000 : 1000, cache_read_input_tokens: 600 })))).toEqual([])
  })

  it('suggests a smaller model only for short answers from a top model', () => {
    expect(kinds(many(25, { used_model: 'claude-opus-5-5', output_tokens: 120, input_tokens: 800 }))).toEqual(['smaller_model:classify'])
    expect(kinds(many(25, { used_model: 'gpt-5-mini', output_tokens: 120, input_tokens: 800 }))).toEqual([])
    expect(kinds(many(25, { used_model: 'claude-opus-5-5', output_tokens: 2000, input_tokens: 800 }))).toEqual([])
  })

  it('flags failing stages, and every suggestion names its numbers', () => {
    const r = tokenReport(many(30, (i) => ({ status: i < 6 ? 'error' : 'success', input_tokens: 800 })))
    expect(r.suggestions.map((s) => s.kind)).toEqual(['failing'])
    expect(r.suggestions[0].text).toContain('20% of calls fail')
  })

  it('falls back to the function name and copes with no rows', () => {
    expect(tokenReport([row({ stage: null })]).stages[0].stage).toBe('classify-report')
    expect(tokenReport([])).toEqual({ calls: 0, costUsd: 0, stages: [], suggestions: [] })
  })
})
