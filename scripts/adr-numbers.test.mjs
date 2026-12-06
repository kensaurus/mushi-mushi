/**
 * FILE: scripts/adr-numbers.test.mjs
 * PURPOSE: Two ADRs must never share a number, and docs/adr/INDEX.md lists each ADR once.
 *
 * Two branches written in parallel each took the next free number: on 2026-12-06 master gained
 * 0126 (a project's name can follow its store listing) while release 8 carried another 0126, and
 * the index had carried 0124 twice. A shared number makes "ADR 0126" ambiguous in code comments and
 * in decisions that cite it. Same pattern as migration-versions.test.mjs.
 */
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const ADR_DIR = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'docs', 'adr')

/** Numbers used by more than one ADR file in `names`, with those files. */
export function duplicateAdrNumbers(names) {
  const byNumber = new Map()
  for (const n of names.filter((f) => /^\d{4}-.+\.md$/.test(f))) {
    byNumber.set(n.slice(0, 4), [...(byNumber.get(n.slice(0, 4)) ?? []), n])
  }
  return [...byNumber].filter(([, files]) => files.length > 1).map(([v, files]) => `${v}: ${files.join(', ')}`)
}

/** The ADR file each INDEX.md table row links to, in order (a row is `| [NNNN](file.md) | ...`). */
export function indexRowFiles(indexText) {
  return [...indexText.matchAll(/^\| \[(\d{4})\]\((\d{4}-[^)]+\.md)\)/gm)].map((m) => ({ number: m[1], file: m[2] }))
}

test('duplicateAdrNumbers finds a shared number and nothing else', () => {
  assert.deepEqual(duplicateAdrNumbers(['0126-a.md', '0126-b.md', '0127-c.md', 'INDEX.md']), ['0126: 0126-a.md, 0126-b.md'])
  assert.deepEqual(duplicateAdrNumbers(['0126-a.md', '0127-c.md']), [])
})

test('indexRowFiles reads the number and the file of each row', () => {
  const rows = indexRowFiles('| ADR | Title |\n|---|---|\n| [0124](0124-x.md) | X |\n| [0125](0125-y.md) | Y |\n')
  assert.deepEqual(rows, [{ number: '0124', file: '0124-x.md' }, { number: '0125', file: '0125-y.md' }])
})

test('every ADR in docs/adr has its own number', () => {
  const names = readdirSync(ADR_DIR)
  assert.ok(names.some((n) => /^\d{4}-.+\.md$/.test(n)), 'no ADRs found')
  assert.deepEqual(duplicateAdrNumbers(names), [], 'give one of them the next free number (file name, title, INDEX row)')
})

test('INDEX.md lists each ADR file exactly once, under its own number', () => {
  const adrs = readdirSync(ADR_DIR).filter((n) => /^\d{4}-.+\.md$/.test(n))
  const rows = indexRowFiles(readFileSync(join(ADR_DIR, 'INDEX.md'), 'utf8'))
  const files = rows.map((r) => r.file)
  assert.deepEqual(files.filter((f, i) => files.indexOf(f) !== i), [], 'an ADR is listed twice')
  for (const r of rows) assert.equal(r.file.slice(0, 4), r.number, `row ${r.number} links ${r.file}`)
  assert.deepEqual(adrs.filter((f) => !files.includes(f)), [], 'an ADR has no INDEX row')
  assert.deepEqual(files.filter((f) => !adrs.includes(f)), [], 'an INDEX row links a missing file')
})
