// Tests for check-tool-routes.mjs: how a call is read from source, and what fails.
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { allCalls, apiPathIn, callName, callsIn, problemsOf } from './check-tool-routes.mjs'

const read = (source) => callsIn(source).map(callName)

test('an api path is recognised with or without a base, and other text is not', () => {
  assert.equal(apiPathIn('/v1/things/{}'), '/v1/things/{}')
  assert.equal(apiPathIn('{}/v1/things'), '/v1/things')
  assert.equal(apiPathIn('https://x.test/functions/v1/api/v1/things'), '/v1/things')
  assert.equal(apiPathIn('/v1/things{}'), '/v1/things')
  assert.equal(apiPathIn('https://api.example.com/v1/things'), null)
  assert.equal(apiPathIn('See /v1/things'), null)
})

test('the method comes from the helper, an argument, the options, else GET', () => {
  assert.deepEqual(
    read(`
      mushiPut('/v1/a', body)
      call('PATCH', \`/v1/b/\${id}\`, body)
      fetch(\`\${base}/v1/c\`, { method: 'post', body })
      apiCall('/v1/d', config)
      apiCall('/v1/e?limit=5', config, { headers })
    `),
    ['PUT /v1/a', 'PATCH /v1/b/{}', 'POST /v1/c', 'GET /v1/d', 'GET /v1/e'],
  )
})

test('a method that cannot be read is said to be unknown, not GET', () => {
  assert.deepEqual(read(`fetch('/v1/a', { method: verb }); fetch('/v1/b', init); const x = { path: '/v1/c' }`), ['* /v1/a', '* /v1/b', '* /v1/c'])
})

test('a path kept in a variable is followed to its calls', () => {
  assert.deepEqual(
    read(`
      async function run(id) {
        const base = \`\${endpoint}/v1/things/\${id}\`
        await fetch(base, { method: 'DELETE' })
        await fetch(\`\${base}/uploads\`, { method: 'POST' })
      }
    `),
    ['DELETE /v1/things/{}', 'POST /v1/things/{}/uploads'],
  )
})

test('a call inside registerTool knows its tool', () => {
  assert.equal(callsIn(`server.registerTool('get_thing', {}, async () => apiCall('/v1/things'))`)[0].tool, 'get_thing')
})

const ROUTES = [{ method: 'GET', path: '/v1/things', file: 'x.ts', auth: 'adminOrApiKey', keyScopes: ['mcp:read'], segments: ['v1', 'things'] }]
const call = (method, path) => ({ file: 'a.ts', line: 3, tool: null, method, path, scopes: ['mcp:read'] })

test('a refused call fails unless its reason is written down', () => {
  assert.deepEqual(problemsOf([call('GET', '/v1/things')], {}, ROUTES), [])
  assert.match(problemsOf([call('POST', '/v1/things')], {}, ROUTES)[0], /a\.ts:3\n.*no such route/)
  assert.deepEqual(problemsOf([call('POST', '/v1/things')], { 'a.ts': { 'POST /v1/things': 'Another service.' } }, ROUTES), [])
})

test('an empty reason and a reason nothing needs fail', () => {
  assert.match(problemsOf([call('POST', '/v1/things')], { 'a.ts': { 'POST /v1/things': ' ' } }, ROUTES).join('\n'), /has no reason/)
  assert.match(problemsOf([call('GET', '/v1/things')], { 'a.ts': { 'GET /v1/things': 'Old.' } }, ROUTES)[0], /stale/)
})

test('it reads the tools it is meant to guard', () => {
  const calls = allCalls()
  for (const surface of ['packages/cli/', 'packages/mcp/', 'packages/plugin-sdk/', 'functions/mcp/', 'mcp-hosted-tool-manifest.json']) {
    assert.ok(calls.some((c) => c.file.includes(surface)), surface)
  }
  assert.ok(calls.length > 500, String(calls.length))
})
