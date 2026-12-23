/**
 * Every 429 says when to ask again. A route that knows its window sets Retry-After itself
 * (retryAfter below); one that does not says a minute. The header is also exposed
 * to browsers, which hide it from another origin's page otherwise. Runs inside cors().
 */
import type { MiddlewareHandler } from 'npm:hono@4'

export function retryAfterOnLimits(): MiddlewareHandler {
  return async (c, next) => {
    await next()
    if (c.res.status === 429 && !c.res.headers.has('Retry-After')) c.header('Retry-After', '60')
    if (!c.res.headers.has('Retry-After')) return
    const exposed = c.res.headers.get('Access-Control-Expose-Headers')
    if (!/retry-after/i.test(exposed ?? '')) c.header('Access-Control-Expose-Headers', exposed ? `${exposed}, Retry-After` : 'Retry-After')
  }
}

/** `answer`, saying in Retry-After how many seconds until the caller may ask again. */
export function retryAfter(seconds: number, answer: Response): Response {
  answer.headers.set('Retry-After', String(Math.max(1, Math.ceil(seconds))))
  return answer
}

/** Seconds until 00:00 UTC, when the daily limits start again. */
export function secondsToUtcMidnight(now = new Date()): number {
  return Math.max(1, Math.ceil((Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1) - now.getTime()) / 1000))
}
