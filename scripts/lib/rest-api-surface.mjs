/**
 * The REST API surface as data, for docs and gates (never imported by an edge function).
 *
 *   loadContractSpec()      the curated OpenAPI 3.1 contract, built from
 *                           api/routes/openapi.ts (the same buildSpec the edge serves)
 *   edgeFunctionsByFile()   which edge function(s) serve each route file
 *   externalRoutes()        the routes an API key or nobody can call, with their
 *                           OpenAPI path, edge function and contract operation
 *
 * Used by scripts/gen-rest-reference.mjs and scripts/check-openapi-coverage.mjs.
 */

import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createJiti } from 'jiti'

import { collectRoutes } from '../gen-route-manifest.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const ROOT = path.resolve(__dirname, '..', '..')
const FUNCTIONS = path.join(ROOT, 'packages/server/supabase/functions')
const ROUTES_DIR = path.join(FUNCTIONS, 'api/routes')

/** The hosted API base the published spec names as its server. */
export const HOSTED_API_BASE = 'https://dxptnwrhwsqckaftyymj.supabase.co/functions/v1/api'

/**
 * Auth labels (gen-route-manifest.mjs) a client outside the console can satisfy:
 * a project or account API key, or nothing at all. Console-session routes
 * (jwtAuth, requireAuth, docsTokenOrJwt), the service role and the CLI's device
 * token are not part of the external surface.
 */
const EXTERNAL_AUTH = new Set(['apiKeyAuth', 'adminOrApiKey', 'jwtOrApiKey', 'requireAuthOrApiKey', 'public', 'unknown'])

const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete']

/** The curated contract, exactly as GET /openapi.json serves it, with the hosted server URL. */
export async function loadContractSpec() {
  const jiti = createJiti(import.meta.url)
  const mod = await jiti.import(path.join(ROUTES_DIR, 'openapi.ts'))
  return mod.buildSpec(HOSTED_API_BASE)
}

/** `{ 'GET /v1/reports': operationId, ... }` for every operation in the spec. */
export function contractOperations(spec) {
  const ops = new Map()
  for (const [p, item] of Object.entries(spec.paths ?? {})) {
    for (const m of HTTP_METHODS) {
      if (item?.[m]) ops.set(`${m.toUpperCase()} ${p}`, item[m])
    }
  }
  return ops
}

/**
 * A Hono path as an OpenAPI path: `:id` → `{id}`, a constrained parameter
 * such as `:id{[^/:]+}` → `{id}`, and one whose pattern ends in an A2A action
 * verb (`tasks/:id{[^/:]+:cancel}`, the whole segment is the parameter) →
 * `{id}:cancel`.
 */
export function openApiPath(honoPath) {
  return honoPath
    .replace(/(?<=\/):([A-Za-z_][\w]*)\{[^}]*?(:[a-z]+)\}/g, '{$1}$2')
    .replace(/(?<=\/):([A-Za-z_][\w]*)(\{[^}]*\})?/g, '{$1}')
}

/** Route files each split function imports (directly or through another route file). */
function edgeFunctionsByFile() {
  const routeImports = (source) =>
    [...source.matchAll(/from '\.\/([a-z0-9-]+)\.ts'/g)].map((m) => `${m[1]}.ts`)
  const importsOf = new Map()
  for (const file of readdirSync(ROUTES_DIR).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))) {
    importsOf.set(file, routeImports(readFileSync(path.join(ROUTES_DIR, file), 'utf8')))
  }
  const byFile = new Map()
  const reach = (fn, file, seen = new Set()) => {
    if (seen.has(file) || !importsOf.has(file)) return
    seen.add(file)
    if (!byFile.has(file)) byFile.set(file, new Set())
    byFile.get(file).add(fn)
    for (const next of importsOf.get(file)) reach(fn, next, seen)
  }
  for (const fn of ['api', 'api-ext', 'api-loop', 'api-more', 'api-repo', 'api-work']) {
    const index = readFileSync(path.join(FUNCTIONS, fn, 'index.ts'), 'utf8')
    const re = fn === 'api' ? /from '\.\/routes\/([a-z0-9-]+)\.ts'/g : /from '\.\.\/api\/routes\/([a-z0-9-]+)\.ts'/g
    for (const m of index.matchAll(re)) reach(fn, `${m[1]}.ts`)
  }
  return byFile
}

/**
 * Every external route: method, Hono path, OpenAPI path, auth, source file,
 * the edge function(s) that serve it, and its contract operation (or null).
 * `/v1/internal/*` is never external.
 */
export function externalRoutes(spec, routes = collectRoutes()) {
  const ops = contractOperations(spec)
  const fns = edgeFunctionsByFile()
  return routes
    .filter((r) => EXTERNAL_AUTH.has(r.auth) && !r.path.startsWith('/v1/internal'))
    .map((r) => {
      const file = path.basename(r.file)
      const oaPath = openApiPath(r.path)
      const op = ops.get(`${r.method} ${oaPath}`) ?? null
      return {
        method: r.method,
        path: r.path,
        openApiPath: oaPath,
        auth: r.auth,
        file: r.file,
        functions: [...(fns.get(file) ?? [])].sort(),
        operationId: op?.operationId ?? null,
        summary: op?.summary ?? null,
      }
    })
}

/** Stable key a reason list uses for one route. */
export const routeKey = (r) => `${r.method} ${r.openApiPath ?? openApiPath(r.path)}`
