/**
 * run-sys1: the request carries one choice question over every code plus `unlisted` and denies
 * data collection; decide() turns an answer into a label score.mjs can count (ADR 0131).
 * That the question equals the server's is checked in packages/server system-one.test.ts.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { buildRequest, CODES, decide, MODEL, QUESTION, QUESTION_ID, UNLISTED } from './run-sys1.mjs'

const SCRIPT = fileURLToPath(new URL('./run-sys1.mjs', import.meta.url))

test('buildRequest: one choice question, every code plus unlisted, privacy on', () => {
  const body = buildRequest({ no: 1, app: 'example-notes', summary: 'Save shows Saved but the note is gone' })
  assert.equal(body.model, MODEL)
  assert.deepEqual(body.state, { app: 'example-notes', description: 'Save shows Saved but the note is gone' })
  assert.deepEqual(Object.keys(body.questions), [QUESTION_ID])
  assert.equal(body.questions[QUESTION_ID].type, 'choice')
  assert.deepEqual(Object.keys(QUESTION.criteria), [...CODES, UNLISTED])
  assert.deepEqual(body.provider, { data_collection: 'deny' })
})

test('decide: a listed choice keeps its own probability as confidence', () => {
  const d = decide({ [QUESTION_ID]: { type: 'choice', choice: 'mis', confidence: 0.9, probabilities: { mis: 0.8, reg: 0.15, unlisted: 0.05 } } })
  assert.deepEqual(d, { primary: 'mis', choice: 'mis', p_top: 0.8, p_unlisted: 0.05, novel: false, probabilities: { mis: 0.8, reg: 0.15, unlisted: 0.05 } })
})

test('decide: unlisted is scored as the most likely listed code and marked novel', () => {
  const d = decide({ [QUESTION_ID]: { type: 'choice', choice: 'unlisted', probabilities: { unlisted: 0.5, exp: 0.3, body: 0.2 } } })
  assert.equal(d.primary, 'exp')
  assert.equal(d.novel, true)
  assert.equal(d.p_top, 0.5)
})

test('decide: refusal, no answer and unknown options give null or are dropped', () => {
  assert.equal(decide({ [QUESTION_ID]: { type: 'refusal' } }), null)
  assert.equal(decide({}), null)
  assert.equal(decide(undefined), null)
  const d = decide({ [QUESTION_ID]: { type: 'choice', choice: 'banana', probabilities: { banana: 0.9, ack: 0.1 } } })
  assert.equal(d.primary, 'ack')
  assert.equal(d.choice, null)
  assert.deepEqual(d.probabilities, { ack: 0.1 })
})

test('decide: probabilities are rounded and clamped, keys are only our own option names', () => {
  const probs = JSON.parse('{"mis": 1.7, "reg": 0.123456, "body": -0.2, "__proto__": 0.5, "constructor": 0.4}')
  const d = decide({ [QUESTION_ID]: { type: 'choice', choice: 'mis', probabilities: probs } })
  assert.deepEqual(d.probabilities, { reg: 0.1235, mis: 1, body: 0 })
  assert.equal(d.p_top, 1)
  assert.ok(Object.keys(d.probabilities).every((k) => [...CODES, UNLISTED].includes(k)))
})

/** Run the script in a temp kit with a dummy key; it must stop before any network call. */
function runInKit(setup) {
  const kit = mkdtempSync(join(tmpdir(), 'run-sys1-'))
  try {
    mkdirSync(join(kit, 'samples'), { recursive: true })
    writeFileSync(join(kit, 'samples', 'one.json'), JSON.stringify({ items: [{ no: 1, app: 'a', summary: 's' }] }))
    mkdirSync(join(kit, 'labels', 'probs'), { recursive: true })
    setup(kit)
    const r = spawnSync(process.execPath, [SCRIPT, '--kit', kit, '--samples', 'samples/one.json', '--rater', 'r'], {
      env: { ...process.env, OPENROUTER_API_KEY: 'dummy-not-used' },
      encoding: 'utf8',
      timeout: 20_000,
    })
    return { r, kit, exists: (p) => existsSync(join(kit, p)) }
  } catch (e) {
    rmSync(kit, { recursive: true, force: true })
    throw e
  }
}

test('main: an existing label file is skipped without a call, and nothing else is created', () => {
  const { r, kit, exists } = runInKit((k) => writeFileSync(join(k, 'labels', 'r__run1.json'), '{"kept":true}'))
  try {
    assert.equal(r.status, 0)
    assert.match(r.stdout, /skip r: its label or probs file exists/)
    assert.equal(exists('labels/probs/r.json'), false)
  } finally {
    rmSync(kit, { recursive: true, force: true })
  }
})

test('main: an existing probs file is skipped too, and the label file it reserved is removed', () => {
  const { r, kit, exists } = runInKit((k) => writeFileSync(join(k, 'labels', 'probs', 'r.json'), '{}'))
  try {
    assert.equal(r.status, 0)
    assert.match(r.stdout, /skip r:/)
    assert.equal(exists('labels/r__run1.json'), false)
    assert.equal(exists('labels/raw'), false)
  } finally {
    rmSync(kit, { recursive: true, force: true })
  }
})
