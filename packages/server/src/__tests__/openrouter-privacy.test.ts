/**
 * FILE: packages/server/src/__tests__/openrouter-privacy.test.ts
 * PURPOSE: Which model providers OpenRouter may send a call to (ADR 0096).
 *   - Mushi's own OpenRouter calls ask for providers that don't train on the
 *     data (`provider.data_collection: "deny"`), even when the route row has
 *     no params; a row's own `provider` fields win, field by field; OpenAI's
 *     host never gets a `provider` field.
 *   - A project's own OpenRouter key follows the project's AI privacy
 *     setting: off (nothing added), no_training, zero_retention (+ zdr).
 *   - When no provider meets the setting, the error says so, and the call is
 *     never moved to a less private route (Mushi's own key).
 *   - zero_retention never runs on Mushi's own keys; `platform: false` (the
 *     SDK assistant) never does either.
 *   - Embeddings carry the same fields (OpenRouter reads `provider` on
 *     /embeddings; checked live 2026-12-02).
 *
 * Runs the real byok.ts → llm-failover.ts → route-request-params.ts →
 * openai-compat.ts chain against a fake database; the AI SDK and the
 * provider answers are fakes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const l = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => l }
  return { log: l }
})
vi.mock('../../supabase/functions/_shared/hosted-llm-billing.ts', () => ({
  hostedLlmPreflight: async () => ({ allowed: true }),
  scheduleHostedLlmCharge: () => {},
  providerFromModel: () => 'openai',
  WalletDeniedError: class WalletDeniedError extends Error {},
}))
vi.mock('../../supabase/functions/_shared/observability.ts', () => ({
  createTrace: () => ({ id: 't', span: () => ({ end: () => {} }), end: async () => {} }),
}))
// The schema-mismatch check in nextCanCover; never true here.
vi.mock('../../supabase/functions/_shared/ai-sdk.ts', () => ({ NoObjectGeneratedError: { isInstance: () => false } }))
const seen: Array<{ baseURL?: string; fetch?: typeof fetch }> = []
vi.mock('npm:@ai-sdk/openai@1', () => ({
  createOpenAI: (opts: { baseURL?: string; fetch?: typeof fetch }) => {
    seen.push(opts)
    return Object.assign((id: string) => ({ id }), {})
  },
}))

;(globalThis as typeof globalThis & { Deno?: { env: { get: (k: string) => string | undefined } } }).Deno ??= {
  env: { get: (key: string) => process.env[key] },
}

let settingsRow: Record<string, unknown> | null = null
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => fakeDb({ ownRouterKey: true }) }))

const failover = await import('../../supabase/functions/_shared/llm-failover.ts')
const routes = await import('../../supabase/functions/_shared/kensaurus-ai-routes-client.ts')
const provider = await import('../../supabase/functions/_shared/ai-provider.ts')
const byok = await import('../../supabase/functions/_shared/byok.ts')
const { openAiProvider } = await import('../../supabase/functions/_shared/openai-compat.ts')
const { createEmbedding } = await import('../../supabase/functions/_shared/embeddings.ts')
const { runWithKeyPrivacy } = await import('../../supabase/functions/_shared/route-request-params.ts')

const P = '542b34e0-019e-41fe-b900-7b637717bb86'
const ORG = '0f0e0d0c-0b0a-4908-8706-050403020100'
const FAST = { feature: 'ask-mushi', tier: 'fast' as const }

/** An app (OpenAI org) with optionally its own OpenRouter key; `settingsRow` is its project_settings row. */
function fakeDb(opts: { ownRouterKey?: boolean } = {}) {
  const keys = opts.ownRouterKey
    ? [{
        id: 'own-router', provider_slug: 'openrouter', project_id: P, organization_id: null, vault_secret_id: 'own-router',
        label: null, priority: 1, status: 'active', cooldown_until: null, test_status: 'ok', base_url: null,
      }]
    : []
  return {
    from(table: string) {
      const filters: Record<string, unknown> = {}
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const b: any = {
        select: () => b, order: () => b, or: () => b, is: () => b, update: () => b,
        eq: (col: string, v: unknown) => ((filters[col] = v), b),
        in: (col: string, v: unknown[]) => ((filters[col] = v), b),
        insert: () => Promise.resolve({ error: null }),
        single: () => Promise.resolve({ data: null, error: null }),
        maybeSingle: () => {
          if (table === 'projects') return Promise.resolve({ data: { organization_id: ORG }, error: null })
          if (table === 'organizations') return Promise.resolve({ data: { ai_provider: 'openai' }, error: null })
          if (table === 'project_settings') return Promise.resolve({ data: settingsRow, error: null })
          return Promise.resolve({ data: null, error: null })
        },
        then(resolveFn: (v: unknown) => void) {
          if (table !== 'byok_keys') return resolveFn({ data: [], error: null })
          const want = filters.provider_slug
          resolveFn({ data: keys.filter((k) => !want || (Array.isArray(want) ? want.includes(k.provider_slug) : k.provider_slug === want)), error: null })
        },
      }
      return b
    },
    rpc: (_fn: string, args: { secret_id: string }) => Promise.resolve({ data: `secret-${args.secret_id}`, error: null }),
  } as never
}

