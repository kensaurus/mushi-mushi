import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pageProblems, renderComparison, unsupportedNumbers } from './gen-readme-comparison.mjs'

const comparison = (text, basis) => ({ columns: ['A'], rows: [{ label: 'Free plan', cells: [{ text, basis }] }], pickInstead: [] })
const page = { src: 'github-readme', maxLines: 3, maxBytes: 1000 }

test('a number the checked fact does not have is refused', () => {
  assert.deepEqual(unsupportedNumbers(comparison('5k errors', '$0, 5k errors, one user')), [])
  assert.equal(unsupportedNumbers(comparison('50k errors', '$0, 5k errors, one user')).length, 1)
  assert.equal(unsupportedNumbers(comparison('$4 a month', '$40 a month')).length, 1)
})

test('a fact change changes the table, so --check fails until it is regenerated', () => {
  const dates = { main: '2026-10-29', sentry: '2026-12-20', agency: '2026-11-11' }
  assert.notEqual(renderComparison(comparison('x', ''), dates, 's'), renderComparison(comparison('y', ''), dates, 's'))
  assert.match(renderComparison(comparison('x', ''), dates, 's'), /Sentry: 2026-12-20/)
})

test('line budget, alt text and the ?src= tag are enforced', () => {
  assert.deepEqual(pageProblems('<img src="a" alt="b">\n[d](https://kensaur.us/mushi-mushi/docs?src=github-readme)\n', page), [])
  assert.equal(pageProblems('a\nb\nc\nd\n', page).length, 1)
  assert.equal(pageProblems('<img src="a" alt="">', page).length, 1)
  assert.equal(pageProblems('[d](https://kensaur.us/mushi-mushi/docs/check)', page).length, 1)
})
