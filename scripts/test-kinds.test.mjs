// Tests for scripts/lib/test-kinds.mjs (behaviour tests vs structural checks) and the README
// rule in scripts/lib/docs-stats.mjs that keeps a test count from being one sum.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { classifyTestFile } from './lib/test-kinds.mjs'
import { scanReadmeClaims } from './lib/docs-stats.mjs'

test('a test that only runs code is a behaviour test', () => {
  const src = "import { add } from './add'\nit('adds', () => { expect(add(1, 2)).toBe(3) })\ntest('again', async () => {})\n"
  assert.deepEqual(classifyTestFile(src, 'a.test.ts'), { behaviour: 2, structural: 0 })
})

test('a test that reads a source file is a structural check', () => {
  const src = "import { readFileSync } from 'node:fs'\nit('has auth', () => { expect(readFileSync('routes.ts', 'utf8')).toMatch(/jwtAuth/) })\n"
  assert.deepEqual(classifyTestFile(src, 'a.test.ts'), { behaviour: 0, structural: 1 })
})

test('reading through a top-level value or helper counts too, to any depth', () => {
  const src = [
    "import { readFileSync } from 'node:fs'",
    "const SRC = readFileSync('x.ts', 'utf8')",
    "function body(name) { return SRC.split(name)[1] }",
    "function route(name) { return body(name).trim() }",
    "it('route has auth', () => { expect(route('get')).toContain('jwtAuth') })",
    "it('runs', () => { expect(1 + 1).toBe(2) })",
  ].join('\n')
  assert.deepEqual(classifyTestFile(src, 'a.test.ts'), { behaviour: 1, structural: 1 })
})

test('a value filled in beforeAll from a file read makes its tests structural', () => {
  const src = "let text = ''\nbeforeAll(() => { text = readFileSync('a.sql', 'utf8') })\nit('has a policy', () => { expect(text).toContain('POLICY') })\n"
  assert.deepEqual(classifyTestFile(src, 'a.test.ts'), { behaviour: 0, structural: 1 })
})

test('a Vite ?raw import is a file read', () => {
  const src = "import css from './tokens.css?raw'\nit('has the token', () => { expect(css).toContain('--accent') })\n"
  assert.deepEqual(classifyTestFile(src, 'a.test.tsx'), { behaviour: 0, structural: 1 })
})

test('each, skip, only and Deno.test are tests; a test inside a describe counts once', () => {
  const src = [
    "describe('x', () => {",
    "  it.each([1, 2])('n %i', (n) => { expect(n).toBeGreaterThan(0) })",
    "  it.skip('later', () => {})",
    "  test.only('now', () => {})",
    "})",
    "Deno.test('deno', () => {})",
  ].join('\n')
  assert.deepEqual(classifyTestFile(src, 'a.test.ts'), { behaviour: 4, structural: 0 })
})

test('docs-stats refuses a README test count that is one sum, and accepts the two numbers', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'test-kinds-'))
  const stats = { integrations: {}, server: {}, monorepo: {}, tests: {} }
  try {
    writeFileSync(path.join(root, 'README.md'), 'Backed by 26,212 tests.\n')
    assert.ok(scanReadmeClaims(root, stats).some((f) => f.includes('behaviour tests and structural checks')))
    writeFileSync(path.join(root, 'README.md'), 'Backed by 23,212 behaviour tests and 3,000 structural checks.\n')
    assert.ok(!scanReadmeClaims(root, stats).some((f) => f.includes('behaviour tests and structural checks')))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
