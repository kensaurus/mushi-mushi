/**
 * FILE: packages/server/src/__tests__/text-stream-routes.test.ts
 * PURPOSE: The two routes that stream a model's answer (Ask Mushi, the Atlas
 *          chat) end with an answer or an error, never with an open stream.
 *          ai@4's streamText reports a refused call only to `onError`: the
 *          text ends empty and `usage` never settles, so both routes hung and
 *          the second route row was never asked.
 *
 * The real failover, the real OpenAI and Claude helpers and the real routes
 * client run here. `fetch` (the vendors and kenji) and the database are fakes,
 * and the vendors' SDKs are stand-ins that end a stream the way they do
 * (__stubs__/streaming-sdks.ts).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const P = '1000000a-0000-4000-8000-000000000000'
let db: FakeDb
const logged = vi.hoisted(() => [] as Array<Record<string, unknown>>)
const FN = '../../supabase/functions'

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop: Record<string, unknown> = {}
  for (const level of ['debug', 'info', 'warn', 'error', 'fatal', 'audit']) noop[level] = () => {}
  noop.child = () => noop
  return { log: noop, createLogger: () => noop }
})
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const signedIn = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', 'u1')
    await next()
  }
  return { jwtAuth: signedIn, adminOrApiKey: () => signedIn }
})
vi.mock('../../supabase/functions/api/shared.ts', () => ({
  dbError: vi.fn(),
  ownedProjectIds: async () => [P],
  callerCanAccessProject: async () => ({ allowed: true, role: 'owner' }),
}))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ tagLangfuseTrace: () => {}, reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/observability.ts', () => ({
  createTrace: () => ({ id: 'trace-1', span: () => ({ end: () => {} }), end: async () => {} }),
  scoreExistingTrace: async () => {},
}))
vi.mock('../../supabase/functions/_shared/telemetry.ts', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  logLlmInvocation: async (_db: unknown, rec: Record<string, unknown>) => {
    logged.push(rec)
    return { error: null }
  },
}))
vi.mock('../../supabase/functions/_shared/llm-cost.ts', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  priceLlmCall: async () => ({ costUsd: 0 }),
}))
vi.mock('../../supabase/functions/_shared/hosted-llm-billing.ts', () => ({
  hostedLlmPreflight: async () => ({ allowed: true }),
  scheduleHostedLlmCharge: () => {},
  providerFromModel: () => 'openai',
  WalletDeniedError: class WalletDeniedError extends Error {},
}))
vi.mock('../../supabase/functions/_shared/codebase-understand.ts', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  retrieveCodeForQuestion: async () => ({ files: [] }),
}))
vi.mock('../../supabase/functions/_shared/ai-sdk.ts', () => import('./__stubs__/streaming-sdks.ts'))
vi.mock('npm:@ai-sdk/openai@1', () => import('./__stubs__/streaming-sdks.ts'))
// The real helper with limits a test can wait for; only a call that names a
// thinking limit gets one.
vi.mock('../../supabase/functions/_shared/text-stream.ts', async (original) => {
  const real = await original<typeof import('../../supabase/functions/_shared/text-stream.ts')>()
  return { ...real, pipeTextStream: ((s, w, o) => real.pipeTextStream(s, w, { silenceMs: 60, thinkingMs: o?.thinkingMs && 400 })) as typeof real.pipeTextStream }
})

type Vendor = 'openai' | 'openrouter' | 'anthropic'
const ROWS: Record<Vendor, { host: string; model: string }> = {
  openai: { host: 'api.openai.com', model: 'gpt-6-luna' },
  openrouter: { host: 'openrouter.ai', model: 'deepseek/deepseek-v4' },
  anthropic: { host: 'api.anthropic.com', model: 'claude-haiku-5-5' },
}
const REFUSED = JSON.stringify({
  error: { message: "Unsupported value: 'reasoning_effort' does not support 'minimal' with this model.", type: 'invalid_request_error', param: 'reasoning_effort', code: 'unsupported_value' },
})
const enc = new TextEncoder()
/** A 200 whose body sends these chunks, then closes; with `open` it stays silent instead. */
function sse(chunks: unknown[], opts: { open?: boolean; signal?: AbortSignal | null } = {}): Response {
  return new Response(
    new ReadableStream({
      start(ctrl) {
        for (const c of chunks) ctrl.enqueue(enc.encode(typeof c === 'string' ? c : `data: ${JSON.stringify(c)}\n\n`))
        if (!opts.open) ctrl.close()
        opts.signal?.addEventListener('abort', () => ctrl.error(new DOMException('aborted', 'AbortError')))
      },
    }),
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  )
}
const word = (content: string) => ({ id: 'c1', created: 1, model: 'm', choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }] })
const end = { id: 'c1', created: 1, model: 'm', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 7, completion_tokens: 2 } }
type Reply = (init: RequestInit) => Response | Promise<Response>
const answers = (text: string): Reply => () => sse([word(text), end, 'data: [DONE]\n\n'])
const refuses: Reply = () => new Response(REFUSED, { status: 400, headers: { 'content-type': 'application/json' } })
const endsEmpty: Reply = () => sse([end, 'data: [DONE]\n\n'])
const goesSilent: Reply = (init) => sse([], { open: true, signal: init.signal })
const claude = (events: Array<Record<string, unknown>>) => events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)
const claudeStart = { type: 'message_start', message: { id: 'm1', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 9, output_tokens: 1 } } }
const claudeText = [
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'From Claude.' } },
  { type: 'content_block_stop', index: 0 },
  { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 4 } },
  { type: 'message_stop' },
]

