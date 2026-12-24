// =============================================================================
// Claude calls through the official Anthropic SDK, returning AI SDK v4-shaped
// results (`object` / `text`, `usage.promptTokens`, `experimental_providerMetadata`)
// so call sites, telemetry, and `withAnthropicOrOpenAi` keep working unchanged.
//
// Use these instead of `generateObject` / `generateText` / `streamText` /
// `streamObject` + `createAnthropic` for any Claude call that may run on
// Sonnet 5.5 (or another 5.x model): AI SDK v4 sends `temperature: 0` and
// forces `tool_choice` for JSON, and both are a 400 there. Request shaping and
// the reasons behind it live in `claude-request.ts`. The OpenAI fallback path
// stays on the AI SDK.
//
// Failure contract (what `llm-failover.ts` relies on):
//   • HTTP errors surface as the SDK's `APIError` with a numeric `status`, so
//     `classifyLlmError` sees 429 / 401 / 5xx exactly as before.
//   • Schema-invalid or truncated output throws ai@4 `NoObjectGeneratedError`,
//     which `withAnthropicOrOpenAi` already hands to OpenAI.
//   • `stop_reason: "schema_enforcement_failed"` (Claude 5.6 and later, HTTP
//     200): the answer is thrown away and asked for once more, in the time the
//     call has left; then it throws `NoObjectGeneratedError`. Both answers'
//     tokens are counted.
//   • `stop_reason: "refusal"` throws `ClaudeRefusalError` (see that class).
// =============================================================================

import type { ZodType } from 'npm:zod@3'
import {
  addClaudeUsage,
  buildClaudeRequest,
  ClaudeRefusalError,
  responseText,
  toClaudeOutputSchema,
  toLegacyUsage,
  type ClaudeEffort,
  type ClaudeThinking,
  type ClaudeUsageLike,
  type LegacyMessage,
} from './claude-request.ts'
import { log as rootLog } from './logger.ts'
import { activeRouteParams } from './route-request-params.ts'
import { CLAUDE_THINKING_SILENCE_MS, untilSilent, type SilenceLimits } from './text-stream.ts'

const log = rootLog.child('claude-messages')

// The Anthropic SDK and ai@4 load on the first Claude call, not at boot (ai-sdk.ts).
type AiSdk = typeof import('./ai-sdk.ts')
const loadAiSdk = (): Promise<AiSdk> => import('./ai-sdk.ts')

/** Room for adaptive thinking, which counts toward `max_tokens`. */
const DEFAULT_MAX_TOKENS = 16_000
const DEFAULT_TIMEOUT_MS = 120_000

export interface ClaudeCallOptions {
  apiKey: string
  model: string
  system?: string
  prompt?: string
  messages?: LegacyMessage[]
  maxTokens?: number
  temperature?: number
  effort?: ClaudeEffort
  /** Per-call HTTP timeout; the SDK's own retries are off (failover owns retries). */
  timeoutMs?: number
  /** Caller deadline (e.g. a cron's run budget); aborts the request when it fires. */
  abortSignal?: AbortSignal
}

interface FinalMessageLike {
  id?: string
  model: string
  stop_reason: string | null
  stop_details?: { category?: string | null } | null
  content: ReadonlyArray<{ type: string; text?: string }>
  usage: ClaudeUsageLike
}

async function client(opts: ClaudeCallOptions): Promise<InstanceType<AiSdk['Anthropic']>> {
  // The SDK reads ANTHROPIC_API_KEY when apiKey is empty, past the
  // organization's AI provider switch (ai-provider.ts). Callers pass the key
  // they resolved; without one there is no call.
  if (!opts.apiKey?.trim()) throw new Error('No Claude API key for this call')
  const { Anthropic } = await loadAiSdk()
  return new Anthropic({ apiKey: opts.apiKey, maxRetries: 0, timeout: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS })
}

