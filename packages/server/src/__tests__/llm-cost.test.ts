/**
 * FILE: packages/server/src/__tests__/llm-cost.test.ts
 * PURPOSE: Every LLM cost comes from the shared price book (priceFor), and a
 *          call the book cannot price is unpriced: never $0, never a
 *          fallback rate (owner rule, 2026-11-25).
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  budgetEstimateUsd,
  isKnownModel,
  priceLlmCall,
  priceUsageFor,
  providerForModel,
  setLlmPriceSource,
  UsageByModel,
} from '../../supabase/functions/_shared/llm-cost.ts'
import { readLlmBudgetState } from '../../supabase/functions/_shared/llm-budget.ts'
import { fixturePriceSource } from './fixtures/price-book.ts'

const FUNCTIONS = resolve(__dirname, '../../supabase/functions')

afterEach(() => setLlmPriceSource(null))

describe('providerForModel', () => {
  it('names the provider from the id; a vendor prefix means OpenRouter', () => {
    expect(providerForModel('claude-sonnet-5-5')).toBe('anthropic')
    expect(providerForModel('gpt-6-luna')).toBe('openai')
    expect(providerForModel('text-embedding-3-small')).toBe('openai')
    expect(providerForModel('openai/gpt-5.4')).toBe('openrouter')
    expect(providerForModel('heuristic')).toBe('unknown')
  })
})

describe('priceUsageFor', () => {
  it('keeps Anthropic input as is: its input_tokens excludes the cache', () => {
    expect(priceUsageFor('anthropic', { model: 'x', inputTokens: 100, cacheReadTokens: 400, cacheWriteTokens: 50, outputTokens: 10 }))
      .toEqual({ input: 100, output: 10, cachedRead: 400, cacheWrite5m: 50 })
  })

  it('subtracts cached tokens from OpenAI input, which includes them', () => {
    expect(priceUsageFor('openai', { model: 'x', inputTokens: 1_000, cacheReadTokens: 400, outputTokens: 5 }))
      .toEqual({ input: 600, output: 5, cachedRead: 400, cacheWrite5m: 0 })
  })
})

describe('priceLlmCall', () => {
  it('prices from the book and says which row priced it', async () => {
    setLlmPriceSource(fixturePriceSource())
    const c = await priceLlmCall({ model: 'claude-sonnet-5-5', inputTokens: 1_000_000, outputTokens: 1_000_000 })
    expect(c.costUsd).toBeCloseTo(12, 9)
    expect(c).toMatchObject({ provider: 'anthropic', source: 'pricing_page', version: '2026-01-01T00:00:00Z', tier: 'base', unpricedReason: null })
  })

  it('prices cache reads and writes at their own rates', async () => {
    setLlmPriceSource(fixturePriceSource())
    const c = await priceLlmCall({ model: 'claude-sonnet-5-5', inputTokens: 1_000_000, cacheReadTokens: 1_000_000, cacheWriteTokens: 1_000_000 })
    expect(c.costUsd).toBeCloseTo(2 + 0.1 + 2.5, 9)
  })

  // The same prompt, 100,000 new and 900,000 cached tokens, as each vendor reports it.
  it.each([
    ['OpenAI, cached inside the input', 'gpt-5.4-mini', { inputTokens: 1_000_000, cacheReadTokens: 900_000 }, 0.1 * 0.75 + 0.9 * 0.075],
    ['Claude, cached beside the input', 'claude-sonnet-5-5', { inputTokens: 100_000, cacheReadTokens: 900_000 }, 0.1 * 2 + 0.9 * 0.1],
  ])('counts cached tokens once: %s', async (_shape, model, usage, cost) => {
    setLlmPriceSource(fixturePriceSource())
    expect((await priceLlmCall({ model, ...usage, outputTokens: 0 })).costUsd).toBeCloseTo(cost, 9)
  })

  it('applies the Haiku 5.5 long-prompt tier to the whole call above 100K prompt tokens', async () => {
    setLlmPriceSource(fixturePriceSource())
    expect((await priceLlmCall({ model: 'claude-haiku-5-5', inputTokens: 100_000, outputTokens: 1_000 })).costUsd).toBeCloseTo(0.0105, 9)
    const long = await priceLlmCall({ model: 'claude-haiku-5-5', inputTokens: 200_000, outputTokens: 1_000 })
    expect(long.costUsd).toBeCloseTo(0.1025, 9)
    expect(long.tier).toBe('prompt_tokens_gt:100000')
  })

  it('prices OpenRouter calls under the prefixed id', async () => {
    setLlmPriceSource(fixturePriceSource())
    const c = await priceLlmCall({ model: 'openai/gpt-5.4', inputTokens: 1_000_000, outputTokens: 0 })
    expect(c).toMatchObject({ provider: 'openrouter', model: 'openai/gpt-5.4', costUsd: 2.5 })
  })

  it('prices audio per second from units', async () => {
    setLlmPriceSource(fixturePriceSource())
    const c = await priceLlmCall({ model: 'gpt-transcribe', provider: 'openai', units: 60 })
    expect(c.costUsd).toBeCloseTo(0.0045, 9)
  })

  it('an unknown model is unpriced with a reason, never $0 or a fallback rate', async () => {
    setLlmPriceSource(fixturePriceSource())
    const c = await priceLlmCall({ model: 'claude-made-up-9', inputTokens: 1_000, outputTokens: 1_000 })
    expect(c.costUsd).toBeNull()
    expect(c.source).toBeNull()
    expect(c.unpricedReason).toMatch(/no price in force/)
  })

  it('a failed lookup is unpriced, not thrown', async () => {
    setLlmPriceSource({ book: () => Promise.reject(new Error('price bridge 503')) })
    const c = await priceLlmCall({ model: 'claude-sonnet-5-5', inputTokens: 10, outputTokens: 10 })
    expect(c.costUsd).toBeNull()
    expect(c.unpricedReason).toMatch(/price bridge 503/)
  })

  it('without the wallet bridge configured every call is unpriced and says why', async () => {
    const c = await priceLlmCall({ model: 'claude-sonnet-5-5', inputTokens: 10, outputTokens: 10 })
    expect(c.costUsd).toBeNull()
    expect(c.unpricedReason).toMatch(/KENSAURUS_WALLET_URL/)
  })

  it('zero usage costs $0 with source no_usage and makes no lookup', async () => {
    const src = fixturePriceSource()
    setLlmPriceSource(src)
    const c = await priceLlmCall({ model: 'heuristic', inputTokens: null, outputTokens: 0 })
    expect(c).toMatchObject({ costUsd: 0, source: 'no_usage', unpricedReason: null })
    expect(src.lookups).toBe(0)
  })

  it.each([[undefined], [null], [NaN]])('counts of %s are unknown usage: no cost, never $0', async (n) => {
    const src = fixturePriceSource()
    setLlmPriceSource(src)
    const c = await priceLlmCall({ model: 'claude-haiku-5-5', inputTokens: n, outputTokens: n })
    expect(c).toMatchObject({ costUsd: null, source: null, unpricedReason: 'usage unknown: the provider sent no token counts' })
    expect(src.lookups).toBe(0)
  })

  it('an override in force beats the catalog', async () => {
    setLlmPriceSource(fixturePriceSource([
      { provider: 'anthropic', model: 'claude-sonnet-5-5', unit_kind: 'tokens', input_per_mtok_micro: 1_000_000, output_per_mtok_micro: 1_000_000, effective_from: '2026-02-01T00:00:00Z', source: 'manual' },
    ]))
    const c = await priceLlmCall({ model: 'claude-sonnet-5-5', inputTokens: 1_000_000, outputTokens: 1_000_000 })
    expect(c.costUsd).toBeCloseTo(2, 9)
    expect(c.source).toBe('override:manual')
  })
})

describe('UsageByModel', () => {
  it('keeps tokens and cost per model, in first-use order', async () => {
    setLlmPriceSource(fixturePriceSource())
    const ledger = new UsageByModel()
    ledger.record('claude-haiku-4-5', 100, 20)
    ledger.record('claude-sonnet-5-5', 1_000, 800)
    ledger.record('claude-haiku-4-5', 50, 10)
    ledger.record('gpt-5.4-mini', 400, 300)
    const rows = await ledger.rows()
    expect(rows.map((r) => [r.model, r.inputTokens, r.outputTokens])).toEqual([
      ['claude-haiku-4-5', 150, 30],
      ['claude-sonnet-5-5', 1_000, 800],
      ['gpt-5.4-mini', 400, 300],
    ])
    // ceil per call, in micros: 100*1 + 20*5 = 200µ; 50*1 + 10*5 = 100µ.
    expect(rows[0]!.costUsd).toBeCloseTo(0.0003, 9)
    for (const r of rows) expect(r.model).not.toContain('+')
  })

  it('a run with an unpriced model has no total, not a partial one', async () => {
    setLlmPriceSource(fixturePriceSource())
    const ledger = new UsageByModel()
    ledger.record('claude-sonnet-5-5', 1_000, 800)
    ledger.record('claude-made-up-9', 400, 300)
    expect(await ledger.totalCostUsd()).toBeNull()
    expect((await ledger.rows())[1]!.unpricedReason).toMatch(/no price in force/)
  })

  it('is empty and costs nothing before any call', async () => {
    const ledger = new UsageByModel()
    expect(await ledger.rows()).toEqual([])
    expect(await ledger.totalCostUsd()).toBe(0)
  })
})

describe('budgetEstimateUsd (budget only; the row stays unpriced)', () => {
  const M = { inputTokens: 1_000_000, outputTokens: 1_000_000 }

  it('a call whose lookup failed then is priced at its own model now', async () => {
    setLlmPriceSource(fixturePriceSource())
    expect(await budgetEstimateUsd({ model: 'claude-sonnet-5-5', ...M })).toBeCloseTo(12, 9)
  })

  it('a future id from a known provider counts at that provider\'s highest price for the same usage', async () => {
    setLlmPriceSource(fixturePriceSource())
    // Anthropic in the fixture book: opus-5-5 is 4 + 20 per 1M.
    expect(await budgetEstimateUsd({ model: 'claude-made-up-9', ...M })).toBeCloseTo(24, 9)
    // OpenAI: gpt-4.1 is 2 + 8 per 1M.
    expect(await budgetEstimateUsd({ model: 'gpt-9-future', ...M })).toBeCloseTo(10, 9)
  })

  it('an id with no known provider counts at the highest price of any known model', async () => {
    setLlmPriceSource(fixturePriceSource())
    expect(await budgetEstimateUsd({ model: 'mystery-model', ...M })).toBeCloseTo(24, 9)
    expect(await budgetEstimateUsd({ model: '', ...M })).toBeCloseTo(24, 9)
  })

  it('no estimate when the book cannot be reached or there is no price source', async () => {
    setLlmPriceSource({ book: () => Promise.reject(new Error('price bridge 503')) })
    expect(await budgetEstimateUsd({ model: 'claude-made-up-9', ...M })).toBeNull()
    setLlmPriceSource(null)
    expect(await budgetEstimateUsd({ model: 'claude-made-up-9', ...M })).toBeNull()
  })

  it('readLlmBudgetState charges a future model id against every app\'s budget', async () => {
    setLlmPriceSource(fixturePriceSource())
    const rows = [{ used_model: 'claude-made-up-9', input_tokens: 100_000, output_tokens: 100_000, cost_usd: null }]
    const db = {
      from(table: string) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const b: any = {
          select: () => b, eq: () => b, gte: () => b, order: () => b, range: () => b, maybeSingle: () => b,
          then: (resolve: (v: unknown) => void) => resolve({
            data: table === 'project_settings' ? { monthly_llm_budget_usd: 2 } : table === 'llm_invocations' ? rows : [],
            error: null,
          }),
        }
        return b
      },
    }
    const s = await readLlmBudgetState(db as never, 'any-app', new Date('2026-10-15T12:00:00Z'))
    // 0.1M × $4 + 0.1M × $20 = $2.40 at the highest Anthropic price: over a $2 budget.
    expect(s).toMatchObject({ unpricedCalls: 1, unestimatedCalls: 0, over: true })
    expect(s.unpricedEstimateUsd).toBeCloseTo(2.4, 9)
    expect(s.spendUsd).toBeCloseTo(2.4, 9)
  })
})

describe('isKnownModel', () => {
  it('knows the routed models, with or without a vendor prefix', () => {
    expect(isKnownModel('claude-sonnet-5-5')).toBe(true)
    expect(isKnownModel('openai/gpt-5.4')).toBe(true)
    expect(isKnownModel('gpt-4.1-2025-04-14')).toBe(false)
  })
})

describe('no local price table is left', () => {
  function walk(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name)
      if (statSync(p).isDirectory()) walk(p, out)
      else if (p.endsWith('.ts')) out.push(p)
    }
    return out
  }

  it('the retired pricing.ts and its helpers are gone from every function', () => {
    for (const file of walk(FUNCTIONS)) {
      const src = readFileSync(file, 'utf8')
      expect(src, file).not.toMatch(/LLM_PRICING_PER_M_TOKENS|LLM_PRICING_FALLBACK|estimateCallCostUsd|_shared\/pricing\.ts|from '\.\/pricing\.ts'/)
    }
  })

  it('stt.ts keeps no per-minute rate of its own', () => {
    const src = readFileSync(resolve(FUNCTIONS, '_shared/stt.ts'), 'utf8')
    expect(src).not.toMatch(/USD_PER_MINUTE|0\.0045|0\.003\b/)
    expect(src).toContain('priceLlmCall(')
  })

  it('prices from the vendored spine price.ts, unedited (its spine.lock.json hash)', () => {
    // scripts/spine-sync.mjs (kensaurus/yen-yen) writes the copy and its lock; check:spine proves the rest.
    expect(readFileSync(resolve(FUNCTIONS, '_shared/llm-cost.ts'), 'utf8')).toContain("from './kensaurus-spine/price.ts'")
    const lock = JSON.parse(readFileSync(resolve(FUNCTIONS, '_shared/kensaurus-spine/spine.lock.json'), 'utf8')) as { files: Record<string, string> }
    const bytes = readFileSync(resolve(FUNCTIONS, '_shared/kensaurus-spine/price.ts'), 'utf8').replace(/\r\n/g, '\n')
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(lock.files['price.ts'])
  })
})
