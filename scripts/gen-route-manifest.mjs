#!/usr/bin/env node
/**
 * Generate docs/API_ROUTE_MANIFEST.generated.md from Hono route registrations.
 *
 *   pnpm gen:route-manifest
 *   pnpm check:route-manifest   # fails if manifest is stale
 */

import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const ROUTES_DIR = path.join(ROOT, 'packages/server/supabase/functions/api/routes')
const OUT = path.join(ROOT, 'docs/API_ROUTE_MANIFEST.generated.md')

// Matches up to the comma after the path. The middleware is read separately,
// up to the inline handler: stopping at the first `)` cut the snippet inside
// `async (c` or a middleware call such as `rateLimit({...})`. The receiver is
// any name; only the file's routers (see routersOf) are kept.
const ROUTE_RE = /\b([A-Za-z_$][\w$]*)\.(get|post|put|patch|delete)\(\s*['"]([^'"]+)['"]\s*,/g
const NEXT_ROUTE_RE = /\bapp\.(?:get|post|put|patch|delete|use|all|on)\(/
// An inline `(c, next) =>` is middleware (it can call an auth function), not the handler.
const HANDLER_RE = /(?:async\s*)?\(\s*c\b(?![^)]*\bnext\b)[^)]*\)\s*=>/
/** @internal Exported for tests. Every regex metacharacter, not only `$`, matches literally. */
export const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const AUTH_PATTERNS = [
  // migration-progress.ts: a docs sign-in token (mdt_) or the console JWT.
  ['docsTokenOrJwtAuth', 'docsTokenOrJwt'],
  ['apiKeyAuth', 'apiKeyAuth'],
  ['jwtAuth', 'jwtAuth'],
  ['adminOrApiKey', 'adminOrApiKey'],
  ['requireServiceRoleAuth', 'requireServiceRoleAuth'],
  ['requireAuthOrApiKey', 'requireAuthOrApiKey'],
  ['jwtOrApiKey', 'jwtOrApiKey'],
  // cli-auth.ts: the CLI's device-login token (POST /v1/cli/auth/token), not a project key.
  ['cliTokenAuth', 'cliToken'],
  // After requireAuthOrApiKey and requireServiceRoleAuth, which it would also match.
  ['requireAuth', 'requireAuth'],
]

/** The auth label a middleware list names, or null. */
function authLabelOf(middleware) {
  for (const [needle, label] of AUTH_PATTERNS) {
    if (middleware.includes(needle)) return label
  }
  return null
}

/**
 * Local names a file gives its auth middleware, resolved to a label:
 * `const readAuth = adminOrApiKey({ scope: 'mcp:read' })` and object members
 * such as `workerAuth: adminOrApiKey({ scope: 'worker:run' })` (used as
 * `deps.workerAuth`). Without this, 60 such routes read `unknown`.
 */
export function authAliasesOf(source) {
  const aliases = new Map()
  const re = /(?:\bconst\s+([A-Za-z_$][\w$]*)\s*=|^\s*([A-Za-z_$][\w$]*)\s*:)\s*([^\n]{0,200})/gm
  let m
  while ((m = re.exec(source)) !== null) {
    const name = m[1] ?? m[2]
    const label = authLabelOf(m[3])
    if (label && !aliases.has(name)) aliases.set(name, label)
  }
  return aliases
}