/** Every provider request: its key, host and body. `answer` picks the response. */
let sent: Array<{ key: string; host: string; path: string; body: Record<string, unknown> }> = []
let answer: (req: { key: string; host: string; path: string; body: Record<string, unknown> }) => Response = () => new Response('{}')

function stubProviders(candidates?: Array<{ priority: number; provider: string; model: string; params?: Record<string, unknown> }>) {
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes('kensaurus-ai-routes')) {
      return new Response(JSON.stringify({ candidates: (candidates ?? []).map((c) => ({ params: {}, provider_state: 'ok', ...c })) }), { status: 200 })
    }
    if (url.includes('kensaurus-provider-ingest')) return new Response('{}')
    const headers = (init?.headers ?? {}) as Record<string, string>
    const u = new URL(url)
    const req = {
      key: String(headers.Authorization ?? headers.authorization ?? '').replace('Bearer ', ''),
      host: u.hostname,
      path: u.pathname,
      body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
    }
    sent.push(req)
    return answer(req)
  }))
}

/** An OpenAI-family call the way features make it: openAiProvider with the key's base URL. */
async function openAiCall(k: { key: string; baseUrl?: string }): Promise<string> {
  seen.length = 0
  openAiProvider({ apiKey: k.key, ...(k.baseUrl ? { baseURL: k.baseUrl } : {}) })('m')
  const base = k.baseUrl ?? 'https://api.openai.com/v1'
  const res = await seen[0].fetch!(`${base}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${k.key}` },
    body: JSON.stringify({ model: 'm', messages: [] }),
  })
  if (!res.ok) {
    const msg = ((await res.json()) as { error?: { message?: string } }).error?.message ?? ''
    throw Object.assign(new Error(`${res.status} ${msg}`), { status: res.status })
  }
  return `${k.key}@${new URL(base).hostname}`
}