/** Per-request SDK options: only the caller's abort signal, when it has one. */
function requestOptions(opts: ClaudeCallOptions): { signal?: AbortSignal; timeout?: number } | undefined {
  return opts.abortSignal ? { signal: opts.abortSignal } : undefined
}

/** The options of a resend, which has only what is left of the call's time; null when nothing is left. */
function resendOptions(opts: ClaudeCallOptions, startedAt: number): { signal?: AbortSignal; timeout: number } | null {
  const left = (opts.timeoutMs ?? DEFAULT_TIMEOUT_MS) - (Date.now() - startedAt)
  return left > 0 && !opts.abortSignal?.aborted ? { ...requestOptions(opts), timeout: left } : null
}

/**
 * The Messages body for one call. Inside a KENSAURUS AI route call the row's
 * params are the defaults (route-request-params.ts): `max_output_tokens`,
 * `temperature` and `effort` fill what the caller left unset, and `thinking`
 * (which callers never set) comes from the row. buildClaudeRequest drops a
 * setting the model does not accept.
 *
 * @internal Exported for tests only.
 */
export function requestFor(opts: ClaudeCallOptions, outputSchema?: Record<string, unknown>) {
  const route = activeRouteParams() ?? {}
  const routeEffort = typeof route.effort === 'string' ? (route.effort as ClaudeEffort) : undefined
  const { body, betas } = buildClaudeRequest({
    model: opts.model,
    maxTokens: opts.maxTokens ?? (typeof route.max_output_tokens === 'number' ? route.max_output_tokens : DEFAULT_MAX_TOKENS),
    system: opts.system,
    prompt: opts.prompt,
    messages: opts.messages,
    temperature: opts.temperature ?? (typeof route.temperature === 'number' ? route.temperature : undefined),
    effort: opts.effort ?? routeEffort,
    thinking: route.thinking && typeof route.thinking === 'object' ? (route.thinking as ClaudeThinking) : undefined,
    outputSchema,
  })
  return betas.length > 0 ? { ...body, betas } : body
}

function legacyResult(message: FinalMessageLike) {
  const { usage, providerMetadata } = toLegacyUsage(message.usage)
  return {
    usage,
    providerMetadata,
    experimental_providerMetadata: providerMetadata,
    finishReason: message.stop_reason,
    response: { id: message.id ?? '', modelId: message.model, timestamp: new Date() },
  }
}

/**
 * Refusals are the one non-HTTP failure that must be explicit, never silent.
 * Also records when a server-side fallback served the turn (`response.modelId`
 * then names the fallback model, e.g. `claude-sonnet-5`).
 */
function assertNotRefused(message: FinalMessageLike, requestedModel: string): void {
  if (message.stop_reason !== 'refusal') {
    if (!message.model.startsWith(requestedModel)) {
      log.info('Claude server-side fallback served the request', { requestedModel, servedModel: message.model })
    }
    return
  }
  const category = message.stop_details?.category ?? null
  log.warn('Claude refused the request', { requestedModel, servedModel: message.model, category })
  throw new ClaudeRefusalError(message.model, category)
}

const schemaFailed = (message: FinalMessageLike): boolean => message.stop_reason === 'schema_enforcement_failed'

/** The failover layer hands this error to the next model (llm-failover.ts nextCanCover). */
function schemaFailedError(ai: AiSdk, message: FinalMessageLike): Error {
  const meta = legacyResult(message)
  const err = new ai.NoObjectGeneratedError({
    message: 'No object generated: the output never matched the schema.',
    text: '',
    response: meta.response,
    usage: meta.usage,
    finishReason: 'error',
  })
  return Object.assign(err, { providerMetadata: meta.providerMetadata })
}

/**
 * One finished message. An answer that stopped with `schema_enforcement_failed`
 * is thrown away, however complete it looks, and asked for once more, within the
 * call's own time: a resend can succeed. Whatever stops the resend, the error is
 * the schema failure with the tokens spent: a transient one would be retried by
 * llm-failover.ts, and every retry could resend again.
 */