/** A label for a middleware list that names a local alias (`readAuth`, `deps.workerAuth`). */
function aliasLabelOf(middleware, aliases) {
  if (!aliases || aliases.size === 0) return null
  for (const ident of middleware.match(/[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*/g) ?? []) {
    const last = ident.split('.').pop()
    if (aliases.has(last)) return aliases.get(last)
  }
  return null
}

/**
 * `rest` is the registration source after the path's comma. The text before
 * the inline `(c) =>` handler is the middleware list: a known auth name there
 * labels the route, an empty list means `public`, anything else (custom
 * middleware, a named handler) stays `unknown`.
 */
export function inferAuth(rest, nextRouteRe = NEXT_ROUTE_RE, aliases = null) {
  const next = rest.search(nextRouteRe)
  const registration = next === -1 ? rest : rest.slice(0, next)
  const handlerAt = registration.search(HANDLER_RE)
  const middleware = handlerAt === -1 ? registration : registration.slice(0, handlerAt)
  const label = authLabelOf(middleware) ?? aliasLabelOf(middleware, aliases)
  if (label) return label
  if (handlerAt !== -1 && middleware.trim() === '') return 'public'
  return 'unknown'
}

/** The text of the call whose `(` is at `open`, up to its matching `)`. */
function callText(source, open) {
  let depth = 0
  for (let i = open; i < source.length; i++) {
    if (source[i] === '(') depth++
    else if (source[i] === ')' && --depth === 0) return source.slice(open + 1, i)
  }
  return source.slice(open + 1)
}

/** The two arms after a ternary's `?`: up to the `:` and up to the `,` at the same depth. */
function ternaryArms(text) {
  const arms = ['', '']
  let arm = 0
  let depth = 0
  let quote = null
  for (const ch of text) {
    if (quote) {
      if (ch === quote) quote = null
    } else if (ch === "'" || ch === '"' || ch === '`') quote = ch
    else if ('([{'.includes(ch)) depth++
    else if (')]}'.includes(ch)) depth--
    else if (depth === 0 && ch === ':' && arm === 0) { arm = 1; continue }
    else if (depth === 0 && ch === ',' && arm === 1) break
    if (depth < 0) break
    arms[arm] += ch
  }
  return arms
}

/**
 * Router-wide auth from `name.use('*', ...)`. A middleware that picks by method
 * (`c.req.method === 'GET' ? a(...) : b(...)`) gives one label for that method
 * and another for the rest.
 */
function routerAuthOf(source, name) {
  const re = new RegExp(`\\b${escapeRe(name)}\\.use\\(\\s*['"]\\*['"]`, 'g')
  let match
  while ((match = re.exec(source)) !== null) {
    const text = callText(source, source.indexOf('(', match.index))
    const byMethod = /c\.req\.method\s*===\s*['"](\w+)['"]\s*\?/.exec(text)
    if (byMethod) {
      const [whenText, otherwiseText] = ternaryArms(text.slice(byMethod.index + byMethod[0].length))
      const when = authLabelOf(whenText)
      const otherwise = authLabelOf(otherwiseText)
      if (when || otherwise) return { method: byMethod[1].toUpperCase(), when, otherwise }
    }
    const label = authLabelOf(text)
    if (label) return { method: null, when: label, otherwise: label }
  }
  return null
}

/**
 * The routers a route file registers on, each with its full path prefix:
 *   - `app` and every `const x = new Hono()`;
 *   - the parameter of `function registerX(parent: Hono)`, which is the api app;
 *   - a router mounted with `y.route('/prefix', x)` or `y.route('/prefix', makeX())`
 *     (the first `new Hono` inside `function makeX`) takes y's prefix plus its own.
 * A router name declared twice in one file is ambiguous: the generator refuses it.
 */
export function routersOf(source, file = '<source>') {
  const routers = new Map([['app', { prefix: '', declared: false }]])
  for (const m of source.matchAll(/\b(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*new\s+Hono\b/g)) {
    if (routers.get(m[1])?.declared) throw new Error(`${file}: router "${m[1]}" is declared twice; give each its own name`)
    routers.set(m[1], { prefix: '', declared: true })
  }
  for (const m of source.matchAll(/\bfunction\s+[\w$]+\s*\(\s*([A-Za-z_$][\w$]*)\s*:\s*Hono\b/g)) {
    if (!routers.has(m[1])) routers.set(m[1], { prefix: '', declared: false })
  }
  const mounts = []
  const MOUNT_RE = /\b([A-Za-z_$][\w$]*)\.route\(\s*['"`]([^'"`]*)['"`]\s*,\s*([A-Za-z_$][\w$]*)\s*(\(\s*\))?\s*\)/g
  for (const m of source.matchAll(MOUNT_RE)) {
    let child = m[3]
    if (m[4]) {
      const fn = new RegExp(`\\bfunction\\s+${escapeRe(child)}\\s*\\(`).exec(source)
      const inner = fn && /\b(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*new\s+Hono\b/.exec(source.slice(fn.index))
      if (!inner) throw new Error(`${file}: cannot find the router ${child}() returns`)
      child = inner[1]
    }
    mounts.push({ parent: m[1], prefix: m[2], child })
  }
  // A mount may name a parent that is itself mounted further down: settle the prefixes.
  for (let pass = 0; pass <= mounts.length; pass++) {
    for (const { parent, prefix, child } of mounts) {
      const router = routers.get(child)
      if (router) router.prefix = (routers.get(parent)?.prefix ?? '') + prefix
    }
  }
  for (const [name, router] of routers) router.auth = router.declared ? routerAuthOf(source, name) : null
  return routers
}

/** Hono's join: `/v1/admin/skills` + `/` is `/v1/admin/skills`. */
function joinPath(prefix, routePath) {
  if (!prefix) return routePath
  const joined = routePath === '/' ? prefix : prefix.replace(/\/$/, '') + routePath
  return joined || '/'
}

/** Test files register throwaway routes: they are not the api's routes. */
export function isRouteSource(file) {
  return file.endsWith('.ts') && !/\.test\.ts$/.test(file) && !file.includes('__tests__')
}

/** Every route a route file registers, with its full path and auth. */
export function routesOf(source, rel) {
  const routers = routersOf(source, rel)
  const names = [...routers.keys()].map(escapeRe).join('|')
  const nextRouteRe = new RegExp(`\\b(?:${names})\\.(?:get|post|put|patch|delete|use|all|on|route)\\(`)
  const routes = []
  const aliases = authAliasesOf(source)
  ROUTE_RE.lastIndex = 0
  let match
  while ((match = ROUTE_RE.exec(source)) !== null) {
    const router = routers.get(match[1])
    if (!router) continue
    const method = match[2].toUpperCase()
    const inline = inferAuth(source.slice(ROUTE_RE.lastIndex, ROUTE_RE.lastIndex + 800), nextRouteRe, aliases)
    let auth = inline
    if ((inline === 'public' || inline === 'unknown') && router.auth) {
      const routerAuth = router.auth.method && router.auth.method !== method ? router.auth.otherwise : router.auth.when
      if (routerAuth) auth = routerAuth
    }
    routes.push({ method, path: joinPath(router.prefix, match[3]), auth, file: rel })
  }
  return routes
}

/** Every route the api's route files register, sorted by path then method. */
export function collectRoutes() {
  const routes = []
  for (const file of readdirSync(ROUTES_DIR).filter(isRouteSource)) {
    const source = readFileSync(path.join(ROUTES_DIR, file), 'utf8')
    const rel = path.relative(ROOT, path.join(ROUTES_DIR, file)).replace(/\\/g, '/')
    routes.push(...routesOf(source, rel))
  }
  routes.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method))
  return routes
}

function renderMarkdown(routes) {
  const generatedAt = new Date().toISOString().slice(0, 10)
  const byAuth = new Map()
  for (const r of routes) {
    if (!byAuth.has(r.auth)) byAuth.set(r.auth, [])
    byAuth.get(r.auth).push(r)
  }

  let body = `# API route manifest (generated)

> Auto-generated from \`packages/server/supabase/functions/api/routes/*.ts\`.
> Do not edit by hand — run \`pnpm gen:route-manifest\`.
> Generated: ${generatedAt} · **${routes.length}** routes.

External base: \`{SUPABASE_URL}/functions/v1/api\`

| Auth | Count |
| --- | ---: |
`
  for (const [auth, list] of [...byAuth.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    body += `| \`${auth}\` | ${list.length} |\n`
  }

  body += `\n## Routes by path\n\n| Method | Path | Auth | Source |\n| --- | --- | --- | --- |\n`
  for (const r of routes) {
    body += `| ${r.method} | \`${r.path}\` | \`${r.auth}\` | \`${r.file}\` |\n`
  }
  return body
}

// Excludes the "Generated: <date>" line, which is cosmetic and would
// otherwise make --check fail every day regardless of actual route drift.
function stripGeneratedDate(markdown) {
  return markdown.replace(/^> Generated: \d{4}-\d{2}-\d{2} /m, '> Generated: ')
}

function main() {
  const routes = collectRoutes()
  const markdown = renderMarkdown(routes)
  const comparable = stripGeneratedDate(markdown)
  const hash = createHash('sha256').update(comparable).digest('hex').slice(0, 12)

  if (process.argv.includes('--check')) {
    if (!existsSync(OUT)) {
      console.error('Route manifest missing. Run: pnpm gen:route-manifest')
      process.exit(1)
    }
    const existing = readFileSync(OUT, 'utf8')
    const existingHash = createHash('sha256')
      .update(stripGeneratedDate(existing))
      .digest('hex')
      .slice(0, 12)
    if (existingHash !== hash) {
      console.error('Route manifest drift. Run: pnpm gen:route-manifest')
      process.exit(1)
    }
    console.log(`Route manifest check passed (${routes.length} routes).`)
    return
  }

  writeFileSync(OUT, markdown, 'utf8')
  console.log(`[gen] wrote ${path.relative(ROOT, OUT)} (${routes.length} routes)`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
