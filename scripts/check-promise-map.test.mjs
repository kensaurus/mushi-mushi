/**
 * check-promise-map passes on the real map and fails on a missing promise, an empty Metric, a
 * moved file, an unknown ADR, and a new ADR that names no promise (ADR 0131); and on a metric that
 * names no computing place nor says "not computed yet", or names a view, function, table or
 * route nothing creates (owner's review 2026-12-09, P1-8).
 */
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { adrsWithoutPromise, checkPromiseMap, citedPaths, metricBullets, repoLookups, routeIn, sqlObjectIn } from './check-promise-map.mjs'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const MAP = readFileSync(join(ROOT, 'docs', 'experience', 'promise-map.md'), 'utf8')
const ADRS = readdirSync(join(ROOT, 'docs', 'adr')).filter((f) => /^\d{4}-.+\.md$/.test(f))
const real = { pathExists: (p) => existsSync(join(ROOT, p)), adrFiles: ADRS, ...repoLookups() }

test('the real map passes and cites real files', () => {
  assert.deepEqual(checkPromiseMap({ map: MAP, ...real }), [])
  assert.ok(citedPaths(MAP).length >= 15, 'the map should cite the guards it relies on')
})

test('every ADR from 0131 on names its promise', () => {
  assert.deepEqual(adrsWithoutPromise(ADRS, (f) => readFileSync(join(ROOT, 'docs', 'adr', f), 'utf8')), [])
})

test('a missing promise section fails', () => {
  const map = MAP.replace(/^## N5 [\s\S]*?(?=^## N6 )/m, '')
  assert.ok(checkPromiseMap({ map, ...real }).some((p) => p.includes('"## N5 ..."')))
})

test('an empty Metric line fails', () => {
  const map = MAP.replace(/(## N2 [\s\S]*?- \*\*Metric:\*\*).*$/m, '$1 ')
  assert.ok(checkPromiseMap({ map, ...real }).some((p) => p.includes('N2: missing or empty **Metric:**')))
})

test('a cited file that moved fails', () => {
  const map = `${MAP}\n- see \`apps/admin/src/lib/gone-for-good.ts\`\n`
  assert.ok(checkPromiseMap({ map, ...real }).some((p) => p.includes('gone-for-good.ts')))
})

test('an ADR number with no file fails', () => {
  const map = `${MAP}\nADR 9999 says so.\n`
  assert.ok(checkPromiseMap({ map, ...real }).some((p) => p.includes('ADR 9999')))
})

test('a new ADR without a Serves promise line fails; older ADRs are exempt', () => {
  const files = ['0130-old.md', '0133-new.md', '0134-ok.md']
  const text = { '0130-old.md': 'Status: Accepted', '0133-new.md': 'Status: Accepted', '0134-ok.md': 'Status: Accepted\nServes promise: N4' }
  assert.deepEqual(adrsWithoutPromise(files, (f) => text[f]), [
    'docs/adr/0133-new.md: add a "Serves promise: N#" line under the Status/Date lines (ADR 0131)',
  ])
})

// ── Metrics name where they are computed (owner's review 2026-12-09, P1-8) ──────────────────

const N5_METRIC = /(## N5 [\s\S]*?- \*\*Metric:\*\*[^\n]*\n)((?: {2,}- [^\n]*\n)+)/

test('every promise lists its metrics, each computed somewhere or marked "not computed yet"', () => {
  for (const id of ['N1', 'N2', 'N3', 'N4', 'N5', 'N6', 'N7']) {
    const section = MAP.split(/^## /m).find((p) => p.startsWith(id))
    const bullets = metricBullets(section)
    assert.ok(bullets.length > 0, `${id} has metric bullets`)
    for (const b of bullets) assert.ok(/not computed yet/i.test(b) || /\bComputed:/.test(b), `${id}: ${b}`)
  }
})

test('a metric that names no place and does not say "not computed yet" fails', () => {
  const map = MAP.replace(N5_METRIC, '$1$2  - Hands per minute on the keyboard.\n')
  assert.ok(checkPromiseMap({ map, ...real }).some((p) => p.includes('N5') && p.includes('names no computing location')))
})

test('the old one-line Metric with no bullets fails', () => {
  const map = MAP.replace(/(## N5 [\s\S]*?)- \*\*Metric:\*\*[^\n]*\n(?: {2,}- [^\n]*\n)+/, '$1- **Metric:** `body` and `hab` counts; task time before and after a release.\n')
  assert.notEqual(map, MAP)
  assert.ok(checkPromiseMap({ map, ...real }).some((p) => p.includes('N5: list each metric as a nested bullet')))
})

test('a named view, function or route nothing creates fails; a real one passes', () => {
  const add = (line) => MAP.replace(N5_METRIC, `$1$2  - ${line}\n`)
  const probs = (line) => checkPromiseMap({ map: add(line), ...real })
  assert.ok(probs('Habits kept. Computed: view `habit_rollup`.').some((p) => p.includes('view `habit_rollup`, which no migration creates')))
  assert.ok(probs('Habits kept. Computed: function `habit_count`.').some((p) => p.includes('function `habit_count`')))
  assert.ok(probs('Habits kept. Computed: route `GET /v1/admin/habits`.').some((p) => p.includes('route `GET /v1/admin/habits`')))
  assert.ok(probs('Habits kept. Computed: `packages/server/supabase/functions/_shared/habits-gone.ts`.').some((p) => p.includes('habits-gone.ts')))
  assert.ok(probs('Habits kept. Computed: in a spreadsheet.').some((p) => p.includes('names no file, view, function, table or route')))
  assert.ok(probs('Habits kept. Computed: view `x`. Also not computed yet.').some((p) => p.includes('says both')))
  assert.deepEqual(probs('Repairs. Computed: view `report_repair`, route `GET /v1/admin/projects/:id/promise-health`.'), [])
})

test('the SQL and route lookups read what migrations and route files declare', () => {
  const sql = sqlObjectIn(['create or replace view public.report_repair with (security_invoker = true) as select 1;', 'CREATE TABLE IF NOT EXISTS public.fix_outcome_strata (id int);', 'create or replace function public.fix_outcome_strata_counts(p int) returns jsonb'])
  assert.ok(sql('view', 'report_repair') && sql('table', 'fix_outcome_strata') && sql('function', 'fix_outcome_strata_counts'))
  assert.ok(!sql('view', 'fix_outcome_strata') && !sql('function', 'report_repair'))
  const route = routeIn(["app.get('/v1/admin/projects/:id/promise-health', jwtAuth, h)"])
  assert.ok(route('GET /v1/admin/projects/:id/promise-health'))
  assert.ok(!route('POST /v1/admin/projects/:id/promise-health'))
})