const ENV = ['OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'ANTHROPIC_API_KEY', 'KENSAURUS_ROUTES_TOKEN', 'KENSAURUS_ROUTES_URL', 'OPENAI_BASE_URL']
const saved = Object.fromEntries(ENV.map((n) => [n, process.env[n]]))
beforeEach(() => {
  provider.clearAiProviderCache()
  routes.resetRoutesClient()
  byok.clearOpenRouterPrivacyCache()
  settingsRow = null
  sent = []
  answer = () => new Response('{"choices":[]}')
  process.env.OPENAI_API_KEY = 'sk-openai-platform'
  process.env.OPENROUTER_API_KEY = 'sk-or-platform'
  delete process.env.ANTHROPIC_API_KEY
  delete process.env.KENSAURUS_ROUTES_TOKEN
  delete process.env.KENSAURUS_ROUTES_URL
  delete process.env.OPENAI_BASE_URL
  stubProviders()
})
afterEach(() => {
  vi.unstubAllGlobals()
  for (const n of ENV) {
    if (saved[n] === undefined) delete process.env[n]
    else process.env[n] = saved[n]
  }
})

describe("Mushi's own OpenRouter calls ask for providers that don't train", () => {
  it('adds data_collection deny on OpenRouter (row params empty), and nothing on OpenAI', async () => {
    // Baked list: OpenAI first; it is out of credit, so OpenRouter answers.
    answer = (r) => (r.host === 'api.openai.com' ? new Response(JSON.stringify({ error: { message: 'insufficient_quota' } }), { status: 429 }) : new Response('{}'))
    const out = await failover.withAnthropicOrOpenAi(fakeDb(), P, null, openAiCall, FAST)
    expect(out.vendor).toBe('openrouter')
    const openai = sent.find((r) => r.host === 'api.openai.com')!
    const router = sent.find((r) => r.host === 'openrouter.ai')!
    expect(openai.body.provider).toBeUndefined()
    expect(router.body.provider).toEqual({ data_collection: 'deny' })
  })

  it("keeps a row's own provider fields, and lets the row's data_collection win", async () => {
    process.env.KENSAURUS_ROUTES_TOKEN = 'routes-token'
    stubProviders([{ priority: 1, provider: 'openrouter', model: 'openai/gpt-6-luna', params: { body: { provider: { sort: 'price' } } } }])
    await failover.withAnthropicOrOpenAi(fakeDb(), P, null, openAiCall, FAST)
    expect(sent[0].body.provider).toEqual({ data_collection: 'deny', sort: 'price' })

    routes.resetRoutesClient()
    sent = []
    stubProviders([{ priority: 1, provider: 'openrouter', model: 'openai/gpt-6-luna', params: { body: { provider: { data_collection: 'allow' } } } }])
    await failover.withAnthropicOrOpenAi(fakeDb(), P, null, openAiCall, FAST)
    expect(sent[0].body.provider).toEqual({ data_collection: 'allow' })
  })

  it('no no-training provider on OpenRouter: the next route candidate answers', async () => {
    process.env.KENSAURUS_ROUTES_TOKEN = 'routes-token'
    stubProviders([
      { priority: 1, provider: 'openrouter', model: 'openai/gpt-6-luna' },
      { priority: 2, provider: 'openai', model: 'gpt-6-luna' },
    ])
    answer = (r) => (r.host === 'openrouter.ai' ? new Response(JSON.stringify({ error: { message: 'No endpoints found matching your data policy', code: 404 } }), { status: 404 }) : new Response('{}'))
    const out = await failover.withAnthropicOrOpenAi(fakeDb(), P, null, openAiCall, FAST)
    expect(out).toMatchObject({ vendor: 'openai', fallbackUsed: true })
  })
})

describe("a project's own OpenRouter key follows its AI privacy setting", () => {
  it('off (the default) adds nothing', async () => {
    const out = await failover.withAnthropicOrOpenAi(fakeDb({ ownRouterKey: true }), P, null, openAiCall, FAST)
    expect(out.keySource).toBe('byok')
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ key: 'secret-own-router', host: 'openrouter.ai' })
    expect(sent[0].body.provider).toBeUndefined()
  })

  it('no_training sends data_collection deny; zero_retention adds zdr', async () => {
    settingsRow = { openrouter_privacy: 'no_training' }
    await failover.withAnthropicOrOpenAi(fakeDb({ ownRouterKey: true }), P, null, openAiCall, FAST)
    expect(sent[0].body.provider).toEqual({ data_collection: 'deny' })

    byok.clearOpenRouterPrivacyCache()
    settingsRow = { openrouter_privacy: 'zero_retention' }
    sent = []
    await failover.withAnthropicOrOpenAi(fakeDb({ ownRouterKey: true }), P, null, openAiCall, FAST)
    expect(sent[0].body.provider).toEqual({ data_collection: 'deny', zdr: true })
  })

  it('no provider meets the setting: a clear error, and never a call on Mushi\'s key', async () => {
    settingsRow = { openrouter_privacy: 'zero_retention' }
    answer = () => new Response(JSON.stringify({ error: { message: 'No endpoints found matching your data policy', code: 404 } }), { status: 404 })
    await expect(failover.withAnthropicOrOpenAi(fakeDb({ ownRouterKey: true }), P, null, openAiCall, FAST))
      .rejects.toThrow(/AI_PRIVACY_NO_PROVIDER.*zero data retention/)
    expect(sent.map((r) => r.key)).toEqual(['secret-own-router'])
  })

  it('zero_retention: an own key out of credit does not fall back to Mushi\'s keys', async () => {
    settingsRow = { openrouter_privacy: 'zero_retention' }
    answer = () => new Response(JSON.stringify({ error: { message: 'Insufficient credits' } }), { status: 402 })
    await expect(failover.withAnthropicOrOpenAi(fakeDb({ ownRouterKey: true }), P, null, openAiCall, FAST))
      .rejects.toThrow(/zero data retention/)
    expect(sent.map((r) => r.key)).toEqual(['secret-own-router'])
  })

  it("zero_retention with no own key: Mushi's keys are never used", async () => {
    settingsRow = { openrouter_privacy: 'zero_retention' }
    await expect(failover.withAnthropicOrOpenAi(fakeDb(), P, null, openAiCall, FAST)).rejects.toMatchObject({ code: 'NO_KEYS_CONFIGURED' })
    await expect(failover.withLlmFailover(fakeDb(), P, 'openai', openAiCall)).rejects.toMatchObject({ code: 'NO_KEYS_CONFIGURED' })
    expect(sent).toEqual([])
  })

  it('a key run outside withLlmFailover gets the same fields (runWithKeyPrivacy)', async () => {
    settingsRow = { openrouter_privacy: 'no_training' }
    const key = await byok.resolveLlmKey(fakeDb({ ownRouterKey: true }), P, 'openai', { purpose: 'probe' })
    expect(key?.openRouterPrivacy).toBe('no_training')
    await runWithKeyPrivacy(key, () => openAiCall(key!))
    expect(sent[0].body.provider).toEqual({ data_collection: 'deny' })
  })
})

