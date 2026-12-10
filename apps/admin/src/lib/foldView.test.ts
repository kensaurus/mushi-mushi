/**
 * Review r3 P1-1 (report 156e1414): the fix trail read "PR #1457 closed, folded into #1418 (not
 * merged yet)". The fold note was #1414's, and #1418 had merged on 7 Dec.
 */
import { describe, expect, it } from 'vitest'
import { foldForAttempt, foldTrailText } from './foldView'
import { reopenedHistoryLine } from './bugState'

const NOTE = { folded_into: { pr_number: 1418, pr_url: 'https://github.com/o/r/pull/1418', from_pr_number: 1414, at: '2026-12-07T06:19:20Z' } }

describe('foldForAttempt', () => {
  it('applies the note to the PR it names', () => {
    expect(foldForAttempt(NOTE, { pr_number: 1414, created_at: '2026-12-07T00:55:11Z' })?.number).toBe(1418)
  })

  it('never applies it to a later fix', () => {
    expect(foldForAttempt(NOTE, { pr_number: 1457, created_at: '2026-12-09T15:41:58Z' })).toBeNull()
  })

  it('an older note without from_pr_number applies only to a fix started before the fold', () => {
    const legacy = { folded_into: { pr_number: 1418, at: '2026-12-07T06:19:20Z' } }
    expect(foldForAttempt(legacy, { pr_number: 1414, created_at: '2026-12-07T00:55:11Z' })?.number).toBe(1418)
    expect(foldForAttempt(legacy, { pr_number: 1457, created_at: '2026-12-09T15:41:58Z' })).toBeNull()
  })

  it('no note, no fold', () => {
    expect(foldForAttempt({}, { pr_number: 1414 })).toBeNull()
    expect(foldForAttempt(null, { pr_number: 1414 })).toBeNull()
  })
})

describe('foldTrailText', () => {
  const fold = { number: 1418, url: null, mergedAt: null, at: '2026-12-07T06:19:20Z' }

  it('a batch that carried the change: merged', () => {
    expect(foldTrailText(1414, 1418, { shipped: true, fold })).toBe('PR #1414 closed, folded into #1418 (merged)')
  })

  it('a batch still open: not merged yet', () => {
    expect(foldTrailText(1414, 1418, { shipped: false, fold })).toBe('PR #1414 closed, folded into #1418 (not merged yet)')
  })

  it('folded after the batch had merged: this change did not ship', () => {
    const late = { ...fold, mergedAt: '2026-12-07T05:39:21Z' }
    expect(foldTrailText(1414, 1418, { shipped: false, fold: late })).toBe('PR #1414 closed, folded into #1418, which had already merged, so this change did not ship')
  })

  it('the batch merged without its lines: says so, never "not merged yet"', () => {
    const merged = { ...fold, at: '2026-12-07T04:00:00Z', mergedAt: '2026-12-07T05:39:21Z' }
    expect(foldTrailText(1414, 1418, { shipped: false, fold: merged })).toBe('PR #1414 closed, folded into #1418, which merged without this change')
  })
})

describe('reopenedHistoryLine', () => {
  it('names the PR and the day it shipped', () => {
    expect(reopenedHistoryLine({ pr_number: 1418, shipped_at: '2026-12-07T05:39:21Z', reopened_at: '2026-12-09T15:40:37Z', line: 'Shipped in PR #1418, then reopened.' }, 'UTC')).toBe(
      'Shipped in #1418 on 7 Dec, then reopened.',
    )
  })

  it('falls back to the server line without a ship time', () => {
    expect(reopenedHistoryLine({ pr_number: 1418, shipped_at: null, reopened_at: null, line: 'Shipped in PR #1418, then reopened.' })).toBe('Shipped in PR #1418, then reopened.')
  })
})
