/**
 * FILE: apps/admin/src/lib/repoCleanup.test.ts
 * PURPOSE: The pure helpers behind Repo → Clean up (console batch 4): a run's
 *          one-line summary (W9), the approve-only-what-was-shown check (B3),
 *          "closed more than 7 days ago", and ticks kept in sessionStorage.
 */

import { describe, expect, it } from 'vitest'
import {
  afterExecute,
  doneKeys,
  loadTicks,
  olderThanDays,
  payloadMatches,
  runSummary,
  saveTicks,
  ticksStorageKey,
  type CleanupAction,
} from './repoCleanup'

const action = (over: Partial<CleanupAction> = {}): CleanupAction => ({
  id: 'a1',
  action: 'delete_branches',
  repo: 'o/web',
  itemCount: 3,
  payload: { items: [] },
  payloadSha256: 'f'.repeat(64),
  reason: null,
  status: 'approved',
  requestedBy: 'user:u1',
  requestedAt: '2026-12-01T10:00:00Z',
  expiresAt: null,
  executedAt: null,
  result: null,
  error: null,
  ...over,
})

const items = (...outcomes: Array<'done' | 'refused' | 'skipped' | 'failed' | 'not_run'>) =>
  outcomes.map((outcome, i) => ({ key: `branch:b${i}`, outcome, detail: '' }))

class MemStorage {
  private m = new Map<string, string>()
  get length() { return this.m.size }
  key(i: number) { return [...this.m.keys()][i] ?? null }
  getItem(k: string) { return this.m.get(k) ?? null }
  setItem(k: string, v: string) { this.m.set(k, v) }
  removeItem(k: string) { this.m.delete(k) }
  clear() { this.m.clear() }
}

describe('runSummary (W9: the card said "Approved, not run" after the run)', () => {
  it('says what a run did, item by item', () => {
    expect(runSummary(action({ status: 'executed', result: { items: items('done', 'done', 'refused') } }))).toBe('Done · 2 deleted · 1 refused')
    expect(runSummary(action({ action: 'close_prs', status: 'executed', result: { items: items('done', 'not_run') } }))).toBe('Done · 1 closed · 1 not run')
    expect(runSummary(action({ status: 'executed', result: { items: items('skipped', 'failed') } }))).toBe('Done · 0 deleted · 1 skipped · 1 failed')
  })

  it('a running, refused or waiting clean-up says so', () => {
    expect(runSummary(action({ status: 'executing' }))).toBe('Running…')
    expect(runSummary(action({ status: 'failed', error: 'The token cannot write.' }))).toBe('Did not run · The token cannot write.')
    expect(runSummary(action({ status: 'approved' }))).toBe('Approved, not run')
    // A run that was cut off may have done some of it (BL-141).
    expect(runSummary(action({ status: 'failed', error: 'Stopped before it finished.', result: { code: 'RUN_STOPPED' } }))).toBe('Stopped part-way')
  })
})

describe('afterExecute', () => {
  const now = new Date('2026-12-01T11:00:00Z')
  it('a finished run becomes Done with its items; a long one Running from now', () => {
    const done = afterExecute(action(), { ok: true, detail: 'Deleted 1 of 1.', result: { repo: 'o/web', items: items('done') } }, now)
    expect(done).toMatchObject({ status: 'executed', executedAt: now.toISOString(), result: { items: items('done'), detail: 'Deleted 1 of 1.' } })
    expect(afterExecute(action(), { id: 'a1', status: 'executing' }, now)).toMatchObject({ status: 'executing', executedAt: now.toISOString() })
    expect(afterExecute(action(), null, now)).toBeNull()
  })

  it('doneKeys lists only what the run finished', () => {
    expect(doneKeys(action({ result: { items: items('done', 'refused', 'done') } }))).toEqual(['branch:b0', 'branch:b2'])
  })
})

describe('payloadMatches (B3: approve only the list that was shown)', () => {
  const shown = [{ key: 'branch:a', headSha: 'a'.repeat(40) }, { key: 'branch:b', headSha: 'b'.repeat(40) }]
  it('same keys and commits match, in any order', () => {
    expect(payloadMatches(shown, [shown[1], shown[0]])).toBe(true)
  })
  it('a moved commit, a missing or an extra item does not', () => {
    expect(payloadMatches(shown, [shown[0], { key: 'branch:b', headSha: 'c'.repeat(40) }])).toBe(false)
    expect(payloadMatches(shown, [shown[0]])).toBe(false)
    expect(payloadMatches(shown, [...shown, { key: 'branch:c', headSha: 'c'.repeat(40) }])).toBe(false)
    expect(payloadMatches(shown, undefined)).toBe(false)
  })
})

describe('olderThanDays', () => {
  it('lists what closed at least N days ago; an unknown date is not old', () => {
    const now = new Date('2026-12-01T00:00:00Z')
    const list = [
      { key: 'old', closedAt: '2026-11-20T00:00:00Z' },
      { key: 'edge', closedAt: '2026-11-24T00:00:00Z' },
      { key: 'new', closedAt: '2026-11-30T00:00:00Z' },
      { key: 'unknown', closedAt: null },
    ]
    expect(olderThanDays(list, 7, now)).toEqual(['old', 'edge'])
  })
})

describe('ticks in sessionStorage (a browser reload wiped them)', () => {
  it('saves per app and repo, and loads them back', () => {
    const s = new MemStorage() as unknown as Storage
    saveTicks('p1', new Map([['o/web|branch:a', true], ['o/web|branch:b', false], ['o/api|pr:5', true]]), s)
    expect(s.getItem(ticksStorageKey('p1', 'o/web'))).toBe('["branch:a"]')
    expect([...loadTicks('p1', s).keys()].sort()).toEqual(['o/api|pr:5', 'o/web|branch:a'])
    expect(loadTicks('p2', s).size).toBe(0)
  })

  it('a repo with nothing ticked is removed', () => {
    const s = new MemStorage() as unknown as Storage
    saveTicks('p1', new Map([['o/web|branch:a', true]]), s)
    saveTicks('p1', new Map([['o/web|branch:a', false]]), s)
    expect(s.getItem(ticksStorageKey('p1', 'o/web'))).toBeNull()
  })

  it('blocked or broken storage never throws', () => {
    const broken = { get length(): number { throw new Error('blocked') }, setItem() { throw new Error('full') } } as unknown as Storage
    expect(loadTicks('p1', broken).size).toBe(0)
    expect(() => saveTicks('p1', new Map([['o/web|branch:a', true]]), broken)).not.toThrow()
    const bad = new MemStorage() as unknown as Storage
    bad.setItem(ticksStorageKey('p1', 'o/web'), '{not json')
    expect(loadTicks('p1', bad).size).toBe(0)
    expect(loadTicks('p1', null).size).toBe(0)
  })
})
