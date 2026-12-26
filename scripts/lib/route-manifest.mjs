/**
 * The route manifest as data: every route, middleware and forwarder the five api functions
 * (api, api-ext, api-loop, api-more, api-repo, api-work) register, each with
 *   - its auth kind: public, apiKey, jwt, adminOrApiKey, service, or delegated (a forwarder);
 *   - whether and how it checks that the caller may reach the project it names;
 *   - its stability: public (in the OpenAPI contract) or internal.
 *
 * Read from the code where it can be. What the code can't say is declared by hand in
 * scripts/route-declarations.mjs, with a reason. `undeclared` lists what is neither: the build
 * fails on it (scripts/gen-route-manifest.mjs --check), and each function refuses at runtime any
 * route missing from its key list (_shared/route-guard.ts).
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { isRouteSource, middlewareOf, routesOf } from '../gen-route-manifest.mjs'
import { DECLARATIONS, INJECTED_CHECKS } from '../route-declarations.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..', '..')
const FUNCTIONS = path.join(ROOT, 'packages/server/supabase/functions')
const ROUTES_DIR = path.join(FUNCTIONS, 'api/routes')

const API_FUNCTIONS = ['api', 'api-ext', 'api-loop', 'api-more', 'api-repo', 'api-work']

/**
 * The functions that carry the per-request route guard (_shared/route-guard.ts): all six. A
 * function carries it only while it keeps at least 8 KB of its upload budget free with the guard
 * in; api-more joined once three GET-only route groups moved to api-repo. Every function is also
 * held to the manifest by the build check and route-manifest-runtime.test.ts.
 */
export const GUARDED_FUNCTIONS = ['api', 'api-ext', 'api-loop', 'api-more', 'api-repo', 'api-work']

/** Auth labels (gen-route-manifest.mjs) → the manifest's auth kinds. */
const AUTH_KIND = {
  apiKeyAuth: 'apiKey',
  jwtAuth: 'jwt',
  requireAuth: 'jwt',
  docsTokenOrJwt: 'jwt',
  cliToken: 'jwt',
  adminOrApiKey: 'adminOrApiKey',
  requireAuthOrApiKey: 'adminOrApiKey',
  jwtOrApiKey: 'adminOrApiKey',
  requireServiceRoleAuth: 'service',
}

