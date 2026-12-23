// Tests for lib/caller-routes.mjs: which route a call reaches, and which key it takes.
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { routesOf } from './gen-route-manifest.mjs'
import { apiRoutes, keyScopesOf, refusalOf, routesFor } from './lib/caller-routes.mjs'

const scopesIn = (source) => routesOf(source, 'x.ts').map((r) => [`${r.method} ${r.path}`, keyScopesOf(r)])

test('the key scope is read from the middleware, a local alias, or the router', () => {
  assert.deepEqual(
    scopesIn(`
      const writeAuth = adminOrApiKey({ scope: 'mcp:write' })
      const parent = new Hono()
      parent.get('/plain', adminOrApiKey(), async (c) => c.json({}))
      parent.post('/alias', writeAuth, async (c) => c.json({}))
      parent.post('/list', adminOrApiKey({ scope: ['mcp:write', 'worker:run'] }), async (c) => c.json({}))
      parent.get('/sdk', apiKeyAuth, async (c) => c.json({}))
      parent.get('/sync', apiKeyAuth, requireApiKeyScope('mcp:read'), async (c) => c.json({}))
      parent.get('/session', jwtAuth, async (c) => c.json({}))
      const r = new Hono()
      r.use('*', requireAuthOrApiKey)
      r.get('/', async (c) => c.json({}))
      r.post('/', async (c) => c.json({}))
      parent.route('/router', r)
    `),
    [
      ['GET /plain', ['mcp:read']],
      ['POST /alias', ['mcp:write']],
      ['POST /list', ['mcp:write', 'worker:run']],
      ['GET /sdk', []],
      ['GET /sync', ['mcp:read']],
      ['GET /session', null],
      ['GET /router', ['mcp:read']],
      ['POST /router', ['mcp:write']],
    ],
  )
})

test('a scope that cannot be read is an error, never the default', () => {
  assert.throws(() => scopesIn(`app.get('/x', adminOrApiKey({ scope: SOME_SCOPE }), async (c) => c.json({}))`), /cannot read the key scope/)
})

const ROUTES = [
  ['GET', '/v1/reports/by-trace', []],
  ['GET', '/v1/things/:id', ['mcp:read']],
  ['GET', '/v1/things/stats', null],
  ['POST', '/v1/things/:id/send', ['mcp:write']],
  ['POST', '/v1/things/:id/discard', ['mcp:write']],
].map(([method, path, keyScopes]) => ({ method, path, file: 'x.ts', auth: keyScopes ? 'adminOrApiKey' : 'jwtAuth', keyScopes, segments: path.split('/').slice(1) }))
const refusal = (method, path, ...scopes) => refusalOf({ method, path, scopes }, ROUTES)

test('a call is refused for a missing route, a console-only route, or a missing scope', () => {
  assert.equal(refusal('GET', '/v1/things/{}?a=1', 'mcp:read'), null)
  assert.equal(refusal('GET', '/v1/things/{}', 'mcp:write'), null)
  assert.match(refusal('PATCH', '/v1/things/{}', 'mcp:write'), /no such route/)
  assert.match(refusal('GET', '/v1/things/stats', 'mcp:read'), /takes no API key/)
  assert.match(refusal('GET', '/v1/things/{}', 'report:write'), /needs a key with mcp:read/)
})

test('a filled-in value stands for a choice of literals, never for a single one', () => {
  assert.deepEqual(routesFor('POST', '/v1/things/{}/{}', ROUTES).map((r) => r.path), ['/v1/things/:id/send', '/v1/things/:id/discard'])
  assert.match(refusal('GET', '/v1/reports/{}', 'mcp:read'), /no such route/)
})

test('an unknown method must be fine with every method the path has', () => {
  assert.match(refusalOf({ method: null, path: '/v1/things/stats', scopes: ['mcp:write'] }, ROUTES), /takes no API key/)
})

test('the api itself: every route file can be read', () => {
  const routes = apiRoutes()
  assert.ok(routes.length > 1000)
  assert.equal(refusalOf({ method: 'GET', path: '/v1/sync/reports/{}', scopes: ['mcp:read'] }), null)
  assert.match(refusalOf({ method: 'GET', path: '/v1/sync/reports/{}', scopes: ['report:write'] }), /needs a key with mcp:read/)
})
