/**
 * Sign-offs (owner's North Star UI spec, 2026-12-14, §3.4, §3.6 item 1, G9): the reading order
 * (came back, then high risk, then the rest), "N of M high risk read" with a time estimate, when
 * Home leads with it, the sidebar count, and the old `/fixes?view=holds` links.
 */
import { describe, expect, it } from 'vitest'
import type { HeldCounts } from './heldCounts'
import type { HeldFinding } from './heldFixes'
import {
  leadCount,
  LOOK_FOR_MAX,
  signOffLookFor,
  signOffReadTime,
  signOffWhy,
  signOffBadgeCount,
  signOffDetail,
  signOffHeadline,
  signOffHeroShown,
  signOffOrder,
  signOffProgress,
  signOffsRedirect,
} from './signOffs'
import { atLeastWords } from './facts'

const r = (attemptId: string, over: { cameBack?: boolean; bugBack?: boolean; high?: boolean } = {}) => ({ attemptId, cameBack: false, high: false, ...over })
// 17 unread high risk at 30 minutes or more each: the server's sum is 510 (8½ hours), never 17 × 10.
const counts = (over: Partial<HeldCounts> = {}): HeldCounts => ({ shipped: 61, unreviewed: 61, high: 17, highUnreviewed: 17, riskUnknown: 0, riskUnknownUnreviewed: 0, highUnreadLeastMinutes: 510, ...over })

describe('signOffOrder', () => {
  it('only a real comeback leads; a merge that only broke something ranks with its own risk', () => {
    const rows = [r('low'), r('broke-low', { cameBack: true, bugBack: false }), r('high', { high: true }), r('back', { cameBack: true, bugBack: true })]
    expect(signOffOrder(rows).map((x) => x.attemptId)).toEqual(['back', 'high', 'low', 'broke-low'])
  })
  it('came back first, then high risk, then the rest, each keeping the server order', () => {
    const rows = [r('low-1'), r('high-1', { high: true }), r('back-low', { cameBack: true, bugBack: true }), r('high-2', { high: true }), r('back-high', { cameBack: true, bugBack: true, high: true }), r('low-2')]
    expect(signOffOrder(rows).map((x) => x.attemptId)).toEqual(['back-low', 'back-high', 'high-1', 'high-2', 'low-1', 'low-2'])
  })

  it('the fix a link opened stays first', () => {
    const rows = [r('back', { cameBack: true, bugBack: true }), r('high', { high: true }), r('low')]
    expect(signOffOrder(rows, 'low').map((x) => x.attemptId)).toEqual(['low', 'back', 'high'])
  })
})