/** Checks a handler with no auth middleware runs first thing in its own body. */
const IN_HANDLER_AUTH = [[/\brequireServiceRoleAuth\s*\(\s*c\.req\.raw/, 'service', 'requireServiceRoleAuth (in the handler)']]

/**
 * The shared checks that a caller may reach a project, a team or a row of one
 * (api/shared.ts, _shared/project-access.ts, api/middleware/project.ts). A function anywhere
 * under api/ or _shared/ that calls one of them counts as a check too (see ownershipChecks).
 */
const OWNERSHIP_SEEDS = [
  'resolveOwnedProject', 'resolveAccessibleProject', 'callerCanAccessProject', 'callerCanAccessProjects',
  'callerProjectIds', 'userCanAccessProject', 'ownedProjectIds', 'accessibleProjectIds', 'enumerateAccessibleProjectIds',
  'scopedOwnedProjectIds', 'assertTargetProjectAccess', 'assertCallerProjectScope', 'requireProjectAdmin',
  'canAccessReportProject', 'reportNotFoundResponse', 'resolveAccessibleOrg', 'requireTeamAdmin', 'intersectOrgAndProjectScope',
  'stillHasAccess', 'memberTeams', 'writableApps', 'accessibleProjectIdsInOrganization', 'requireProjectAccess',
  'checkProjectAccessIfNamed', 'project_access_role', 'project_access_roles', 'mushi_accessible_project_ids',
  // api/helpers.ts: owner or admin of the app, read from the project, team and app rows itself.
  'canManageProjectSdkConfig',
]

/**
 * Never a project check, whatever they call: they say who the caller is (auth), or which plan
 * the caller is on, not whether the caller may reach the project a route names.
 */
const NOT_OWNERSHIP = new Set([
  'jwtAuth', 'apiKeyAuth', 'adminOrApiKey', 'requireAuth', 'requireAuthOrApiKey', 'jwtOrApiKey', 'docsTokenOrJwtAuth',
  'cliTokenAuth', 'cliOrLazycowAuth', 'requireApiKeyScope', 'requireServiceRoleAuth', 'requireFeature', 'requireSuperAdmin', 'verifyUserToken',
])

function walkTs(dir) {
  return readdirSync(dir).flatMap((n) => {
    const p = path.join(dir, n)
    if (statSync(p).isDirectory()) return n === '__tests__' ? [] : walkTs(p)
    return p.endsWith('.ts') && !p.endsWith('.test.ts') ? [p] : []
  })
}

// The server package's own TypeScript (the root has none in a clean install), as deploy-edge-function.mjs.
const require = createRequire(new URL('../../packages/server/package.json', import.meta.url))

/**
 * Each named function in a source file (declarations, `const x = (...) =>`, `x: async (c) =>`
 * members) with the names its body refers to: identifiers, the last name of `a.b`, and string
 * literals (an rpc name such as `project_access_role`). Parsed, not pattern-matched: a
 * definition's extent is its own body.
 */
function definitionsOf(source, file = 'x.ts') {
  const ts = require('typescript')
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS)
  const defs = []
  const refsOf = (node) => {
    const refs = new Set()
    const visit = (n) => {
      if (ts.isIdentifier(n)) refs.add(n.text)
      else if (ts.isStringLiteralLike(n)) refs.add(n.text)
      ts.forEachChild(n, visit)
    }
    visit(node)
    return refs
  }
  const visit = (n) => {
    let name = null
    let body = null
    if (ts.isFunctionDeclaration(n) && n.name && n.body) [name, body] = [n.name.text, n.body]
    else if ((ts.isVariableDeclaration(n) || ts.isPropertyAssignment(n)) && n.initializer && ts.isIdentifier(n.name)) {
      const init = n.initializer
      if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) [name, body] = [n.name.text, init.body]
    } else if (ts.isMethodDeclaration(n) && n.body && ts.isIdentifier(n.name)) [name, body] = [n.name.text, n.body]
    if (name && body) defs.push({ name, refs: refsOf(body), text: body.getText(sf) })
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return defs
}

// An inline `(c) =>` handler (not `(c, next) =>` middleware), as gen-route-manifest.mjs reads it.
const HANDLER_RE = /(?:async\s*)?\(\s*c\b(?![^)]*\bnext\b)[^)]*\)\s*=>/

/** `body` up to the `)` that closes the call it sits in (depth below zero). */
function argsText(body) {
  let depth = 0
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]
    if (ch === '(' || ch === '[' || ch === '{') depth++
    else if (ch === ')' || ch === ']' || ch === '}') {
      if (--depth < 0) return body.slice(0, i)
    }
  }
  return body
}

/**
 * The names a registration uses as checks: every name it calls (`check(`, `deps.check(`), and
 * every name in its middleware list (before the handler), where a check is passed, not called.
  *
 * @internal Exported for tests.
 */
