/** check-named-imports: a wrong name goes red, what is really exported does not, and the repo is clean. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkNamedImports, missingImports } from './check-named-imports.mjs'

const wrong = (files) => missingImports(Object.keys(files), (f) => files[f]).missing.map((m) => `${m.file}: ${m.name}`)

test('a name the other file does not export goes red', () => {
  // As it was on 2026-12-25: the test ran on `undefined` and passed.
  const gate = 'export const QUALITY_POLICY_DEFAULTS = {}\nconst DEFAULT_QUALITY_POLICY = 1\n'
  assert.deepEqual(wrong({ 'a/gate.ts': gate, 'a/t/x.test.ts': "import { DEFAULT_QUALITY_POLICY } from '../gate.ts'\n" }), ['a/t/x.test.ts: DEFAULT_QUALITY_POLICY'])
  assert.deepEqual(wrong({ 'a/gate.ts': gate, 'a/x.ts': "import {\n  QUALITY_POLICY_DEFAULTS,\n  type Gone, // a note\n} from './gate'\n" }), ['a/x.ts: Gone'])
  assert.deepEqual(wrong({ 'a/gate.ts': gate, 'a/index.ts': "export { gone as fine } from './gate'\n" }), ['a/index.ts: gone'])
})

test('every way to export a name is read', () => {
  const lib = 'export const a = 1\nexport async function b() {}\nexport default class C {}\nexport type D = 1\nexport interface E {}\nconst f = 1\nexport { f as g, type H }\nexport abstract class I {}\n'
  assert.deepEqual(wrong({ 'x/lib.ts': lib, 'x/all.ts': "export * from './lib.js'\nexport * as whole from './lib'\n", 'x/use.ts': "import C, { a, b, type D, E, g as z, H, I, whole, default as X } from './all.js'\n" }), [])
})

test('names it cannot read are let through, and a circle ends', () => {
  assert.deepEqual(wrong({ 'x/a.ts': "export * from 'zod'\n", 'x/b.ts': 'export const { one, two } = make()\n', 'x/use.ts': "import { z } from './a'\nimport { one } from './b'\nimport { q } from './not-in-git'\nimport { r } from 'zod'\n" }), [])
  assert.deepEqual(wrong({ 'x/a.ts': "export * from './b'\nexport const a = 1\n", 'x/b.ts': "export * from './a'\nexport const b = 1\n", 'x/use.ts': "import { a, b } from './b'\nimport { a as c, no } from './a'\n" }), ['x/use.ts: no'])
})

test('the repo imports only names that exist, and every exception still occurs', () => {
  const now = checkNamedImports()
  assert.ok(now.checked > 40_000, `${now.checked} names read`)
  assert.deepEqual(now.missing, [])
  assert.deepEqual(now.unused, [])
})