describe('signOffProgress', () => {
  it('"0 of 17 high risk read" and how long the 17 take (G9)', () => {
    const p = signOffProgress(counts())
    expect(p.line).toBe('0 of 17 high risk read')
    // The server's sum of each fix's own lower bound (review 2026-12-16), the time Sign-offs shows too.
    expect(p.time).toBe('at least 8½ hours')
    expect(p.otherUnread).toBe(44)
  })

  it('says no time when an older server sent no sum: never the count times a floor', () => {
    const { highUnreadLeastMinutes: _drop, ...older } = counts()
    expect(signOffProgress(older).time).toBeNull()
    expect(signOffDetail(older)).toBe('44 more held fixes to read later')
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
    // Plain words, the same time as Sign-offs (review 2026-12-16: "≥2.5 h · +44" was count × 10, in marks).
    expect(signOffDetail(counts())).toBe('at least 8½ hours to read these 17 · 44 more held fixes to read later')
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

// P2 (spec §3.4): the selected fix's pane. "3 things" are the review's findings, blocker first, then the
// high-risk files no finding named; never padded, so fewer exist, fewer show.
describe('signOffLookFor', () => {
  const f = (severity: HeldFinding['severity'], issue: string, file: string | null = null, line: number | null = null): HeldFinding => ({ severity, issue, file, line })
  const texts = (x: ReturnType<typeof signOffLookFor>) => (x.known ? x.items.map((i) => `${i.source}|${i.text}|${i.where ?? ''}`) : null)

  it('says it does not know when an older server sent no findings (not "nothing to look at")', () => {
    expect(signOffLookFor({ highFiles: ['src/a.ts'] })).toEqual({ known: false })
  })

  it('lists nothing when the review found nothing and no high-risk file changed', () => {
    expect(signOffLookFor({ findings: [], highFiles: [] })).toEqual({ known: true, items: [] })
  })

  it('lists one when one exists, never padding to three', () => {
    expect(texts(signOffLookFor({ findings: [f('major', 'Retries now fail the request', 'api/db.ts', 12)], highFiles: [] }))).toEqual([
      'finding|Retries now fail the request|api/db.ts:12',
    ])
  })

  it('puts blockers first and keeps at most three', () => {
    const out = signOffLookFor({
      findings: [f('minor', 'naming'), f('major', 'fallback removed', 'b.ts'), f('blocker', 'sign-in breaks', 'a.ts', 3), f('major', 'no test', 'c.ts')],
      highFiles: ['z.ts'],
    })
    expect(LOOK_FOR_MAX).toBe(3)
    expect(texts(out)).toEqual(['finding|sign-in breaks|a.ts:3', 'finding|fallback removed|b.ts', 'finding|no test|c.ts'])
  })

  it('fills the rest with high-risk files no finding named', () => {
    const out = signOffLookFor({ findings: [f('major', 'cookie lifetime changed', 'src/lib/auth/session.ts', 8)], highFiles: ['src/lib/auth/session.ts', 'supabase/migrations/1.sql', 'package.json'] })
    expect(texts(out)).toEqual([
      'finding|cookie lifetime changed|src/lib/auth/session.ts:8',
      'risk_file|What changed in this high-risk file|supabase/migrations/1.sql',
      'risk_file|What changed in this high-risk file|package.json',
    ])
  })

  it('drops an empty or repeated finding', () => {
    expect(texts(signOffLookFor({ findings: [f('major', '  '), f('major', 'same', 'a.ts'), f('major', 'same', 'a.ts')], highFiles: [] }))).toEqual(['finding|same|a.ts'])
  })
})

describe('signOffWhy and signOffReadTime', () => {
  it('is the review summary, then what it left to a person, in one paragraph', () => {
    expect(signOffWhy({ reviewSummary: 'The route fix is right, but failures now fail the request.', needsHumanDecision: 'Keep the old fallback?' })).toBe(
      'The route fix is right, but failures now fail the request. It leaves this to a person: Keep the old fallback?',
    )
    expect(signOffWhy({ reviewSummary: 'Only the summary.' })).toBe('Only the summary.')
    expect(signOffWhy({ reviewSummary: null, needsHumanDecision: null })).toBeNull()
  })

  it('says the reading time and what it rests on, or why it is not known', () => {
    expect(signOffReadTime({ readBucket: 'le30', readBasis: 'contract' })).toBe('About 30 minutes to read')
    expect(signOffReadTime({ readBucket: 'gt30', readBasis: 'file_list' })).toBe('More than 30 minutes to read, from its file list')
    expect(signOffReadTime({ readBucket: null, readBasis: null })).toBe('Reading time not known: no file list was stored for this fix')
    expect(signOffReadTime({})).toBe('Reading time not sent by this server yet')
  })
})

// Review r4 P1-4, P1-5 (2026-12-15).
describe('reading time from the rows, and the lead count', () => {
  it('says a sum of lower bounds as one, to the half hour below', () => {
    expect(atLeastWords(510)).toBe('at least 8½ hours')
    expect(atLeastWords(10)).toBe('at least 10 minutes')
    expect(atLeastWords(90)).toBe('at least 1½ hours')
    expect(atLeastWords(60)).toBe('at least 1 hour')
  })

  it('Home leads with tiers 1–2 and unknown risk; a check\'s own baseline never leads', () => {
    expect(leadCount({ highUnreviewed: 17, leadUnreviewed: 16 })).toBe(16)
    expect(leadCount({ highUnreviewed: 17 })).toBe(17)
    expect(signOffHeadline({ highUnreviewed: 17, riskUnknownUnreviewed: 0, leadUnreviewed: 16 })).toBe('16 high-risk fixes shipped past a hold, and nobody read the diff since')
    // The headline's 16 and the time's 17 add up on screen (live walk 2026-12-16).
    expect(signOffDetail(counts({ leadUnreviewed: 16 }))).toBe("at least 8½ hours to read these 16 and 1 more that only changes a check's own baseline · 44 more held fixes to read later")
  })
})
