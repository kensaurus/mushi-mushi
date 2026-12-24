/**
 * FILE: packages/server/supabase/functions/_shared/read-body-capped.ts
 * PURPOSE: Read at most `limit` bytes of a request body, counting the bytes
 *          that actually arrive. Returns null when the body is larger.
 *          Content-Length alone is not a cap: a chunked request omits it.
 *          Used by the event ingest, the bill import and body-limit.ts.
 *          And read away what is left of a body before a request is refused: the
 *          host delivers no answer while a larger body waits to be read.
 */

import { withRequestNotes } from './request-steps.ts'

/** At most this much of a refused body is read away, for at most this long. */
const DISCARD = { bytes: 32 * 1024 * 1024, ms: 10_000 }

/** Streams of ours over another body. Cancelling one reads away the body under it, undecoded. */
const overBody = new WeakSet<ReadableStream>()

/** `req`, whose body is a stream of ours with a `cancel` that calls discardRest on the body under it. */
export function markOverBody(req: Request): Request {
  if (req.body) overBody.add(req.body)
  return req
}

/**
 * Read the rest of `body` and keep nothing of it; `reader` is the caller's own, when it has
 * begun. A body somebody else is reading is left alone. Never throws.
 */
export async function discardRest(
  body: ReadableStream<Uint8Array> | null,
  reader?: ReadableStreamDefaultReader<Uint8Array>,
  max: { bytes: number; ms: number } = DISCARD,
): Promise<void> {
  if (!body || (!reader && body.locked)) return
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    if (overBody.has(body)) return await (reader ?? body).cancel()
    const from = reader ?? body.getReader()
    const late = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), max.ms)))
    for (let total = 0; total < max.bytes; ) {
      const part = await Promise.race([from.read(), late])
      if (part?.done) return
      if (!part) break
      total += part.value.byteLength
    }
    // Not awaited: a sender that stopped may never let go.
    void from.cancel().catch(() => {})
  } catch {
    // The sender has gone.
  } finally {
    clearTimeout(timer)
  }
}

/** Read away a body that nobody has read or handed on. */
export async function discardBody(req: Request, max?: { bytes: number; ms: number }): Promise<void> {
  if (!req.bodyUsed) await discardRest(req.body, undefined, max)
}

/**
 * The entrance of a function: an answer given before the body was read waits until the body is read away.
 * Each request keeps its own steps for an error (request-steps.ts).
 */
export function answerAfterBody(handler: (req: Request) => Response | Promise<Response>): (req: Request) => Promise<Response> {
  return (req) => withRequestNotes(async () => {
    try {
      return await handler(req)
    } finally {
      await discardBody(req)
    }
  })
}

/** The request under one that body-limit.ts made for the default limit. */
const underDefault = new WeakMap<Request, Request>()

export function markDefaultLimit(limited: Request, original: Request): void {
  underDefault.set(limited, original)
}

/**
 * The request without the default limit, for a reader that counts with its own limit and for
 * a forwarder. A body that was already read stays as it is.
 */
export function withoutDefaultLimit(req: Request): Request {
  const original = underDefault.get(req)
  return original && !req.bodyUsed && !original.bodyUsed && !original.body?.locked ? original : req
}

export async function readBodyCapped(req: Request, limit: number): Promise<string | null> {
  const bytes = await readBytesCapped(req, limit)
  return bytes && new TextDecoder().decode(bytes)
}

/** The same for a body that is not text (a file upload). */
export async function readBytesCapped(received: Request, limit: number): Promise<Uint8Array<ArrayBuffer> | null> {
  const req = withoutDefaultLimit(received)
  if (!req.body) return new Uint8Array(0)
  const reader = req.body.getReader()
  let chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > limit) {
      chunks = []
      await discardRest(req.body, reader)
      return null
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}