async function completeMessage(ai: AiSdk, opts: ClaudeCallOptions, body: unknown): Promise<FinalMessageLike> {
  const anthropic = await client(opts)
  const startedAt = Date.now()
  const send = async (o: ReturnType<typeof requestOptions>) => (await anthropic.beta.messages.create(body as never, o)) as unknown as FinalMessageLike
  const first = await send(requestOptions(opts))
  if (!schemaFailed(first)) return first
  const again = resendOptions(opts, startedAt)
  if (!again) throw schemaFailedError(ai, first)
  log.warn('Claude could not match the schema; asking once more', { model: first.model })
  let second: FinalMessageLike
  try {
    second = await send(again)
  } catch (err) {
    throw Object.assign(schemaFailedError(ai, first), { cause: err })
  }
  const both = { ...second, usage: addClaudeUsage(first.usage, second.usage) }
  if (schemaFailed(second)) throw schemaFailedError(ai, both)
  return both
}

function parseObject<T>(ai: AiSdk, schema: ZodType<T>, message: FinalMessageLike): T {
  // The JSON is the last text block; words written before it are not part of it.
  const text = responseText(message.content.filter((b) => b.type === 'text' && b.text?.trim()).slice(-1))
  const meta = legacyResult(message)
  const fail = (reason: string, cause?: Error): never => {
    throw new ai.NoObjectGeneratedError({
      message: `No object generated: ${reason}.`,
      cause,
      text,
      response: meta.response,
      usage: meta.usage,
      finishReason: message.stop_reason === 'max_tokens' ? 'length' : 'stop',
    })
  }
  if (message.stop_reason === 'max_tokens') fail('the response hit max_tokens before the object was complete')
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch (err) {
    fail('the response was not valid JSON', err as Error)
  }
  const parsed = schema.safeParse(json)
  if (!parsed.success) fail('the response did not match the schema', parsed.error)
  return (parsed as { data: T }).data
}

function outputSchemaFor<T>(ai: AiSdk, schema: ZodType<T>): Record<string, unknown> {
  return toClaudeOutputSchema(ai.zodSchema(schema).jsonSchema)
}

/** Structured output (`generateObject` replacement). */
export async function claudeGenerateObject<T>(opts: ClaudeCallOptions & { schema: ZodType<T> }) {
  const ai = await loadAiSdk()
  const message = await completeMessage(ai, opts, requestFor(opts, outputSchemaFor(ai, opts.schema)))
  assertNotRefused(message, opts.model)
  return { object: parseObject(ai, opts.schema, message), ...legacyResult(message) }
}

/** Plain text (`generateText` replacement). */
export async function claudeGenerateText(opts: ClaudeCallOptions) {
  const body = requestFor(opts)
  const message = (await (await client(opts)).beta.messages.create(body as never, requestOptions(opts))) as unknown as FinalMessageLike
  assertNotRefused(message, opts.model)
  return { text: responseText(message.content), ...legacyResult(message) }
}

type LegacyMeta = ReturnType<typeof legacyResult>

/**
 * Deno terminates the isolate on an unhandled rejection. A caller that stops
 * at the stream's error never awaits `usage` / `object` / metadata, so every
 * promise these helpers hand out is marked handled; awaiting it still throws.
 */
function quiet<T>(promise: Promise<T>): Promise<T> {
  promise.catch(() => {})
  return promise
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = quiet(new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  }))
  return { promise, resolve, reject }
}

/**
 * Stream text deltas, then settle `usage` / provider metadata from the final
 * message. Iterating `textStream` drives the request; it throws (after any
 * deltas already yielded) on an HTTP error, a refusal, or an answer that never
 * matched its schema. The last is asked for once more only while nothing has
 * been shown.
 */
