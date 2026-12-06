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