export function checkRefsOf(registration) {
  // Only the registration's own call: code after its closing parenthesis is another thing.
  const body = argsText(registration)
  const refs = new Set([...body.matchAll(/([A-Za-z_$][\w$]*)\s*(?:<[^>()]*>)?\s*\(/g)].map((m) => m[1]))
  for (const m of body.matchAll(/['"`]([a-z_][a-z0-9_]+)['"`]/g)) refs.add(m[1])
  const at = body.search(HANDLER_RE)
  // No inline handler: the arguments up to the registration's closing `)` are middleware and a
  // named handler (`adminOrApiKey(...), rescopeKey)`), each passed rather than called.
  const middleware = at === -1 ? argsText(body) : body.slice(0, at)
  for (const n of middleware.match(/[A-Za-z_$][\w$]*/g) ?? []) refs.add(n)
  return refs
}

/**
 * The ownership checks under api/ and _shared/: the seeds, every function that calls one, and
 * every function that calls one of those (three levels; further out, a function that happens
 * to reach a check somewhere, such as a plan lookup or an LLM key pool, is not one).
 * `register*Routes` functions are left out: they hold many routes.
 *
 * A name resolves the way the code does, roughly: to its definitions in the same file when
 * there are any (`project`, `access` in a route file's deps), else to every definition of it
 * anywhere, which must all be checks. So one file's local `load` never makes another file's
 * route look checked.
 *
 * Returns `isCheck(file, name)`, and `localDefs(file, name)`: the file's own definitions of
 * `name` (a route whose handler is `(c) => stopRun(c, deps)` is read through `stopRun`).
 */
function ownershipChecks(
  files = [...walkTs(path.join(FUNCTIONS, 'api')), ...walkTs(path.join(FUNCTIONS, '_shared'))],
  injected = INJECTED_CHECKS,
) {
  const local = new Map() // file -> Map(name -> defs)
  const global = new Map() // name -> defs
  for (const f of files) {
    const byName = new Map()
    for (const d of definitionsOf(readFileSync(f, 'utf8'), f)) {
      if (/^register\w*$/.test(d.name)) continue
      d.file = f
      if (!byName.has(d.name)) byName.set(d.name, [])
      byName.get(d.name).push(d)
      if (!global.has(d.name)) global.set(d.name, [])
      global.get(d.name).push(d)
    }
    local.set(path.resolve(f), byName)
  }
  const checking = new Set() // the defs that are checks
  const isCheck = (file, name) => {
    if (NOT_OWNERSHIP.has(name)) return false
    if (injected[path.basename(file)]?.names.includes(name)) return true
    const mine = local.get(path.resolve(file))?.get(name)
    const defs = mine ?? global.get(name)
    if (defs?.length && defs.every((d) => checking.has(d))) return true
    return !mine && OWNERSHIP_SEEDS.includes(name)
  }
  for (let level = 0; level < 3; level++) {
    const add = []
    for (const defs of global.values()) {
      for (const d of defs) {
        if (checking.has(d) || NOT_OWNERSHIP.has(d.name)) continue
        if ([...d.refs].some((r) => r !== d.name && isCheck(d.file, r))) add.push(d)
      }
    }
    for (const d of add) checking.add(d)
  }
  const localDefs = (file, name) => local.get(path.resolve(file))?.get(name) ?? []
  return { isCheck, localDefs }
}

/** Route files each api function imports (directly, or through another route file). */
function functionsByFile() {
  const routeImports = (source) => [...source.matchAll(/from '\.\/([a-z0-9-]+)\.ts'/g)].map((m) => `${m[1]}.ts`)
  const importsOf = new Map()
  for (const file of readdirSync(ROUTES_DIR).filter(isRouteSource)) {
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
  for (const fn of API_FUNCTIONS) {
    const index = readFileSync(path.join(FUNCTIONS, fn, 'index.ts'), 'utf8')
    const re = fn === 'api' ? /from '\.\/routes\/([a-z0-9-]+)\.ts'/g : /from '\.\.\/api\/routes\/([a-z0-9-]+)\.ts'/g
    for (const m of index.matchAll(re)) reach(fn, `${m[1]}.ts`)
  }
  return byFile
}

/**
 * Which api functions register a route, by its place in its file: a function registers it when
 * its index.ts calls, directly or through other functions, the top-level function the route is
 * registered in. A file another function only imports helpers from registers nothing there.
 * Returns `(fileBasename, offset) => functions[] | null` (null: not inside a top-level function).
 */
function routeFunctions() {
  const ts = require('typescript')
  const parsed = new Map() // absolute file -> { fns: [{ name, start, end, refs }], imports: Map(local -> { file, name }) }
  const parse = (file) => {
    if (parsed.has(file)) return parsed.get(file)
    const source = readFileSync(file, 'utf8')
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
    const fns = []
    const imports = new Map()
    const refsOf = (node) => {
      const refs = new Set()
      const visit = (n) => {
        if (ts.isIdentifier(n)) refs.add(n.text)
        ts.forEachChild(n, visit)
      }
      visit(node)
      return refs
    }
    for (const st of sf.statements) {
      if (ts.isImportDeclaration(st) && st.importClause?.namedBindings && ts.isNamedImports(st.importClause.namedBindings)) {
        const spec = st.moduleSpecifier.text
        if (!spec.startsWith('.')) continue
        const target = path.resolve(path.dirname(file), spec)
        for (const el of st.importClause.namedBindings.elements) imports.set(el.name.text, { file: target, name: (el.propertyName ?? el.name).text })
      } else if (ts.isFunctionDeclaration(st) && st.name) {
        fns.push({ name: st.name.text, start: st.getStart(sf), end: st.end, refs: refsOf(st) })
      } else if (ts.isVariableStatement(st)) {
        for (const d of st.declarationList.declarations) {
          if (ts.isIdentifier(d.name) && d.initializer) fns.push({ name: d.name.text, start: st.getStart(sf), end: st.end, refs: refsOf(d.initializer) })
        }
      }
    }
    const out = { fns, imports }
    parsed.set(file, out)
    return out
  }
  const reached = new Map() // absolute file -> Map(fnName -> Set(api function))
  for (const fn of API_FUNCTIONS) {
    const index = path.join(FUNCTIONS, fn, 'index.ts')
    const { imports } = parse(index)
    const queue = []
    const src = readFileSync(index, 'utf8')
    for (const [local, target] of imports) {
      if (!target.file.includes(`${path.sep}api${path.sep}routes${path.sep}`) && !target.file.includes('/api/routes/')) continue
      if (new RegExp(`\\b${local}\\s*\\(`).test(src)) queue.push(target)
    }
    const seen = new Set()
    while (queue.length) {
      const { file, name } = queue.shift()
      const key = `${file}#${name}`
      if (seen.has(key) || !existsSync(file)) continue
      seen.add(key)
      if (!reached.has(file)) reached.set(file, new Map())
      const byName = reached.get(file)
      if (!byName.has(name)) byName.set(name, new Set())
      byName.get(name).add(fn)
      const { fns, imports: fileImports } = parse(file)
      for (const def of fns.filter((d) => d.name === name)) {
        for (const r of def.refs) {
          if (r === name) continue
          if (fns.some((d) => d.name === r)) queue.push({ file, name: r })
          else if (fileImports.has(r)) queue.push(fileImports.get(r))
        }
      }
    }
  }
  return (basename, offset) => {
    const file = path.join(ROUTES_DIR, basename)
    const { fns } = parse(file)
    const def = fns.find((d) => d.start <= offset && offset < d.end)
    if (!def) return null
    return [...(reached.get(file)?.get(def.name) ?? [])].sort()
  }
}

const FORWARD_TARGET = { ApiExt: 'api-ext', ApiLoop: 'api-loop', ApiMore: 'api-more', ApiRepo: 'api-repo', ApiWork: 'api-work' }
/** The quoted strings of an array literal's text, comments left out. */
const strings = (text) =>
  [...text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '').matchAll(/['"`]([^'"`\n]+)['"`]/g)].map((m) => m[1])
const pathsIn = (text) => strings(text).filter((p) => p.startsWith('/'))

/**
 * What an index.ts registers itself: its middleware, its own routes, and its forwarders
 * (`forwardToApiRepo([...paths], [...methods])` in api; `for (const path of [...]) { app.all(path, ...
 * proxyToFunction(c.req.raw, 'api-repo', ...` in the overflow functions).
 */
function indexEntries(fn, source = readFileSync(path.join(FUNCTIONS, fn, 'index.ts'), 'utf8')) {
  const rel = `packages/server/supabase/functions/${fn}/index.ts`
  const out = []
  for (const r of routesOf(source, rel)) out.push({ ...r, functions: [fn], kind: 'route', body: r.body })
  for (const m of middlewareOf(source, rel)) out.push({ ...m, functions: [fn], kind: 'middleware' })
  const fwd = /\bforwardTo(ApiExt|ApiLoop|ApiMore|ApiRepo|ApiWork)\(\s*\[([\s\S]*?)\]\s*(?:,\s*\[([^\]]*)\])?\s*\)/g
  for (const m of source.matchAll(fwd)) {
    const methods = m[3] ? strings(m[3]) : ['ALL']
    for (const p of pathsIn(m[2])) {
      for (const method of methods) out.push({ method, path: p, file: rel, functions: [fn], kind: 'forward', target: FORWARD_TARGET[m[1]] })
    }
  }
  const loop = /for\s*\(\s*const\s+path\s+of\s+\[([^\]]*)\]\s*\)\s*\{\s*app\.all\(\s*path\s*,[\s\S]*?proxyToFunction\(\s*c\.req\.raw\s*,\s*'([a-z-]+)'/g
  for (const m of source.matchAll(loop)) {
    for (const p of pathsIn(m[1])) out.push({ method: 'ALL', path: p, file: rel, functions: [fn], kind: 'forward', target: m[2] })
  }
  return out
}

/** A Hono path as an OpenAPI path (`:id` → `{id}`), as scripts/lib/rest-api-surface.mjs. */
const openApiPath = (p) => p.replace(/(?<=\/):([A-Za-z_][\w]*)(\{[^}]*\})?/g, '{$1}')

/** Hono's match of a middleware pattern against a route path (`/v1/x/*` covers `/v1/x/...`). */
function patternCovers(pattern, routePath) {
  if (pattern === '/*' || pattern === '*') return true
  if (pattern.endsWith('/*')) {
    const base = pattern.slice(0, -2)
    return routePath === base || routePath.startsWith(`${base}/`)
  }
  return pattern === routePath
}

const hasParam = (p) => /\/:[A-Za-z_]/.test(p)

const CALLER = `(?:(?:userId|actorId|authUserId|callerId|uid|user\\.id)\\b|\\(?\\s*c\\.get\\(\\s*['"]userId['"]\\s*\\))`
/** A row bound to the caller's own key (a worker host: `.eq('api_key_id', c.get('apiKeyId'))`). */
const KEY_ROW_RE = /\.eq\(\s*['"]api_key_id['"]\s*,\s*c\.get\(\s*['"]apiKeyId['"]\s*\)/
/** A row read or changed only where it is the caller's own (`.eq('user_id', userId)`, `row.owner_user_id !== userId`). */
const OWN_ROW_RE = new RegExp(
  `\\.eq\\(\\s*['"](?:user_id|owner_id|owner_user_id|created_by|requested_by|author_user_id|reviewer_id)['"]\\s*,\\s*${CALLER}` +
    `|\\b(?:user_id|owner_id|owner_user_id|created_by|requested_by|author_user_id)\\s*[!=]==?\\s*${CALLER}` +
    // The caller's own tester profile (tester-marketplace.ts).
    `|\\bresolveTester\\(\\s*\\w+\\s*,\\s*${CALLER}`,
)
/** The caller's own row in a membership table: a team or app membership check written inline. */
const MEMBER_ROW_RE = new RegExp(
  `from\\(\\s*['"](organization_members|project_members)['"]\\s*\\)[\\s\\S]{0,240}?\\.eq\\(\\s*['"]user_id['"]\\s*,\\s*${CALLER}`,
)
/** The route takes a project from the caller: a path, query, header or body project id. */
const PROJECT_INPUT_RE = /param\(\s*['"](?:pid|projectId|project_id)['"]|query\(\s*['"]project_?[iI]d['"]|[xX]-[mM]ushi-[pP]roject-[iI]d|projectIdFromRequest|body\??\.project_?[iI]d\b|\/projects\/:/
/** Platform-wide routes only the Mushi Mushi operator may call. */
const OPERATOR_RE = /\brequireSuperAdmin\b|\bisOperator(?:User)?\s*\(|\bisSuperAdmin\s*\(/

/**
 * How a route's code limits a caller to what is theirs, or null. In order: a shared check (or a
 * wrapper of one); a membership row of the caller read inline; the operator gate; the project
 * an API key is bound to; rows the caller owns; the platform itself.
  *
 * @internal Exported for tests.
 */
export function ownershipFromCode(code, auth, via = []) {
  if (via.length) return { ownership: 'checked', via: via.join(', ') }
  const member = MEMBER_ROW_RE.exec(code)
  if (member) return { ownership: 'checked', via: `the caller's ${member[1]} row` }
  // A client acting as the caller: the database's own policies (RLS, auth.uid()) decide.
  if (/\bgetUserClient\s*\(/.test(code) && !/\bgetServiceClient\s*\(/.test(code)) {
    return { ownership: 'checked', via: "the caller's own database session (RLS, auth.uid())" }
  }
  if (OPERATOR_RE.test(code)) return { ownership: 'operator', via: 'Mushi Mushi operator only (requireSuperAdmin / isOperator / isOperatorUser)' }
  if (auth === 'apiKey' && /c\.get\(\s*['"]projectId['"]\s*\)/.test(code)) return { ownership: 'key', via: "the key's project (c.get('projectId'))" }
  if (KEY_ROW_RE.test(code)) return { ownership: 'key', via: "rows bound to the caller's key (api_key_id = the key)" }
  // Only when the route names no project: a project it reads must be checked, whatever else
  // of the caller's own it reads too (a "my vote" read next to another app's tickets).
  if (!PROJECT_INPUT_RE.test(code) && OWN_ROW_RE.test(code)) return { ownership: 'account', via: 'rows the caller owns (user_id / owner = the caller)' }
  if (auth === 'service') return { ownership: 'service', via: 'the platform calls it; no tenant caller' }
  return null
}

/**
 * The manifest. `contractOps` is the set of `METHOD /openapi/{path}` keys in the curated
 * contract (scripts/lib/rest-api-surface.mjs contractOperations); a route in it is public.
 */
export function buildManifest({ contractOps = new Set(), declarations = DECLARATIONS } = {}) {
  const byFile = functionsByFile()
  const fnsAt = routeFunctions()
  const { isCheck, localDefs } = ownershipChecks()
  const raw = []
  for (const file of readdirSync(ROUTES_DIR).filter(isRouteSource)) {
    const source = readFileSync(path.join(ROUTES_DIR, file), 'utf8')
    const rel = `packages/server/supabase/functions/api/routes/${file}`
    const fns = [...(byFile.get(file) ?? [])].sort()
    const mws = middlewareOf(source, rel)
    for (const r of routesOf(source, rel)) {
      const guards = mws.filter((m) => patternCovers(m.path, r.path)).map((m) => m.body).join('\n')
      raw.push({ ...r, functions: fnsAt(file, r.at) ?? fns, kind: 'route', body: r.body, guards })
    }
    for (const m of mws) raw.push({ ...m, functions: fnsAt(file, m.at) ?? fns, kind: 'middleware' })
  }
  for (const fn of API_FUNCTIONS) raw.push(...indexEntries(fn))

  // One entry per (method, path): the same path registered by two files, or a route file
  // reached by two functions, is one entry naming every function.
  const merged = new Map()
  for (const e of raw) {
    const key = `${e.method} ${e.path}`
    const prev = merged.get(key)
    if (!prev) {
      merged.set(key, { ...e, files: [e.file] })
      continue
    }
    prev.functions = [...new Set([...prev.functions, ...e.functions])].sort()
    if (!prev.files.includes(e.file)) prev.files.push(e.file)
    prev.body = `${prev.body ?? ''}\n${e.body ?? ''}`
    prev.guards = `${prev.guards ?? ''}\n${e.guards ?? ''}`
    if (prev.kind !== e.kind) prev.kind = prev.kind === 'route' || e.kind === 'route' ? 'route' : prev.kind
    if (prev.auth !== e.auth && e.auth) prev.auth = [prev.auth, e.auth].filter(Boolean).sort().join('|')
  }

  const routes = []
  const undeclared = []
  const unusedDeclarations = new Set(Object.keys(declarations))
  for (const [key, e] of merged) {
    const decl = declarations[key]
    if (decl) unusedDeclarations.delete(key)
    const entry = {
      method: e.method,
      path: e.path,
      functions: e.functions,
      files: e.files.sort(),
      kind: e.kind,
    }
    if (e.kind === 'middleware') {
      entry.auth = 'n/a'
      entry.ownership = 'n/a'
    } else if (e.kind === 'forward') {
      entry.auth = 'delegated'
      entry.authVia = e.target
      entry.ownership = 'delegated'
      entry.ownershipVia = e.target
    } else {
      // Auth: the middleware label, else a check the handler runs first, else declared.
      const labels = String(e.auth ?? 'unknown').split('|')
      const kinds = [...new Set(labels.map((l) => AUTH_KIND[l]).filter(Boolean))]
      if (kinds.length === 1 && labels.every((l) => AUTH_KIND[l])) {
        entry.auth = kinds[0]
        entry.authVia = labels.join('|')
      }
      // Ownership. The code read: the registration (with its router's middleware), and three
      // levels into the named local functions it calls (`(c) => stopRun(c, deps)`, then the
      // `ownedHost(c, db)` stopRun calls).
      // Router middleware (`r.use('*', auth, requireProjectAccess)`) is passed, not called: every name counts.
      const refs = checkRefsOf(e.body ?? '')
      for (const n of (e.guards ?? '').match(/[A-Za-z_$][\w$]*/g) ?? []) refs.add(n)
      let code = `${e.body ?? ''}\n${e.guards ?? ''}`
      let frontier = [...refs]
      for (let depth = 0; depth < 3; depth++) {
        const next = []
        for (const f of e.files) {
          for (const n of frontier) {
            for (const d of localDefs(path.join(ROOT, f), n)) {
              code += `\n${d.text}`
              for (const r of d.refs) if (!refs.has(r)) { refs.add(r); next.push(r) }
            }
          }
        }
        frontier = next
      }
      // A route with no auth middleware may check the caller first thing in its handler.
      if (!entry.auth) {
        const inBody = IN_HANDLER_AUTH.find(([re]) => re.test(code))
        if (inBody) {
          entry.auth = inBody[1]
          entry.authVia = inBody[2]
        }
      }
      if (decl?.auth) {
        entry.auth = decl.auth
        entry.authVia = decl.authVia ?? decl.reason
      }
      const via = [...refs].filter((n) => e.files.some((f) => isCheck(path.join(ROOT, f), n))).sort()
      const derived = ownershipFromCode(code, entry.auth, via)
      if (decl?.ownership) {
        entry.ownership = decl.ownership
        entry.ownershipVia = decl.ownershipVia ?? decl.reason
      } else if (derived) {
        entry.ownership = derived.ownership
        entry.ownershipVia = derived.via
      }
      if (!entry.auth || entry.auth === 'public' && !decl) undeclared.push({ key, why: 'no auth middleware and no declaration', file: e.files[0] })
      else if (!entry.ownership) undeclared.push({ key, why: hasParam(e.path) ? 'takes an id but calls no ownership check' : 'no ownership check found', file: e.files[0] })
      if (decl?.reason) entry.reason = decl.reason
    }
    entry.stability = contractOps.has(`${e.method} ${openApiPath(e.path)}`) ? 'public' : 'internal'
    routes.push(entry)
  }
  routes.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method))
  return { routes, undeclared, unusedDeclarations: [...unusedDeclarations].sort() }
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

/**
 * One function's keys as `_shared/route-guard.ts` reads them, exact (no hashing), front-coded to
 * fit the upload budget: `!GET` starts a method, then each of its paths, sorted, is one line of
 * a character saying how many leading characters it shares with the path before (base64url,
 * 0-63) and the rest of the path.
 */
export function packKeys(keys) {
  const byMethod = new Map()
  for (const k of new Set(keys)) {
    const at = k.indexOf(' ')
    const method = k.slice(0, at)
    if (!byMethod.has(method)) byMethod.set(method, [])
    byMethod.get(method).push(k.slice(at + 1))
  }
  const lines = []
  for (const m of [...byMethod.keys()].sort()) {
    lines.push(`!${m}`)
    let prev = ''
    for (const p of byMethod.get(m).sort()) {
      let n = 0
      while (n < 63 && n < prev.length && n < p.length && prev[n] === p[n]) n++
      lines.push(B64[n] + p.slice(n))
      prev = p
    }
  }
  return lines.join('\n')
}

/** `{ api: ['GET /v1/x', ...], ... }`: the keys each function registers. */
export function keysByFunction(routes) {
  const out = Object.fromEntries(API_FUNCTIONS.map((f) => [f, []]))
  for (const r of routes) for (const f of r.functions) out[f]?.push(`${r.method} ${r.path}`)
  return out
}