describe("platform: false (features that must not run on Mushi's key)", () => {
  it('no own key: NO_KEYS_CONFIGURED and no request', async () => {
    await expect(failover.withAnthropicOrOpenAi(fakeDb(), P, null, openAiCall, FAST, { platform: false }))
      .rejects.toMatchObject({ name: 'LlmFailoverError', code: 'NO_KEYS_CONFIGURED' })
    expect(sent).toEqual([])
  })

  it("Mushi's Claude, OpenAI and OpenRouter env keys are all set: still none is used", async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-ant-platform'
    const claudeCall = vi.fn(async () => ({ text: 'claude' }))
    await expect(failover.withAnthropicOrOpenAi(fakeDb(), P, claudeCall, openAiCall, FAST, { platform: false }))
      .rejects.toMatchObject({ name: 'LlmFailoverError', code: 'NO_KEYS_CONFIGURED' })
    expect(claudeCall).not.toHaveBeenCalled()
    expect(sent).toEqual([])
  })

  it('an own key that fails: ALL_KEYS_EXHAUSTED, never the platform key', async () => {
    answer = () => new Response(JSON.stringify({ error: { message: 'Insufficient credits' } }), { status: 402 })
    await expect(failover.withAnthropicOrOpenAi(fakeDb({ ownRouterKey: true }), P, null, openAiCall, FAST, { platform: false }))
      .rejects.toMatchObject({ code: 'ALL_KEYS_EXHAUSTED' })
    expect(sent.map((r) => r.key)).toEqual(['secret-own-router'])
  })
})