let calls: string[]
let reports: Array<Record<string, unknown>>
function vendors(replies: Partial<Record<Vendor, Reply>>) {
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input instanceof Request ? input.url : input)
    if (url.includes('kensaurus-ai-routes')) {
      const candidates = (Object.keys(replies) as Vendor[]).map((provider, i) => ({ priority: i + 1, provider, model: ROWS[provider].model, params: {}, provider_state: 'ok' }))
      return new Response(JSON.stringify({ candidates }), { status: 200 })
    }
    for (const [vendor, reply] of Object.entries(replies) as Array<[Vendor, Reply]>) {
      if (!url.includes(ROWS[vendor].host)) continue
      calls.push(vendor)
      return reply(init)
    }
    const body = init.body ? JSON.parse(String(init.body)) : {}
    for (const incident of body.incidents ?? []) reports.push(incident)
    return new Response('{}', { status: 200 })
  }))
}

const ENV: Record<string, string> = {
  OPENAI_API_KEY: 'sk-openai', OPENROUTER_API_KEY: 'sk-or', ANTHROPIC_API_KEY: 'sk-ant',
  KENSAURUS_ROUTES_TOKEN: 'routes', MUSHI_LLM_TRANSIENT_BASE_BACKOFF_MS: '1',
}
beforeEach(async () => {
  logged.length = 0
  calls = []
  reports = []
  vi.stubGlobal('Deno', { env: { get: (k: string) => ENV[k] } })
  db = makeFakeDb({
    projects: [{ id: P, name: 'Shop', organization_id: 'o1', owner_id: 'u1' }],
    organizations: [{ id: 'o1', ai_provider: 'anthropic' }],
    project_settings: [{ project_id: P, codebase_index_enabled: true }],
    organization_members: [], project_members: [], ask_mushi_messages: [], reports: [], byok_keys: [],
    codebase_chat_threads: [], codebase_chat_messages: [], llm_invocations: [],
  })
  ;(await import('../../supabase/functions/_shared/kensaurus-ai-routes-client.ts')).resetRoutesClient()
  ;(await import('../../supabase/functions/_shared/ai-provider.ts')).clearAiProviderCache()
})
afterEach(() => vi.unstubAllGlobals())

const ROUTES = [
  { name: 'Ask Mushi', path: '/v1/admin/ask-mushi/messages/stream', stage: 'ask-mushi-stream', register: async (app: never) => (await import('../../supabase/functions/api/routes/ask-mushi.ts')).registerAskMushiRoutes(app) },
  { name: 'the Atlas chat', path: `/v1/admin/projects/${P}/codebase/chat/stream`, stage: 'codebase-chat-stream', register: async (app: never) => (await import('../../supabase/functions/api/routes/codebase-understand.ts')).registerCodebaseUnderstandRoutes(app) },
]

