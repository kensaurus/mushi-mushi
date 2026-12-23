/**
 * Stand-ins for the streaming half of `ai@4` (4.3.19), `@ai-sdk/openai@1`
 * (1.3.24) and `@anthropic-ai/sdk` (0.131.0): the behaviour text-stream.ts was
 * written against, read from those packages and measured on 2026-12-23. The
 * packages themselves are not installed for this workspace: `ai` brings an
 * advisory that fails the audit gate (see classify-stage2-schema.test.ts), so
 * a test that imports them passes only beside a leftover Deno install.
 *
 * All three send with the global `fetch`, or the one they are given.
 */
type Json = Record<string, any>

/** The JSON of each `data:` line of a server-sent stream. */
async function* sseData(res: Response): AsyncGenerator<Json> {
  const reader = res.body!.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return
    buffer += decoder.decode(value, { stream: true })
    const blocks = buffer.split('\n\n')
    buffer = blocks.pop()!
    for (const block of blocks) {
      const data = /^data: (.*)$/m.exec(block)?.[1]
      if (data && data !== '[DONE]') yield JSON.parse(data)
    }
  }
}

/** A refused call as both SDKs throw or report it: the status, the vendor's words and the raw body. */
async function httpError(res: Response): Promise<Error> {
  const responseBody = await res.text()
  const message = (JSON.parse(responseBody) as Json).error?.message ?? res.statusText
  return Object.assign(new Error(message), { name: 'AI_APICallError', status: res.status, statusCode: res.status, responseBody })
}

interface OpenAiOptions {
  apiKey: string
  baseURL?: string
  fetch?: typeof fetch
  compatibility?: 'strict' | 'compatible'
}
interface OpenAiModel extends OpenAiOptions {
  modelId: string
}

export const createOpenAI = (options: OpenAiOptions) => (modelId: string): OpenAiModel => ({ ...options, modelId })

/**
 * `streamText` never throws and never rejects for a refused or broken call: the
 * error goes to `onError` alone, `textStream` just ends, and `usage` never
 * settles. A count the vendor did not send is NaN.
 */
export function streamText(o: {
  model: OpenAiModel
  system?: string
  prompt?: string
  messages?: Array<{ role: string; content: string }>
  maxTokens?: number
  abortSignal?: AbortSignal
  onError?: (event: { error: unknown }) => void
}) {
  let settle!: (usage: { promptTokens: number; completionTokens: number }) => void
  const usage = new Promise<{ promptTokens: number; completionTokens: number }>((resolve) => { settle = resolve })
  async function* textStream(): AsyncGenerator<string> {
    const { model } = o
    const res = await (model.fetch ?? fetch)(`${model.baseURL ?? 'https://api.openai.com/v1'}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${model.apiKey}` },
      body: JSON.stringify({
        model: model.modelId,
        max_tokens: o.maxTokens,
        messages: [...(o.system ? [{ role: 'system', content: o.system }] : []), ...(o.messages ?? [{ role: 'user', content: o.prompt }])],
        stream: true,
        stream_options: model.compatibility === 'strict' ? { include_usage: true } : undefined,
      }),
      signal: o.abortSignal,
    })
    if (!res.ok) {
      o.onError?.({ error: await httpError(res) })
      return
    }
    let counts = { promptTokens: NaN, completionTokens: NaN }
    for await (const chunk of sseData(res)) {
      if (chunk.error) {
        o.onError?.({ error: chunk.error })
        return
      }
      if (chunk.usage) counts = { promptTokens: chunk.usage.prompt_tokens, completionTokens: chunk.usage.completion_tokens }
      const text = chunk.choices[0]?.delta?.content
      if (text) yield text
    }
    settle(counts)
  }
  return { textStream: textStream(), usage }
}

export class NoObjectGeneratedError extends Error {
  static isInstance = (err: unknown): boolean => err instanceof NoObjectGeneratedError
}

/** The Claude client's `beta.messages.stream`: every event but `ping`, then the finished message. It throws. */
export class Anthropic {
  constructor(private readonly options: { apiKey: string }) {}
  beta = {
    messages: {
      stream: (body: unknown, request: { signal?: AbortSignal } = {}) => {
        const apiKey = this.options.apiKey
        const message: Json = { content: [], usage: {} }
        return {
          async *[Symbol.asyncIterator](): AsyncGenerator<Json> {
            const res = await fetch('https://api.anthropic.com/v1/messages?beta=true', {
              method: 'POST',
              headers: { 'content-type': 'application/json', 'x-api-key': apiKey },
              body: JSON.stringify({ ...(body as Json), stream: true }),
              signal: request.signal,
            })
            if (!res.ok) throw await httpError(res)
            for await (const event of sseData(res)) {
              if (event.type === 'ping') continue
              if (event.type === 'message_start') Object.assign(message, event.message)
              if (event.type === 'content_block_start') message.content.push({ ...event.content_block })
              if (event.delta?.type === 'text_delta') message.content[event.index].text += event.delta.text
              if (event.type === 'message_delta') Object.assign(message, event.delta, { usage: { ...message.usage, ...event.usage } })
              yield event
            }
          },
          finalMessage: async () => message,
        }
      },
    },
  }
}
