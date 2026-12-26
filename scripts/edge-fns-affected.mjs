#!/usr/bin/env node
/**
 * edge-fns-affected.mjs
 *
 * Which Edge Functions a set of changed files can affect, so the deploy
 * workflow redeploys those instead of all ~76 on every push to master
 * (2026-10-23: 18 deploys of every function in a day).
 *
 * A function is affected when a changed file is in its own directory, or is a
 * `_shared/` file it imports directly or through other local imports. A change
 * the import graph cannot see (config.toml, deno.json, an import map, a
 * non-code file in `_shared/`, the deploy script or workflow) affects all.
 *
 * Usage (from the repo root):
 *   node scripts/edge-fns-affected.mjs --base <sha>   # git diff <sha>...HEAD
 * Prints `all` or a space-separated function list (empty when none).
 *   node scripts/edge-fns-affected.mjs --order <names…>            # the order to deploy them in
 *   node scripts/edge-fns-affected.mjs --blocked-by <fn> <names…>  # which of these, not deployed, <fn> forwards to
 *   node scripts/edge-fns-affected.mjs --rollback-order <names…>   # the order to put an earlier commit back in
 *   node scripts/edge-fns-affected.mjs --rollback-blocked-by <fn> <names…>  # which of these, not rolled back, forward to <fn>
 */

import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SUPABASE = 'packages/server/supabase'
const FUNCTIONS = `${SUPABASE}/functions`
const CODE = /\.(m?[jt]sx?|json)$/
const ALWAYS_ALL = [
  `${SUPABASE}/config.toml`,
  `${FUNCTIONS}/deno.json`,
  `${FUNCTIONS}/deno.jsonc`,
  `${FUNCTIONS}/import_map.json`,
  'scripts/deploy-edge-function.mjs',
  'scripts/edge-fns-affected.mjs',
  '.github/workflows/deploy-edge-functions.yml',
]
// Static imports, re-exports and dynamic imports with a relative specifier.
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"](\.{1,2}\/[^'"]+)['"]/g

function walk(dir) {
  const out = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...walk(p))
    else out.push(p)
  }
  return out
}

/** Local files a file imports (resolved, existing only). */
function localImports(file) {
  const text = readFileSync(file, 'utf8')
  const out = []
  for (const m of text.matchAll(SPECIFIER)) {
    const target = resolve(dirname(file), m[1])
    if (existsSync(target) && statSync(target).isFile()) out.push(target)
  }
  return out
}

/**
 * @param {{ root: string, changed: string[] }} args  root = repo root; changed = repo-relative paths
 * @returns {{ all: boolean, functions: string[] }}
 */
export function affectedFunctions({ root, changed }) {
  const fnRoot = join(root, FUNCTIONS)
  const names = readdirSync(fnRoot).filter((n) => !n.startsWith('_') && !n.startsWith('.') && statSync(join(fnRoot, n)).isDirectory())
  const affected = new Set()
  const sharedChanged = []
  for (const path of changed) {
    if (ALWAYS_ALL.includes(path)) return { all: true, functions: names }
    if (!path.startsWith(`${FUNCTIONS}/`)) continue
    const rest = path.slice(FUNCTIONS.length + 1)
    const top = rest.split('/')[0]
    if (top.startsWith('_')) {
      // A shared file the graph cannot follow (a fixture, a text file read at runtime) could be anyone's.
      if (!CODE.test(rest)) return { all: true, functions: names }
      sharedChanged.push(resolve(root, path))
    } else if (names.includes(top)) {
      affected.add(top)
      // Another function can import this file too: api-ext serves routes from
      // api/routes/ (2026-10-29: a public-scoreboard change deployed api only,
      // and the route kept running old code in api-ext).
      if (CODE.test(rest)) sharedChanged.push(resolve(root, path))
    } else if (!rest.includes('/')) {
      // A file directly under functions/ (not a function): be safe.
      return { all: true, functions: names }
    }
    // A deleted function's directory: nothing to deploy.
  }
  if (sharedChanged.length) {
    const wanted = new Set(sharedChanged)
    for (const fn of names) {
      if (affected.has(fn)) continue
      const seen = new Set()
      const stack = walk(join(fnRoot, fn)).filter((f) => CODE.test(f))
      let hit = false
      while (stack.length && !hit) {
        const f = stack.pop()
        if (seen.has(f)) continue
        seen.add(f)
        if (wanted.has(f)) hit = true
        else if (/\.m?[jt]sx?$/.test(f)) stack.push(...localImports(f))
      }
      if (hit) affected.add(fn)
    }
  }
  return { all: false, functions: [...affected].sort() }
}

/**
 * Functions that forward paths to other functions of this project
 * (_shared/edge-proxy.ts): `api` forwards route groups to api-ext, api-loop,
 * api-more, api-repo and api-work. `api-loop` passes the Ops alert rules sweep, which
 * pg_cron posts to it, on to api-more (2026-12-24). In deploy order.
 */
const FORWARDERS = ['api-loop', 'api']

/**
 * Functions other overflow functions pass moved paths on to: api-ext and
 * api-more send the groups that moved to api-repo (2026-12-09) there for
 * callers still on the previous `api`, and api-more sends the local workers to
 * api-work (2026-12-25). Deployed first, so that pass-through
 * never reaches a function that is not there yet. The CI pass for the same reason (ADR 0157): `ci-sync` hands
 * its steps to `ci-step`, and the functions that start a pull request check ask `ci-sync`.
 */
