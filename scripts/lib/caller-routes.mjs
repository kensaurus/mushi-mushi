/**
 * The api's route table as a caller sees it: does a call our CLI, MCP server or a plugin makes
 * reach a route, and does that route accept an API key with the scopes the caller holds?
 *
 *   apiRoutes()                       every route, with the key scopes its middleware asks for
 *   refusalOf({ method, path, scopes }) null when the call works, else why the api refuses it
 *
 * Read from the route files (gen-route-manifest.mjs), never from a list of our own: a mocked
 * fetch answers any path, which is how tools shipped that called routes nobody ever wrote.
 * Used by scripts/check-tool-routes.mjs and by the tools' own tests.
 */

import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { collectRoutes, isRouteSource } from '../gen-route-manifest.mjs'

const ROUTES_DIR = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../packages/server/supabase/functions/api/routes',
)

const KEY_AUTH = new Set(['apiKeyAuth', 'adminOrApiKey', 'requireAuthOrApiKey', 'jwtOrApiKey'])
/** Labels whose middleware asks a key for mcp:read on a read and mcp:write on a change. */
const SCOPE_BY_METHOD = new Set(['requireAuthOrApiKey', 'jwtOrApiKey'])

const quoted = (text) => [...text.matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1])

/**
 * What a route asks of an API key: `null` when it takes no key (a console session, the service
 * role), else the scopes of which the key needs one ([] = any valid key, or none needed).
 * @internal Exported for tests.
 */
export function keyScopesOf(route) {
  if (route.auth === 'public' || route.auth === 'unknown') return []
  if (!KEY_AUTH.has(route.auth)) return null
  if (SCOPE_BY_METHOD.has(route.auth)) return [route.method === 'GET' ? 'mcp:read' : 'mcp:write']
  const asked = scopeAskedIn(route.gate) ?? injectedScope(route.gate)
  if (asked) return asked
  if (route.auth === 'apiKeyAuth') return []
  // An unread scope must not pass for the default one.
  throw new Error(`${route.method} ${route.path} (${route.file}): cannot read the key scope it asks for`)
}

/** The scopes a middleware text asks a key for, or null when it does not say. */
function scopeAskedIn(text) {
  const asked =
    /\brequireApiKeyScope\(\s*(['"][^'"]+['"])/.exec(text)?.[1] ??
    /\badminOrApiKey\(\s*\{[^}]*?\bscope:\s*(\[[^\]]*\]|['"][^'"]+['"])/.exec(text)?.[1]
  if (asked) return quoted(asked)
  return /\badminOrApiKey\(\s*\)/.test(text) ? ['mcp:read'] : null
}

let injected = null
/** `deps.adminOrApiKeyWrite` in a file that takes its deps from another route file: read there. */
function injectedScope(gate) {
  injected ??= readdirSync(ROUTES_DIR)
    .filter(isRouteSource)
    .flatMap((f) => [...readFileSync(path.join(ROUTES_DIR, f), 'utf8').matchAll(/^\s*(\w+):\s*(adminOrApiKey\([^\n]*)/gm)])
    .map((m) => ({ name: m[1], scopes: scopeAskedIn(m[2]) }))
  const name = /\bdeps\.(\w+)/.exec(gate)?.[1]
  const found = injected.filter((d) => d.name === name)
  if (found.length === 0 || new Set(found.map((d) => String(d.scopes))).size !== 1) return null
  return found[0].scopes
}

let cached = null
/** Every route the api functions register, with `keyScopes` (see keyScopesOf). */
export function apiRoutes() {
  cached ??= collectRoutes().map((r) => ({
    method: r.method,
    path: r.path,
    file: r.file,
    auth: r.auth,
    keyScopes: keyScopesOf(r),
    segments: r.path.split('/').slice(1),
  }))
  return cached
}

const isParam = (segment) => segment.startsWith(':')

/**
 * The routes a call's path can reach. `{}` in it is a value filled in at run time: it matches a
 * parameter, and only when no route takes one there, the literals a route has there instead
 * (`/reporter-outbox/{}/{}` reaches both `/:id/send` and `/:id/discard`).
 * `method` null (not readable from the caller) means every method the path has.
 * @internal Exported for tests.
 */
export function routesFor(method, callPath, routes = apiRoutes()) {
  const segments = callPath.split(/[?#]/)[0].replace(/\/$/, '').split('/').slice(1)
  const fits = (loose) =>
    routes.filter(
      (r) =>
        (method === null || r.method === method.toUpperCase()) &&
        r.segments.length === segments.length &&
        r.segments.every((s, i) => (isParam(s) ? segments[i] !== '' : s === segments[i] || (loose && segments[i] === '{}'))),
    )
  const literals = (r) => r.segments.filter((s) => !isParam(s)).length
  const strict = fits(false)
  if (strict.length === 0) {
    // One literal is not a choice between values: `/reports/{id}` does not reach `/reports/by-trace`.
    const filled = fits(true)
    return filled.length > 1 ? filled : []
  }
  // Several fit when one route is literal where another takes a parameter: the literal one answers.
  const most = Math.max(...strict.map(literals))
  return strict.filter((r) => literals(r) === most)
}

/** Mirrors keyGrantsAnyScope (_shared/auth.ts): mcp:write covers mcp:read. */
const grants = (held, wanted) =>
  wanted.length === 0 || wanted.some((s) => held.includes(s) || (s === 'mcp:read' && held.includes('mcp:write')))

/** Why the api would refuse this call from a key holding `scopes`, or null when it would not. */
export function refusalOf({ method, path: callPath, scopes }, routes = apiRoutes()) {
  const reached = routesFor(method, callPath, routes)
  if (reached.length === 0) return `${method ?? 'any method'} ${callPath}: no such route`
  for (const route of reached) {
    const name = `${route.method} ${route.path}`
    if (route.keyScopes === null) return `${name}: takes no API key (${route.auth})`
    if (!grants(scopes, route.keyScopes)) {
      return `${name}: needs a key with ${route.keyScopes.join(' or ')}; this one has ${scopes.join(', ') || 'no scope'}`
    }
  }
  return null
}
