import assert from 'node:assert/strict'
import { test } from 'node:test'
import { OUTSIDE, isAllowed, scan } from './check-owned-domains.mjs'

const hosts = (file, text) => scan(file, text).map((x) => x.host)

test('an address in shipped code must be ours, reserved or listed', () => {
  assert.deepEqual(hosts('src/a.ts', "const a = 'ops@unowned.dev'"), ['unowned.dev'])
  assert.deepEqual(hosts('src/a.ts', "'a@kensaur.us' 'b@qa-inbox.kensaur.us' 'c@example.com' 'd@x.test' 'kensaurus@gmail.com'"), [])
  assert.deepEqual(hosts('src/__tests__/a.test.ts', "'a@b.co'"), [])
})

test('a look-alike of our name fails everywhere, tests and docs included', () => {
  for (const f of ['src/__tests__/a.test.ts', 'docs/a.md', 'src/a.ts']) {
    assert.deepEqual(hosts(f, 'test@mushi-mushi.dev and x@kensaurus.com'), ['mushi-mushi.dev', 'kensaurus.com'])
  }
})

test('a suffix trick is not ours', () => {
  assert.equal(isAllowed('kensaur.us.evil.com'), false)
  assert.equal(isAllowed('notkensaur.us'), false)
})

test('redirect and CORS lists: an unlisted host fails, a plain link does not', () => {
  assert.deepEqual(hosts('src/a.ts', "allowedOrigins: ['https://app.unowned.dev', 'https://mushi.kensaur.us']"), ['app.unowned.dev'])
  assert.deepEqual(hosts('src/a.ts', "const docs = 'https://docs.unowned.dev'"), [])
})

test('a package version and URL credentials are not addresses', () => {
  assert.deepEqual(hosts('a.yaml', 'nextra@4.6.1.patch'), [])
  assert.deepEqual(hosts('src/a.ts', "'https://user:pw@unowned.dev/'"), [])
})

test('every outside domain has a reason', () => {
  for (const [d, why] of Object.entries(OUTSIDE)) assert.ok(why.length > 15, d)
})
