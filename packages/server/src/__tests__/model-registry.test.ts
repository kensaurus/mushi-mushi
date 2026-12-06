/**
 * FILE: packages/server/src/__tests__/model-registry.test.ts
 * PURPOSE: model_registry rows come from LiteLLM's MIT model map, capabilities
 *          only (local models P0). Nothing here may become a price.
 */
import { describe, expect, it } from 'vitest'
import { LITELLM_LICENCE, MAX_REGISTRY_ROWS, registryRowsFromLiteLlm } from '../../supabase/functions/_shared/model-registry.ts'

const NOW = new Date('2026-12-06T04:17:00Z')

describe('registryRowsFromLiteLlm', () => {
  it('keeps capabilities, marks local servers, credits the source, and carries no price', () => {
    const rows = registryRowsFromLiteLlm({
      sample_spec: { litellm_provider: 'openai', mode: 'chat' },
      'gpt-6-luna': { litellm_provider: 'openai', mode: 'chat', max_input_tokens: 1_000_000, max_output_tokens: 128_000, supports_response_schema: true, supports_function_calling: true, input_cost_per_token: 1e-7 },
      'ollama/qwen3:8b': { litellm_provider: 'ollama', mode: 'chat', max_tokens: 32_768, input_cost_per_token: 0 },
      'nomic/x': { litellm_provider: 'nomic', mode: 'chat' },
      'dall-e-4': { litellm_provider: 'openai', mode: 'image_generation' },
    }, NOW)
    expect(rows.map((r) => r.key)).toEqual(['ollama/qwen3:8b', 'openai/gpt-6-luna'])
    const luna = rows.find((r) => r.key === 'openai/gpt-6-luna')!
    expect(luna).toMatchObject({ provider: 'openai', model_id: 'gpt-6-luna', context_tokens: 1_000_000, max_output_tokens: 128_000, supports_json_schema: true, supports_tools: true, local: false, licence: LITELLM_LICENCE, last_seen: NOW.toISOString() })
    expect(rows.find((r) => r.key === 'ollama/qwen3:8b')).toMatchObject({ model_id: 'qwen3:8b', local: true, context_tokens: 32_768, supports_json_schema: null })
    for (const r of rows) for (const k of Object.keys(r)) expect(k).not.toMatch(/cost|price/)
  })

  it('reads a broken file as nothing and caps the row count', () => {
    expect(registryRowsFromLiteLlm(null, NOW)).toEqual([])
    expect(registryRowsFromLiteLlm([1, 2], NOW)).toEqual([])
    const big: Record<string, unknown> = {}
    for (let i = 0; i < MAX_REGISTRY_ROWS + 50; i++) big[`m-${String(i).padStart(5, '0')}`] = { litellm_provider: 'openai', mode: 'chat' }
    expect(registryRowsFromLiteLlm(big, NOW)).toHaveLength(MAX_REGISTRY_ROWS)
  })
})
