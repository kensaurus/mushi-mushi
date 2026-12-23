/**
 * FILE: packages/server/supabase/functions/_shared/body-limit.ts
 * PURPOSE: One size limit per way in, checked before the body is read, and one
 *          plain answer (413) when a request is over it.
 *
 * Each limit is at least three times the largest real request of the seven days
 * before 2026-12-23 (content-length in the edge logs), or room for what the
 * sender may send where little or nothing came in. A new way in gets its own line.
 */
import type { MiddlewareHandler } from 'npm:hono@4'
import { log } from './logger.ts'
import { readBytesCapped } from './read-body-capped.ts'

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
  /** What CI and servers push. Largest seen 0.3 MB (pages of a capture); a recipe may hold 4 MB of files, a scan 2,000 findings, a capture 60 pages of 60 KB. */
  ci: 8 * MB,
  /** Largest seen 47 KB. The route takes a map of 600 KB, counted in characters. */
  coverage: 2 * MB,
  /** None seen. One source map a call. */
  sourcemap: 64 * MB,
  /** What the SDK sends beside reports, and other short questions and answers. Largest seen 8 KB; a question to the assistant uses 8,000 characters at most. */
  sdk: 256 * KB,
} as const

export type WayIn = keyof typeof BODY_LIMITS

const sizeText = (bytes: number): string => (bytes >= MB ? `${bytes / MB} MB` : `${bytes / KB} KB`)

export function bodyTooLargeError(way: WayIn): { code: 'PAYLOAD_TOO_LARGE'; message: string } {
  return { code: 'PAYLOAD_TOO_LARGE', message: `This request is too large. At most ${sizeText(BODY_LIMITS[way])} can be sent here.` }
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
 * counted as they arrive, and the request comes back with the bytes it had.
 */
export async function withinBodyLimit(req: Request, way: WayIn): Promise<Request | null> {
  const limit = BODY_LIMITS[way]
  const declared = req.headers.get('content-length') ?? ''
  const known = /^\d+$/.test(declared)
  if (known && Number(declared) <= limit) return req
  const bytes = known ? null : await readBytesCapped(req, limit)
  if (bytes === null) {
    log.warn('request body over the limit', { way, limit, declared: known ? Number(declared) : null })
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
