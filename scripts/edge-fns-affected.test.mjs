import { test } from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { affectedFunctions, deployOrder, forwardTargets } from './edge-fns-affected.mjs'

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

const ROOT = fileURLToPath(new URL('..', import.meta.url))

test('where a function forwards to is read from its code: every function the route manifest says api forwards to', () => {
  const manifest = readFileSync(join(ROOT, 'docs/api-route-manifest.generated.json'), 'utf8')
  const declared = new Set([...manifest.matchAll(/"functions":\["api"\][^}]*?"kind":"forward"[^}]*?"authVia":"([a-z-]+)"/g)].map((m) => m[1]))
  assert.ok(declared.size >= 4, 'the manifest lists api forwards')
  const api = forwardTargets({ root: ROOT, fn: 'api' })
  for (const fn of declared) assert.ok(api.includes(fn), `api forwards to ${fn}`)
  assert.deepEqual(forwardTargets({ root: ROOT, fn: 'api-repo' }), [])
})

test('every function deploys after the functions it forwards to', () => {
  const names = readdirSync(join(ROOT, F), { withFileTypes: true }).filter((d) => d.isDirectory() && !/^[_.]/.test(d.name)).map((d) => d.name)
  const order = deployOrder(names)
  for (const fn of names) for (const target of forwardTargets({ root: ROOT, fn })) assert.ok(order.indexOf(target) < order.indexOf(fn), `${target} before ${fn}`)
})

/** The workflow's own "Deploy each function" script, run with a fake uploader that refuses `fail`. */
function runDeployStep(functions, fail, { oldScripts = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'edge-deploy-'))
  mkdirSync(join(dir, 'scripts'))
  const put = (p, text) => {
    mkdirSync(join(dir, p, '..'), { recursive: true })
    writeFileSync(join(dir, p), text)
  }
  // api forwards route groups the way api/index.ts does; api-more passes a moved group on to api-repo.
  put(`${F}/api/index.ts`, "function toRepo(p) { forwardTo('api-repo', p) }\nfunction toMore(p) { forwardTo('api-more', p) }")
  put(`${F}/api-more/index.ts`, "app.all('/x', (c) => proxyToFunction(c.req.raw, 'api-repo', '/x'))")
  for (const fn of ['api-repo', 'healthz']) put(`${F}/${fn}/index.ts`, 'Deno.serve(() => new Response("ok"))')
  put('scripts/deploy-edge-function.mjs', `import { appendFileSync } from 'node:fs'
const fn = process.argv[2]
if (${JSON.stringify(fail)}.includes(fn)) process.exit(1)
appendFileSync('deployed.txt', fn + '\\n')`)
  copyFileSync(join(ROOT, 'scripts/edge-fns-affected.mjs'), join(dir, 'scripts/edge-fns-affected.mjs'))
  if (oldScripts) {
    const p = join(dir, 'scripts/edge-fns-affected.mjs')
    writeFileSync(p, readFileSync(p, 'utf8').replaceAll('--blocked-by', '--not-known'))
  }
  put('deployed.txt', '')
  const wf = readFileSync(join(ROOT, '.github/workflows/deploy-edge-functions.yml'), 'utf8').replaceAll('\r\n', '\n')
  const step = wf.slice(wf.indexOf('- name: Deploy each function'))
  const script = /\n {8}run: \|\n((?: {10}.*\n|\n)+)/.exec(step)[1].replace(/^ {10}/gm, '')
  const r = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', `git() { echo 0000000; }\n${script}`], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, SUPABASE_ACCESS_TOKEN: 'x', SUPABASE_PROJECT_REF: 'x', FUNCTIONS: functions },
  })
  return { code: r.status, out: r.stdout + r.stderr, deployed: readFileSync(join(dir, 'deployed.txt'), 'utf8').trim().split('\n').filter(Boolean) }
}

// The workflow runs on Linux; on Windows `bash` may be WSL's, which cannot see these paths.
const onWindows = process.platform === 'win32' ? 'runs the workflow script in bash, which is Linux here' : false

test('when api-repo fails, api and every other function that forwards to it stay as they are, and the run is red', { skip: onWindows }, () => {
  const r = runDeployStep('api api-more api-repo healthz', ['api-repo'])
  assert.deepEqual(r.deployed, ['healthz'])
  assert.equal(r.code, 1)
  assert.match(r.out, /::error::not deployed: api-more \(it forwards to api-repo/)
  assert.match(r.out, /::error::not deployed: api \(it forwards to api-more api-repo/)
})

test('a failure nothing forwards to stops nothing else, and the run is still red', { skip: onWindows }, () => {
  const r = runDeployStep('api api-more api-repo healthz', ['healthz'])
  assert.deepEqual(r.deployed, ['api-repo', 'api-more', 'api'])
  assert.equal(r.code, 1)
})

test('with no failure every function deploys and the run is green', { skip: onWindows }, () => {
  const r = runDeployStep('api api-more api-repo healthz', [])
  assert.deepEqual([r.code, r.deployed], [0, ['api-repo', 'api-more', 'healthz', 'api']])
})

test('a rollback to scripts that do not know the question still deploys the rest', { skip: onWindows }, () => {
  const r = runDeployStep('api api-more api-repo healthz', ['healthz'], { oldScripts: true })
  assert.deepEqual([r.code, r.deployed], [1, ['api-repo', 'api-more', 'api']])
})
