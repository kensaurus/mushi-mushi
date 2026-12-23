// Tests for gen-route-manifest.mjs: auth inference and route collection.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import * as gen from './gen-route-manifest.mjs'

const { inferAuth } = gen

test('an inline handler with no middleware is public', () => {
  assert.equal(inferAuth(" async (c) => {\n  return c.json({ ok: true })\n})\n"), 'public')
  assert.equal(inferAuth(' (c: Context) => c.text("ok"))'), 'public')
})

test('auth middleware after a middleware call with arguments is still found', () => {
  assert.equal(inferAuth(' rateLimit({ max: 5 }), jwtAuth, async (c) => c.json({}))'), 'jwtAuth')
  assert.equal(inferAuth(" adminOrApiKey({ scope: 'mcp:read' }), async (c) => c.json({}))"), 'adminOrApiKey')
})

test('a size limit is not auth: the route keeps the label it has without one', () => {
  assert.equal(inferAuth(" limitBody('slack'), async (c) => c.json({}))"), 'public')
  assert.equal(inferAuth(" limitBody('report'), apiKeyAuth, async (c) => c.json({}))"), 'apiKeyAuth')
  assert.equal(inferAuth(" limitBody('slack'), other, async (c) => c.json({}))"), 'unknown')
})

test('the gate text holds the key check and not the size limit', () => {
  const source = "app.post('/v1/a', adminOrApiKey({ scope: 'mcp:write' }), limitBody('ci'), async (c) => c.json({}))\napp.post('/v1/b', limitBody('slack'), async (c) => c.json({}))\n"
  const [keyed, open] = gen.routesOf(source, 'x.ts')
  assert.deepEqual([keyed.auth, keyed.gate.trim()], ['adminOrApiKey', "adminOrApiKey({ scope: 'mcp:write' }),"])
  assert.deepEqual([open.auth, open.gate.trim()], ['public', ''])
})

test('auth names inside the handler body do not count, and unknown middleware stays unknown', () => {
  assert.equal(inferAuth(' readAuth, async (c) => { await jwtAuth(c) })'), 'unknown')
  assert.equal(inferAuth(" namedHandler)\napp.get('/next', jwtAuth, async (c) => c.json({}))"), 'unknown')
})

// Route collection: test files are not routes, and sub-routers keep their mount prefix.
const SUB_ROUTER_FIXTURE = `
export function registerThingsRoutes(parent: Hono<{ Variables: Variables }>) {
  parent.route('/v1/admin/things', thingsRoutes())
  parent.get('/v1/admin/thing-count', jwtAuth, async (c) => c.json({}))
  const sdk = new Hono<{ Variables: Variables }>()
  sdk.use('*', apiKeyAuth)
  sdk.post('/ping', async (c) => c.json({}))
  parent.route('/v1/sdk/things', sdk)
}

function thingsRoutes() {
  const r = new Hono<{ Variables: Variables }>()
  r.use('*', (c, next) => (c.req.method === 'GET' ? adminOrApiKey({ scope: 'mcp:read' })(c, next) : requireAuth(c, next)))
  r.get('/', async (c) => c.json({}))
  r.post('/:id/sync', async (c) => c.json({}))
  return r
}
`

test('a mounted sub-router is listed with its prefix and its router-wide auth', () => {
  const rows = gen.routesOf(SUB_ROUTER_FIXTURE, 'things.ts').map((r) => `${r.method} ${r.path} ${r.auth}`)
  assert.deepEqual(rows.sort(), [
    'GET /v1/admin/thing-count jwtAuth',
    'GET /v1/admin/things adminOrApiKey',
    'POST /v1/admin/things/:id/sync requireAuth',
    'POST /v1/sdk/things/ping apiKeyAuth',
  ])
})

test('test files are not route sources', () => {
  assert.equal(gen.isRouteSource('skills.ts'), true)
  assert.equal(gen.isRouteSource('workspace-nav-meta.test.ts'), false)
  assert.equal(gen.isRouteSource('__tests__/helpers.ts'), false)
})

test('a router name declared twice in one file is refused, not guessed', () => {
  const twice = 'function a() { const r = new Hono() }\nfunction b() { const r = new Hono() }\n'
  assert.throws(() => gen.routersOf(twice, 'twice.ts'), /declared twice/)
})

