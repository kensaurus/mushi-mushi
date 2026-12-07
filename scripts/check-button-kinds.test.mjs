/**
 * check-button-kinds (ADR 0130) reads the real console, finds a planted Btn with no kind and a link
 * dressed as an action, ignores comments and nested elements, and leaves the r14 screens alone.
 */
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkButtonKinds, HELD, KNOWN, scanFile } from './check-button-kinds.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

test('the real console passes', () => {
  const r = checkButtonKinds(ROOT)
  assert.ok(r.files > 500, `read ${r.files} files`)
  assert.deepEqual(r.violations, [])
})

test('a Btn needs a kind or an intent of its own', () => {
  const src = `
// <Btn> in a comment
<Btn variant="ghost" onClick={() => go()}>Refresh</Btn>
<Btn kind="bring" glyph="refresh">Refresh</Btn>
<Btn intent="fix">Fix</Btn>
<Btn leadingIcon={<Icon kind="x" />}>Plain</Btn>`
  assert.deepEqual(scanFile(src), { plain: [3, 6], wrong: [], danger: [] })
})

test('a link only opens something, and a kind must exist', () => {
  assert.equal(scanFile('<Btn kind="send" to="/fixes">Merge</Btn>').wrong.length, 1)
  assert.equal(scanFile('<Btn kind="merge">Merge</Btn>').wrong.length, 1)
  assert.deepEqual(scanFile('<Btn kind="open" to="/fixes">Open fixes</Btn>').wrong, [])
})

test('a handler that opens another site says external', () => {
  assert.equal(scanFile('<Btn kind="open" onClick={() => window.open(url)}>Open guide</Btn>').wrong.length, 1)
  assert.deepEqual(scanFile('<Btn kind="open" external onClick={() => window.open(url)}>Open guide</Btn>').wrong, [])
  assert.deepEqual(scanFile('<Btn kind="open" href="https://stripe.com">Portal</Btn>').wrong, [])
  assert.deepEqual(scanFile("<Btn kind=\"open\" onClick={() => window.open(url, '_self')}>Open again</Btn>").wrong, [])
})

test('a danger dialog names its confirmKind', () => {
  assert.deepEqual(scanFile('<ConfirmDialog tone="danger" confirmLabel="Retry 7" />').danger, [1])
  assert.deepEqual(scanFile("<ConfirmDialog tone={bad ? 'danger' : 'default'} />").danger, [1])
  assert.deepEqual(scanFile('<ConfirmDialog tone="danger" confirmKind="fix" />').danger, [])
  assert.deepEqual(scanFile('<ConfirmDialog title="Save?" />').danger, [])
})

test('a file over its count fails, one under it is only a note, and held screens never fail', () => {
  const [file, count] = [...KNOWN][0]
  assert.ok(checkButtonKinds(ROOT, new Map([...KNOWN, [file, count - 1]])).violations.some((v) => v.includes(file)))
  const loose = checkButtonKinds(ROOT, new Map([...KNOWN, [file, count + 1]]))
  assert.deepEqual(loose.violations, [])
  assert.ok(loose.lower.some((l) => l.includes(file)))
  // Nothing is held since Screens got its kinds (r16). A held path still turns its failures into "waiting".
  assert.equal(checkButtonKinds(ROOT).waiting, 0)
  const unlisted = new Map([...KNOWN].filter(([f]) => f !== file))
  assert.ok(checkButtonKinds(ROOT, unlisted, HELD).violations.some((v) => v.includes(file)))
  const held = checkButtonKinds(ROOT, unlisted, [file])
  assert.ok(held.waiting > 0)
  assert.ok(!held.violations.some((v) => v.includes(file)))
})