/** Ask once and read the stream to its end; it has two seconds. */
async function ask(route: (typeof ROUTES)[number]) {
  const app = new Hono()
  await route.register(app as never)
  const res = await app.request(route.path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-mushi-project-id': P },
    body: JSON.stringify({ route: '/reports', messages: [{ role: 'user', content: 'Why does it fail?' }] }),
  })
  expect(res.status).toBe(200)
  let timer: ReturnType<typeof setTimeout> | undefined
  const raw = await Promise.race([
    res.text(),
    new Promise<string>((_, no) => { timer = setTimeout(() => no(new Error('the stream never ended')), 2_000) }),
  ]).finally(() => clearTimeout(timer))
  const events = raw.trim().split('\n\n').map((block) => ({
    event: /^event: (.*)$/m.exec(block)?.[1],
    data: JSON.parse(/^data: (.*)$/m.exec(block)![1]) as Record<string, unknown>,
  }))
  return {
    text: events.filter((e) => e.event === 'delta').map((e) => e.data.delta).join(''),
    errors: events.filter((e) => e.event === 'error').map((e) => e.data),
    meta: events.find((e) => e.event === 'meta')?.data,
    last: events.at(-1)?.event,
  }
}

describe.each(ROUTES)('a streamed answer of $name', (route) => {
  it('passes a normal answer on, with its token counts', async () => {
    vendors({ openai: answers('Because of X.') })
    const out = await ask(route)
    expect(out).toMatchObject({ text: 'Because of X.', errors: [], last: 'done', meta: { model: 'gpt-6-luna', inputTokens: 7, outputTokens: 2 } })
  })

  it('the first row refuses the request: it is reported, and the second answers', async () => {
    vendors({ openai: refuses, openrouter: answers('From the second.') })
    const out = await ask(route)
    expect(out).toMatchObject({ text: 'From the second.', errors: [], last: 'done', meta: { model: ROWS.openrouter.model } })
    expect(calls).toEqual(['openai', 'openrouter'])
    expect(reports).toEqual([expect.objectContaining({ provider: 'openai', class: 'config', http_status: 400 })])
  })

  it('every row refuses: one plain error, and the stream closes', async () => {
    vendors({ openai: refuses, openrouter: refuses })
    const out = await ask(route)
    expect(out.text).toBe('')
    expect(out.errors).toEqual([{ code: 'LLM_UNAVAILABLE', message: expect.stringMatching(/^No AI provider could answer\./) }])
    expect(out.last).toBe('error')
  })

  it('text already sent, then an error: no second answer is glued on', async () => {
    const overloaded = { error: { message: 'The server is overloaded, status 503, timed out', type: 'server_error', param: null, code: null } }
    vendors({ openai: () => sse([word('Because '), overloaded]), openrouter: answers('From the second.') })
    const out = await ask(route)
    expect(out.text).toBe('Because ')
    expect(out.errors).toEqual([expect.objectContaining({ message: 'The answer stopped before it was finished. Ask again.' })])
    expect(calls).toEqual(['openai'])
    expect(logged).toEqual([expect.objectContaining({ stage: route.stage, status: 'error' })])
  })

  it('a row that sends nothing is given up once, counted as an outage, and the second answers', async () => {
    vendors({ openai: goesSilent, openrouter: answers('From the second.') })
    const out = await ask(route)
    expect(out).toMatchObject({ text: 'From the second.', errors: [], last: 'done' })
    expect(calls).toEqual(['openai', 'openrouter'])
    // Counted as an outage: after a few in a row the breaker asks the silent provider last.
    const { isTripped } = await import('../../supabase/functions/_shared/kensaurus-ai-routes-client.ts')
    for (let i = 0; i < 5 && !isTripped('openai'); i++) await ask(route)
    calls = []
    await ask(route)
    expect(calls).toEqual(['openrouter'])
  })

  it('silence after some text ends the answer with an error', async () => {
    vendors({ openai: (init) => sse([word('Because ')], { open: true, signal: init.signal }), openrouter: answers('From the second.') })
    const out = await ask(route)
    expect(out.text).toBe('Because ')
    expect(out.last).toBe('error')
    expect(calls).toEqual(['openai'])
  })

  it('a row that ends without a word hands over to the second', async () => {
    vendors({ openai: endsEmpty, openrouter: answers('From the second.') })
    expect(await ask(route)).toMatchObject({ text: 'From the second.', errors: [], last: 'done' })
    expect(reports).toEqual([])
  })

  it('Claude answers as the second row, with its token counts', async () => {
    vendors({ openai: refuses, anthropic: () => sse(claude([claudeStart, ...claudeText])) })
    expect(await ask(route)).toMatchObject({ text: 'From Claude.', errors: [], last: 'done', meta: { model: 'claude-haiku-5-5', inputTokens: 9, outputTokens: 4 } })
  })

  it('Claude thinks for longer than a silence may last: its answer is waited for', async () => {
    vendors({
      anthropic: () => new Response(new ReadableStream({
        async start(ctrl) {
          for (const e of claude([claudeStart])) ctrl.enqueue(enc.encode(e))
          await new Promise((r) => setTimeout(r, 160))
          for (const e of claude(claudeText)) ctrl.enqueue(enc.encode(e))
          ctrl.close()
        },
      }), { status: 200, headers: { 'content-type': 'text/event-stream' } }),
      openai: answers('From OpenAI.'),
    })
    expect(await ask(route)).toMatchObject({ text: 'From Claude.', errors: [], last: 'done' })
    expect(calls).toEqual(['anthropic'])
  })

  it('silence after some of Claude\'s text has the short limit again', async () => {
    vendors({ anthropic: (init) => sse(claude([claudeStart, ...claudeText.slice(0, 2)]), { open: true, signal: init.signal }), openai: answers('From OpenAI.') })
    const started = Date.now()
    expect(await ask(route)).toMatchObject({ text: 'From Claude.', last: 'error' })
    expect(Date.now() - started).toBeLessThan(350)
    expect(calls).toEqual(['anthropic'])
  })

  it('Claude goes silent while it thinks: the next row answers', async () => {
    vendors({ anthropic: (init) => sse(claude([claudeStart]), { open: true, signal: init.signal }), openai: answers('From OpenAI.') })
    expect(await ask(route)).toMatchObject({ text: 'From OpenAI.', errors: [], last: 'done' })
    expect(calls).toEqual(['anthropic', 'openai'])
  })
})

