/**
 * FILE: apps/admin/src/components/repo/prSteps.test.ts
 * PURPOSE: The drawn line of a pull request reaches Merge only when it is ready, and every other one says who
 *          or what it waits for.
 */

import { describe, expect, it } from 'vitest'
import { reachedStep } from '../signal/StepLine'
import { prSteps, prWaitsFor, type PrStanding } from './prSteps'

const READY: PrStanding = { draft: false, ci: 'CI passing', review: 'merge', reviewRuns: false, mushi: 'ok', checkNames: [] }
const NOT_READY: Array<[Partial<PrStanding>, number, string]> = [
  [{ draft: true }, 0, 'Waits for its author: it is a draft.'],
  [{ ci: 'CI failing', checkNames: ['gate'] }, 1, 'Waits for a fix: gate failed.'],
  [{ ci: 'CI running', checkNames: ['gate', 'e2e'] }, 1, 'Waits for gate, e2e.'],
  [{ review: 'hold' }, 2, 'Waits for a person: the AI review said hold.'],
  [{ mushi: 'held' }, 2, 'Waits for a person: Mushi check holds it.'],
  [{ review: 'fix_first' }, 2, 'Waits for the changes the AI review asked for.'],
  [{ review: 'queued' }, 2, 'Waits for its AI review.'],
  [{ reviewRuns: true }, 2, 'Waits for its AI review.'],
  [{ mushi: 'running' }, 2, 'Waits for Mushi check.'],
  [{ review: 'stale' }, 2, 'Waits for a new AI review: the last one read an older commit.'],
  [{ mushi: 'not_checked' }, 2, 'Waits for a person: Mushi check could not check it.'],
]

describe('the steps of a pull request', () => {
  it('reach Merge when it is ready, also without checks or a review of its own', () => {
    expect(reachedStep(prSteps(READY, true))).toBe(3)
    expect(reachedStep(prSteps({ ...READY, ci: 'No CI', review: null, mushi: null }, true))).toBe(3)
    expect(prWaitsFor(READY, true)).toBeNull()
  })

  it.each(NOT_READY)('stop where it waits and say for what: %o', (over, step, words) => {
    const pr = { ...READY, ...over }
    expect(reachedStep(prSteps(pr, false))).toBe(step)
    expect(prWaitsFor(pr, false)).toBe(words)
  })
})
