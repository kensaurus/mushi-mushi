/**
 * Sign-offs (owner's North Star UI spec, 2026-12-14, §3.4, §3.6 item 1, G9): the reading order
 * (came back, then high risk, then the rest), "N of M high risk read" with a time estimate, when
 * Home leads with it, the sidebar count, and the old `/fixes?view=holds` links.
 */
import { describe, expect, it } from 'vitest'
import type { HeldCounts } from './heldCounts'
import {
  HIGH_RISK_READ_MINUTES,
  signOffBadgeCount,
  signOffDetail,
  signOffHeadline,
  signOffHeroShown,
  signOffOrder,
  signOffProgress,
  signOffsRedirect,
} from './signOffs'

const r = (attemptId: string, over: { cameBack?: boolean; high?: boolean } = {}) => ({ attemptId, cameBack: false, high: false, ...over })
const counts = (over: Partial<HeldCounts> = {}): HeldCounts => ({ shipped: 61, unreviewed: 61, high: 17, highUnreviewed: 17, riskUnknown: 0, riskUnknownUnreviewed: 0, ...over })

describe('signOffOrder', () => {
  it('came back first, then high risk, then the rest, each keeping the server order', () => {
    const rows = [r('low-1'), r('high-1', { high: true }), r('back-low', { cameBack: true }), r('high-2', { high: true }), r('back-high', { cameBack: true, high: true }), r('low-2')]
    expect(signOffOrder(rows).map((x) => x.attemptId)).toEqual(['back-low', 'back-high', 'high-1', 'high-2', 'low-1', 'low-2'])
  })

  it('the fix a link opened stays first', () => {
    const rows = [r('back', { cameBack: true }), r('high', { high: true }), r('low')]
    expect(signOffOrder(rows, 'low').map((x) => x.attemptId)).toEqual(['low', 'back', 'high'])
  })
})

describe('signOffProgress', () => {
  it('"0 of 17 high risk read" and how long the 17 take (G9)', () => {
    const p = signOffProgress(counts())
    expect(p.line).toBe('0 of 17 high risk read')
    expect(p.time).toBe(`about 3 hours at ${HIGH_RISK_READ_MINUTES} minutes or more each`)
    expect(p.otherUnread).toBe(44)
  })

  it('counts the ones read, and says nothing about time when none is left', () => {
    const p = signOffProgress(counts({ highUnreviewed: 0, unreviewed: 44 }))
    expect(p.line).toBe('17 of 17 high risk read')
    expect(p.time).toBeNull()
  })

  it('names unknown risk when some fixes had no file list (one count, never said two ways)', () => {
    expect(signOffProgress(counts({ riskUnknown: 5, riskUnknownUnreviewed: 5 })).line).toBe('0 of 17 high or unknown risk read')
    expect(signOffHeadline(counts({ riskUnknown: 5, riskUnknownUnreviewed: 5 }))).toBe('12 high-risk fixes and 5 fixes of unknown risk shipped past a hold, and nobody read the diff since')
  })
})

describe("Home's Sign-offs line", () => {
  it('shows while a high-risk held fix is unread, on counts that arrived, with no setup step open', () => {
    expect(signOffHeroShown({ kind: 'ready', counts: counts() }, { setupOpen: false })).toBe(true)
    expect(signOffHeroShown({ kind: 'ready', counts: counts({ highUnreviewed: 0 }) }, { setupOpen: false })).toBe(false)
    expect(signOffHeroShown({ kind: 'ready', counts: counts() }, { setupOpen: true })).toBe(false)
    expect(signOffHeroShown({ kind: 'pending' }, { setupOpen: false })).toBe(false)
    expect(signOffHeroShown({ kind: 'failed' }, { setupOpen: false })).toBe(false)
    expect(signOffHeroShown({ kind: 'not_asked' }, { setupOpen: false })).toBe(false)
  })

  it('says how many, how long, and what else waits', () => {
    expect(signOffHeadline(counts())).toBe('17 high-risk fixes shipped past a hold, and nobody read the diff since')
    expect(signOffHeadline(counts({ highUnreviewed: 1 }))).toBe('1 high-risk fix shipped past a hold, and nobody read the diff since')
    expect(signOffDetail(counts())).toBe('Reading them takes about 3 hours at 10 minutes or more each · 44 more held fixes to read later')
  })
})

describe('the sidebar count', () => {
  it('is the held fixes nobody read since they shipped, only once known', () => {
    expect(signOffBadgeCount({ kind: 'ready', counts: counts() })).toBe(61)
    expect(signOffBadgeCount({ kind: 'ready', counts: counts({ unreviewed: 0, highUnreviewed: 0 }) })).toBeNull()
    expect(signOffBadgeCount({ kind: 'pending' })).toBeNull()
    expect(signOffBadgeCount({ kind: 'failed' })).toBeNull()
  })
})

describe('signOffsRedirect', () => {
  it('sends the old holds view to Sign-offs with the fix and app it carried', () => {
    expect(signOffsRedirect('?view=holds&project=p1&held=fa-1')).toBe('/sign-offs?project=p1&held=fa-1')
    expect(signOffsRedirect('?view=holds')).toBe('/sign-offs')
    expect(signOffsRedirect('?view=queue')).toBeNull()
    expect(signOffsRedirect('')).toBeNull()
  })
})
