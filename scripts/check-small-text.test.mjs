/**
 * check-small-text (console review 2026-12-18): the 12 px ratchet reads the real console, never lets a
 * file rise or a new file start above 0, and only ever lowers its baseline.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { BASELINE_PATH, compareSmallText, nextBaseline, scanSmallText, smallTextCount } from './check-small-text.mjs'

test('the real console is at or under its baseline', () => {
  const now = scanSmallText()
  assert.ok(Object.keys(now).length > 100)
  assert.deepEqual(compareSmallText(now, JSON.parse(readFileSync(BASELINE_PATH, 'utf8'))), [])
})

test('counts both 12 px steps, not 14 px or a lookalike', () => {
  assert.equal(smallTextCount('<p className="text-2xs text-fg">a</p><span className="text-3xs">b</span><i className="text-xs" />'), 2)
  assert.equal(smallTextCount('text-2xsx sm:text-2xs'), 1)
})

test('a rise, or a new file above 0, fails; a fall passes', () => {
  assert.deepEqual(compareSmallText({ 'a.tsx': 3, 'b.tsx': 1 }, { 'a.tsx': 2 }), [{ file: 'a.tsx', now: 3, allowed: 2 }, { file: 'b.tsx', now: 1, allowed: 0 }])
  assert.deepEqual(compareSmallText({ 'a.tsx': 1 }, { 'a.tsx': 2 }), [])
})

test('--write lowers and drops, never raises, and adds new files only on the first write', () => {
  assert.deepEqual(nextBaseline({ 'a.tsx': 1, 'b.tsx': 9, 'n.tsx': 4 }, { 'a.tsx': 2, 'b.tsx': 3, 'c.tsx': 5 }), { 'a.tsx': 1, 'b.tsx': 3 })
  assert.deepEqual(nextBaseline({ 'n.tsx': 4 }, {}, { addNew: true }), { 'n.tsx': 4 })
})
