/**
 * check-first-load: an open details panel, a code block over 20 lines, or a
 * setup form outside Settings or a drawer fails. Security and Screens pass.
 */
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkFirstLoad, scanLongCode, scanOpen, scoredGroupsStartClosed } from './check-first-load.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

// mushi-report: 24622a75-10f5-44b0-b14b-3490d99012d6
test('Security and Screens start closed: no open panel, no code over 20 lines, no setup form', () => {
  const r = checkFirstLoad(ROOT)
  assert.deepEqual(r.violations, [])
  assert.deepEqual(r.stale, [])
})

test('flags an open details panel and a defaultOpen panel', () => {
  const src = `
export function A() {
  return (<>
    <details open><summary>Setup</summary><p>Shown on first load.</p></details>
    <Details summary="Guide" defaultOpen>{body}</Details>
    <details><summary>Closed</summary><p>Hidden.</p></details>
    <Details summary="Closed" defaultOpen={false}><p>Hidden.</p></Details>
  </>)
}`
  assert.deepEqual(scanOpen(src).map((x) => x.kind), ['details', 'Details'])
})

test('flags a code block over 20 lines and leaves a short one', () => {
  const long = Array.from({ length: 21 }, (_, i) => `line ${i}`).join('\n')
  assert.equal(scanLongCode(`export function A(){ return <pre>{\`${long}\`}</pre> }`).length, 1)
  assert.deepEqual(scanLongCode('export function B(){ return <pre>{`one\ntwo`}</pre> }'), [])
})

test('a scored Screens group that renders as an open section fails the rule', () => {
  const openSection = `
    open={filter === g.id || groupHolds(g.items, focusKey, focusFinding) || opened[g.id] === true || !g.collapsed}
    if (!g.collapsed) { return <section>{body}</section> }
    return <details open={open}>{body}</details>
  `
  assert.equal(scoredGroupsStartClosed(openSection), false)
  const closed = `
    open={filter === g.id || groupHolds(g.items, focusKey, focusFinding) || opened[g.id] === true}
    const picture = layout === 'tiles' && !g.collapsed
    return <details open={open}>{body}</details>
  `
  assert.equal(scoredGroupsStartClosed(closed), true)
})
