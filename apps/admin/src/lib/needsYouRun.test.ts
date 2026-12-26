/**
 * @vitest-environment jsdom
 *
 * One bug after the other on a phone: the order is the one the person saw when they started.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const who = vi.hoisted(() => ({ id: 'u1' as string | null }))
vi.mock('./accountSessions', () => ({ getAccountsSnapshot: () => ({ accounts: [], activeUserId: who.id }) }))

import { clearRun, decideInRun, finishedRun, placeInRun, readRun, reopenInRun, startRun } from './needsYouRun'

const [A, B, C] = ['a', 'b', 'c'].map((reportId) => ({ reportId, projectId: reportId === 'b' ? 'p2' : 'p1' }))

beforeEach(() => {
  who.id = 'u1'
  window.sessionStorage.clear()
})

describe('a run through what needs you', () => {
  it('keeps the order and the count it started with, and each bug its own app', () => {
    startRun([A!, B!, C!])
    const run = readRun()!
    expect(placeInRun(run, 'b')).toEqual({ at: 2, of: 3, previous: A, next: C })
    expect(placeInRun(run, 'a')).toEqual({ at: 1, of: 3, previous: undefined, next: B })
    expect(placeInRun(run, 'c')?.next).toBeUndefined()
    expect(placeInRun(run, 'x')).toBeNull()
  })

  it('goes on to the next bug nobody decided, and never back to one that was skipped', () => {
    startRun([A!, B!, C!])
    expect(decideInRun('b')).toEqual({ next: C, left: 2 })
    expect(decideInRun('a')).toEqual({ next: C, left: 1 })
    startRun([A!, B!, C!])
    decideInRun('b')
    // A was skipped: it stays in the list, the run ends here.
    expect(decideInRun('c')).toEqual({ next: null, left: 1 })
    expect(finishedRun()).toBeNull()
  })

  it('counts a bug once, and not at all after it was opened again', () => {
    startRun([A!, B!])
    decideInRun('a')
    expect(decideInRun('a')?.left).toBe(1)
    reopenInRun('a')
    expect(decideInRun('b')).toEqual({ next: null, left: 1 })
  })

  it('says how many and how long it took, for ten minutes after the last one', () => {
    vi.useFakeTimers({ now: 1_000_000 })
    startRun([A!])
    vi.setSystemTime(1_000_000 + 3 * 60_000 + 5_000)
    expect(finishedRun()).toBeNull()
    decideInRun('a')
    expect(finishedRun()).toEqual({ decided: 1, minutes: 3 })
    vi.setSystemTime(1_000_000 + 14 * 60_000)
    expect(finishedRun()).toBeNull()
    vi.useRealTimers()
  })

  it('is gone for the next person on this phone, and when it is cleared', () => {
    startRun([A!, B!])
    who.id = 'u2'
    expect(readRun()).toBeNull()
    expect(decideInRun('a')).toBeNull()
    who.id = null
    expect(readRun()).toBeNull()
    who.id = 'u1'
    clearRun()
    expect(readRun()).toBeNull()
    expect(window.sessionStorage.length).toBe(0)
  })

  it('holds ids only, and reads nothing out of a broken entry', () => {
    startRun([{ ...A!, title: 'The total is wrong' } as never])
    expect(JSON.stringify(window.sessionStorage)).not.toContain('total')
    for (const bad of ['{', '[]', '{"user":"u1","entries":[{"reportId":1}],"decided":[],"startedAt":1}', '{"user":"u1","entries":"x"}']) {
      window.sessionStorage.setItem('mushi:needs-you-run', bad)
      expect(readRun()).toBeNull()
    }
  })

  it('starting with nothing ends the run before', () => {
    startRun([A!])
    startRun([])
    expect(readRun()).toBeNull()
  })
})
