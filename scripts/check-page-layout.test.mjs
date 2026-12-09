/**
 * check-page-layout (IA guards C1, C1b, C3b, C5): the fixture keys match how the console calls the
 * API, and the committed fixtures say nothing but the code's own words and synthetic text. Every
 * word (3+ letters) of every value and key must come from the code's literals and property names,
 * the generator's vocabulary or the scenario words (scripts/page-layout/fixture-tokens.mjs). A real
 * project, person or org name is in none of them, so a fixture holding one fails here (owner,
 * 2026-12-07). The browser run itself is `pnpm check:page-layout` (CI, Build & Test).
 */
import { readdirSync, readFileSync } from 'node:fs'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixtureKey } from './check-page-layout.mjs'
import { allowedTokens, unknownTokens } from './page-layout/fixture-tokens.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const FIX = join(ROOT, 'scripts/page-layout/fixtures')
const fixtures = () => readdirSync(FIX).filter((f) => f.endsWith('.json')).map((f) => ({ f, json: JSON.parse(readFileSync(join(FIX, f), 'utf8')), text: readFileSync(join(FIX, f), 'utf8') }))

test('the page-layout command does not run the chart browser suite', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  assert.equal(pkg.scripts['check:page-layout'], 'node scripts/check-page-layout.mjs')
  assert.equal(pkg.scripts['check:chart-axis'], 'node scripts/check-chart-axis.mjs')
  const src = readFileSync(new URL('./check-page-layout.mjs', import.meta.url), 'utf8')
  assert.equal(src.includes('chartPlotAxisAlignment'), false)
  assert.equal(src.includes('runChartBrowserCheck'), false)
  assert.equal(src.includes('MUSHI_ADMIN_BROWSER_TESTS'), false)
  assert.equal(src.includes('spawnSync'), false)
})

test('a request maps to its fixture key: the api path, ids as :project, the query kept', () => {
  const id = '67a6453c-375d-41d7-833a-b33471159442'
  assert.equal(fixtureKey('GET', `https://x.supabase.co/functions/v1/api/v1/admin/projects/${id}/security-check`), 'GET /v1/admin/projects/:project/security-check')
  assert.equal(fixtureKey('GET', `http://127.0.0.1:6464/functions/v1/api/v1/admin/quality/fixes?projectId=${id}`), 'GET /v1/admin/quality/fixes?projectId=:project')
  assert.equal(fixtureKey('GET', 'https://x.supabase.co/functions/v1/api/health'), 'GET /health')
  assert.equal(fixtureKey('GET', 'https://x.supabase.co/rest/v1/reports'), null)
})

test('every word in every fixture, values and keys, is the code\'s own or synthetic', () => {
  const allowed = allowedTokens(ROOT)
  const all = fixtures()
  assert.ok(all.some((x) => x.f === '_shell.json') && all.length >= 3, `fixtures: ${all.map((x) => x.f).join(', ')}`)
  for (const { f, json } of all) assert.deepEqual(unknownTokens(json, allowed).slice(0, 10), [], `${f}: words that are neither code nor synthetic`)
})

test('ids, addresses and hosts are made up', () => {
  for (const { f, text } of fixtures()) {
    const ids = text.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g) ?? []
    assert.deepEqual(ids.filter((u) => !u.startsWith('00000000-0000-4000-8000-')), [], `${f}: real-looking ids`)
    const emails = text.match(/[a-z0-9._+-]+@[a-z0-9-]+\.[a-z]{2,}/gi) ?? []
    assert.deepEqual(emails.filter((e) => !e.endsWith('@example.test')), [], `${f}: addresses outside example.test`)
    const hosts = text.match(/https?:\/\/[a-z0-9.-]+/gi) ?? []
    assert.deepEqual([...new Set(hosts)].filter((h) => !/^https?:\/\/([a-z0-9-]+\.)*example\.test$/i.test(h)), [], `${f}: hosts outside example.test`)
  }
})

// Negative cases: a fixture that held a real-looking value fails. The values here are made up.
test('fails on a planted name, a planted map key and a planted org slug', () => {
  const allowed = allowedTokens(ROOT)
  const shell = JSON.parse(readFileSync(join(FIX, '_shell.json'), 'utf8'))
  const planted = structuredClone(shell)
  const projects = planted['GET /v1/admin/projects']?.data?.projects
  assert.ok(Array.isArray(projects) && projects.length > 0, 'the shell has a projects list')
  projects[0].name = 'Quillberry Fenwick'
  assert.deepEqual(unknownTokens(planted, allowed).map((u) => u.token).sort(), ['fenwick', 'quillberry'])
  const keyed = { byProject: { 'zorvath-app': { reports: 3 } } }
  assert.deepEqual(unknownTokens(keyed, allowed).map((u) => u.token), ['zorvath'])
  assert.deepEqual(unknownTokens({ sentry_org_slug: 'brindlewick' }, allowed).map((u) => u.token), ['brindlewick'])
})