const PASS_THROUGH_TARGETS = ['api-repo', 'api-work', 'ci-step', 'ci-sync']

/** Functions that call another one by its address and can do nothing without it. */
const CALLS = { 'ci-sync': ['ci-step'] }

/**
 * The order to deploy `names` in: pass-through targets first, then every other
 * function, the forwarders last. A route group that moved to a new overflow function is forwarded by
 * the new `api`; deployed first, `api` would send those paths to a function
 * that is not there yet (404) until the next upload finished (2026-12-04 r2,
 * api-more).
 * @param {string[]} names
 * @returns {string[]}
 */
export function deployOrder(names) {
  const first = PASS_THROUGH_TARGETS.filter((t) => names.includes(t))
  const middle = names.filter((n) => !FORWARDERS.includes(n) && !PASS_THROUGH_TARGETS.includes(n))
  return [...first, ...middle, ...FORWARDERS.filter((f) => names.includes(f))]
}

/**
 * The order to put an earlier commit back in: the release order turned around, so every function comes
 * back before the ones it forwards to. The earlier `api` serves the routes a later release moved out of
 * it, while the earlier api-repo does not have them. Put back first, api-repo would answer 404 to the
 * `api` that still forwards them, until `api` is back too.
 * @param {string[]} names
 * @returns {string[]}
 */
export function rollbackOrder(names) {
  return deployOrder(names).reverse()
}

// Where a function sends a request on to another one: proxyToFunction(request, 'name', …) and api's forwardTo('name', …).
const FORWARD_CALL = /\bproxyToFunction\(\s*[^,()]+,\s*'([a-z0-9-]+)'|\bforwardTo\(\s*'([a-z0-9-]+)'/g

/**
 * The functions `fn` forwards requests to, read from its code and everything it imports, so a new route
 * group's home is known without a list to keep.
 * @param {{ root: string, fn: string }} args  root = repo root
 * @returns {string[]} sorted, existing functions only, never `fn` itself
 */
export function forwardTargets({ root, fn }) {
  const fnRoot = join(root, FUNCTIONS)
  const out = new Set()
  const seen = new Set()
  const stack = walk(join(fnRoot, fn)).filter((f) => /\.m?[jt]sx?$/.test(f))
  while (stack.length) {
    const f = stack.pop()
    if (seen.has(f)) continue
    seen.add(f)
    for (const m of readFileSync(f, 'utf8').matchAll(FORWARD_CALL)) {
      const target = m[1] ?? m[2]
      if (target !== fn && existsSync(join(fnRoot, target))) out.add(target)
    }
    stack.push(...localImports(f).filter((t) => /\.m?[jt]sx?$/.test(t)))
  }
  for (const target of CALLS[fn] ?? []) out.add(target)
  return [...out].sort()
}

/**
 * Which of `notRolledBack` forward to `fn`. They still run the newer code, so they send `fn` requests its
 * earlier version may not know. Read from the newer code: `root` is the commit being rolled back.
 * @param {{ root: string, fn: string, notRolledBack: string[] }} args
 * @returns {string[]}
 */
export function rollbackBlockedBy({ root, fn, notRolledBack }) {
  // A function the newer commit no longer has forwards nothing there.
  return notRolledBack.filter((f) => existsSync(join(root, FUNCTIONS, f)) && forwardTargets({ root, fn: f }).includes(fn))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === '--blocked-by') {
    const [fn, ...notDeployed] = process.argv.slice(3)
    const targets = forwardTargets({ root: resolve(dirname(fileURLToPath(import.meta.url)), '..'), fn })
    process.stdout.write(`${targets.filter((t) => notDeployed.includes(t)).join(' ')}\n`)
    process.exit(0)
  }
  if (process.argv[2] === '--rollback-blocked-by') {
    const [fn, ...notRolledBack] = process.argv.slice(3)
    process.stdout.write(`${rollbackBlockedBy({ root: resolve(dirname(fileURLToPath(import.meta.url)), '..'), fn, notRolledBack }).join(' ')}\n`)
    process.exit(0)
  }
  if (process.argv[2] === '--order' || process.argv[2] === '--rollback-order') {
    const inOrder = process.argv[2] === '--order' ? deployOrder : rollbackOrder
    process.stdout.write(`${inOrder(process.argv.slice(3).flatMap((a) => a.split(/\s+/)).filter(Boolean)).join(' ')}\n`)
    process.exit(0)
  }
  const i = process.argv.indexOf('--base')
  const base = i > 0 ? process.argv[i + 1] : ''
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  if (!base) {
    process.stdout.write('all\n')
  } else {
    let changed
    try {
      changed = execFileSync('git', ['diff', '--name-only', `${base}...HEAD`], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean)
    } catch {
      // Unknown base (force-push, shallow clone): deploy everything.
      process.stdout.write('all\n')
      process.exit(0)
    }
    const r = affectedFunctions({ root, changed })
    process.stdout.write(`${r.all ? 'all' : r.functions.join(' ')}\n`)
  }
}
