/**
 * FILE: packages/server/supabase/functions/_shared/encoded-body.ts
 * PURPOSE: Read a JSON body that was sent as base64 in one field (ADR 0155):
 *          `{"mushiBase64":"…"}` with `Content-Type: application/json;
 *          encoded=base64`. A bug report is allowed to contain any text, so a
 *          client may send the same body in this form.
 *
 *          Nothing is read here. The request a route gets has the plain body as
 *          a stream that reads and decodes the original only while somebody
 *          reads it. So a caller without a key costs nothing, and the key
 *          check, body-limit.ts, the cleaning and the secret scan work as for a
 *          plain body. A request without that type is not touched.
 *
 *          decodeBody also answers for a JSON body that is not valid JSON
 *          (BL-301): many routes take an optional body and would go on as if
 *          none was sent.
 */
import type { MiddlewareHandler } from 'npm:hono@4'
import { BODY_LIMITS, bodyTooLarge } from './body-limit.ts'
import { discardRest, markOverBody } from './read-body-capped.ts'

export const ENCODED_BODY_FIELD = 'mushiBase64'
export const ENCODED_BODY_TYPE = 'application/json; encoded=base64'
const PREFIX = `{"${ENCODED_BODY_FIELD}":"`
const SUFFIX = '"}'

/** base64 character code to its 6 bits; anything else to 255. */
const BITS = new Uint8Array(256).fill(255)
for (const [i, c] of [...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'].entries()) BITS[c.charCodeAt(0)] = i

/** Whole groups of four characters to bytes, or null when one is not base64. No strings on the way: 32 MB must fit in a call's CPU time. */
function fromBase64(chars: Uint8Array): Uint8Array<ArrayBuffer> | null {
  const at = chars.length - 1
  const pad = chars[at] !== 61 ? 0 : chars[at - 1] !== 61 ? 1 : 2
  const out = new Uint8Array((chars.length / 4) * 3 - pad)
  const end = chars.length - pad
  let seen = 0
  for (let i = 0, o = 0; i < chars.length; i += 4) {
    const a = BITS[chars[i]!]!
    const b = BITS[chars[i + 1]!]!
    const c = i + 2 < end ? BITS[chars[i + 2]!]! : 0
    const d = i + 3 < end ? BITS[chars[i + 3]!]! : 0
    seen |= a | b | c | d
    out[o++] = (a << 2) | (b >> 4)
    out[o++] = (b << 4) | (c >> 2)
    out[o++] = (c << 6) | d
  }
  return seen > 63 ? null : out
}
const starts = (bytes: Uint8Array, text: string, from = 0) => bytes.length - from >= text.length && [...text].every((c, i) => bytes[from + i] === c.charCodeAt(0))

/** A body that cannot be read as sent, with the answer for its sender. */
class UnreadableBody extends Error {
  constructor(
    code: string,
    readonly answer: () => Response,
  ) {
    super(code)
  }
}

/** The request as it arrived, for one that is passed on to another function. */
const originals = new WeakMap<Request, Request>()

/** What to forward: the request as it arrived while nobody has read it, else `req`. */
export function forwardable(req: Request): Request {
  const original = originals.get(req)
  return original && !original.bodyUsed && !original.body?.locked ? original : req
}

const refuse = (code: string, message: string) => new UnreadableBody(code, () => Response.json({ ok: false, error: { code, message } }, { status: 400 }))
const bad = () => refuse('BAD_ENCODED_BODY', `An encoded body is ${PREFIX}<base64 of the JSON body>${SUFFIX} and nothing else.`)

/**
 * `req` with its plain body, decoded while it is read; `req` itself when it is not encoded.
 * With `onRefusal`, a read of a body that cannot be decoded calls it and never ends; `rest` ends
 * when the body is read away.
 */
export function unpackOnRead(req: Request, onRefusal?: (err: UnreadableBody, rest: Promise<void>) => void): Request {
  if (!req.body || !/^application\/json\s*;\s*encoded=base64\s*$/i.test(req.headers.get('content-type') ?? '')) return req
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  let rest = new Uint8Array(0)
  let inField = false
  let start: string | null = ''
  let total = 0

  /** The next decoded bytes; `last` when the wire has ended. */
  const next = async (): Promise<{ bytes: Uint8Array<ArrayBuffer>; last: boolean }> => {
    for (;;) {
      const { done, value } = await reader!.read()
      if (value) {
        const joined = new Uint8Array(rest.length + value.length)
        joined.set(rest)
        joined.set(value, rest.length)
        rest = joined
      }
      if (!inField) {
        if (!done && rest.length < PREFIX.length) continue
        if (!starts(rest, PREFIX)) throw bad()
        rest = rest.slice(PREFIX.length)
        inField = true
      }
      // Four characters stay back until the end: they can be the padding and the suffix.
      const whole = Math.max(0, rest.length - 4)
      const part = rest.subarray(0, done ? -SUFFIX.length : whole - (whole % 4))
      if (done ? !starts(rest, SUFFIX, rest.length - SUFFIX.length) || part.length % 4 : part.at(-1) === 61) throw bad()
      rest = rest.slice(part.length)
      if (!part.length && !done) continue
      const bytes = fromBase64(part)
      if (!bytes) throw bad()
      total += bytes.byteLength
      // Above every JSON way in; a route with a limit of its own stops earlier (limitBody).
      if (total > BODY_LIMITS.reportBatch) throw new UnreadableBody('PAYLOAD_TOO_LARGE', () => bodyTooLarge('reportBatch'))
      if (start !== null) {
        start += String.fromCharCode(...bytes.subarray(0, 64))
        if (/^\s*\{\s*"mushiBase64"/.test(start)) throw refuse('ENCODED_TWICE', 'The body is encoded twice.')
        if (start.length >= 64) start = null
      }
      return { bytes, last: done }
    }
  }

  const body = new ReadableStream<Uint8Array>(
    {
      async pull(ctl) {
        // Taken at the first read, so a request nobody read can still be forwarded as it came.
        reader ??= req.body!.getReader()
        try {
          const { bytes, last } = await next()
          if (bytes.byteLength) ctl.enqueue(bytes)
          if (last) ctl.close()
        } catch (err) {
          if (err instanceof UnreadableBody) {
            const readAway = discardRest(req.body, reader)
            if (onRefusal) {
              onRefusal(err, readAway)
              return new Promise<void>(() => {})
            }
            await readAway
          }
          ctl.error(err)
        }
      },
      cancel: () => discardRest(req.body, reader),
    },
    { highWaterMark: 0 },
  )
  const headers = new Headers(req.headers)
  headers.set('content-type', 'application/json')
  // It counts the wire, not the plain body: without it limitBody counts what arrives.
  headers.delete('content-length')
  const plain = new Request(req.url, { method: req.method, headers, body, signal: req.signal, duplex: 'half' } as RequestInit)
  originals.set(plain, req)
  return markOverBody(plain)
}

const notJson = () => refuse('INVALID_JSON', 'The request body is not valid JSON.')

/**
 * Lets every route and forwarder of this function take an encoded body. One that cannot be
 * decoded is answered here while the route still waits for it, so the route does nothing. The same
 * goes for a body sent as JSON that `c.req.json()` cannot parse. An empty body, another type and a
 * route that reads the text or the bytes itself are left to the route.
 */
export function decodeBody(): MiddlewareHandler {
  return async (c, next) => {
    let refuse!: (err: UnreadableBody, rest: Promise<void>) => void
    const refused = new Promise<{ err: UnreadableBody; rest: Promise<void> }>((resolve) => (refuse = (err, rest) => resolve({ err, rest })))
    c.req.raw = unpackOnRead(c.req.raw, refuse)
    const parse = c.req.json.bind(c.req)
    c.req.json = async () => {
      try {
        return await parse()
      } catch (err) {
        if (!(err instanceof SyntaxError) || !/\bjson\b/i.test(c.req.header('content-type') ?? '') || !(await c.req.text()).trim()) throw err
        refuse(notJson(), Promise.resolve())
        return new Promise<never>(() => {})
      }
    }
    const refusal = await Promise.race([next().then(() => undefined), refused])
    if (!refusal) return
    await refusal.rest
    c.res = refusal.err.answer()
  }
}

/** A 403 that is not JSON did not come from one of our functions. */
export function refusedByHost(res: Response): boolean {
  return res.status === 403 && !/json/i.test(res.headers.get('content-type') ?? '')
}

/** POST to another function of this project; sent once more, encoded, when the answer is not that function's. */
export async function postToFunction(
  url: string,
  init: { method: string; headers: Record<string, string>; body: string },
  doFetch: typeof fetch = fetch,
): Promise<Response> {
  const res = await doFetch(url, init)
  if (!refusedByHost(res)) return res
  await res.body?.cancel()
  let bin = ''
  for (const b of new TextEncoder().encode(init.body)) bin += String.fromCharCode(b)
  return doFetch(url, { ...init, headers: { ...init.headers, 'Content-Type': ENCODED_BODY_TYPE }, body: PREFIX + btoa(bin) + SUFFIX })
}
