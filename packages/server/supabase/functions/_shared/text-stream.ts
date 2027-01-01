/**
 * FILE: packages/server/supabase/functions/_shared/text-stream.ts
 * PURPOSE: Pass a model's streamed answer on, and always come to an end: with
 *          the answer, or with an error the failover can act on.
 *
 * `streamText` of ai@4 does not throw when the vendor refuses the call: its
 * `textStream` ends empty, the error goes to `onError` only, and `usage` never
 * settles. A route that iterated the stream and then awaited `usage` waited
 * for ever, and the next route row was never asked.
 *
 * No npm imports: llm-failover.ts reads the error classes below.
 */
import { log as rootLog } from './logger.ts'
import { errorForLog } from './log-error.ts'

const log = rootLog.child('text-stream')

/** How long a provider may send nothing. Whole answers took 2 to 4 s (2026-12-23). */
export const STREAM_SILENCE_MS = 30_000
/**
 * How long Claude may think between two events, once it has sent one. Its
 * thinking is hidden: a long thought is one empty delta and then its end, and
 * the SDK drops the pings in between. Thinking may use up the whole token cap,
 * at most 5,200 in the two chats; at 64 tokens a second (the slowest 1% of 141
 * Haiku 5.5 calls, 90 days to 2026-12-23) that is 82 s.
 */
export const CLAUDE_THINKING_SILENCE_MS = 90_000
/** Token counts arrive with the last chunk; a finished answer does not wait longer for them. */
const USAGE_WAIT_MS = 5_000

/** The provider went silent before any text: an outage. The next candidate answers, this one is not asked again. */
export class StreamSilentError extends Error {
  override name = 'StreamSilentError'
}
/** The provider ended its answer without a word: another model may do better. */
export class StreamEmptyError extends Error {
  override name = 'StreamEmptyError'
}
/**
 * The answer broke off after the person saw text. Nobody else may answer, or a
 * second answer is glued onto the first. The message carries no vendor text:
 * classifyLlmError reads messages, and a status in it would mean a retry.
 */
export class StreamCutError extends Error {
  override name = 'StreamCutError'
  constructor() {
    super('The answer stopped before it was finished. Ask again.')
  }
}

const SILENT = Symbol('silent')

async function within<T>(promise: PromiseLike<T>, ms: number): Promise<T | typeof SILENT> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([promise, new Promise<typeof SILENT>((r) => { timer = setTimeout(() => r(SILENT), ms) })])
  } finally {
    clearTimeout(timer)
  }
}

export interface SilenceLimits {
  silenceMs?: number
  thinkingMs?: number
}

/**
 * The pieces of a model's answer that have text. When the provider sends nothing
 * for `silenceMs`, `abort` ends the request and this throws StreamSilentError.
 *
 * An empty piece is a sign of life (claude-messages.ts yields one for each event
 * without text). After one, `thinkingMs` is the limit until the text starts.
 */
export async function* untilSilent(
  stream: AsyncIterable<string>,
  abort: () => void,
  { silenceMs = STREAM_SILENCE_MS, thinkingMs = silenceMs }: SilenceLimits = {},
): AsyncGenerator<string> {
  const pieces = stream[Symbol.asyncIterator]()
  let started = false
  let thinking = false
  for (;;) {
    const limit = thinking ? thinkingMs : silenceMs
    const next = pieces.next()
    // Given up on below, it may still reject; unhandled, that ends the isolate.
    next.catch(() => {})
    const piece = await within(next, limit)
    if (piece === SILENT) {
      // Not `pieces.return()`: it queues behind the piece that never comes.
      abort()
      throw new StreamSilentError(`The provider sent nothing for ${Math.round(limit / 1000)} s`)
    }
    if (piece.done) return
    if (piece.value) started = true
    thinking = !started
    if (piece.value) yield piece.value
  }
}

/**
 * Start a stream and hand each piece of text to `write`. `start` passes both
 * hooks to the SDK call: `onError` (streamText only; claudeStreamText throws)
 * and `abortSignal`, which ends the request when the provider goes silent or
 * the reader is gone.
 *
 * The limits are those of untilSilent.
 *
 * Throws the vendor's own error object when nothing was written yet, so the
 * failover sees its status and body; StreamCutError once text was written.
 *
 * `providerMetadata` holds the cached prompt tokens (extractCacheUsage). Pass
 * them on with the usage, or the call is priced wrongly.
 */
export async function pipeTextStream<U>(
  start: (hooks: { abortSignal: AbortSignal; onError: (event: { error: unknown }) => void }) => {
    textStream: AsyncIterable<string>
    usage: PromiseLike<U>
    experimental_providerMetadata?: PromiseLike<unknown>
  },
  write: (delta: string) => Promise<unknown>,
  limits: SilenceLimits = {},
): Promise<{ usage: U | undefined; providerMetadata: unknown }> {
  const abort = new AbortController()
  let failed: { error: unknown } | null = null
  let wrote = false
  const fail = (error: unknown): never => {
    if (!wrote) throw error
    log.warn('A streamed answer stopped after its text had started', { err: errorForLog(error) })
    throw new StreamCutError()
  }

  const stream = start({ abortSignal: abort.signal, onError: ({ error }) => { failed ??= { error } } })
  try {
    for await (const piece of untilSilent(stream.textStream, () => abort.abort(), limits)) {
      wrote = true
      try {
        await write(piece)
      } catch (err) {
        // The reader is gone. Raw, a "closed" or "network" in this error would
        // read as the provider's outage and pay for a second call.
        abort.abort()
        throw err
      }
    }
  } catch (err) {
    return fail(err)
  }
  if (failed) return fail((failed as { error: unknown }).error)
  if (!wrote) throw new StreamEmptyError('The model ended its answer without any text')
  // Read only now: after an error it never settles.
  const counts = await within(Promise.all([
    Promise.resolve(stream.usage).catch(() => undefined),
    Promise.resolve(stream.experimental_providerMetadata).catch(() => undefined),
  ]), USAGE_WAIT_MS)
  const [usage, providerMetadata] = counts === SILENT ? [undefined, undefined] : counts
  return { usage, providerMetadata }
}
