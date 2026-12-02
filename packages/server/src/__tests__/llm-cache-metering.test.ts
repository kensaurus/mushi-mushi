/**
 * FILE: packages/server/src/__tests__/llm-cache-metering.test.ts
 * PURPOSE: Prompt-cache tokens are recorded on every provider, priced and
 *          debited once, and fix-worker keeps them.
 *
 * Why (2026-12-02):
 * - fix-worker read only `usage` from its model calls, so every fix row had
 *   null cache fields and missed the cache write its system prompt causes.
 * - The extractor read Anthropic's metadata only. OpenAI and OpenRouter report
 *   cached prompt tokens as `providerMetadata.openai.cachedPromptTokens`
 *   (@ai-sdk/openai v1, from `usage.prompt_tokens_details.cached_tokens`), and
 *   those tokens sit INSIDE the reported input count. Once they are recorded,
 *   anything that adds input and cached input together must subtract them
 *   first, or a cache hit is charged twice.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { normalizeTokenUsage, priceUsageFor, providerForModel } from '../../supabase/functions/_shared/llm-cost.ts'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})

const { extractCacheUsage, hostedWalletUsage } = await import('../../supabase/functions/_shared/telemetry.ts')
const { buildLlmUsageRecord } = await import('../../supabase/functions/_shared/llm-usage.ts')

const FUNCTIONS = resolve(__dirname, '../../supabase/functions')

describe('normalizeTokenUsage', () => {
  it('adds Anthropic cache reads and writes to its uncached input', () => {
    expect(normalizeTokenUsage('anthropic', { inputTokens: 100, cacheReadTokens: 900, cacheWriteTokens: 50 }))
      .toEqual({ uncachedInput: 100, cacheRead: 900, cacheWrite: 50, totalInput: 1_050 })
  })

  it('takes the cached part out of an OpenAI or OpenRouter input, which already holds it', () => {
    expect(normalizeTokenUsage('openai', { inputTokens: 1_000, cacheReadTokens: 768 }))
      .toEqual({ uncachedInput: 232, cacheRead: 768, cacheWrite: 0, totalInput: 1_000 })
    expect(normalizeTokenUsage('openrouter', { inputTokens: 1_000, cacheReadTokens: 600, cacheWriteTokens: 300 }))
      .toEqual({ uncachedInput: 100, cacheRead: 600, cacheWrite: 300, totalInput: 1_000 })
  })

  it('never goes negative and treats missing counts as zero', () => {
    expect(normalizeTokenUsage('openai', { inputTokens: 10, cacheReadTokens: 50 }).uncachedInput).toBe(0)
    expect(normalizeTokenUsage('anthropic', {})).toEqual({ uncachedInput: 0, cacheRead: 0, cacheWrite: 0, totalInput: 0 })
  })

  it('is what the price book is given', () => {
    expect(priceUsageFor('openai', { model: 'gpt-6', inputTokens: 1_000, cacheReadTokens: 768, outputTokens: 3 }))
      .toEqual({ input: 232, output: 3, cachedRead: 768, cacheWrite5m: 0 })
  })
})

describe('extractCacheUsage', () => {
  it('reads Anthropic cache reads and writes from provider metadata', () => {
    expect(extractCacheUsage({ anthropic: { cacheReadInputTokens: 700, cacheCreationInputTokens: 40 } }))
      .toEqual({ cacheReadInputTokens: 700, cacheCreationInputTokens: 40 })
  })

  it('reads OpenAI and OpenRouter cached prompt tokens from provider metadata', () => {
    expect(extractCacheUsage({ openai: { cachedPromptTokens: 1_024, reasoningTokens: 9 } }))
      .toEqual({ cacheReadInputTokens: 1_024, cacheCreationInputTokens: null })
  })

  it('reads a raw Chat Completions, Responses or Anthropic body when there is no metadata', () => {
    expect(extractCacheUsage(undefined, { usage: { prompt_tokens: 2_000, prompt_tokens_details: { cached_tokens: 1_536 } } }))
      .toEqual({ cacheReadInputTokens: 1_536, cacheCreationInputTokens: null })
    expect(extractCacheUsage(undefined, { usage: { input_tokens: 2_000, input_tokens_details: { cached_tokens: 1_280 } } }))
      .toEqual({ cacheReadInputTokens: 1_280, cacheCreationInputTokens: null })
    expect(extractCacheUsage(null, { usage: { input_tokens: 5, cache_read_input_tokens: 800, cache_creation_input_tokens: 64 } }))
      .toEqual({ cacheReadInputTokens: 800, cacheCreationInputTokens: 64 })
  })

  it('says nothing when the call reports nothing about the cache', () => {
    expect(extractCacheUsage(undefined)).toEqual({ cacheReadInputTokens: null, cacheCreationInputTokens: null })
    expect(extractCacheUsage({ openai: {} }, { usage: { promptTokens: 3 } })).toEqual({ cacheReadInputTokens: null, cacheCreationInputTokens: null })
  })
})

describe('buildLlmUsageRecord on OpenAI', () => {
  const ctx = { functionName: 'agent-pr-review', projectId: 'p1', model: 'gpt-6', keySource: 'env' as const }

  it('records the cached prompt tokens an AI SDK result carries', () => {
    const rec = buildLlmUsageRecord(ctx, {
      result: { usage: { promptTokens: 4_000, completionTokens: 200 }, experimental_providerMetadata: { openai: { cachedPromptTokens: 3_072 } } },
    })
    expect(rec).toMatchObject({ inputTokens: 4_000, outputTokens: 200, cacheReadInputTokens: 3_072, cacheCreationInputTokens: null })
  })

  it('records the cached prompt tokens of a raw provider body', () => {
    const rec = buildLlmUsageRecord(ctx, {
      result: { usage: { prompt_tokens: 4_000, completion_tokens: 200, prompt_tokens_details: { cached_tokens: 2_048 } } },
    })
    expect(rec).toMatchObject({ inputTokens: 4_000, cacheReadInputTokens: 2_048 })
  })
})

describe('hostedWalletUsage', () => {
  const base = { functionName: 'f', primaryModel: 'm', fallbackUsed: false, status: 'success' as const, projectId: 'p1', keySource: 'env' as const }

  it('debits an OpenAI cache hit once: cached tokens leave the full-rate input', () => {
    const u = hostedWalletUsage({ ...base, usedModel: 'gpt-6', inputTokens: 4_000, outputTokens: 200, cacheReadInputTokens: 3_072 })
    expect(u).toEqual({ inputTokens: 928, outputTokens: 200, cachedInputTokens: 3_072, units: undefined })
    // The wallet adds the two together; the sum must be the prompt, not more.
    expect(u.inputTokens + u.cachedInputTokens).toBe(4_000)
  })

  it('keeps Anthropic as before: input plus cache writes at the input rate, reads at the cached rate', () => {
    expect(hostedWalletUsage({ ...base, usedModel: 'claude-sonnet-5-5', inputTokens: 100, outputTokens: 10, cacheReadInputTokens: 900, cacheCreationInputTokens: 50 }))
      .toEqual({ inputTokens: 150, outputTokens: 10, cachedInputTokens: 900, units: undefined })
  })

  it('passes non-token units through', () => {
    expect(hostedWalletUsage({ ...base, usedModel: 'scribe_v2', billableUnits: 12.5 }).units).toBe(12.5)
  })
})

describe('fix-worker records prompt-cache usage', () => {
  const src = readFileSync(resolve(FUNCTIONS, 'fix-worker/index.ts'), 'utf8')

  it('reads provider metadata from both the Claude and the OpenAI call', () => {
    expect(src).toMatch(/const \{ object, usage, providerMetadata \} = await claudeGenerateObject\(/)
    expect(src).toMatch(/callCache = extractCacheUsage\(providerMetadata\)/)
    expect(src).toMatch(/const \{ object, usage, experimental_providerMetadata \} = await generateObject\(/)
    expect(src).toMatch(/callCache = extractCacheUsage\(experimental_providerMetadata\)/)
  })

  it('passes cache reads and writes to the llm_invocations row', () => {
    const calls = src.match(/logLlmInvocation\(db, \{[\s\S]*?\n\s*\}\);/g) ?? []
    const call = calls.find((c) => c.includes("stage: 'fix'")) ?? ''
    expect(call).toContain("functionName: 'fix-worker'")
    expect(call).toContain('cacheCreationInputTokens: callCache.cacheCreationInputTokens')
    expect(call).toContain('cacheReadInputTokens: callCache.cacheReadInputTokens')
  })
})

/** Model ids on both sides of the provider rule. */
const TOTAL_INPUT_CASES: Array<{ model: string; input: number | null; read: number | null; write: number | null }> = [
  { model: 'claude-sonnet-5-5', input: 100, read: 900, write: 50 },
  { model: 'Claude-Haiku-5-5', input: 10, read: null, write: 5 },
  { model: 'gpt-6', input: 1_000, read: 768, write: null },
  { model: 'anthropic/claude-sonnet-5-5', input: 1_000, read: 600, write: 300 },
  { model: 'openai/gpt-6', input: 50, read: null, write: null },
  { model: 'scribe_v2', input: 0, read: null, write: null },
]

describe('total input rule', () => {
  it('matches providerForModel: a vendor prefix counts the OpenRouter way, even for claude', () => {
    const totals = TOTAL_INPUT_CASES.map((c) => normalizeTokenUsage(providerForModel(c.model), { inputTokens: c.input, cacheReadTokens: c.read, cacheWriteTokens: c.write }).totalInput)
    expect(totals).toEqual([1_050, 15, 1_000, 1_000, 50, 0])
  })
})
