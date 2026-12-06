// examples/e2e-dogfood/tests/prod-guard.ts (determinism T1): the e2e suite refuses a production
// target unless E2E_ALLOW_PROD=1 AND the live /health says the load freeze is off and database
// memory is ok. Fail closed. Run with `node --test` (Node strips the guard's TypeScript types).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { healthUrl, isLocalUrl, prodGuard, remoteTargets } from '../examples/e2e-dogfood/tests/prod-guard.ts'

const PROD = { MUSHI_ADMIN_URL: 'https://console.example.com', VITE_SUPABASE_URL: 'https://ref.supabase.co' }

function health(body, status = 200) {
  const calls = []
  const fetchImpl = async (url) => {
    calls.push(String(url))
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  }
  return { fetchImpl, calls }
}

test('local URLs run without asking anything', async () => {
  const { fetchImpl, calls } = health({})
  const env = { MUSHI_ADMIN_URL: 'http://localhost:6464', VITE_SUPABASE_URL: 'http://127.0.0.1:54321', MUSHI_API_URL: 'http://[::1]:54321/functions/v1/api' }
  assert.equal((await prodGuard({ env, fetchImpl })).run, true)
  assert.equal((await prodGuard({ env: {}, fetchImpl })).run, true)
  assert.deepEqual(calls, [])
})

test('the production console host is refused without the flag', async () => {
  const { fetchImpl, calls } = health({ loadFreeze: false, dbMemory: 'ok' })
  const v = await prodGuard({ env: PROD, fetchImpl })
  assert.equal(v.run, false)
  assert.match(v.reason, /E2E_ALLOW_PROD=1/)
  assert.deepEqual(calls, [])
})

test('a production URL from the admin .env fallback counts too', async () => {
  const v = await prodGuard({ env: {}, fallback: { VITE_SUPABASE_URL: 'https://ref.supabase.co' }, fetchImpl: health({}).fetchImpl })
  assert.equal(v.run, false)
})

test('flag + health ok runs, and reads /health of the targeted API', async () => {
  const { fetchImpl, calls } = health({ status: 'ok', loadFreeze: false, dbMemory: 'ok' })
  const v = await prodGuard({ env: { ...PROD, E2E_ALLOW_PROD: '1' }, fetchImpl })
  assert.equal(v.run, true)
  assert.deepEqual(calls, ['https://ref.supabase.co/functions/v1/api/health'])
})

test('flag + dbMemory warn is refused', async () => {
  const v = await prodGuard({ env: { ...PROD, E2E_ALLOW_PROD: '1' }, fetchImpl: health({ loadFreeze: false, dbMemory: 'warn' }).fetchImpl })
  assert.equal(v.run, false)
  assert.match(v.reason, /memory is warn/)
})

test('flag + loadFreeze true is refused', async () => {
  const v = await prodGuard({ env: { ...PROD, E2E_ALLOW_PROD: '1' }, fetchImpl: health({ loadFreeze: true, dbMemory: 'ok' }).fetchImpl })
  assert.equal(v.run, false)
  assert.match(v.reason, /load freeze is on/)
})

test('unknown signals are refused (null, missing, or a server that predates them)', async () => {
  for (const body of [{ loadFreeze: null, dbMemory: 'ok' }, { loadFreeze: false, dbMemory: null }, { status: 'ok' }]) {
    const v = await prodGuard({ env: { ...PROD, E2E_ALLOW_PROD: '1' }, fetchImpl: health(body).fetchImpl })
    assert.equal(v.run, false, JSON.stringify(body))
  }
})

test('health unreachable, an error status or not JSON is refused', async () => {
  const env = { ...PROD, E2E_ALLOW_PROD: '1' }
  const down = async () => { throw new TypeError('fetch failed') }
  assert.equal((await prodGuard({ env, fetchImpl: down })).run, false)
  assert.equal((await prodGuard({ env, fetchImpl: health({ loadFreeze: false, dbMemory: 'ok' }, 503).fetchImpl })).run, false)
  assert.equal((await prodGuard({ env, fetchImpl: async () => new Response('<html>', { status: 200 }) })).run, false)
})

test('look-alike hosts are not local', async () => {
  assert.equal(isLocalUrl('http://localhost.evil.example'), false)
  assert.equal(isLocalUrl('https://console.example.com.evil.example'), false)
  assert.equal(isLocalUrl('http://evil.example/localhost'), false)
  assert.equal(isLocalUrl('not a url'), false)
  assert.deepEqual(remoteTargets({ MUSHI_ADMIN_URL: 'http://localhost.evil.example:6464' }), ['MUSHI_ADMIN_URL'])
  const v = await prodGuard({ env: { MUSHI_ADMIN_URL: 'http://127.0.0.1.evil.example' }, fetchImpl: health({}).fetchImpl })
  assert.equal(v.run, false)
})

test('the API URL wins over the Supabase URL for /health', () => {
  assert.equal(healthUrl({ MUSHI_API_URL: 'https://api.example.com/v/', VITE_SUPABASE_URL: 'https://ref.supabase.co' }), 'https://api.example.com/v/health')
  assert.equal(healthUrl({}), null)
})
