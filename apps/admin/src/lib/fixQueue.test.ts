/**
 * FILE: apps/admin/src/lib/fixQueue.test.ts
 * PURPOSE: The Fixes queue's one sentence (ADR 0075 batch 2): each number has
 *          one name, and a zero part is left out rather than shown as "0".
 */
import { describe, expect, it } from 'vitest'
import { fixQueueHeadline, queueRowsShown, queueRowLabel } from './fixQueue'

describe('fixQueueHeadline', () => {
  it('names each count once, in the order the page reads', () => {
    expect(fixQueueHeadline({ needs_you: 2, working: 1, done: 6 })).toBe(
      '2 bugs need you. 1 fix is being written. 6 bugs fixed by a Mushi fix in the last 30 days.',
    )
  })

  it('says nothing needs you, and leaves out empty parts', () => {
    expect(fixQueueHeadline({ needs_you: 0, working: 0, done: 1 })).toBe('Nothing needs you. 1 bug fixed by a Mushi fix in the last 30 days.')
    expect(fixQueueHeadline({ needs_you: 1, working: 0, done: 0 })).toBe('1 bug needs you.')
  })
})

// Scorecard 2026-12-02: twelve equal "Live" rows buried what needs you.
describe('queueRowsShown', () => {
  it('shows the newest three fixed rows until opened, and every row that needs you', () => {
    const twelve = Array.from({ length: 12 }, (_, i) => i)
    expect(queueRowsShown('done', twelve, false)).toEqual([0, 1, 2])
    expect(queueRowsShown('done', twelve, true)).toHaveLength(12)
    expect(queueRowsShown('needs_you', twelve, false)).toHaveLength(12)
  })
})

// Lead review 2026-12-06: under the "Needs you" heading, each row said "Needs you" again.
describe('queueRowLabel', () => {
  const needs = (agent_verdict?: string) => ({ state: 'needs_you' as const, label: 'Needs you', agent_verdict })
  it('names the decision a Needs-you row asks for', () => {
    expect(queueRowLabel(needs('needs_human'))).toBe('Question')
    expect(queueRowLabel(needs('not_actionable'))).toBe('Question')
    expect(queueRowLabel(needs('already_fixed'))).toBe('Maybe fixed')
    expect(queueRowLabel(needs('not_a_bug'))).toBe('No code bug')
  })
  it('keeps the server label for other rows', () => {
    expect(queueRowLabel(needs())).toBe('Needs you')
    expect(queueRowLabel({ state: 'drafting', label: 'Writing the fix' })).toBe('Writing the fix')
  })
})
