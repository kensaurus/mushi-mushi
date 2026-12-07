/**
 * check-disclosure-defaults (IA guard C2) reads the real console (hundreds of files), finds a
 * planted open-by-default form and code block, leaves closed and controlled-closed ones alone,
 * and flags a ratchet line that no longer applies.
 */
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkDisclosureDefaults, KNOWN, scanFile } from './check-disclosure-defaults.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

test('reads the real console', () => {
  const r = checkDisclosureDefaults(ROOT)
  assert.ok(r.files > 500, `read ${r.files} files`)
  assert.deepEqual(r.stale, [])
})

test('flags an open details holding a form, and a defaultOpen panel holding code', () => {
  const src = `
export function A() {
  return (<>
    <details open><summary>Meant to be this way?</summary><Textarea value={x} /></details>
    <Details summary="Proposed migration" defaultOpen>{ok && <pre className="x">{sql}</pre>}</Details>
  </>)
}`
  const v = scanFile(src)
  assert.deepEqual(v.map((x) => [x.tag, x.holds]), [['details', ['Textarea']], ['Details', ['pre']]])
})

test('finds a form in a component the open panel renders from the same file', () => {
  const src = `
function AcceptForm() { return <form><input name="why" /></form> }
export function B() { return <details open={true}><summary>s</summary><AcceptForm /></details> }`
  assert.deepEqual(scanFile(src).map((x) => x.holds), [['form', 'input']])
})

test('a CodeBlock opened by default is open code', () => {
  assert.deepEqual(scanFile('export function D() { return <CodeBlock title="View SQL" code={sql} defaultOpen /> }').map((x) => x.holds), [['CodeBlock']])
})

test('leaves closed, explicitly closed and controlled-closed disclosures alone', () => {
  const src = `
export function C() {
  const [o, setO] = useState(false)
  return (<>
    <details><summary>s</summary><input /></details>
    <Details summary="s" defaultOpen={false}><pre>{a}</pre></Details>
    <details open={o} onToggle={(e) => setO(e.currentTarget.open)}><summary>s</summary><input /></details>
    <details open><summary>Read me</summary><p>text only</p></details>
  </>)
}`
  assert.deepEqual(scanFile(src), [])
})

test('a ratchet line whose file got better is stale', () => {
  const known = new Map([...KNOWN, ['apps/admin/src/pages/SettingsPage.tsx', { count: 2, reason: 'planted' }]])
  assert.ok(checkDisclosureDefaults(ROOT, known).stale.includes('apps/admin/src/pages/SettingsPage.tsx'))
})