function streamDeltas(
  opts: ClaudeCallOptions,
  outputSchema: ((ai: AiSdk) => Record<string, unknown>) | undefined,
  signsOfLife = false,
) {
  const final = deferred<FinalMessageLike>()
  async function* deltas(): AsyncGenerator<string> {
    try {
      const ai = await loadAiSdk()
      const body = requestFor(opts, outputSchema?.(ai))
      const anthropic = await client(opts)
      let shown = false
      let spent: FinalMessageLike | null = null
      const startedAt = Date.now()
      let options = requestOptions(opts)
      for (;;) {
        let message: FinalMessageLike
        try {
          const stream = anthropic.beta.messages.stream(body as never, options)
          for await (const event of stream as AsyncIterable<{ type: string; delta?: { type: string; text?: string } }>) {
            if (event.type === 'content_block_delta' && event.delta?.type === 'text_delta' && event.delta.text) {
              shown = true
              yield event.delta.text
            } else if (signsOfLife) {
              yield ''
            }
          }
          message = (await stream.finalMessage()) as unknown as FinalMessageLike
        } catch (err) {
          // As in the plain call: a resend that fails is the schema failure, or every retry would resend.
          throw spent ? Object.assign(schemaFailedError(ai, spent), { cause: err }) : err
        }
        if (spent) message = { ...message, usage: addClaudeUsage(spent.usage, message.usage) }
        if (schemaFailed(message)) {
          const again = shown || spent ? null : resendOptions(opts, startedAt)
          if (!again) throw schemaFailedError(ai, message)
          spent = message
          options = again
          continue
        }
        assertNotRefused(message, opts.model)
        final.resolve(message)
        return
      }
    } catch (err) {
      final.reject(err)
      throw err
    }
  }
  return { deltas: deltas(), final: final.promise }
}

/**
 * Streaming text (`streamText` replacement). An event without text (the start,
 * thinking) comes as an empty piece: text-stream.ts tells thinking from silence by it.
 */
export function claudeStreamText(opts: ClaudeCallOptions) {
  const { deltas, final } = streamDeltas(opts, undefined, true)
  const meta: Promise<LegacyMeta> = quiet(final.then(legacyResult))
  return {
    textStream: deltas,
    usage: quiet(meta.then((m) => m.usage)),
    experimental_providerMetadata: quiet(meta.then((m) => m.providerMetadata)),
    response: quiet(meta.then((m) => m.response)),
  }
}

/**
 * Streaming structured output (`streamObject` replacement). `partialObjectStream`
 * yields each new partial parse of the JSON so far; `object` settles with the
 * Zod-validated final object once the stream has been consumed.
 *
 * `timeoutMs` stops counting when the response headers arrive. After that a
 * pause ends the call with StreamSilentError (text-stream.ts).
 */
export function claudeStreamObject<T>(opts: ClaudeCallOptions & { schema: ZodType<T>; silence?: SilenceLimits }) {
  const paused = new AbortController()
  const abortSignal = opts.abortSignal ? AbortSignal.any([opts.abortSignal, paused.signal]) : paused.signal
  const { deltas, final } = streamDeltas({ ...opts, abortSignal }, (ai) => outputSchemaFor(ai, opts.schema), true)
  async function* partials(): AsyncGenerator<unknown> {
    let text = ''
    let last = ''
    const { parsePartialJson } = await loadAiSdk()
    for await (const delta of untilSilent(deltas, () => paused.abort(), { thinkingMs: CLAUDE_THINKING_SILENCE_MS, ...opts.silence })) {
      text += delta
      const { value } = parsePartialJson(text)
      if (value === undefined || value === null) continue
      const snapshot = JSON.stringify(value)
      if (snapshot === last) continue
      last = snapshot
      yield value
    }
  }
  const meta: Promise<LegacyMeta> = quiet(final.then(legacyResult))
  return {
    partialObjectStream: partials(),
    object: quiet(final.then(async (message) => parseObject(await loadAiSdk(), opts.schema, message))),
    usage: quiet(meta.then((m) => m.usage)),
    providerMetadata: quiet(meta.then((m) => m.providerMetadata)),
    response: quiet(meta.then((m) => m.response)),
  }
}
