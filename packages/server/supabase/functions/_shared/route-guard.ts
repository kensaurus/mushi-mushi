/**
 * Deny by default (OWASP A01): an api function refuses a request whose route is not in the
 * route manifest (docs/api-route-manifest.generated.json, scripts/gen-route-manifest.mjs). The
 * manifest is where every route declares its auth, its ownership check and its stability, so a
 * route added without a declaration answers 404 instead of serving.
 *
 * The function's own keys, exact, come from `<fn>/route-keys.generated.ts`, front-coded (each
 * path says how much it shares with the one before) to fit the upload budget. Middleware and
 * forwarders (method ALL) are not checked here: route-manifest-runtime.test.ts holds them, and a
 * forwarder's target function checks the route itself.
 */
import type { Context, MiddlewareHandler } from 'npm:hono@4'
import { matchedRoutes } from 'npm:hono@4/route'
import { reportMessage } from './sentry.ts'

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

/** The exact keys of a front-coded list (scripts/lib/route-manifest.mjs packKeys). */
export function unpackRouteKeys(packed: string): Set<string> {
  const out = new Set<string>()
  let method = ''
  let prev = ''
  for (const line of packed.split('\n')) {
    if (line[0] === '!') {
      method = line.slice(1)
      prev = ''
      continue
    }
    prev = prev.slice(0, B64.indexOf(line[0]!)) + line.slice(1)
    out.add(`${method} ${prev}`)
  }
  return out
}

/** `GET /api/v1/x` → `GET /v1/x`: manifest keys carry no function base path. */
export function routeKeyOf(base: string, method: string, path: string): string {
  const p = path === base ? '/' : path.startsWith(`${base}/`) ? path.slice(base.length) : path
  return `${method} ${p}`
}

/** Refuses (404) a request any of whose matched routes is not declared for this function. */
export function routeGuard(base: string, packed: string): MiddlewareHandler {
  let declared: Set<string> | null = null
  const reported = new Set<string>()
  return async (c: Context, next) => {
    declared ??= unpackRouteKeys(packed)
    for (const r of matchedRoutes(c)) {
      if (r.method === 'ALL') continue
      const key = routeKeyOf(base, r.method, r.path)
      if (declared.has(key)) continue
      if (!reported.has(key)) {
        reported.add(key)
        reportMessage('route not in the route manifest: refused', 'error', { tags: { route: key, fn: base.slice(1) } })
      }
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'No such route.' } }, 404)
    }
    await next()
  }
}
