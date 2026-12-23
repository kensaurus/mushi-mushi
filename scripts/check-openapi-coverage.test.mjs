// Tests for check-openapi-coverage.mjs and lib/rest-api-surface.mjs.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { CONTRACT_FILE, breakingChanges, coverageProblems, suggestedReason } from './check-openapi-coverage.mjs'
import { loadInputs } from './check-surface-parity.mjs'
import { openApiPath } from './lib/rest-api-surface.mjs'

const spec = (paths, version = '2.1.0') => ({ info: { version }, paths })
const op = (operationId) => ({ operationId, summary: operationId })
const route = (method, p, auth = 'adminOrApiKey', file = 'packages/server/supabase/functions/api/routes/x.ts') => ({ method, path: p, auth, file })
const contract = (over = {}) => ({
  reasons: { 'contract-debt': 'x', 'no-api-key': 'x', 'webhook-receiver': 'x', worker: 'x' },
  maxContractDebt: 1,
  contractMajor: 2,
  contractOperations: ['GET /v1/a getA'],
  routes: {},
  ...over,
})

test('Hono paths become OpenAPI paths; a verb suffix is not a parameter', () => {
  assert.equal(openApiPath('/v1/x/:id/y'), '/v1/x/{id}/y')
  assert.equal(openApiPath('/v1/a2a/tasks/:id{[^/:]+:cancel}'), '/v1/a2a/tasks/{id}:cancel')
  assert.equal(openApiPath('/v1/a2a/tasks/:id{[^/:]+:subscribe}'), '/v1/a2a/tasks/{id}:subscribe')
  assert.equal(openApiPath('/v1/a2a/tasks/:id{[^/:]+}'), '/v1/a2a/tasks/{id}')
})

test('a contract route and a listed route pass; an unlisted one fails', () => {
  const s = spec({ '/v1/a': { get: op('getA') } })
  const routes = [route('GET', '/v1/a'), route('GET', '/v1/b')]
  assert.deepEqual(coverageProblems({ spec: s, routes, contract: contract({ routes: { 'GET /v1/b': { reason: 'contract-debt' } } }) }), [])
  const problems = coverageProblems({ spec: s, routes, contract: contract() })
  assert.equal(problems.length, 1)
  assert.match(problems[0], /GET \/v1\/b .* no reason/)
})

test('a route may say why it is not in the contract, and then says it in a sentence', () => {
  const s = spec({ '/v1/a': { get: op('getA') } })
  const routes = [route('GET', '/v1/a'), route('GET', '/v1/b')]
  const withWhy = (why) => coverageProblems({ spec: s, routes, contract: contract({ routes: { 'GET /v1/b': { reason: 'contract-debt', why } } }) })
  assert.deepEqual(withWhy('Its answer is shaped for one page of the console.'), [])
  assert.match(withWhy('later')[0], /"why" must be a sentence/)
})

test('console-only and internal routes are not external', () => {
  const s = spec({ '/v1/a': { get: op('getA') } })
  const routes = [route('GET', '/v1/a'), route('GET', '/v1/console', 'jwtAuth'), route('POST', '/v1/internal/tick', 'public')]
  assert.deepEqual(coverageProblems({ spec: s, routes, contract: contract() }), [])
})

test('a contract operation with no route is a phantom', () => {
  const s = spec({ '/v1/a': { get: op('getA') }, '/v1/gone': { post: op('postGone') } })
  const problems = coverageProblems({ spec: s, routes: [route('GET', '/v1/a')], contract: contract({ contractOperations: ['GET /v1/a getA', 'POST /v1/gone postGone'] }) })
  assert.ok(problems.some((p) => /POST \/v1\/gone is in the contract .* no route/.test(p)))
})

test('a stale or now-promoted entry, an unknown reason and debt growth fail', () => {
  const s = spec({ '/v1/a': { get: op('getA') } })
  const routes = [route('GET', '/v1/a'), route('GET', '/v1/b'), route('GET', '/v1/c')]
  const problems = coverageProblems({
    spec: s,
    routes,
    contract: contract({
      routes: {
        'GET /v1/a': { reason: 'contract-debt' },
        'GET /v1/b': { reason: 'contract-debt' },
        'GET /v1/c': { reason: 'made-up' },
        'GET /v1/gone': { reason: 'contract-debt' },
      },
    }),
  })
  assert.ok(problems.some((p) => /GET \/v1\/a: .* in the contract now/.test(p)))
  assert.ok(problems.some((p) => /GET \/v1\/c: unknown reason/.test(p)))
  assert.ok(problems.some((p) => /GET \/v1\/gone: listed, but no external route/.test(p)))
  assert.ok(problems.some((p) => /contract-debt grew to 3 \(max 1\)/.test(p)))
})

test('removing or renaming a recorded operation is breaking unless the major version goes up', () => {
  const recorded = contract({ contractOperations: ['GET /v1/a getA', 'GET /v1/b getB'] })
  assert.ok(breakingChanges(spec({ '/v1/a': { get: op('getA') } }), recorded).some((p) => /left the contract/.test(p)))
  assert.ok(breakingChanges(spec({ '/v1/a': { get: op('getA') }, '/v1/b': { get: op('fetchB') } }), recorded).some((p) => /operationId changed/.test(p)))
  assert.deepEqual(breakingChanges(spec({ '/v1/a': { get: op('getA') } }, '3.0.0'), recorded), [])
})

test('a new contract operation must be recorded on purpose', () => {
  const problems = breakingChanges(spec({ '/v1/a': { get: op('getA') }, '/v1/n': { post: op('postN') } }), contract())
  assert.deepEqual(problems, ['POST /v1/n (postN) is new in the contract: add "POST /v1/n postN" to contractOperations'])
})

test('no route the console calls is listed as having no known caller', () => {
  const { routes } = JSON.parse(readFileSync(CONTRACT_FILE, 'utf8'))
  const shape = (key) => key.replace(/:\w+|\{\w+\}/g, '{}')
  // The console's paths as check-surface-parity follows them, also those put together from a constant.
  const called = new Set([...loadInputs().used.keys()].map(shape))
  const wrong = Object.keys(routes).filter((key) => routes[key].reason === 'no-known-caller' && called.has(shape(key)))
  assert.deepEqual(wrong, [])
})

test('suggested reasons: webhooks, public pages, workers, otherwise contract-debt', () => {
  assert.equal(suggestedReason(route('POST', '/v1/webhooks/github', 'public')), 'webhook-receiver')
  assert.equal(suggestedReason(route('GET', '/health', 'public')), 'no-api-key')
  assert.equal(suggestedReason(route('POST', '/v1/worker/claim')), 'worker')
  assert.equal(suggestedReason(route('GET', '/v1/admin/x')), 'contract-debt')
})

test('the webhook rule: a /v1 receiver prefix, or a /webhook segment anywhere', () => {
  const r = (p) => suggestedReason(route('POST', p, 'public'))
  for (const p of ['/v1/webhooks/github', '/v1/webhook', '/v1/stripe/events', '/v1/slack', '/v1/linear/x', '/hooks/x/webhooks', '/a/webhook/b']) {
    assert.equal(r(p), 'webhook-receiver', p)
  }
  for (const p of ['/v1/stripes', '/v1/admin/stripe', '/x/webhooksy', '/v2/github/x', '/v1/githubber']) {
    assert.equal(r(p), 'no-api-key', p)
  }
})