describe('pipeTextStream', () => {
  it('does not wait for a stream that never answers its next piece, nor for its return()', async () => {
    const { pipeTextStream, StreamSilentError } = await import(`${FN}/_shared/text-stream.ts`) as typeof import('../../supabase/functions/_shared/text-stream.ts')
    let aborted = false
    const stuck = { textStream: { [Symbol.asyncIterator]: () => ({ next: () => new Promise<never>(() => {}), return: () => new Promise<never>(() => {}) }) }, usage: new Promise<never>(() => {}) }
    await expect(pipeTextStream(({ abortSignal }) => {
      abortSignal.addEventListener('abort', () => { aborted = true })
      return stuck
    }, async () => {}, { silenceMs: 20 })).rejects.toBeInstanceOf(StreamSilentError)
    expect(aborted).toBe(true)
  })

  it('the reader leaves after the first piece: the request ends, and nobody else is paid to answer', async () => {
    const { pipeTextStream } = await import(`${FN}/_shared/text-stream.ts`) as typeof import('../../supabase/functions/_shared/text-stream.ts')
    const { withPlatformRoute } = await import('../../supabase/functions/_shared/llm-failover.ts')
    const { openAiProvider } = await import('../../supabase/functions/_shared/openai-compat.ts')
    const { streamText } = await import('../../supabase/functions/_shared/ai-sdk.ts')
    let signal: AbortSignal | null | undefined
    vendors({
      openai: (init) => {
        signal = init.signal
        return sse([word('Because '), word('of X.')], { open: true, signal })
      },
      openrouter: answers('From the second.'),
    })
    const seen: string[] = []
    const write = async (delta: string) => {
      if (seen.length === 1) throw new Error('network connection closed')
      seen.push(delta)
    }
    await expect(withPlatformRoute(db as never, P, { feature: 'ask-mushi-stream', tier: 'fast' }, {
      anthropic: async () => { throw new Error('not in this route') },
      openai: (key) => pipeTextStream((hooks) => streamText({ ...hooks, model: openAiProvider({ apiKey: key.key, baseURL: key.baseUrl })(key.model!), prompt: 'Why?' }), write),
    })).rejects.toThrow('The answer stopped before it was finished. Ask again.')
    expect(seen).toEqual(['Because '])
    expect(calls).toEqual(['openai'])
    expect(signal?.aborted).toBe(true)
  })
})
