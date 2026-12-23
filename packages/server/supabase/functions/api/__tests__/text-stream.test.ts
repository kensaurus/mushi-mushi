// A streamed answer through the real `ai` and `@ai-sdk/openai` packages, with a
// stubbed `fetch`. The vitest file for the two streaming routes
// (text-stream-routes.test.ts) runs on stand-ins for them, because `ai` cannot
// be installed there; what those stand-ins claim about the packages is checked here.
//
// Lives outside `_shared/` because CI's Deno test step skips `./_shared/*`.
// Runs with no permission flags, as CI does.

import { assertEquals, assertRejects } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { streamText } from 'npm:ai@4'
import { openAiProvider } from '../../_shared/openai-compat.ts'
import { extractCacheUsage } from '../../_shared/telemetry.ts'
import { pipeTextStream } from '../../_shared/text-stream.ts'

// openai-model-id.ts reads an operator's model settings, which needs --allow-env. None are set here.
Deno.env.get = () => undefined

const chunk = (over: Record<string, unknown>) => ({ id: 'c1', created: 1, model: 'gpt-6-luna', choices: [], ...over })
const word = chunk({ choices: [{ index: 0, delta: { role: 'assistant', content: 'Because of X.' }, finish_reason: null }] })
const stop = chunk({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
const counts = chunk({ usage: { prompt_tokens: 7, completion_tokens: 2 } })
const sse = (chunks: unknown[]) =>
  new Response([...chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`), 'data: [DONE]\n\n'].join(''), {
    headers: { 'content-type': 'text/event-stream' },
  })

/** One streamed call: the request body it sent, the text it wrote and the usage it reported. */
async function ask(baseURL: string | undefined, respond: () => Response) {
  const bodies: Array<Record<string, unknown>> = []
  const fake = ((_url: unknown, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)))
    return Promise.resolve(respond())
  }) as typeof fetch
  const model = openAiProvider({ apiKey: 'k', baseURL, fetch: fake })('gpt-6-luna')
  let text = ''
  const { usage, providerMetadata } = await pipeTextStream((hooks) => streamText({ ...hooks, model, prompt: 'Why?' }), (delta) => {
    text += delta
    return Promise.resolve()
  })
  return { asked: bodies.map((b) => b.stream_options), text, usage, cached: extractCacheUsage(providerMetadata).cacheReadInputTokens }
}

Deno.test('OpenAI and OpenRouter are asked for the token counts, and the last chunk brings them', async () => {
  for (const baseURL of [undefined, 'https://api.openai.com/v1', 'https://openrouter.ai/api/v1']) {
    const out = await ask(baseURL, () => sse([word, stop, counts]))
    assertEquals(out.asked, [{ include_usage: true }])
    assertEquals(out.text, 'Because of X.')
    assertEquals([out.usage?.promptTokens, out.usage?.completionTokens], [7, 2])
  }
})

Deno.test('another compatible host is not sent a field it may not know; its missing counts are NaN, not 0', async () => {
  const out = await ask('https://llm.example.com/v1', () => sse([word, stop]))
  assertEquals(out.asked, [undefined])
  assertEquals([out.usage?.promptTokens, out.usage?.completionTokens], [NaN, NaN])
})

Deno.test('the last chunk also says how much of the prompt came from the cache; unsaid is null, not 0', async () => {
  const cached = chunk({ usage: { prompt_tokens: 2_000, completion_tokens: 2, prompt_tokens_details: { cached_tokens: 1_920 } } })
  const out = await ask(undefined, () => sse([word, stop, cached]))
  assertEquals([out.usage?.promptTokens, out.cached], [2_000, 1_920])
  assertEquals((await ask(undefined, () => sse([word, stop, counts]))).cached, null)
})

/** The bare SDK call: what its text stream does, and what `onError` hears. */
async function bare(respond: (init: RequestInit, abort: AbortController) => Response | Promise<Response>) {
  const abort = new AbortController()
  const errors: unknown[] = []
  const fake = (async (_url: unknown, init: RequestInit) => await respond(init, abort)) as typeof fetch
  const { textStream } = streamText({
    model: openAiProvider({ apiKey: 'k', fetch: fake })('gpt-6-luna'),
    prompt: 'Why?',
    abortSignal: abort.signal,
    onError: ({ error }) => { errors.push(error) },
  })
  let text = ''
  try {
    for await (const delta of textStream) text += delta
    return { text, threw: null, errors: errors.map(String) }
  } catch (err) {
    return { text, threw: String(err), errors: errors.map(String) }
  }
}
/** An answer whose first word arrives and whose connection then ends as `end` says. */
const breaksOff = (end: (body: ReadableStreamDefaultController<Uint8Array>) => void) =>
  new Response(new ReadableStream({
    start(body) {
      body.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(word)}\n\n`))
      setTimeout(() => end(body), 5)
    },
  }), { headers: { 'content-type': 'text/event-stream' } })

Deno.test('no connection: the stream just ends, and only onError hears of it', async () => {
  assertEquals(await bare(() => Promise.reject(new TypeError('error sending request'))), { text: '', threw: null, errors: ['TypeError: error sending request'] })
})

Deno.test('our own abort before the answer: the same', async () => {
  const out = await bare((init, abort) => new Promise((_, no) => {
    init.signal!.addEventListener('abort', () => no(init.signal!.reason))
    setTimeout(() => abort.abort(), 5)
  }))
  assertEquals([out.text, out.threw, out.errors.length], ['', null, 1])
})

Deno.test('an answer that breaks off throws from the text stream, and onError hears nothing', async () => {
  assertEquals(await bare(() => breaksOff((body) => body.error(new TypeError('connection reset')))), {
    text: 'Because of X.', threw: 'TypeError: connection reset', errors: [],
  })
})

Deno.test("a refused call ends with the vendor's own error", async () => {
  const refusal = { error: { message: 'Unsupported value', type: 'invalid_request_error', param: 'reasoning_effort', code: 'unsupported_value' } }
  const err = await assertRejects(() => ask(undefined, () => Response.json(refusal, { status: 400 })))
  assertEquals((err as { statusCode?: number }).statusCode, 400)
})

// llm-failover.ts reads the vendor's status from `lastError`, and does not repeat the 3 tries. Takes the SDK's own 6 s.
Deno.test('a 5xx is tried 3 times by the SDK, and the status is only on the last error', async () => {
  let tries = 0
  const down = () => {
    tries++
    return Response.json({ error: { message: 'The server had an error', type: 'server_error', param: null, code: null } }, { status: 500 })
  }
  const err = await assertRejects(() => ask(undefined, down)) as Error & { statusCode?: number; lastError?: { statusCode?: number } }
  assertEquals([tries, err.name, err.statusCode, err.lastError?.statusCode], [3, 'AI_RetryError', undefined, 500])
})
