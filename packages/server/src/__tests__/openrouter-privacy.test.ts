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
 *   - A setting that cannot be read stops the call; a missing row is 'off'.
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
// A route called with an app's own key; the app is the one the header names.
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { req: { header: (n: string) => string | undefined }; set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('authMethod', 'apiKey')
    c.set('userId', 'u1')
    c.set('projectId', c.req.header('x-test-app'))
    await next()
  }
  return { jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass, requireApiKeyScope: () => pass }
})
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
/** What reading `openrouter_privacy` answers instead of the row, when set. */
let settingsError: { code?: string; message: string } | null = null
/** Reading the app's keys throws. */
let keysDown = false
/** The app embeddings run for has its own OpenRouter key. */
let embedsOnOwnKey = true
/** The app that owns that key; each test starts with the app under test. */
let keyApp = ''
/** Every llm_invocations row written. */
let recorded: Array<Record<string, unknown>> = []
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => fakeDb({ ownRouterKey: embedsOnOwnKey }) }))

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
        id: 'own-router', provider_slug: 'openrouter', project_id: keyApp, organization_id: null, vault_secret_id: 'own-router',
        label: null, priority: 1, status: 'active', cooldown_until: null, test_status: 'ok', base_url: null,
      }]
    : []
  return {
    from(table: string) {
      if (table === 'byok_keys' && keysDown) throw new Error('connection reset')
      const filters: Record<string, unknown> = {}
      let columns = ''
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const b: any = {
        select: (c: string) => ((columns = c), b), order: () => b, or: () => b, is: () => b, update: () => b,
        eq: (col: string, v: unknown) => ((filters[col] = v), b),
        in: (col: string, v: unknown[]) => ((filters[col] = v), b),
        insert: (row: Record<string, unknown>) => (table === 'llm_invocations' && recorded.push(row), Promise.resolve({ error: null })),
        single: () => Promise.resolve({ data: null, error: null }),
        maybeSingle: () => {
          if (table === 'projects') return Promise.resolve({ data: { organization_id: ORG }, error: null })
          if (table === 'organizations') return Promise.resolve({ data: { ai_provider: 'openai' }, error: null })
          if (table === 'project_settings' && columns === 'openrouter_privacy' && settingsError) return Promise.resolve({ data: null, error: settingsError })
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
    rpc: (fn: string, args: { secret_id: string }) => Promise.resolve({ data: fn.startsWith('match_') ? [] : `secret-${args.secret_id}`, error: null }),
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
  settingsError = null
  keysDown = false
  embedsOnOwnKey = true
  keyApp = P
  recorded = []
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

describe('a setting that cannot be read stops the call', () => {
  const DOWN = { code: '57014', message: 'canceling statement due to statement timeout' }
  const STOPPED = { name: 'LlmPrivacyUnavailableError', code: 'LLM_PRIVACY_UNAVAILABLE', message: expect.stringContaining('did not call the model. Try again') }
  const embedded = () => new Response(JSON.stringify({ data: [{ embedding: [0.5], index: 0 }] }))

  it('key list: neither the platform key nor the own OpenRouter key is used', async () => {
    settingsError = DOWN
    await expect(failover.withLlmFailover(fakeDb(), P, 'openai', openAiCall)).rejects.toMatchObject(STOPPED)
    await expect(failover.withAnthropicOrOpenAi(fakeDb({ ownRouterKey: true }), P, null, openAiCall, FAST)).rejects.toMatchObject(STOPPED)
    expect(sent).toEqual([])
  })

  it('platform route: no candidate runs', async () => {
    settingsError = DOWN
    await expect(failover.withPlatformRoute(fakeDb(), P, FAST, { openai: openAiCall })).rejects.toMatchObject(STOPPED)
    expect(sent).toEqual([])
  })

  it('embeddings: nothing is sent, with or without an own key', async () => {
    settingsError = DOWN
    answer = embedded
    await expect(createEmbedding('one', { projectId: 'embed-own' })).rejects.toMatchObject(STOPPED)
    embedsOnOwnKey = false
    await expect(createEmbedding('two', { projectId: 'embed-none' })).rejects.toMatchObject(STOPPED)
    expect(sent).toEqual([])
  })

  it('embeddings: the setting is also read when the key lookup itself fails', async () => {
    keysDown = true
    answer = embedded
    settingsRow = { openrouter_privacy: 'zero_retention' }
    await expect(createEmbedding('three', { projectId: 'embed-down-1' })).rejects.toThrow(/zero data retention/)
    settingsError = DOWN
    await expect(createEmbedding('four', { projectId: 'embed-down-2' })).rejects.toMatchObject(STOPPED)
    expect(sent).toEqual([])
    settingsError = null
    settingsRow = null
    await createEmbedding('five', { projectId: 'embed-down-3' })
    expect(sent.map((r) => r.key)).toEqual(['sk-openai-platform'])
  })

  it('fine-tuning: app data goes to the platform key only when the setting allows it', async () => {
    const { getAdapter } = await import('../../supabase/functions/_shared/fine-tune-vendor.ts')
    const job = { id: 'job-1', project_id: P, base_model: 'openai:gpt-4o-mini', export_storage_path: 'x.jsonl', metrics: { vendor_job_id: 'ftjob-1' }, fine_tuned_model_id: 'ft:m' } as never
    const example = { description: 'd', user_category: 'bug' } as never
    answer = () => new Response('{"status":"running","choices":[]}')
    settingsError = DOWN
    await expect(getAdapter('openai').predict(fakeDb(), job, example)).rejects.toMatchObject(STOPPED)
    await expect(getAdapter('openai').submit(fakeDb(), job)).rejects.toMatchObject(STOPPED)
    settingsError = null
    settingsRow = { openrouter_privacy: 'zero_retention' }
    await expect(getAdapter('openai').predict(fakeDb(), job, example)).rejects.toThrow(/zero data retention/)
    await expect(getAdapter('openai').submit(fakeDb(), job)).rejects.toThrow(/zero data retention/)
    expect(sent).toEqual([])
    // The state of a job that already runs is still read: its file is deleted when it ends.
    await getAdapter('openai').poll(fakeDb(), job)
    byok.clearOpenRouterPrivacyCache()
    settingsRow = null
    await getAdapter('openai').predict(fakeDb(), job, example)
    expect(sent.map((r) => r.path)).toEqual(['/v1/fine_tuning/jobs/ftjob-1', '/v1/chat/completions'])
  })

  it("fine-tuning on Bedrock runs on the server's own AWS account: the setting decides", async () => {
    vi.stubEnv('MUSHI_BEDROCK_FINETUNE_ENABLED', '1')
    vi.stubEnv('AWS_ACCESS_KEY_ID', 'AKIATEST')
    vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'secret')
    vi.stubEnv('BEDROCK_ROLE_ARN', 'arn:aws:iam::1:role/r')
    vi.stubEnv('BEDROCK_OUTPUT_S3_URI', 's3://bucket/out/')
    const { getAdapter } = await import('../../supabase/functions/_shared/fine-tune-vendor.ts')
    const job = { id: 'job-1', project_id: P, base_model: 'bedrock:anthropic.claude-3-haiku', export_storage_path: 'x.jsonl', metrics: { vendor_job_id: 'arn:job/1' }, fine_tuned_model_id: 'arn:m' } as never
    const example = { description: 'd', user_category: 'bug' } as never
    answer = () => new Response('{"completion":"{}","jobArn":"arn:job/1","status":"InProgress"}')
    try {
      settingsError = DOWN
      await expect(getAdapter('bedrock').predict(fakeDb(), job, example)).rejects.toMatchObject(STOPPED)
      await expect(getAdapter('bedrock').submit(fakeDb(), job)).rejects.toMatchObject(STOPPED)
      settingsError = null
      settingsRow = { openrouter_privacy: 'zero_retention' }
      await expect(getAdapter('bedrock').predict(fakeDb(), job, example)).rejects.toThrow(/zero data retention/)
      await expect(getAdapter('bedrock').submit(fakeDb(), job)).rejects.toThrow(/zero data retention/)
      expect(sent).toEqual([])
      // The state of a job that already runs is still read.
      await getAdapter('bedrock').poll(fakeDb(), job)
      byok.clearOpenRouterPrivacyCache()
      settingsRow = null
      await getAdapter('bedrock').predict(fakeDb(), job, example)
      expect(sent.map((r) => r.path)).toEqual(['/model-customization-jobs/arn%3Ajob%2F1', '/model/arn%3Am/invoke'])
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it("the console guide's search follows the setting of the app that is open", async () => {
    const { retrieveConsoleHelp } = await import('../../supabase/functions/_shared/console-knowledge.ts')
    embedsOnOwnKey = false
    answer = embedded
    settingsRow = { openrouter_privacy: 'zero_retention' }
    expect(await retrieveConsoleHelp(fakeDb(), 'where are my keys?', 'guide-1')).toEqual({ chunks: [], citations: [] })
    settingsError = DOWN
    expect(await retrieveConsoleHelp(fakeDb(), 'where are my keys?', 'guide-2')).toEqual({ chunks: [], citations: [] })
    expect(sent).toEqual([])
    settingsError = null
    settingsRow = null
    await retrieveConsoleHelp(fakeDb(), 'where are my keys?', 'guide-3')
    await retrieveConsoleHelp(fakeDb(), 'where are my keys?', null)
    expect(sent.map((r) => r.key)).toEqual(['sk-openai-platform', 'sk-openai-platform'])
  })

  it("a missing row, or a server without the column yet, is still 'off'", async () => {
    await failover.withLlmFailover(fakeDb(), P, 'openai', openAiCall)
    byok.clearOpenRouterPrivacyCache()
    settingsError = { code: '42703', message: 'column does not exist' }
    await failover.withLlmFailover(fakeDb(), P, 'openai', openAiCall)
    expect(sent.map((r) => r.key)).toEqual(['sk-openai-platform', 'sk-openai-platform'])
  })

  it('it is read again for the next call', async () => {
    settingsError = DOWN
    await expect(failover.withLlmFailover(fakeDb(), P, 'openai', openAiCall)).rejects.toMatchObject(STOPPED)
    settingsError = null
    await failover.withLlmFailover(fakeDb(), P, 'openai', openAiCall)
    expect(sent).toHaveLength(1)
  })

  it('a status check still sees the own key, under the strictest level, and never the platform key', async () => {
    settingsError = DOWN
    expect(await byok.projectHasOwnLlmKey(fakeDb({ ownRouterKey: true }), P)).toBe(true)
    expect(await byok.resolveLlmKey(fakeDb({ ownRouterKey: true }), P, 'openai', { purpose: 'probe' })).toMatchObject({ source: 'byok', openRouterPrivacy: 'zero_retention' })
    expect(await byok.resolveLlmKey(fakeDb(), P, 'openai', { purpose: 'probe' })).toBeNull()
  })

  it('a bug waits for the next try: no fixed-rule triage, and no try is counted', async () => {
    const { readFileSync } = await import('node:fs')
    const { fileURLToPath } = await import('node:url')
    const read = (f: string) => readFileSync(fileURLToPath(new URL(`../../supabase/functions/${f}/index.ts`, import.meta.url)), 'utf8')
    const { LlmPrivacyUnavailableError } = await import('../../supabase/functions/_shared/openrouter-privacy.ts')
    expect(failover.isStage1LlmUnavailable(new LlmPrivacyUnavailableError())).toBe(false)
    const first = read('fast-filter')
    expect(first.slice(first.indexOf('stage1_unhandled: ${message'))).toMatch(/err instanceof LlmPrivacyUnavailableError \? \{\} : \{ processing_attempts: failureAttempts \+ 1 \}/)
    const second = read('classify-report')
    expect(second.match(/if \(isAiStop\((llmErr|err)\)\)/g)).toHaveLength(3)
    const stamp = second.slice(second.indexOf('async function stampAiStop('), second.indexOf('// ── Skill recommendation'))
    expect(stamp).toContain('processing_error')
    expect(stamp).not.toContain('processing_attempts')
  })
})

describe('lesson search reads the AI privacy setting', () => {
  const DOWN = { code: '57014', message: 'canceling statement due to statement timeout' }
  const embedded = () => new Response(JSON.stringify({ data: [{ embedding: [0.5], index: 0 }], usage: { prompt_tokens: 7 } }))
  // A new app per call: embeddings keep the key they found for a minute.
  let n = 0
  async function search(diff = 'const a = 1') {
    const { Hono } = await import('hono')
    const { registerLessonsRoutes } = await import('../../supabase/functions/api/routes/lessons.ts')
    const app = new Hono()
    registerLessonsRoutes(app as never)
    keyApp = `1000000a-0000-4000-8000-0000000001${String(++n).padStart(2, '0')}`
    const res = await app.request('/v1/admin/lessons/query', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-test-app': keyApp },
      body: JSON.stringify({ diff_text: diff }),
    })
    const body = (await res.json()) as { data?: unknown; error?: { code: string; message: string } }
    return { status: res.status, ...body }
  }

  beforeEach(() => {
    answer = embedded
  })

  it('keep nothing, no own key: nothing is sent, and the answer names what to add', async () => {
    embedsOnOwnKey = false
    settingsRow = { openrouter_privacy: 'zero_retention' }
    expect(await search()).toMatchObject({
      status: 409,
      error: { code: 'OWN_AI_KEY_NEEDED', message: 'Lesson search needs a working OpenAI or OpenRouter key of your own, because AI privacy is set to "Keep nothing". Add a key, or change AI privacy, in Settings → AI keys.' },
    })
    expect(sent).toEqual([])
  })

  it('keep nothing, own key: that key is used, with the setting', async () => {
    settingsRow = { openrouter_privacy: 'zero_retention' }
    expect(await search('x'.repeat(9_000))).toMatchObject({ status: 200, data: { lessons: [] } })
    expect(sent.map((r) => r.key)).toEqual(['secret-own-router'])
    expect(sent[0].body).toMatchObject({ provider: { data_collection: 'deny', zdr: true }, input: 'x'.repeat(8_000) })
  })

  it('the setting cannot be read: nothing is sent, and the answer says to try again', async () => {
    settingsError = DOWN
    for (const own of [true, false]) {
      embedsOnOwnKey = own
      expect(await search()).toMatchObject({ status: 503, error: { code: 'LLM_PRIVACY_UNAVAILABLE', message: expect.stringContaining('Try again in a minute.') } })
    }
    expect(sent).toEqual([])
  })

  it('no provider meets the setting: the answer says so, not "try again"', async () => {
    settingsRow = { openrouter_privacy: 'zero_retention' }
    answer = () => new Response(JSON.stringify({ error: { message: 'No endpoints found', code: 404 } }), { status: 404 })
    const res = await search()
    expect(res).toMatchObject({ status: 409, error: { code: 'AI_PRIVACY_NO_PROVIDER' } })
    expect(res.error!.message).not.toMatch(/Try again|No endpoints found/)
  })

  it('setting off, no own key: our key serves it, recorded once with its tokens and not billed', async () => {
    embedsOnOwnKey = false
    expect(await search()).toMatchObject({ status: 200, data: { lessons: [] } })
    expect(sent.map((r) => [r.key, r.path])).toEqual([['sk-openai-platform', '/v1/embeddings']])
    await vi.waitFor(() => expect(recorded).toHaveLength(1))
    expect(recorded[0]).toMatchObject({ function_name: 'lessons-query', stage: 'embedding', key_source: 'env', input_tokens: 7 })
  })

  it('"not set up on this server" only without an own key and without ours', async () => {
    delete process.env.OPENAI_API_KEY
    expect((await search()).status).toBe(200)
    expect(sent.map((r) => r.key)).toEqual(['secret-own-router'])
    embedsOnOwnKey = false
    expect(await search()).toMatchObject({ status: 503, error: { code: 'EMBEDDINGS_UNAVAILABLE' } })
  })

  it('a provider that is down is asked once, and its answer stays on the server', async () => {
    embedsOnOwnKey = false
    answer = () => new Response('upstream detail', { status: 503 })
    const res = await search()
    expect(res).toMatchObject({ status: 502, error: { code: 'EMBEDDINGS_FAILED' } })
    expect(JSON.stringify(res)).not.toContain('upstream detail')
    expect(sent).toHaveLength(1)
  })
})

describe('a search over several apps follows the strictest AI privacy setting', () => {
  /** Settings per app; an app without an entry has no row. */
  const apps = (levels: Record<string, string | Error>) => ({
    from: () => {
      let id = ''
      const b = {
        select: () => b,
        eq: (_c: string, v: string) => ((id = v), b),
        maybeSingle: async () => {
          const level = levels[id]
          return level instanceof Error ? { data: null, error: { message: level.message } } : { data: level ? { openrouter_privacy: level } : null, error: null }
        },
      }
      return b
    },
  }) as never

  it('the strictest app decides, the first of them when several are equal', async () => {
    const pick = byok.strictestPrivacyProject
    expect(await pick(apps({}), ['a', 'b'])).toBe('a')
    byok.clearOpenRouterPrivacyCache()
    expect(await pick(apps({ b: 'no_training', c: 'zero_retention', d: 'zero_retention' }), ['a', 'b', 'c', 'd'])).toBe('c')
    byok.clearOpenRouterPrivacyCache()
    expect(await pick(apps({ b: 'no_training' }), ['a', 'b'])).toBe('b')
  })

  it('one setting that cannot be read stops the search', async () => {
    await expect(byok.strictestPrivacyProject(apps({ b: new Error('timeout') }), ['a', 'b'])).rejects.toMatchObject({ code: 'LLM_PRIVACY_UNAVAILABLE' })
  })
})

describe('every direct AI key lookup is reviewed for the privacy setting', () => {
  // A key resolved outside withLlmFailover must run its model call under
  // runWithKeyPrivacy (or never reach OpenRouter). A new caller fails here
  // until it is added with the reason it is safe.
  const REVIEWED: Record<string, string> = {
    'agent-pr-review/index.ts': 'model call wrapped in runWithKeyPrivacy',
    'api/routes/anthropic-models.ts': 'probe only; lists models',
    'api/routes/byok-review-followups.ts': 'checks a key exists; no model call',
    'api/routes/codebase-understand.ts': 'checks a key exists; calls run through withAnthropicOrOpenAi',
    'api/routes/project-integrations.ts': 'probe only',
    'qa-story-runner/index.ts': 'Firecrawl and Browserbase keys only; no model call',
    '_shared/agent-credits-load.ts': 'probe only',
    '_shared/embeddings.ts': 'sends the key\'s privacy fields itself (fetchEmbedding)',
    '_shared/fine-tune-files.ts': 'openAiOnly: never an OpenRouter key; deletes files, no model call',
    '_shared/fine-tune-vendor.ts': 'openAiOnly: never an OpenRouter key',
    '_shared/fix-verify-db.ts': 'second judge; fix-verifier wraps the call in runWithKeyPrivacy',
    '_shared/integration-probes.ts': 'probe only',
  }

  // A file that names one of the server's own AI keys can read it from the
  // environment, past the setting. The reason says why that sends no app data
  // against it.
  const ENV_KEYS_REVIEWED: Record<string, string> = {
    '_shared/byok.ts': 'the key lookup itself; reads the setting first',
    '_shared/embeddings.ts': 'reads the setting first (resolveOpenAiUncached)',
    '_shared/fine-tune-files.ts': 'compares keys and deletes files; no model call',
    '_shared/fine-tune-vendor.ts': 'reads the setting before it sends data (resolveOpenAIKey, sendsData)',
    '_shared/integration-probes.ts': 'health checks of the key; no app data',
    '_shared/integration-settings.ts': 'says whether a key is set; no model call',
    '_shared/mushi-claude-workflow.ts': "names the secret of the app's own GitHub workflow; not read here",
    'api/routes/codebase-understand.ts': 'says whether a key is set; calls run through withAnthropicOrOpenAi',
    'api/routes/doctor.ts': 'says whether a key is set; no model call',
    'integration-health-probe/index.ts': 'says whether a key is set, for the health checks',
    'skill-sync/index.ts': 'says whether a key is set; the call runs through createEmbedding',
  }

  async function functionFiles(): Promise<Array<{ file: string; src: string }>> {
    const { readdirSync, readFileSync, statSync } = await import('node:fs')
    const { join, relative, sep } = await import('node:path')
    const { fileURLToPath } = await import('node:url')
    const root = fileURLToPath(new URL('../../supabase/functions/', import.meta.url))
    const walk = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
      if (name === 'node_modules' || name.startsWith('.')) return []
      const p = join(dir, name)
      return statSync(p).isDirectory() ? walk(p) : name.endsWith('.ts') && !name.endsWith('.test.ts') ? [p] : []
    })
    return walk(root).map((f) => ({ file: relative(root, f).split(sep).join('/'), src: readFileSync(f, 'utf8') }))
  }

  it('the list of callers matches the reviewed list', async () => {
    const callers = (await functionFiles())
      .filter(({ src }) => [...src.matchAll(/^(?!\s*(?:\/\/|\*)).*\bresolveLlmKeys?\(([^)]*)\)/gm)].some(([, args]) => !/'(cursor|firecrawl|browserbase)'/.test(args!)))
      .map(({ file }) => file)
      .filter((f) => f !== '_shared/byok.ts' && f !== '_shared/llm-failover.ts')
      .sort()
    expect(callers).toEqual(Object.keys(REVIEWED).sort())
  })

  it("the files that name the server's own AI keys match the reviewed list", async () => {
    const files = (await functionFiles())
      .filter(({ src }) => /['"](OPENAI|OPENROUTER|ANTHROPIC|TOGETHER)_API_KEY['"]/.test(src))
      .map(({ file }) => file)
      .sort()
    expect(files).toEqual(Object.keys(ENV_KEYS_REVIEWED).sort())
  })
})
