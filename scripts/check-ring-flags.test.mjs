/**
 * check-ring-flags: release flags (ADR 0122) are short-lived; an overdue one fails CI.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { docProblems, entryCount, FLAGS_FILE, flagProblems, OPERATOR_DOC, OPERATOR_FILE, operatorProblems, parseFlags, parseOperatorFlags } from './check-ring-flags.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const flag = (over = {}) => ({ name: 'pairwise_screen_hold', stage: 'ring0', added: '2026-12-06', removeBy: '2026-12-31', ...over })

describe('parseFlags', () => {
  it('reads every flag of the real registry, however many there are', () => {
    const text = readFileSync(join(ROOT, FLAGS_FILE), 'utf8').replace(/\r\n/g, '\n')
    const flags = parseFlags(text)
    assert.equal(flags.length, entryCount(text, 'RELEASE_FLAGS'))
    for (const f of flags) assert.match(f.removeBy, /^\d{4}-\d{2}-\d{2}$/)
  })

  it('an entry it cannot read shows as a difference in the count', () => {
    const text = "export const RELEASE_FLAGS = [\n  {\n    name: 'no_date',\n    stage: 'ring0',\n  },\n]\n"
    assert.equal(parseFlags(text).length, 0)
    assert.equal(entryCount(text, 'RELEASE_FLAGS'), 1)
  })
})

describe('flagProblems', () => {
  it('passes a flag in date', () => {
    assert.deepEqual(flagProblems([flag()], '2026-12-06'), [])
    assert.deepEqual(flagProblems([flag()], '2026-12-31'), [])
  })

  it('fails a flag past its removeBy date', () => {
    const [p] = flagProblems([flag()], '2027-01-01')
    assert.match(p, /overdue since 2026-12-31/)
  })

  it('fails a flag meant to live more than 30 days, a bad stage, a bad name and a duplicate', () => {
    assert.match(flagProblems([flag({ removeBy: '2027-02-01' })], '2026-12-06')[0], /more than 30 days/)
    assert.match(flagProblems([flag({ stage: 'half' })], '2026-12-06')[0], /stage/)
    assert.match(flagProblems([flag({ name: 'Bad-Name' })], '2026-12-06')[0], /snake case/)
    assert.match(flagProblems([flag(), flag()], '2026-12-06')[0], /listed twice/)
  })
})

describe('the operators\' list', () => {
  const text = readFileSync(join(ROOT, OPERATOR_FILE), 'utf8').replace(/\r\n/g, '\n')
  const release = parseFlags(readFileSync(join(ROOT, FLAGS_FILE), 'utf8')).map((f) => f.name)
  const entry = (over = {}) => ({ name: 'screens_explore', why: 'It clicks through a live app by itself.', opensWhen: 'It has explored real apps without a write.', ...over })

  it('every real entry is read, and says why it stays and what would open it', () => {
    const flags = parseOperatorFlags(text)
    assert.ok(flags.length >= 1)
    assert.equal(flags.length, entryCount(text, 'OPERATOR_FLAGS'))
    assert.deepEqual(operatorProblems(flags, release), [])
  })

  it('the docs have one row for each real entry, and none for a feature that is gone', () => {
    const flags = parseOperatorFlags(text)
    assert.deepEqual(docProblems(flags, readFileSync(join(ROOT, OPERATOR_DOC), 'utf8')), [])
    assert.match(docProblems([entry()], '')[0], /needs one row/)
    assert.match(docProblems([], '| `screens_explore` | x | y |\n')[0], /not on the operators' list any more/)
  })

  it('no entry ever turns CI red by its date', () => {
    assert.doesNotMatch(text, /removeBy/)
  })

  it('fails an entry with no reason, no way out, a duplicate, or one that is a release flag too', () => {
    assert.deepEqual(operatorProblems([entry()], []), [])
    assert.match(operatorProblems([entry({ why: 'later' })], [])[0], /why it stays/)
    assert.match(operatorProblems([entry({ opensWhen: '' })], [])[0], /open it to everyone/)
    assert.match(operatorProblems([entry(), entry()], [])[0], /listed twice/)
    assert.match(operatorProblems([entry()], ['screens_explore'])[0], /both lists/)
  })
})
