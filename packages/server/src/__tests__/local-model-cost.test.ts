/**
 * FILE: packages/server/src/__tests__/local-model-cost.test.ts
 * PURPOSE: A call that ran on the operator's own model server (Ollama, vLLM,
 *          LM Studio behind OPENAI_BASE_URL) is recorded as what really ran:
 *          the served id, provider `local`, $0 with price source `local`.
 *
 * Why (2026-12-06, llm-router research §1.5): a self-hoster who renames
 * `gpt-6-luna` to `qwen3:8b` got rows that said `gpt-6-luna`. servedModel
 * dropped the unknown served id, and fast-filter records the id it asked for,
 * so the row named a model that never ran and, with a price book, was priced
 * at its rate. Recording the true id instead made the provider `unknown`, and
 * the monthly budget then charged it the highest price of any known model.
 *
 * The operator's choices are read from the environment once per module load,
 * so every case loads fresh modules with its own environment.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fixturePriceSource } from './fixtures/price-book.ts'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})

const SELF_HOST = {
  MUSHI_ALLOW_PRIVATE_LLM_BASE_URL: 'true',
  MUSHI_OPENAI_MODEL_MAP: 'gpt-6-luna=qwen3:8b,text-embedding-3-small=nomic-embed-text',
}

async function load(env: Record<string, string>) {
  vi.resetModules()
  vi.stubGlobal('Deno', { env: { get: (k: string) => env[k] } })
  const cost = await import('../../supabase/functions/_shared/llm-cost.ts')
  const usage = await import('../../supabase/functions/_shared/llm-usage.ts')
  cost.setLlmPriceSource(fixturePriceSource())
  return { ...cost, ...usage }
}

function captureDb() {
  const rows: Array<Record<string, unknown>> = []
  const db = {
    from: (table: string) => ({
      insert: (row: Record<string, unknown>) => {
        rows.push({ ...row, __table: table })
        return Promise.resolve({ error: null })
      },
    }),
  }
  return { db, rows }
}

afterEach(() => vi.unstubAllGlobals())

describe('a call served by the operator\'s own model server', () => {
  it('records the model that ran, as local, at $0', async () => {
    const m = await load(SELF_HOST)
    const { db, rows } = captureDb()
    // fast-filter's shape: it records the id it asked for and the key source.
    await m.recordLlmUsage(db as never, {
      functionName: 'fast-filter',
      stage: 'stage1',
      projectId: 'p1',
      model: 'gpt-6-luna',
      keySource: 'env',
    }, { result: { usage: { promptTokens: 1_000_000, completionTokens: 1_000 } } })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      primary_model: 'gpt-6-luna',
      used_model: 'qwen3:8b',
      provider: 'local',
      execution: 'selfhost',
      cost_usd: 0,
      price_source: 'local',
      unpriced_reason: null,
    })
  })

  it('records the served id when the call went through withLlmUsage and the server reported it', async () => {
    const m = await load(SELF_HOST)
    const { db, rows } = captureDb()
    await m.recordLlmUsage(db as never, { functionName: 'judge-batch', stage: 'judge', model: 'gpt-6-luna', keySource: 'env' },
      { result: { response: { modelId: 'qwen3:8b' }, usage: { promptTokens: 10, completionTokens: 10 } } })
    expect(rows[0]).toMatchObject({ used_model: 'qwen3:8b', provider: 'local', cost_usd: 0 })
  })

  it('never charges a local call to the monthly budget', async () => {
    const m = await load(SELF_HOST)
    await expect(m.priceLlmCall({ model: 'qwen3:8b', provider: 'local', inputTokens: 1_000_000, outputTokens: 0 }))
      .resolves.toMatchObject({ costUsd: 0, source: 'local', unpricedReason: null })
    await expect(m.budgetEstimateUsd({ model: 'qwen3:8b', provider: 'local', inputTokens: 1_000_000, outputTokens: 0 })).resolves.toBe(0)
  })

  it('records a renamed embedding call as the local embedding model', async () => {
    const m = await load(SELF_HOST)
    const { db, rows } = captureDb()
    await m.recordLlmUsage(db as never, { functionName: 'embeddings', stage: 'embedding', model: 'text-embedding-3-small', skipHostedBilling: true },
      { result: { usage: { prompt_tokens: 500 } }, usage: { outputTokens: 0 } })
    expect(rows[0]).toMatchObject({ used_model: 'nomic-embed-text', provider: 'local', cost_usd: 0 })
  })
})

describe('what stays as it was', () => {
  it('without the private-server switch a renamed call is recorded as what ran, but never as local or $0', async () => {
    const m = await load({ MUSHI_OPENAI_MODEL_MAP: 'gpt-6-luna=qwen3:8b' })
    const { db, rows } = captureDb()
    await m.recordLlmUsage(db as never, { functionName: 'fast-filter', stage: 'stage1', model: 'gpt-6-luna', keySource: 'env' },
      { result: { usage: { promptTokens: 10, completionTokens: 10 } } })
    expect(rows[0]).toMatchObject({ used_model: 'qwen3:8b', cost_usd: null })
    expect(rows[0]).not.toHaveProperty('provider')
  })

  it('a BYOK call is never counted as local, even on a self-host with the switch on', async () => {
    const m = await load(SELF_HOST)
    const { db, rows } = captureDb()
    await m.recordLlmUsage(db as never, { functionName: 'fast-filter', stage: 'stage1', model: 'gpt-6-luna', keySource: 'byok' },
      { result: { usage: { promptTokens: 10, completionTokens: 10 } } })
    expect(rows[0]).not.toHaveProperty('provider')
    expect(rows[0]).not.toHaveProperty('execution')
  })

  it('a Claude call is never renamed', async () => {
    const m = await load({ ...SELF_HOST, MUSHI_OPENAI_MODEL: 'qwen3:8b' })
    const { db, rows } = captureDb()
    await m.recordLlmUsage(db as never, { functionName: 'fast-filter', stage: 'stage1', model: 'claude-haiku-4-5', keySource: 'env' },
      { result: { usage: { promptTokens: 10, completionTokens: 10 } } })
    expect(rows[0]).toMatchObject({ used_model: 'claude-haiku-4-5' })
    expect(rows[0]).not.toHaveProperty('provider')
  })

  it('with no operator choices nothing changes: hosted rows look exactly as before', async () => {
    const m = await load({})
    const { db, rows } = captureDb()
    await m.recordLlmUsage(db as never, { functionName: 'fast-filter', stage: 'stage1', model: 'gpt-6-luna', keySource: 'env' },
      { result: { usage: { promptTokens: 10, completionTokens: 10 } } })
    expect(rows[0]).toMatchObject({ used_model: 'gpt-6-luna' })
    for (const k of ['provider', 'execution', 'run_mode', 'host_id', 'model_digest']) expect(rows[0]).not.toHaveProperty(k)
  })
})
