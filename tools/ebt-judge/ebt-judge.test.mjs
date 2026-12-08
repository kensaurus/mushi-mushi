/**
 * ebt-judge: the runner keeps only valid codes and every item once, shuffles deterministically, and
 * the scorer's κ values match hand-worked cases (ADR 0131, docs/experience/validation.md).
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { extractJson, shuffled, validate } from './run.mjs'
import { cohen, consensus, fleiss, krippendorff } from './score.mjs'

test('validate drops bad codes, duplicates and same-as-primary secondaries, and reports missing items', () => {
  const { labels, problems } = validate({ labels: [
    { no: 1, primary: 'MIS', secondary: 'mis' },
    { no: 1, primary: 'reg' },
    { no: 2, primary: 'broken' },
    { no: 3, primary: 'body', secondary: 'nonsense' },
    { no: 9, primary: 'ack' },
  ] }, new Set([1, 2, 3, 4]))
  assert.deepEqual(labels.map((l) => [l.no, l.primary, l.secondary]), [[1, 'mis', null], [3, 'body', null]])
  assert.ok(problems.some((p) => p.includes('duplicate no 1')))
  assert.ok(problems.some((p) => p.includes('primary is not a known code')))
  assert.ok(problems.some((p) => p.includes('unknown item number')))
  assert.ok(problems.some((p) => p.includes('missing items: 2,4')))
})

test('shuffle is deterministic per seed and keeps every item', () => {
  const items = Array.from({ length: 20 }, (_, i) => i)
  assert.deepEqual(shuffled(items, 'ebt-1'), shuffled(items, 'ebt-1'))
  assert.notDeepEqual(shuffled(items, 'ebt-1'), shuffled(items, 'ebt-2'))
  assert.deepEqual([...shuffled(items, 'ebt-2')].sort((a, b) => a - b), items)
})

test('extractJson reads fenced or bare JSON', () => {
  assert.deepEqual(extractJson('```json\n{"labels":[]}\n```'), { labels: [] })
  assert.deepEqual(extractJson('Here: {"labels":[{"no":1}]} done'), { labels: [{ no: 1 }] })
  assert.equal(extractJson('no json'), null)
})

test('kappas: perfect agreement is 1, chance-level is about 0', () => {
  assert.equal(cohen({ 1: 'a', 2: 'b', 3: 'a' }, { 1: 'a', 2: 'b', 3: 'a' }), 1)
  assert.equal(fleiss({ 1: ['a', 'a', 'a'], 2: ['b', 'b', 'b'] }), 1)
  assert.equal(krippendorff({ 1: ['a', 'a'], 2: ['b', 'b'] }), 1)
  // Two raters, 4 items, agree on half with balanced marginals: kappa 0.
  assert.equal(cohen({ 1: 'a', 2: 'a', 3: 'b', 4: 'b' }, { 1: 'a', 2: 'b', 3: 'a', 4: 'b' }), 0)
})

test('consensus needs a strict majority', () => {
  assert.deepEqual(consensus({ 1: ['a', 'a', 'b'], 2: ['a', 'b'], 3: ['a', 'b', 'c', 'a'] }), { 1: 'a', 2: null, 3: null })
})
