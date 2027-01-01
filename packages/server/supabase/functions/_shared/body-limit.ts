/**
 * FILE: packages/server/supabase/functions/_shared/body-limit.ts
 * PURPOSE: One size limit per way in, checked before the body is read, and one
 *          plain answer (413) when a request is over it. A route that names no
 *          limit has the default one of its function (defaultBodyLimit).
 *
 * Each limit is at least three times the largest real request of the seven days
 * before 2026-12-23 (content-length in the edge logs), or room for what the
 * sender may send where little or nothing came in. A new way in gets its own line.
 */
import type { MiddlewareHandler } from 'npm:hono@4'
import { log } from './logger.ts'
import { discardBody, discardRest, markDefaultLimit, markOverBody, readBytesCapped, withoutDefaultLimit } from './read-body-capped.ts'

const KB = 1024
const MB = 1024 * KB

export const BODY_LIMITS = {
  /** Largest seen 1.0 MB. The web SDK stops at 4 MB, a picture may have 1.5 MB. */
  report: 8 * MB,
  /** Ten reports, each with the largest picture the schema takes; none seen. */
  reportBatch: 32 * MB,
  /** Largest seen 0.8 MB (a push). GitHub itself allows 25 MB; a larger push is picked up by the sweep, which reads each repo again after 24 hours. */
  github: 5 * MB,
  /** Largest seen 3 KB. An alert carries a whole Sentry event. */
  sentry: 4 * MB,
  /** Largest seen 6 KB. */
  slack: 1 * MB,
  /** None seen. An issue comes with its text before and after. */
  linear: 2 * MB,
  /** Largest seen 4 KB. SNS sends at most 256 KB. */
  cloudwatch: 1 * MB,
  /** None seen. A message has at most 4,096 characters; files come as ids. */
  telegram: 1 * MB,
  /** None seen. */
  cursor: 1 * MB,
  /** Only empty test calls seen. */
  stripe: 1 * MB,
  /** None seen. */
  fineTuning: 1 * MB,
  /** None seen. */
  tremendous: 1 * MB,
  /** None seen. A clip of 8 MB is 11 MB as text. */
  voice: 12 * MB,
  /** Largest seen 1 KB. A tool may send a file's text. */
  mcp: 4 * MB,
  /** What CI, servers, the CLI and workers push. Largest seen 0.3 MB (pages of a capture); a recipe may hold 4 MB of files, a scan 2,000 findings, a capture 60 pages of 60 KB, a UX run 300 screens. */
  ci: 8 * MB,
  /** None seen. A change to an app's recipe may have 30 files of 512 KB each; as JSON that is 15 MB and what its quotes and line ends add. */
  recipeChange: 24 * MB,
  /** None seen. The same for up to ten apps at once: one app with 30 full files, or several with ordinary ones. */
  portfolioChange: 24 * MB,
  /** Largest seen 47 KB. The route takes a map of 600 KB, counted in characters. */
  coverage: 2 * MB,
  /** None seen. One source map a call. */
  sourcemap: 64 * MB,
  /** What the SDK sends beside reports, and other short questions and answers. Largest seen 8 KB; a question to the assistant uses 8,000 characters at most. */
  sdk: 256 * KB,
  /** None seen. The text one page shows, for a robot test; a long page has 50 KB. Over this nothing is stored, never a cut text. */
  robotPage: 512 * KB,
  /** Every route that names none of the above. Largest seen 0.17 MB, before that route got its own; a test script has at most 200,000 characters. */
  other: 2 * MB,
} as const

export type WayIn = keyof typeof BODY_LIMITS

const sizeText = (bytes: number): string => (bytes >= MB ? `${bytes / MB} MB` : `${bytes / KB} KB`)

/** What a sender can do instead, where there is something. */
const WHAT_TO_DO: Partial<Record<WayIn, string>> = { portfolioChange: ' Send the apps in several requests.' }

export function bodyTooLargeError(way: WayIn): { code: 'PAYLOAD_TOO_LARGE'; message: string } {
  return { code: 'PAYLOAD_TOO_LARGE', message: `This request is too large. At most ${sizeText(BODY_LIMITS[way])} can be sent here.${WHAT_TO_DO[way] ?? ''}` }
}

