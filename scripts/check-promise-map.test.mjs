/**
 * check-promise-map passes on the real map and fails on a missing promise, an empty Metric, a
 * moved file, an unknown ADR, and a new ADR that names no promise (ADR 0131).
 */
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { adrsWithoutPromise, checkPromiseMap, citedPaths } from './check-promise-map.mjs'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const MAP = readFileSync(join(ROOT, 'docs', 'experience', 'promise-map.md'), 'utf8')
const ADRS = readdirSync(join(ROOT, 'docs', 'adr')).filter((f) => /^\d{4}-.+\.md$/.test(f))
const real = { pathExists: (p) => existsSync(join(ROOT, p)), adrFiles: ADRS }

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