test('the checked-in manifest lists sub-router routes and no test-file rows', () => {
  const manifest = readFileSync(new URL('../docs/API_ROUTE_MANIFEST.generated.md', import.meta.url), 'utf8')
  assert.doesNotMatch(manifest, /\.test\.ts`/)
  assert.match(manifest, /\| GET \| `\/v1\/admin\/skills\/sources` \|/)
  assert.match(manifest, /\| DELETE \| `\/v1\/admin\/skills\/sources\/:id` \|/)
  assert.match(manifest, /\| GET \| `\/v1\/admin\/costs\/summary` \|/)
})

test('escapeRe makes every regex metacharacter match literally', () => {
  const backslash = String.raw`a\b` // a, a backslash, b
  for (const name of ['a.b', backslash, '$router', 'x+y', 'r(1)', 'a|b', 'q?', '[x]', '{n}', '^s*']) {
    const re = new RegExp(`^${gen.escapeRe(name)}$`)
    assert.ok(re.test(name), `${name} matches itself`)
  }
  assert.equal(new RegExp(`^${gen.escapeRe('a.b')}$`).test('axb'), false)
  // Unescaped, `a\b` reads as "a, a word boundary, b" and never matches the backslash.
  assert.equal(new RegExp(`^${gen.escapeRe(backslash)}$`).test('ab'), false)
})

test('a local alias for an auth middleware labels the route (readAuth, deps.workerAuth)', () => {
  const source = [
    "export function registerX(app: Hono) {",
    "  const readAuth = adminOrApiKey({ scope: 'mcp:read' })",
    "  app.get('/v1/x', readAuth, async (c) => c.json({}))",
    "}",
    "const DEFAULT_DEPS = {",
    "  workerAuth: adminOrApiKey({ scope: 'worker:run' }) as MiddlewareHandler,",
    "}",
    "export function registerY(app: Hono, deps = DEFAULT_DEPS) {",
    "  app.post('/v1/y', deps.workerAuth, (c) => c.json({}))",
    "}",
  ].join('\n')
  const routes = gen.routesOf(source, 'routes/x.ts')
  assert.deepEqual(routes.map((r) => [r.path, r.auth]), [['/v1/x', 'adminOrApiKey'], ['/v1/y', 'adminOrApiKey']])
})

test('an unrelated local name never becomes auth', () => {
  const aliases = gen.authAliasesOf("const limit = 5\nconst label = 'jwt'\n")
  assert.equal(aliases.size, 0)
})

test('the checked-in manifest leaves at most one route with unknown auth', () => {
  const manifest = readFileSync(new URL('../docs/API_ROUTE_MANIFEST.generated.md', import.meta.url), 'utf8')
  const unknown = Number(/\| `unknown` \| (\d+) \|/.exec(manifest)?.[1] ?? 0)
  assert.ok(unknown <= 1, `unknown auth rows: ${unknown}`)
})

test('an inline (c, next) middleware is not mistaken for the handler', () => {
  const rest = " async (c, next) => {\n  if (c.req.header('X-Mushi-Api-Key')) return apiKeyAuth(c, next)\n  return jwtAuth(c, next)\n},\nasync (c) => c.json({}))"
  assert.equal(inferAuth(rest), 'apiKeyAuth')
})

// ── Deny by default: declarations, ownership, middleware (scripts/lib/route-manifest.mjs) ────

test('middleware is listed with its router prefix (use("*") on a mounted router)', () => {
  const source = [
    'function makeR() {',
    '  const r = new Hono()',
    "  r.use('*', requireAuth, requireProjectAccess)",
    "  r.get('/:id', async (c) => c.json({}))",
    '  return r',
    '}',
    "export function registerX(app: Hono) { app.use('/v1/x/*', cors()); app.route('/v1/board', makeR()) }",
  ].join('\n')
  assert.deepEqual(gen.middlewareOf(source, 'x.ts').map((m) => m.path).sort(), ['/v1/board/*', '/v1/x/*'])
})

test('ownership: a shared check, the caller\'s own rows, the operator gate, the key\'s project', async () => {
  const { ownershipFromCode } = await import('./lib/route-manifest.mjs')
  assert.equal(ownershipFromCode('x', 'jwt', ['resolveOwnedProject']).ownership, 'checked')
  assert.equal(ownershipFromCode(".from('nl_query_history').delete().eq('id', id).eq('user_id', userId)", 'jwt').ownership, 'account')
  assert.equal(ownershipFromCode("if (host.owner_user_id !== (c.get('userId') as string)) return no()", 'jwt').ownership, 'account')
  assert.equal(ownershipFromCode("app.get('/x', jwtAuth, requireSuperAdmin, async (c) => {})", 'jwt').ownership, 'operator')
  assert.equal(ownershipFromCode("const pid = c.get('projectId')", 'apiKey').ownership, 'key')
  // A route that names a project is not "the caller's own rows" because it also reads one of them.
  assert.equal(ownershipFromCode("const p = c.req.query('project_id'); db.from('votes').select().eq('user_id', userId)", 'jwt'), null)
  // Reading a row by id with nothing else: no ownership at all.
  assert.equal(ownershipFromCode(".from('reports').select('*').eq('id', c.req.param('id'))", 'jwt'), null)
})

test('a named handler passed by reference is read for its checks', async () => {
  const { checkRefsOf } = await import('./lib/route-manifest.mjs')
  const refs = checkRefsOf(" adminOrApiKey({ scope: 'mcp:write' }), requireFeature('byok'), rescopeKey);\n\nfunction other() { resolveOwnedProject() }")
  assert.ok(refs.has('rescopeKey'))
  assert.ok(!refs.has('resolveOwnedProject'), 'code after the registration is not part of it')
})

test('the build refuses the routes as they were before the declarations (no auth middleware, no check)', async () => {
  const { buildManifest } = await import('./lib/route-manifest.mjs')
  const { undeclared } = buildManifest({ declarations: {} })
  // The unauthenticated webhooks and public documents, and the signed-in routes with no shared check.
  assert.ok(undeclared.some((u) => u.key === 'POST /v1/webhooks/github' && /no auth middleware/.test(u.why)))
  assert.ok(undeclared.some((u) => u.key === 'POST /v1/org' && /no ownership check/.test(u.why)))
  assert.ok(undeclared.length > 50)
})

test('with the declarations, every route is declared and no declaration is stale', async () => {
  const { buildManifest } = await import('./lib/route-manifest.mjs')
  const { undeclared, unusedDeclarations } = buildManifest()
  assert.deepEqual(undeclared, [])
  assert.deepEqual(unusedDeclarations, [])
})

test('a stale declaration fails the build', async () => {
  const { buildManifest } = await import('./lib/route-manifest.mjs')
  const { DECLARATIONS } = await import('./route-declarations.mjs')
  const { unusedDeclarations } = buildManifest({ declarations: { ...DECLARATIONS, 'GET /v1/gone': { ownership: 'none', reason: 'x' } } })
  assert.deepEqual(unusedDeclarations, ['GET /v1/gone'])
})

test('every declaration gives a reason', async () => {
  const { DECLARATIONS } = await import('./route-declarations.mjs')
  for (const [key, d] of Object.entries(DECLARATIONS)) assert.ok(typeof d.reason === 'string' && d.reason.length > 20, key)
})

test('the guard keys are exact and front-coded: each method once, then each path after what it shares', async () => {
  const { packKeys } = await import('./lib/route-manifest.mjs')
  assert.equal(packKeys(['POST /v1/y', 'GET /v1/x', 'GET /v1/a', 'GET /v1/x', 'GET /v1/a/:id']), '!GET\nA/v1/a\nF/:id\nEx\n!POST\nA/v1/y')
})

test('a path given as a constant, a loop template or a loop variable is read, never skipped', () => {
  const source = [
    "const SHELL_PATH = '/v1/admin/workspace/shell'",
    'export function registerX(app: Hono) {',
    '  app.get(SHELL_PATH, jwtAuth, (c) => c.json({}))',
    "  for (const verb of ['approve', 'reject'] as const) {",
    '    app.post(`/v1/admin/actions/:id/${verb}`, jwtAuth, async (c) => c.json({}))',
    '  }',
    "  for (const p of ['/v1/a', '/v1/b']) app.delete(p, jwtAuth, (c) => c.json({}))",
    '  app.put(NOWHERE, jwtAuth, (c) => c.json({}))',
    '}',
  ].join('\n')
  assert.deepEqual(
    gen.routesOf(source, 'x.ts').map((r) => `${r.method} ${r.path}`),
    ['GET /v1/admin/workspace/shell', 'POST /v1/admin/actions/:id/approve', 'POST /v1/admin/actions/:id/reject', 'DELETE /v1/a', 'DELETE /v1/b', 'PUT <unresolved NOWHERE>'],
  )
})
