/**
 * check-ring-flags: release flags (ADR 0122) are short-lived; an overdue one fails CI.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { FLAGS_FILE, flagProblems, parseFlags } from './check-ring-flags.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const flag = (over = {}) => ({ name: 'pairwise_screen_hold', stage: 'ring0', added: '2026-12-06', removeBy: '2026-12-31', ...over })

describe('parseFlags', () => {
  it('reads every flag of the real registry', () => {
    const flags = parseFlags(readFileSync(join(ROOT, FLAGS_FILE), 'utf8'))
    assert.ok(flags.length >= 1)
    for (const f of flags) assert.match(f.removeBy, /^\d{4}-\d{2}-\d{2}$/)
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
