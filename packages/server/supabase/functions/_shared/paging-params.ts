/**
 * `limit`, `offset` and `page` are whole numbers on every route. Anything else used to become NaN and
 * reach the database, or was dropped without a word; now it is a 400. Out-of-range numbers stay with
 * the route, which clamps them. Runs inside cors(), so a browser can read the answer.
 */
import type { MiddlewareHandler } from 'npm:hono@4'

export function wholeNumberPaging(): MiddlewareHandler {
  return async (c, next) => {
    for (const name of ['limit', 'offset', 'page']) {
      const value = c.req.query(name)?.trim()
      if (value && !/^[+-]?\d{1,15}$/.test(value)) {
        return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: `${name} must be a whole number.` } }, 400)
      }
    }
    await next()
  }
}
