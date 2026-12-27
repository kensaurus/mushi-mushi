import { describe, expect, it } from 'vitest'
import { EMPTY_NAV_STAT_SLICES } from './extendedNavMeta'
import { journeyNow, lineWithPages } from './journeyNow'

type Counts = Parameters<typeof journeyNow>[0]
type Extras = Parameters<typeof journeyNow>[1]
const counts = (over: Partial<Counts> = {}): Counts => ({ ready: true, untriagedBacklog: 0, fixesNeedsYou: 0, fixesInFlight: 0, regressedActions: 0, slices: EMPTY_NAV_STAT_SLICES, ...over })
const extras = (over: Partial<Extras> = {}): Extras => ({ openCriticalBugs: 0, signOffsWaiting: 0, ...over }) as Extras

describe('journeyNow (ADR 0166 point 7)', () => {
  it('says nothing about any step until the counts are read', () => {
    expect(journeyNow(counts({ ready: false }), extras())).toEqual({ catch: null, fix: null, check: null, ship: null, improve: null })
  })

  it('says a step is clear only where that was counted', () => {
    const now = journeyNow(counts(), extras())
    expect(now).toEqual({ catch: 'Every bug is sorted', fix: 'Nothing waits for you', check: 'Everything is read', ship: null, improve: null })
    expect(journeyNow(counts(), extras({ signOffsWaiting: null } as Partial<Extras>)).check).toBeNull()
  })

  it('leads with the worst thing in a step', () => {
    expect(journeyNow(counts({ untriagedBacklog: 12 }), extras({ openCriticalBugs: 1 })).catch).toBe('1 critical bug open')
    expect(journeyNow(counts({ untriagedBacklog: 12 }), extras()).catch).toBe('12 new bugs to look at')
    expect(journeyNow(counts({ fixesNeedsYou: 1, fixesInFlight: 3 }), extras()).fix).toBe('1 bug needs you')
    expect(journeyNow(counts({ fixesInFlight: 3 }), extras()).fix).toBe('3 being repaired')
    expect(journeyNow(counts({ regressedActions: 2 }), extras({ signOffsWaiting: 4 })).check).toBe('2 things stopped working')
    expect(journeyNow(counts(), extras({ signOffsWaiting: 4 })).check).toBe('4 changes to read')
  })

  it('names the page that has something instead of calling the step clear', () => {
    expect(lineWithPages('Every bug is sorted', [{ label: 'Spam', count: 3 }])).toBe('Spam: 3 to look at')
    expect(lineWithPages('Every bug is sorted', [{ label: 'Spam', count: null }, { label: 'Bugs', count: 1 }])).toBe('Look at Spam and 1 more')
    expect(lineWithPages(null, [{ label: 'Alarms', count: 2 }])).toBe('Alarms: 2 to look at')
    expect(lineWithPages('4 changes to read', [{ label: 'Robot tests', count: 1 }])).toBe('4 changes to read')
    expect(lineWithPages('Everything is read', [])).toBe('Everything is read')
  })
})
