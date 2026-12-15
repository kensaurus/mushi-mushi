// check-prose-budget.mjs: body text over MAX_WORDS is a finding, tooltips and allowed places are
// not, and the baseline can only shrink (owner, 2026-12-15: "text walls").
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compare, findingsIn, MAX_WORDS, shrinkBaseline } from './check-prose-budget.mjs'

const long = Array.from({ length: MAX_WORDS + 4 }, (_, i) => `word${i}`).join(' ')
const short = 'Merge off · Draft'

test('a long paragraph in JSX is a finding; a short one is not', () => {
  assert.equal(findingsIn(`export const A = () => <p>${long}</p>`).length, 1)
  assert.equal(findingsIn(`export const A = () => <p>${short}</p>`).length, 0)
})

test('a literal or template given to a body-text prop counts; a tooltip prop does not', () => {
  assert.equal(findingsIn(`export const A = () => <Banner subtitle="${long}" />`).length, 1)
  assert.equal(findingsIn(`export const A = () => <Banner subtitle={\`${long} \${n}\`} />`).length, 1)
  assert.equal(findingsIn(`export const A = () => <span title="${long}">x</span>`).length, 0)
  assert.equal(findingsIn(`export const A = () => <InfoHint content="${long}" />`).length, 0)
})

test('help, empty states and closed details are allowed places', () => {
  assert.equal(findingsIn(`export const A = () => <EmptyState description="${long}" />`).length, 0)
  assert.equal(findingsIn(`export const A = () => <details><summary>More</summary><p>${long}</p></details>`).length, 0)
  assert.equal(findingsIn(`export const A = () => <PageHelp><p>${long}</p></PageHelp>`).length, 0)
  // A HelpNote's body is read on request, but its `lead` stays on screen: it counts (text walls round 5).
  assert.equal(findingsIn(`export const A = () => <HelpNote lead="${long}">x</HelpNote>`).length, 1)
  assert.equal(findingsIn(`export const A = () => <HelpNote lead={<span>${long}</span>}>x</HelpNote>`).length, 1)
  assert.equal(findingsIn(`export const A = () => <HelpNote lead="Short line.">${long}</HelpNote>`).length, 0)
})

test('dynamic children are one word each, so data never trips it', () => {
  assert.equal(findingsIn('export const A = () => <p>{a} {b} {c} {d}</p>').length, 0)
})

test('a file over its baseline, or a new file, fails; a smaller one only shrinks', () => {
  const found = new Map([['a.tsx', [{}, {}]], ['b.tsx', [{}]], ['c.tsx', [{}]]])
  const { over, shrunk } = compare(found, { 'a.tsx': 1, 'b.tsx': 3, 'd.tsx': 2 })
  assert.deepEqual(over.map((o) => o.file).sort(), ['a.tsx', 'c.tsx'])
  assert.deepEqual(shrunk.map((s) => s.file).sort(), ['b.tsx', 'd.tsx'])
})

test('--update never raises a count and never adds a file', () => {
  const found = new Map([['a.tsx', [{}, {}, {}]], ['b.tsx', [{}]], ['new.tsx', [{}]]])
  assert.deepEqual(shrinkBaseline(found, { 'a.tsx': 2, 'b.tsx': 4, 'gone.tsx': 1 }), { 'a.tsx': 2, 'b.tsx': 1 })
})

test('a string description on SettingsList is its (i) tooltip, not body text', () => {
  assert.equal(findingsIn(`export const A = () => <SettingsList title="T" description="${long}"><p>x</p></SettingsList>`).length, 0)
  assert.equal(findingsIn(`export const A = () => <Section description="${long}" />`).length, 1)
})

test('a layout element with no words of its own is not prose, however many children it has', () => {
  const kids = Array.from({ length: 30 }, (_, i) => `{x${i}}<Card${i} />`).join('\n')
  assert.equal(findingsIn(`export const A = () => <div>\n${kids}\n</div>`).length, 0)
  // A real sentence with values in it still counts.
  assert.equal(findingsIn(`export const A = () => <p>${long} {n} more</p>`).length, 1)
})
