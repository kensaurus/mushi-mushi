/**
 * FILE: apps/admin/src/lib/promiseLines.test.ts
 * PURPOSE: The line under each promise on Triage grading is the homepage's line, word for word: a
 *          promise says one thing in both places.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PROMISE_LINE } from './promiseHealth'

const COPY = readFileSync(join(__dirname, '../../../docs/lib/landing-copy.ts'), 'utf8')

describe('PROMISE_LINE', () => {
  it("is the homepage's line for each of the seven promises", () => {
    const homepage = Object.fromEntries([...COPY.matchAll(/\{ id: '(N\d)', name: '[^']*', line: '([^']*)' \}/g)].map((m) => [m[1], m[2]]))
    expect(Object.keys(homepage)).toHaveLength(7)
    expect(PROMISE_LINE).toEqual(homepage)
  })
})
