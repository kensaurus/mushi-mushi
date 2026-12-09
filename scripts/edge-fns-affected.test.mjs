import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { affectedFunctions, deployOrder } from './edge-fns-affected.mjs'

const F = 'packages/server/supabase/functions'

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'edge-fns-'))
  const put = (p, text) => {
    mkdirSync(join(root, p, '..'), { recursive: true })
    writeFileSync(join(root, p), text)
  }
  put(`${F}/_shared/a.ts`, "import { b } from './b.ts'\nexport const a = b")
  put(`${F}/_shared/b.ts`, 'export const b = 1')
  put(`${F}/_shared/card.json`, '{}')
  put(`${F}/_shared/notes.md`, 'x')
  put(`${F}/api/index.ts`, "import { a } from '../_shared/a.ts'\nimport card from '../_shared/card.json' with { type: 'json' }")
  put(`${F}/mcp/index.ts`, "const m = await import('../_shared/card.json', { with: { type: 'json' } })")
  put(`${F}/healthz/index.ts`, 'Deno.serve(() => new Response("ok"))')
  put(`${F}/api/routes/board.ts`, 'export const board = 1')
  put(`${F}/api-ext/index.ts`, "import { board } from '../api/routes/board.ts'")
  return root
}

test('a function directory change deploys that function only', () => {
  assert.deepEqual(affectedFunctions({ root: fixture(), changed: [`${F}/healthz/index.ts`] }), { all: false, functions: ['healthz'] })
})

test('a file inside one function also deploys every function that imports it', () => {
  assert.deepEqual(affectedFunctions({ root: fixture(), changed: [`${F}/api/routes/board.ts`] }).functions, ['api', 'api-ext'])
})

test('a shared file deploys every function that imports it, also through other shared files', () => {
  assert.deepEqual(affectedFunctions({ root: fixture(), changed: [`${F}/_shared/b.ts`] }).functions, ['api'])
  assert.deepEqual(affectedFunctions({ root: fixture(), changed: [`${F}/_shared/card.json`] }).functions, ['api', 'mcp'])
})

test('changes the graph cannot see deploy everything', () => {
  const root = fixture()
  for (const p of [`${F}/_shared/notes.md`, 'packages/server/supabase/config.toml', '.github/workflows/deploy-edge-functions.yml', 'scripts/deploy-edge-function.mjs']) {
    assert.equal(affectedFunctions({ root, changed: [p] }).all, true, p)
  }
})

test('unrelated files and deleted functions deploy nothing', () => {
  assert.deepEqual(affectedFunctions({ root: fixture(), changed: ['apps/admin/src/x.ts', `${F}/gone/index.ts`] }), { all: false, functions: [] })
})

test('the forwarder deploys after the functions it forwards to', () => {
  // ls order put api first, so a route group moved to a new function 404ed until it was uploaded.
  assert.deepEqual(deployOrder(['api', 'api-ext', 'api-loop', 'api-more', 'mcp']), ['api-ext', 'api-loop', 'api-more', 'mcp', 'api'])
  assert.deepEqual(deployOrder(['mcp', 'api-more']), ['mcp', 'api-more'])
  // 2026-12-09: api-ext and api-more pass the groups that moved to api-repo on to it, so api-repo goes first.
  assert.deepEqual(deployOrder(['api', 'api-ext', 'api-more', 'api-repo', 'mcp']), ['api-repo', 'api-ext', 'api-more', 'mcp', 'api'])
  assert.deepEqual(deployOrder(['api']), ['api'])
  assert.deepEqual(deployOrder([]), [])
})

test('--order prints the deploy order, and the deploy workflow uses it before its loop', () => {
  const script = new URL('./edge-fns-affected.mjs', import.meta.url)
  const out = execFileSync(process.execPath, [fileURLToPath(script), '--order', 'api api-more', 'mcp'], { encoding: 'utf8' })
  assert.equal(out.trim(), 'api-more mcp api')
  const wf = readFileSync(new URL('../.github/workflows/deploy-edge-functions.yml', import.meta.url), 'utf8')
  const order = wf.indexOf('FUNCTIONS=$(node scripts/edge-fns-affected.mjs --order $FUNCTIONS)')
  assert.ok(order > 0, 'the deploy step orders the functions')
  assert.ok(order < wf.indexOf('for fn in $FUNCTIONS; do'), 'it orders them before the deploy loop')
})