describe('embeddings on OpenRouter carry the same fields', () => {
  const ok = () => new Response(JSON.stringify({ data: [{ embedding: [0.5], index: 0 }] }))

  it("Mushi's key pointed at OpenRouter asks for no-training providers", async () => {
    process.env.OPENAI_BASE_URL = 'https://openrouter.ai/api/v1'
    answer = ok
    await createEmbedding('hello')
    expect(sent[0]).toMatchObject({ host: 'openrouter.ai', path: '/api/v1/embeddings' })
    expect(sent[0].body.provider).toEqual({ data_collection: 'deny' })
  })

  it("Mushi's key on OpenAI sends no provider field", async () => {
    answer = ok
    await createEmbedding('hello')
    expect(sent[0].host).toBe('api.openai.com')
    expect(sent[0].body.provider).toBeUndefined()
  })

  it("a project's own OpenRouter key sends its setting, and a no-provider 404 says why", async () => {
    settingsRow = { openrouter_privacy: 'zero_retention' }
    answer = ok
    await createEmbedding('hello', { projectId: P })
    expect(sent[0]).toMatchObject({ key: 'secret-own-router', host: 'openrouter.ai' })
    expect(sent[0].body.provider).toEqual({ data_collection: 'deny', zdr: true })

    answer = () => new Response(JSON.stringify({ error: { message: 'No endpoints found', code: 404 } }), { status: 404 })
    await expect(createEmbedding('again', { projectId: P })).rejects.toThrow(/AI_PRIVACY_NO_PROVIDER/)
    // The 404 is not retried on Mushi's key.
    expect(sent.map((r) => r.key)).toEqual(['secret-own-router', 'secret-own-router'])
  })
})

describe('every direct OpenAI/OpenRouter key lookup is reviewed for the privacy setting', () => {
  // A key resolved outside withLlmFailover must run its model call under
  // runWithKeyPrivacy (or never reach OpenRouter). A new caller fails here
  // until it is added with the reason it is safe.
  const REVIEWED: Record<string, string> = {
    'agent-pr-review/index.ts': 'model call wrapped in runWithKeyPrivacy',
    'api/routes/byok-review-followups.ts': 'checks a key exists; no model call',
    'api/routes/codebase-understand.ts': 'checks a key exists; calls run through withAnthropicOrOpenAi',
    'api/routes/project-integrations.ts': 'probe only',
    '_shared/agent-credits-load.ts': 'probe only',
    '_shared/embeddings.ts': 'sends the key\'s privacy fields itself (fetchEmbedding)',
    '_shared/fine-tune-files.ts': 'openAiOnly: never an OpenRouter key; deletes files, no model call',
    '_shared/fine-tune-vendor.ts': 'openAiOnly: never an OpenRouter key',
    '_shared/fix-verify-db.ts': 'second judge; fix-verifier wraps the call in runWithKeyPrivacy',
    '_shared/integration-probes.ts': 'probe only',
    '_shared/system-one-shadow.ts': 'sends the privacy fields itself (sys1ProviderFields: always data_collection deny, zdr for zero retention; Mushi key never on a zero-retention app)',
  }

  it('the list of callers matches the reviewed list', async () => {
    const { readdirSync, readFileSync, statSync } = await import('node:fs')
    const { join, relative, sep } = await import('node:path')
    const { fileURLToPath } = await import('node:url')
    const root = fileURLToPath(new URL('../../supabase/functions/', import.meta.url))
    const walk = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
      if (name === 'node_modules' || name.startsWith('.')) return []
      const p = join(dir, name)
      return statSync(p).isDirectory() ? walk(p) : name.endsWith('.ts') && !name.endsWith('.test.ts') ? [p] : []
    })
    const callers = walk(root)
      .filter((f) => /resolveLlmKeys?\([^)]*'(openai|openrouter)'/.test(readFileSync(f, 'utf8')))
      .map((f) => relative(root, f).split(sep).join('/'))
      .filter((f) => f !== '_shared/byok.ts' && f !== '_shared/llm-failover.ts')
      .sort()
    expect(callers).toEqual(Object.keys(REVIEWED).sort())
  })
})
