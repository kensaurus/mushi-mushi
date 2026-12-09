/**
 * ebt-judge: the runner keeps only valid codes and every item once, shuffles deterministically, and
 * the scorer's κ values match hand-worked cases (ADR 0131, docs/experience/validation.md).
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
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

test('--input sends only the chosen input, never the expected label, and fails loudly when an item lacks it', async () => {
  const { buildPrompt, itemForRater } = await import('./run.mjs')
  const { readFileSync } = await import('node:fs')
  const synthetic = JSON.parse(readFileSync(new URL('./samples/synthetic-ack-con-dup-hab.json', import.meta.url), 'utf8'))
  const it = synthetic.items[0]
  assert.deepEqual(Object.keys(itemForRater(it)), ['no', 'app', 'summary'])
  assert.deepEqual(Object.keys(itemForRater(it, 'raw')), ['no', 'app', 'report'])
  const x = itemForRater({ ...it, extract: { ...it.extract, feeling: 'nothing_happened', secret: 'x' } }, 'extract')
  assert.deepEqual(x.extract, { ...it.extract, what_happened: 'nothing happened' })
  for (const input of ['summary', 'extract', 'raw']) {
    const prompt = buildPrompt('RUBRIC', synthetic.items, input)
    assert.ok(!prompt.includes('"expected":"ack"'), `${input}: the label must never reach a rater`)
  }
  assert.match(buildPrompt('RUBRIC', [it], 'extract'), /structured extract/)
  assert.throws(() => itemForRater({ no: 9, app: 'a', summary: 's' }, 'extract'), /no extract/)
  assert.throws(() => itemForRater({ no: 9, app: 'a', summary: 's' }, 'raw'), /no raw text/)
  assert.throws(() => itemForRater(it, 'html'), /--input must be/)
})

test('the synthetic sample covers ack, con, dup and hab, 4 to 6 items each, and is marked synthetic', async () => {
  const { readFileSync } = await import('node:fs')
  const s = JSON.parse(readFileSync(new URL('./samples/synthetic-ack-con-dup-hab.json', import.meta.url), 'utf8'))
  assert.equal(s.synthetic, true)
  assert.equal(s.items.length, 20)
  const by = {}
  for (const i of s.items) by[i.expected] = (by[i.expected] ?? 0) + 1
  assert.deepEqual(Object.keys(by).sort(), ['ack', 'con', 'dup', 'hab'])
  for (const n of Object.values(by)) assert.ok(n >= 4 && n <= 6)
  assert.deepEqual(new Set(s.items.map((i) => i.no)).size, 20)
  for (const i of s.items) assert.match(i.app, /^example-/)
})

test('every rater request asks for providers that keep and train on no data (ADR 0096)', () => {
  const src = readFileSync(new URL('./run.mjs', import.meta.url), 'utf8')
  const body = src.slice(src.indexOf('async function complete('), src.indexOf('if (res.ok)'))
  assert.match(body, /provider: \{ data_collection: 'deny' \}/)
})
