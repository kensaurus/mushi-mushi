/**
 * OpenRouter as its own BYOK provider (2026-10-05).
 *
 * OpenRouter rejects OpenAI's bare model ids (its catalogue has
 * `openai/gpt-5.4`, not `gpt-5.4`), and an OpenRouter key sent to
 * api.openai.com 401s and gets marked auth_failed. These pin the id
 * qualification, the base URL every call site passes, and which features
 * leave OpenRouter keys out.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

const seen: Array<{ baseURL?: string; modelId: string; wrappedFetch: boolean; fetch?: typeof fetch }> = []
vi.mock('npm:@ai-sdk/openai@1', () => ({
  createOpenAI: (opts: { baseURL?: string; fetch?: unknown }) => {
    const provider = (modelId: string) => {
      seen.push({ baseURL: opts.baseURL, modelId, wrappedFetch: typeof opts.fetch === 'function', fetch: opts.fetch as typeof fetch | undefined })
      return { modelId }
    }
    return Object.assign(provider, { embedding: (id: string) => ({ id }) })
  },
}))

import {
  isOpenRouterBaseUrl,
  openAiCompatibleModelId,
  openAiProvider,
  clearRefusedOpenAiParams,
  jsonObjectMode,
  withMaxCompletionTokens,
} from '../../supabase/functions/_shared/openai-compat.ts'

const FN = resolve(__dirname, '../../supabase/functions')
const read = (rel: string) => readFileSync(resolve(FN, rel), 'utf8')

describe('openAiCompatibleModelId', () => {
  it('prefixes bare ids for OpenRouter only', () => {
    expect(openAiCompatibleModelId('gpt-5.4', 'https://openrouter.ai/api/v1')).toBe('openai/gpt-5.4')
    expect(openAiCompatibleModelId('text-embedding-3-small', 'https://openrouter.ai/api')).toBe('openai/text-embedding-3-small')
    expect(openAiCompatibleModelId('anthropic/claude-sonnet-5.5', 'https://openrouter.ai/api/v1')).toBe('anthropic/claude-sonnet-5.5')
    expect(openAiCompatibleModelId('gpt-5.4', 'https://api.openai.com/v1')).toBe('gpt-5.4')
    expect(openAiCompatibleModelId('gpt-5.4', undefined)).toBe('gpt-5.4')
  })

  it('recognises only openrouter.ai hosts', () => {
    expect(isOpenRouterBaseUrl('https://openrouter.ai/api/v1')).toBe(true)
    expect(isOpenRouterBaseUrl('https://openrouter.ai.evil.example/v1')).toBe(false)
    expect(isOpenRouterBaseUrl('not a url')).toBe(false)
  })
})

describe('openAiProvider', () => {
  it('sends prefixed ids to OpenRouter and bare ids elsewhere', () => {
    seen.length = 0
    openAiProvider({ apiKey: 'k', baseURL: 'https://openrouter.ai/api/v1' })('gpt-5.4-mini')
    openAiProvider({ apiKey: 'k', baseURL: 'https://api.openai.com/v1' })('gpt-5.4-mini')
    openAiProvider({ apiKey: 'k' })('gpt-5.4')
    expect(seen.map((s) => s.modelId)).toEqual(['openai/gpt-5.4-mini', 'gpt-5.4-mini', 'gpt-5.4'])
  })
})

describe('max_completion_tokens on api.openai.com (2026-10-31)', () => {
  function capture() {
    const sent: Array<{ url: string; body: unknown }> = []
    const inner = (async (input: RequestInfo | URL, init?: RequestInit) => {
      let body: unknown = init?.body
      try {
        body = JSON.parse(String(init?.body))
      } catch {
        // Kept as sent.
      }
      sent.push({ url: String(input), body })
      return new Response('{}')
    }) as typeof fetch
    return { sent, fetch: withMaxCompletionTokens(inner) }
  }

  it('renames max_tokens on chat completions, keeping every other field', async () => {
    const { sent, fetch } = capture()
    await fetch('https://api.openai.com/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: 'gpt-6.1-sol', max_tokens: 64000, temperature: 0 }) })
    expect(sent[0].body).toEqual({ model: 'gpt-6.1-sol', max_completion_tokens: 64000, temperature: 0, store: false })
  })

  it('keeps an explicit max_completion_tokens, and leaves other paths and bodies alone', async () => {
    const { sent, fetch } = capture()
    await fetch('https://api.openai.com/v1/chat/completions', { body: JSON.stringify({ max_tokens: 1, max_completion_tokens: 2 }) })
    await fetch('https://api.openai.com/v1/embeddings', { body: JSON.stringify({ max_tokens: 5 }) })
    await fetch('https://api.openai.com/v1/chat/completions', { body: 'not json' })
    expect(sent.map((x) => x.body)).toEqual([{ max_completion_tokens: 2, store: false }, { max_tokens: 5 }, 'not json'])
  })

  it('only OpenAI itself gets max_completion_tokens; OpenRouter and other hosts keep max_tokens', async () => {
    seen.length = 0
    const sent: Array<Record<string, unknown>> = []
    const inner = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)))
      return new Response('{}', { status: 200 })
    }) as typeof fetch
    const hosts = [undefined, 'https://api.openai.com/v1', 'https://openrouter.ai/api/v1', 'https://api.together.xyz/v1']
    for (const baseURL of hosts) openAiProvider({ apiKey: 'k', fetch: inner, ...(baseURL ? { baseURL } : {}) })('gpt-6.1-sol')
    for (const s of seen) await s.fetch!(`${s.baseURL ?? 'https://api.openai.com/v1'}/chat/completions`, { method: 'POST', body: JSON.stringify({ model: 'm', max_tokens: 64 }) })
    expect(sent.map((b) => ('max_tokens' in b ? 'max_tokens' : 'max_completion_tokens'))).toEqual([
      'max_completion_tokens',
      'max_completion_tokens',
      'max_tokens',
      'max_tokens',
    ])
  })
})

describe('a refused sampling setting is dropped and remembered per model (2026-10-31)', () => {
  const refusal = (param: string) =>
    new Response(JSON.stringify({ error: { message: `Unsupported value: '${param}' does not support 0 with this model.`, param, code: 'unsupported_value' } }), { status: 400 })

  function scripted(answers: Response[]) {
    const bodies: Array<Record<string, unknown>> = []
    const fetch = withMaxCompletionTokens((async (_input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)))
      return answers.shift() ?? new Response('{}')
    }) as typeof globalThis.fetch)
    return { bodies, fetch }
  }

  it('retries once without the refused setting, then skips it for that model from the start', async () => {
    clearRefusedOpenAiParams()
    const { bodies, fetch } = scripted([refusal('temperature'), new Response('{"ok":1}'), new Response('{}'), new Response('{}')])
    const url = 'https://api.openai.com/v1/chat/completions'
    const res = await fetch(url, { body: JSON.stringify({ model: 'gpt-6.1-sol', temperature: 0, messages: [] }) })
    expect(res.status).toBe(200)
    expect(bodies.map((b) => 'temperature' in b)).toEqual([true, false])
    await fetch(url, { body: JSON.stringify({ model: 'gpt-6.1-sol', temperature: 0 }) })
    expect('temperature' in bodies[2]).toBe(false)
    // Another model still gets its temperature.
    await fetch(url, { body: JSON.stringify({ model: 'gpt-6-luna', temperature: 0 }) })
    expect(bodies[3].temperature).toBe(0)
  })

  it('never drops a setting outside the list, and returns other 400s as they are', async () => {
    clearRefusedOpenAiParams()
    const { bodies, fetch } = scripted([refusal('messages')])
    const res = await fetch('https://api.openai.com/v1/chat/completions', { body: JSON.stringify({ model: 'm', messages: [] }) })
    expect(res.status).toBe(400)
    expect(bodies).toHaveLength(1)
  })
})

describe('generateObject asks OpenAI for JSON, never a forced function call (2026-10-31)', () => {
  // Shaped like @ai-sdk/openai 1.3.24's chat model: both are prototype getters.
  class FakeChatModel {
    constructor(private settings: { structuredOutputs?: boolean }) {}
    get supportsStructuredOutputs() {
      return this.settings.structuredOutputs ?? false
    }
    get defaultObjectGenerationMode() {
      return this.supportsStructuredOutputs ? 'json' : 'tool'
    }
  }

  it('turns tool mode into json mode when structured outputs are off', () => {
    expect(jsonObjectMode(new FakeChatModel({ structuredOutputs: false })).defaultObjectGenerationMode).toBe('json')
    expect(jsonObjectMode(new FakeChatModel({})).defaultObjectGenerationMode).toBe('json')
  })

  it('leaves a strict structured-outputs model and non-models alone', () => {
    const strict = jsonObjectMode(new FakeChatModel({ structuredOutputs: true }))
    expect(strict.defaultObjectGenerationMode).toBe('json')
    expect(Object.getOwnPropertyDescriptor(strict, 'defaultObjectGenerationMode')).toBeUndefined()
    expect(jsonObjectMode({ id: 'embedding' })).toEqual({ id: 'embedding' })
    expect(jsonObjectMode(null)).toBeNull()
  })
})

describe('call sites', () => {
  it('no edge function builds an OpenAI client directly', () => {
    const files = [
      'api/routes/ask-mushi.ts', 'api/routes/codebase-understand.ts', 'api/routes/repo-diagram.ts',
      'api/routes/sdk-assistant.ts', 'classify-report/index.ts', 'fast-filter/index.ts', 'fix-worker/index.ts',
      'intelligence-report/index.ts', 'judge-batch/index.ts', 'mistake-clusterer/index.ts',
      'mistake-summarizer/index.ts', 'pdca-runner/index.ts', 'release-builder/index.ts',
      'test-gen-from-report/index.ts', 'test-gen-from-story/index.ts', '_shared/store-ops-live.ts',
      '_shared/voice-intent.ts',
    ]
    for (const f of files) {
      const src = read(f)
      expect(src, f).not.toMatch(/createOpenAI\(/)
      expect(src, f).toMatch(/openAiProvider\(/)
    }
  })

  it('the judge leaves the vendor prefix to openAiProvider', () => {
    // Every saved OpenAI key stores api.openai.com as its base URL. judge-batch
    // prefixed the model whenever a base URL was set, so OpenAI got
    // `openai/gpt-5.4` and answered "invalid model ID" on every judge call
    // (MUSHI-MUSHI-SERVER-3N, 2026-10-30..11-03).
    const src = read('judge-batch/index.ts')
    expect(src).not.toMatch(/normalizeGatewayModel|`openai\/\$\{/)
    expect(openAiCompatibleModelId('gpt-5.4', 'https://api.openai.com/v1')).toBe('gpt-5.4')
    expect(openAiCompatibleModelId('gpt-5.4', 'https://openrouter.ai/api/v1')).toBe('openai/gpt-5.4')
  })

  it('a resolved key always brings its base URL, so an OpenRouter key never reaches api.openai.com', () => {
    for (const f of ['pdca-runner/index.ts', 'test-gen-from-story/index.ts']) {
      expect(read(f), f).not.toMatch(/openAiProvider\(\{ apiKey: [A-Za-z.]+\.key \}\)/)
    }
  })

  it('embeddings send OpenRouter model names', () => {
    expect(read('_shared/embeddings.ts')).toMatch(/model: openAiCompatibleModelId\(embeddingModel, resolved\.baseUrl\)/)
  })

  it('speech-to-text and fine-tuning leave OpenRouter keys out', () => {
    expect(read('_shared/stt.ts')).toMatch(/\{ openAiOnly: true \}\)/)
    expect(read('_shared/fine-tune-vendor.ts')).toMatch(/resolveLlmKey\(db, projectId, 'openai', \{ openAiOnly: true \}\)/)
  })

  it('OpenRouter keys follow OpenAI keys in the OpenAI pool: own, then shared, then universal (ADR 0023, ADR 0031)', () => {
    const byok = read('_shared/byok.ts')
    // An app's own OpenRouter key comes before the org's shared OpenAI key.
    expect(byok).toMatch(/if \(provider === 'openai' && !opts\.openAiOnly\) \{\s*const router = await byokPoolCandidates\(db, owner, 'openrouter'\);/)
    expect(byok).toMatch(/own\.push\(\.\.\.router\.own\.map/)
    expect(byok).toMatch(/shared\.push\(\.\.\.router\.shared\.map/)
    expect(byok).toMatch(/universal\.push\(\.\.\.router\.universal\.map/)
    expect(byok).toContain('const out = [...(c.own.length > 0 ? c.own : c.legacy), ...c.shared, ...c.universal];')
  })
})

describe('validation', () => {
  it('openrouter is a provider with a free probe, and Firecrawl tests no longer spend a credit', () => {
    const v = read('_shared/byok-validation.ts')
    expect(v).toMatch(/'openrouter',/)
    expect(v).toContain("url: 'https://openrouter.ai/api/v1/key'")
    // The cloud's base is built from web-fetch-provider.ts now; web-fetch-provider.test.ts checks the probed address.
    expect(v).toContain('url: `${own.baseUrl}/v2/team/credit-usage`')
    expect(v).not.toContain("'https://api.firecrawl.dev/v1/search'")
    expect(read('_shared/firecrawl.ts')).toContain('/v2/team/credit-usage')
  })

  it('the migrations widen the CHECKs before moving rows', () => {
    const add = readFileSync(resolve(FN, '../migrations/20261005100000_byok_openrouter_provider.sql'), 'utf8')
    expect(add).toMatch(/provider_slug IN \('anthropic', 'openai', 'openrouter',/)
    expect(add).toMatch(/provider IN \('anthropic', 'openai', 'openrouter',/)
    expect(add).not.toMatch(/UPDATE/i)
    const move = readFileSync(resolve(FN, '../migrations/20261005100100_byok_move_openrouter_keys.sql'), 'utf8')
    expect(move).toMatch(/SET provider_slug = 'openrouter',\s*base_url = NULL/)
  })
})

describe('embedding key bookkeeping', () => {
  it('a successful embedding on a project key updates its last-used time', () => {
    const src = read('_shared/embeddings.ts')
    expect(src).toMatch(/error === undefined && state\.resolved\.source === 'byok' && state\.resolved\.keyId/)
    expect(src).toMatch(/markKeyUsed\(getServiceClient\(\), opts\.projectId, 'openai', state\.resolved\.keyId\)/)
  })
})

describe('spend attribution', () => {
  it('records the id actually sent, and groups prefixed ids under OpenRouter', () => {
    expect(read('_shared/embeddings.ts')).toMatch(/const sentModel = openAiCompatibleModelId\(model, state\.resolved\.baseUrl\)[\s\S]{0,400}model: sentModel,/)
    expect(read('api/routes/settings-research.ts')).toMatch(/usedModel\.includes\('\/'\) \? 'openrouter' : providerFromModel\(usedModel\)/)
  })
})
