#!/usr/bin/env node
/**
 * Generate the route manifest from Hono route registrations: docs/API_ROUTE_MANIFEST.generated.md,
 * docs/api-route-manifest.generated.json and each api function's route-keys.generated.ts.
 *
 *   pnpm gen:route-manifest
 *   pnpm check:route-manifest   # fails if it is stale, or a route has no declaration
 */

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
// The path is a string, a template literal, or a name (a constant, an imported constant, or a
// loop variable): see pathsOf. A name the generator cannot resolve fails the route manifest.
const ROUTE_RE = /\b([A-Za-z_$][\w$]*)\.(get|post|put|patch|delete)\(\s*(?:(['"])([^'"]+)\3|`([^`]+)`|([A-Za-z_$][\w$]*))\s*,/g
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
  ['cliOrLazycowAuth', 'cliToken'],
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

/** The middleware list's own text plus every definition of a local alias it names (see authAliasesOf). */
function gateTextOf(source, middleware, aliases) {
  const parts = [middleware]
  for (const ident of new Set(middleware.match(/[A-Za-z_$][\w$]*/g) ?? [])) {
    if (!aliases.has(ident)) continue
    const re = new RegExp(`(?:\\bconst\\s+${escapeRe(ident)}\\s*=|^\\s*${escapeRe(ident)}\\s*:)[^\\n]{0,200}`, 'gm')
    parts.push(...(source.match(re) ?? []))
  }
  return parts.join(' ')
}

/**
 * The registration text before the inline handler: its middleware list. The size limit (`limitBody`,
 * _shared/body-limit.ts) is not a key check and says nothing about the caller, so it is left out.
 */
function middlewareTextOf(rest, nextRouteRe) {
  const next = rest.search(nextRouteRe)
  const registration = next === -1 ? rest : rest.slice(0, next)
  const handlerAt = registration.search(HANDLER_RE)
  const list = handlerAt === -1 ? registration : registration.slice(0, handlerAt)
  return { middleware: list.replace(/\blimitBody\([^)]*\),/, ''), handlerAt }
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
  const { middleware, handlerAt } = middlewareTextOf(rest, nextRouteRe)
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
      if (when || otherwise) return { method: byMethod[1].toUpperCase(), when, otherwise, whenText, otherwiseText }
    }
    const label = authLabelOf(text)
    if (label) return { method: null, when: label, otherwise: label, whenText: text, otherwiseText: text }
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

/** The quoted strings of `for (const name of [ ... ])` before `at`, the nearest such loop. */
function loopValues(source, name, at) {
  const re = new RegExp(`for\\s*\\(\\s*const\\s+${escapeRe(name)}\\s+of\\s+\\[([^\\]]*)\\]`, 'g')
  let found = null
  let m
  while ((m = re.exec(source)) !== null && m.index < at) found = m
  return found ? [...found[1].matchAll(/['"`]([^'"`]+)['"`]/g)].map((v) => v[1]) : null
}

/** A `const NAME = '...'` in the file, or exported by the relative module the file imports it from. */
function constValue(source, name, rel) {
  const local = new RegExp(`\\bconst\\s+${escapeRe(name)}\\s*(?::[^=]+)?=\\s*['"]([^'"]+)['"]`).exec(source)
  if (local) return local[1]
  const imp = new RegExp(`import\\s*(?:type\\s*)?\\{[^}]*\\b${escapeRe(name)}\\b[^}]*\\}\\s*from\\s*['"](\\.[^'"]+)['"]`).exec(source)
  if (!imp || !rel) return null
  const file = path.resolve(ROOT, path.dirname(rel), imp[1])
  if (!existsSync(file)) return null
  const exported = new RegExp(`export\\s+const\\s+${escapeRe(name)}\\s*(?::[^=]+)?=\\s*['"]([^'"]+)['"]`).exec(readFileSync(file, 'utf8'))
  return exported ? exported[1] : null
}

/** The path(s) a registration names: one for a string, several for a loop's template or variable. */
function pathsOf(match, source, rel) {
  if (match[4] !== undefined) return [match[4]]
  if (match[5] !== undefined) {
    const vars = [...match[5].matchAll(/\$\{\s*([A-Za-z_$][\w$]*)\s*\}/g)].map((v) => v[1])
    if (vars.length === 0) return [match[5]]
    if (vars.length > 1) return [`<unresolved template ${match[5]}>`]
    const values = loopValues(source, vars[0], match.index) ?? [constValue(source, vars[0], rel)].filter(Boolean)
    return values.length ? values.map((v) => match[5].replace(/\$\{[^}]*\}/, v)) : [`<unresolved template ${match[5]}>`]
  }
  const name = match[6]
  const value = constValue(source, name, rel)
  if (value) return [value]
  return loopValues(source, name, match.index) ?? [`<unresolved ${name}>`]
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
    const rest = source.slice(ROUTE_RE.lastIndex, ROUTE_RE.lastIndex + 800)
    const inline = inferAuth(rest, nextRouteRe, aliases)
    let auth = inline
    let gate = gateTextOf(source, middlewareTextOf(rest, nextRouteRe).middleware, aliases)
    if ((inline === 'public' || inline === 'unknown') && router.auth) {
      const other = router.auth.method && router.auth.method !== method
      const routerAuth = other ? router.auth.otherwise : router.auth.when
      if (routerAuth) {
        auth = routerAuth
        gate = `${gateTextOf(source, other ? router.auth.otherwiseText : router.auth.whenText, aliases)} ${gate}`
      }
    }
    // The registration's own text after the path (middleware and handler, up to its closing
    // parenthesis): the route manifest reads ownership checks from it. Not enumerable, so JSON
    // and the other readers never see it.
    const call = callText(source, source.indexOf('(', match.index + match[1].length + 1))
    for (const p of pathsOf(match, source, rel)) {
      const route = { method, path: joinPath(router.prefix, p), auth, file: rel }
      Object.defineProperty(route, 'body', { value: call.slice(call.indexOf(',') + 1), enumerable: false })
      Object.defineProperty(route, 'at', { value: match.index, enumerable: false })
      // The auth middleware's source text: which key scopes it asks for (scripts/lib/caller-routes.mjs).
      Object.defineProperty(route, 'gate', { value: gate, enumerable: false })
      routes.push(route)
    }
  }
  return routes
}

/**
 * Every middleware a file registers with `name.use(...)` on one of its routers, as the
 * (method, path) Hono lists it under: `ALL` and the path joined to the router's prefix
 * (`use('*')` on a router at `/v1/x` is `/v1/x/*`; `use(mw)` with no path is `*`).
 */
export function middlewareOf(source, rel) {
  const routers = routersOf(source, rel)
  const out = []
  const re = /\b([A-Za-z_$][\w$]*)\.use\(\s*(?:(['"`])([^'"`]*)\2\s*,)?/g
  let m
  while ((m = re.exec(source)) !== null) {
    const router = routers.get(m[1])
    if (!router) continue
    const raw = m[3] ?? '*'
    const p = raw === '*' ? joinPath(router.prefix, '/*') : joinPath(router.prefix, raw)
    const entry = { method: 'ALL', path: p, file: rel }
    Object.defineProperty(entry, 'body', { value: callText(source, source.indexOf('(', m.index)), enumerable: false })
    Object.defineProperty(entry, 'at', { value: m.index, enumerable: false })
    out.push(entry)
  }
  return out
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

const count = (list, key) => {
  const out = new Map()
  for (const x of list) out.set(String(key(x)), (out.get(String(key(x))) ?? 0) + 1)
  return [...out.entries()].sort((a, b) => a[0].localeCompare(b[0]))
}
const cell = (v) => (v ? String(v).replace(/\\/g, '\\\\').replace(/\|/g, '\\|') : '')

/**
 * `routes`: the route files' registrations (collectRoutes); `manifest`: every route, middleware
 * and forwarder with its declarations (scripts/lib/route-manifest.mjs buildManifest).
 */
export function renderMarkdown(routes, manifest) {
  const generatedAt = new Date().toISOString().slice(0, 10)
  const entries = manifest.routes
  const handlers = entries.filter((r) => r.kind === 'route')
  const middleware = entries.filter((r) => r.kind === 'middleware')
  const forwards = entries.filter((r) => r.kind === 'forward')

  let body = `# API route manifest (generated)

> Auto-generated from the api functions (\`api\`, \`api-ext\`, \`api-loop\`, \`api-more\`, \`api-repo\`, \`api-work\`):
> \`packages/server/supabase/functions/api/routes/*.ts\` and each function's \`index.ts\`.
> Do not edit by hand — run \`pnpm gen:route-manifest\`. What the code cannot say is declared in
> \`scripts/route-declarations.mjs\`. Machine-readable: \`docs/api-route-manifest.generated.json\`.
> Generated: ${generatedAt} · **${handlers.length}** routes, ${middleware.length} middleware, ${forwards.length} forwarders.

External base: \`{SUPABASE_URL}/functions/v1/api\`

Deny by default: the build fails when a route has no auth or no ownership declaration, and each
function answers 404 to a route missing from its key list (\`_shared/route-guard.ts\`).

What the ownership column means. It is read from the code, not proven by it:
- \`checked\`: the route's code (or its router's middleware, or a local helper it calls) calls a
  shared check that the caller may reach the project or row (\`api/shared.ts\`,
  \`_shared/project-access.ts\`), or reads the caller's own membership row. It names the check; it
  does not prove the route uses it on every path.
- \`account\`: only rows the caller owns (user id = the caller), and the route names no project.
- \`key\`: the API key's own project, or the host bound to the key.
- \`operator\`: the Mushi Mushi operator only.
- \`token\` / \`signature\`: a one-time or signed token, or a provider's signature, names the row.
- \`none\`: no tenant data. \`delegated\`: runs other routes, or another function, with the
  caller's own credentials. \`service\`: the platform calls it.

The runtime proof is the two-tenant sweep (packages/server/src/__tests__/two-tenant-sweep): every route is called
with another team's ids, and no answer may carry that team's data or ids, nor change its rows.

| Auth | Count |
| --- | ---: |
`
  for (const [auth, n] of count(routes, (r) => r.auth)) body += `| \`${auth}\` | ${n} |\n`

  body += `\n| Auth kind | Routes |\n| --- | ---: |\n`
  for (const [k, n] of count(handlers, (r) => r.auth)) body += `| \`${k}\` | ${n} |\n`
  body += `\n| Ownership | Routes |\n| --- | ---: |\n`
  for (const [k, n] of count(handlers, (r) => r.ownership)) body += `| \`${k}\` | ${n} |\n`
  body += `\n| Stability | Routes |\n| --- | ---: |\n`
  for (const [k, n] of count(handlers, (r) => r.stability)) body += `| \`${k}\` | ${n} |\n`

  const label = new Map(routes.map((r) => [`${r.method} ${r.path}`, r.auth]))
  body += `\n## Routes by path\n\n| Method | Path | Auth | Kind | Ownership | Via | Stability | Functions | Source |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- |\n`
  for (const r of handlers) {
    const via = r.reason ?? r.ownershipVia
    body += `| ${r.method} | \`${r.path}\` | \`${label.get(`${r.method} ${r.path}`) ?? r.authVia ?? r.auth}\` | ${r.auth} | ${r.ownership} | ${cell(via)} | ${r.stability} | ${r.functions.join(', ')} | \`${r.files[0]}\` |\n`
  }
  body += `\n## Middleware\n\n| Path | Functions | Source |\n| --- | --- | --- |\n`
  for (const r of middleware) body += `| \`${r.path}\` | ${r.functions.join(', ')} | ${r.files.map((f) => `\`${f}\``).join(', ')} |\n`
  body += `\n## Forwarders\n\nThe function named first passes the route on; the target checks it.\n\n| Method | Path | From | To |\n| --- | --- | --- | --- |\n`
  for (const r of forwards) body += `| ${r.method} | \`${r.path}\` | ${r.functions.join(', ')} | ${r.authVia} |\n`
  return body
}

// Excludes the "Generated: <date>" line, which is cosmetic and would
// otherwise make --check fail every day regardless of actual route drift.
function stripGeneratedDate(markdown) {
  return markdown.replace(/^> Generated: \d{4}-\d{2}-\d{2} /m, '> Generated: ')
}

const JSON_OUT = path.join(ROOT, 'docs/api-route-manifest.generated.json')
const keysFile = (fn) => path.join(ROOT, `packages/server/supabase/functions/${fn}/route-keys.generated.ts`)

/** Every output the generator owns: `{ absolutePath: contents }`. */
export async function renderOutputs() {
  const { buildManifest, keysByFunction, packKeys, GUARDED_FUNCTIONS } = await import('./lib/route-manifest.mjs')
  const { loadContractSpec, contractOperations } = await import('./lib/rest-api-surface.mjs')
  const contractOps = new Set(contractOperations(await loadContractSpec()).keys())
  const manifest = buildManifest({ contractOps })
  const routes = collectRoutes()
  const outputs = {
    [OUT]: renderMarkdown(routes, manifest),
    // One entry a line: diffs stay readable and the file stays small.
    [JSON_OUT]: `{"routes": [\n${manifest.routes.map((r) => JSON.stringify(r)).join(',\n')}\n]}\n`,
  }
  const keys = keysByFunction(manifest.routes.filter((r) => r.method !== 'ALL'))
  for (const fn of GUARDED_FUNCTIONS) {
    outputs[keysFile(fn)] =
      `// Generated by scripts/gen-route-manifest.mjs from the route manifest. Do not edit.\n` +
      `// The routes ${fn} serves (_shared/route-guard.ts): ${new Set(keys[fn]).size} keys, exact, front-coded.\n` +
      `export const ROUTE_KEYS = ${JSON.stringify(packKeys(keys[fn]))}\n`
  }
  return { outputs, manifest }
}

/** Why the manifest refuses the code as it stands: routes without a declaration, stale declarations. */
export function manifestProblems(manifest) {
  const lines = manifest.undeclared.map((u) => `  ${u.key} (${u.file}): ${u.why}`)
  for (const k of manifest.unusedDeclarations) lines.push(`  ${k}: declared in scripts/route-declarations.mjs but no function registers it`)
  return lines
}

async function main() {
  const { outputs, manifest } = await renderOutputs()
  const problems = manifestProblems(manifest)
  if (problems.length) {
    console.error(
      `Route manifest: ${problems.length} route(s) without a declaration (deny by default).\n${problems.join('\n')}\n` +
        'Give the route an auth middleware and a shared ownership check (api/shared.ts), or declare it with a reason in scripts/route-declarations.mjs.',
    )
    process.exit(1)
  }
  const routeCount = manifest.routes.filter((r) => r.kind === 'route').length
  if (process.argv.includes('--check')) {
    const stale = Object.entries(outputs).filter(([file, text]) => {
      if (!existsSync(file)) return true
      const now = readFileSync(file, 'utf8')
      return file === OUT ? stripGeneratedDate(now) !== stripGeneratedDate(text) : now !== text
    })
    if (stale.length) {
      console.error(`Route manifest drift (${stale.map(([f]) => path.relative(ROOT, f)).join(', ')}). Run: pnpm gen:route-manifest`)
      process.exit(1)
    }
    console.log(`Route manifest check passed (${routeCount} routes, every one declared).`)
    return
  }
  for (const [file, text] of Object.entries(outputs)) writeFileSync(file, text, 'utf8')
  console.log(`[gen] wrote the route manifest (${routeCount} routes) and ${Object.keys(outputs).length - 2} key lists`)
}

// Not a top-level await: lib/route-manifest.mjs imports this module back, which would wait on itself.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err)
    process.exit(1)
  })
}