export function bodyTooLarge(way: WayIn, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify({ ok: false, error: bodyTooLargeError(way) }), {
    status: 413,
    headers: { 'Content-Type': 'application/json', ...headers },
  })
}

/**
 * The request when its body is within the limit, else null. A declared length is
 * enough (the server never hands on more than that); without one the bytes are
 * counted as they arrive, and the request comes back with the bytes it had. A body over
 * the limit is read away, so that the answer arrives.
 */
export async function withinBodyLimit(received: Request, way: WayIn): Promise<Request | null> {
  const req = withoutDefaultLimit(received)
  const limit = BODY_LIMITS[way]
  const declared = req.headers.get('content-length') ?? ''
  const known = /^\d+$/.test(declared)
  if (known && Number(declared) <= limit) return req
  const bytes = known ? null : await readBytesCapped(req, limit)
  if (bytes === null) {
    log.warn('request body over the limit', { way, limit, declared: known ? Number(declared) : null })
    if (known) await discardBody(req)
    return null
  }
  return req.body ? new Request(req.url, { method: req.method, headers: req.headers, body: bytes }) : req
}

/**
 * Route middleware. Put it after the key check: a body without a declared length is
 * read to count it, and nothing is read for a caller without a key.
 */
export function limitBody(way: WayIn): MiddlewareHandler {
  return async (c, next) => {
    const req = await withinBodyLimit(c.req.raw, way)
    if (!req) return c.json({ ok: false, error: bodyTooLargeError(way) }, 413)
    c.req.raw = req
    await next()
  }
}

/**
 * `req` with a body that is counted while it is read. Over `limit`, or at once when the declared
 * length is over it, a read calls `onOver` and never ends; `rest` ends when the body is read away.
 */
function countedOnRead(req: Request, limit: number, onOver: (declared: number | null, rest: Promise<void>) => void): Request {
  const declared = req.headers.get('content-length') ?? ''
  const length = /^\d+$/.test(declared) ? Number(declared) : null
  if (!req.body || (length !== null && length <= limit)) return req
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  let total = 0
  const over = () => {
    onOver(length, discardRest(req.body, reader))
    return new Promise<void>(() => {})
  }
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(ctl) {
        if (length !== null) return over()
        // Taken at the first read, so a request nobody read can still be forwarded as it came.
        reader ??= req.body!.getReader()
        const { done, value } = await reader.read()
        if (done) return ctl.close()
        total += value.byteLength
        if (total > limit) return over()
        ctl.enqueue(value)
      },
      cancel: () => discardRest(req.body, reader),
    },
    { highWaterMark: 0 },
  )
  const limited = new Request(req.url, { method: req.method, headers: req.headers, body, signal: req.signal, duplex: 'half' } as RequestInit)
  markDefaultLimit(limited, req)
  return markOverBody(limited)
}

/**
 * The limit of every route that names none, at the entrance of an API function. Nothing is read
 * here: a caller without a key is turned away first, and a forwarded body goes on unread. A route
 * with its own limit (limitBody, readBodyCapped) gets the request without this one. Over the limit
 * the 413 is given while the route still waits for its body: many routes go on with an empty
 * body when they cannot read theirs.
 */
export function defaultBodyLimit(): MiddlewareHandler {
  return async (c, next) => {
    let tooLarge!: (declared: number | null, rest: Promise<void>) => void
    const over = new Promise<{ declared: number | null; rest: Promise<void> }>((resolve) => (tooLarge = (declared, rest) => resolve({ declared, rest })))
    const limited = countedOnRead(c.req.raw, BODY_LIMITS.other, tooLarge)
    if (limited === c.req.raw) return next()
    c.req.raw = limited
    const refused = await Promise.race([next().then(() => null), over])
    if (!refused) return
    log.warn('request body over the limit', { way: 'other', limit: BODY_LIMITS.other, declared: refused.declared, path: c.req.path })
    await refused.rest
    c.res = c.json({ ok: false, error: bodyTooLargeError('other') }, 413)
  }
}
