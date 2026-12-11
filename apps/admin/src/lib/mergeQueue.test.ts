import { describe, expect, it } from 'vitest'
import { autoDecideChangeLine, intervalLabel, isActiveQueueRow, mergeQueueSummary, mergedToday, prLink, trainLine } from './mergeQueue'

describe('merge queue copy', () => {
  it('summarises the queue in one line, leaving empty parts out', () => {
    expect(mergeQueueSummary([{ state: 'queued' }, { state: 'waiting' }, { state: 'resolving' }, { state: 'blocked' }, { state: 'merged' }])).toBe(
      '3 queued to merge · 1 held · 1 merged today',
    )
    expect(mergeQueueSummary([{ state: 'blocked' }, { state: 'blocked' }])).toBe('2 held')
    expect(mergeQueueSummary([{ state: 'removed' }])).toBe('')
  })
  it('treats blocked as active and merged or removed as done', () => {
    expect(['queued', 'waiting', 'resolving', 'blocked', 'merged', 'removed'].map((state) => isActiveQueueRow({ state: state as never }))).toEqual([
      true, true, true, true, false, false,
    ])
  })
  it('links the pull request on GitHub', () => {
    expect(prLink({ repo: 'o/r', pr_number: 7 })).toBe('https://github.com/o/r/pull/7')
  })
  it('says what the release train is doing, or when the next one leaves', () => {
    expect(trainLine({ state: 'testing', members: [1, 2, 3], attempt: 1, detail: null })).toBe('3 fixes · CI running')
    expect(trainLine({ state: 'testing', members: [1], attempt: 2, detail: 'Updating the branch.' })).toBe('1 fix · retry 2 · Updating the branch.')
    const now = new Date('2026-10-24T06:00:00Z')
    expect(trainLine(null, { lastAt: '2026-10-24T04:00:00Z', intervalMinutes: 360, now, ready: 2 })).toBe('2 queued · next train leaves in 4 h')
    expect(trainLine(null, { lastAt: null, intervalMinutes: 360, now, ready: 1 })).toBe('1 queued · next train leaves within a few minutes')
    expect(trainLine(null, { lastAt: null, intervalMinutes: 360, now, ready: 0 })).toBe('')
  })
  it('names the interval in words', () => {
    expect([60, 180, 360, 1440, 2880, 45].map(intervalLabel)).toEqual(['every hour', 'every 3 hours', 'every 6 hours', 'once a day', 'every 2 days', 'every 45 min'])
  })
})

describe('mergedToday', () => {
  // 2026-12-04: a PR merged outside the queue in October is taken off it now; it did not merge today.
  it('keeps merges of the last 24 hours and leaves older ones out', () => {
    const now = new Date('2026-12-04T08:00:00Z')
    const rows = [
      { id: 'a', state: 'merged' as const, merged_at: '2026-12-04T01:00:00Z' },
      { id: 'b', state: 'merged' as const, merged_at: '2026-10-30T17:22:46Z' },
      { id: 'c', state: 'merged' as const, merged_at: null },
      { id: 'd', state: 'queued' as const, merged_at: null },
    ]
    expect(mergedToday(rows, now).map((r) => r.id)).toEqual(['a', 'c'])
  })
})

// Walk r8 #41: "Turned on by someone on 9 Dec 22:53: … Owner delegated 2026-12-09.."
describe('autoDecideChangeLine', () => {
  const at = new Date(2026, 11, 9, 22, 53).toISOString()
  const now = new Date(2026, 11, 11)
  it('names the person when known, never "someone", and ends one sentence with one period', () => {
    expect(autoDecideChangeLine({ on: true, by: 'Kenji Sakuramoto', at, reason: 'Daily train, 15 max. Owner delegated 2026-12-09.' }, now)).toBe(
      'Turned on 9 Dec 22:53 by Kenji Sakuramoto: Daily train, 15 max. Owner delegated 2026-12-09.',
    )
    const unnamed = autoDecideChangeLine({ on: true, by: null, at, reason: 'back on' }, now)
    expect(unnamed).toBe('Turned on 9 Dec 22:53: back on.')
    expect(unnamed).not.toContain('someone')
  })
  it('says a pause had no reason', () => {
    expect(autoDecideChangeLine({ on: false, by: null, at, reason: null }, now)).toBe('Paused 9 Dec 22:53 (no reason given).')
  })
})
