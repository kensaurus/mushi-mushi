import { describe, expect, it, beforeAll, afterAll, vi } from 'vitest'
import { creditCountdowns, cursorCreditsEndedNote, expiryLabel, firecrawlPace, paceLine, shortKeyHint, timeLeftWords, type CountdownCursorKey } from './creditPlan'

// The console's date format adds the year only when it is not this one (N7): pin "this year".
beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-02T09:00:00Z'))
})
afterAll(() => {
  vi.useRealTimers()
})

const NOW = new Date('2026-10-23T02:00:00Z')

describe('expiryLabel', () => {
  it('counts the time that is left, says expired once past, and is null without a usable date', () => {
    expect(expiryLabel('2026-10-28T23:59:59Z', NOW)).toBe('expires 28 Oct (5 days)')
    expect(expiryLabel('2026-10-23T05:00:00Z', NOW)).toBe('expires 23 Oct (3 hours)')
    expect(expiryLabel('not a date', NOW)).toBeNull()
  })
  it('reads as a short phrase', () => {
    expect(expiryLabel('2026-10-28T23:59:59Z', NOW)).toBe('expires 28 Oct (5 days)')
    expect(expiryLabel('2026-11-03T00:25:32Z', NOW, 'resets')).toBe('resets 3 Nov (10 days)')
    expect(expiryLabel('2026-10-01T00:00:00Z', NOW)).toBe('expired')
    expect(expiryLabel(null, NOW)).toBeNull()
  })
})

describe('firecrawlPace', () => {
  const watches = [
    { status: 'active', page_limit: 100, estimated_credits_per_month: 6000 },
    { status: 'active', page_limit: 30, estimated_credits_per_month: null },
    { status: 'paused', page_limit: 100, estimated_credits_per_month: 6000 },
  ]
  it('sums active watches, using 2 credits a page a day without an estimate', () => {
    expect(firecrawlPace({ remaining: null, periodEnd: null, watches, now: NOW }).perDay).toBe(200 + 60)
  })
  it('projects to the reset and says what would go unused', () => {
    const pace = firecrawlPace({ remaining: 64175, periodEnd: '2026-11-03T00:25:32Z', watches, now: NOW })
    expect(pace).toEqual({ perDay: 260, days: 11, projected: 2860, unused: 61315 })
    expect(paceLine(pace, '2026-11-03T00:25:32Z')).toBe(
      'Watches, audits and rank checks use about 260 a day · about 2,860 before 3 Nov · about 61,315 would go unused.',
    )
  })
  it('says when nothing is watched, or when the balance runs out first', () => {
    expect(paceLine(firecrawlPace({ remaining: 100, periodEnd: null, watches: [], now: NOW }), null)).toBe(
      'Nothing is watched, audited or rank-checked, so nothing is spent.',
    )
    const tight = firecrawlPace({ remaining: 100, periodEnd: '2026-11-03T00:25:32Z', watches, now: NOW })
    expect(paceLine(tight, '2026-11-03T00:25:32Z')).toContain('the balance runs out first')
  })
})

describe('audits and rank checks in the pace', () => {
  const perDay = (audits: Parameters<typeof firecrawlPace>[0]['audits'], rankKeywords = 0) =>
    firecrawlPace({ remaining: null, periodEnd: null, watches: [], audits, rankKeywords, now: NOW }).perDay
  it('spreads a run (pages + the map call) over its cadence, using the last run when known', () => {
    expect(perDay([{ enabled: true, page_limit: 139, cadence_days: 7 }])).toBe(20)
    expect(perDay([{ enabled: true, page_limit: 200, cadence_days: 7, last_summary: { credits: 69 } }])).toBe(10)
    expect(perDay([{ enabled: false, page_limit: 200, cadence_days: 1 }])).toBe(0)
    expect(perDay([], 7)).toBe(4)
    const pace = firecrawlPace({ remaining: 1000, periodEnd: '2026-11-03T00:25:32Z', watches: [], audits: [{ enabled: true, page_limit: 139, cadence_days: 7 }], now: NOW })
    expect(pace.perDay).toBe(20)
  })
})

describe('creditCountdowns', () => {
  const key = (over: Partial<CountdownCursorKey> = {}): CountdownCursorKey => ({
    id: 'k1',
    label: 'hirose',
    keyHint: 'crsr_e76…c203',
    enabled: true,
    creditsExpireAt: '2026-10-28T23:59:59Z',
    dailyLimit: 30,
    dispatchedToday: 4,
    state: 'active',
    scoreboard: { days: 7, totals: { runs: 52 } },
    ...over,
  })
  const firecrawl = { remaining: 64175, limit: 100000, periodEnd: '2026-11-03T00:25:32Z' }

  it('puts the soonest date first and counts Cursor fixes, never a Cursor balance', () => {
    const cards = creditCountdowns({ cursorKeys: [key()], firecrawl, now: NOW })
    expect(cards.map((c) => [c.provider, c.daysLeft])).toEqual([['cursor', 6], ['firecrawl', 11]])
    expect(cards[0].usedLine).toBe('4 of 30 fixes sent today · 52 in the last 7 days')
    expect(cards[0].leftLine).toBe('Room for up to 176 more fixes before they expire.')
    expect(cards[0].usedLine).not.toMatch(/credit|\$/)
    expect(cards[1].usedLine).toBe('64,175 credits left until the reset.')
    expect(cards[1].meterLabel).toBe('35,825 of 100,000 credits used')
    // One credits line for Firecrawl (2026-11-19: used and left said the same fact twice).
    expect(cards[1].leftLine).toBe('')
  })

  it('marks a key with spend-down off as idle, red in its last 3 days', () => {
    expect(creditCountdowns({ cursorKeys: [key({ enabled: false, state: 'off' })], firecrawl: null, now: NOW })[0]).toMatchObject({
      idle: true,
      tone: 'warn',
      // The status line's nudge says spend-down is off, once.
      leftLine: '',
    })
    const soon = creditCountdowns({ cursorKeys: [key({ enabled: false, state: 'off', creditsExpireAt: '2026-10-25T00:00:00Z' })], firecrawl: null, now: NOW })
    expect(soon[0].tone).toBe('danger')
  })

  it('skips keys with no expiry date and an expired key is not idle', () => {
    expect(creditCountdowns({ cursorKeys: [key({ creditsExpireAt: null })], firecrawl: null, now: NOW })).toEqual([])
    // A date typed for a past month: the server sends the real end, and the card counts to that (2026-12-20).
    const end = new Date(NOW.getTime() + 2 * 86_400_000).toISOString()
    const [rolled] = creditCountdowns({ cursorKeys: [key({ creditsExpireAt: '2026-09-01T00:00:00Z', creditsEndAt: end })], firecrawl: null, now: NOW })
    expect(rolled).toMatchObject({ verb: 'expires', daysLeft: 2, tone: 'ok' })
    expect(rolled!.leftLine).not.toMatch(/ended/)
    expect(cursorCreditsEndedNote([{ creditsExpireAt: '2026-09-01T00:00:00Z', creditsEndAt: end, state: 'active' }], NOW)).toBeNull()
    const expired = creditCountdowns({ cursorKeys: [key({ enabled: false, creditsExpireAt: '2026-10-01T00:00:00Z' })], firecrawl: null, now: NOW })[0]
    expect(expired).toMatchObject({ daysLeft: 0, idle: false, tone: 'neutral', leftLine: 'These credits have ended. The key itself may still work.' })
  })
})

// Scorecard 2026-12-03 C4: the Firecrawl card showed a green bar and "credits left until the
// reset" while the pace line lower down said the balance runs out first.
describe('a Firecrawl balance that runs out before its reset', () => {
  const firecrawl = { remaining: 20_614, limit: 100_000, periodEnd: '2026-11-23T00:00:00Z' }
  it('says when it runs out, in amber, at the pace the page shows', () => {
    const [card] = creditCountdowns({ cursorKeys: [], firecrawl, firecrawlPace: { perDay: 1_350, unused: 0 }, now: NOW })
    expect(card).toMatchObject({ provider: 'firecrawl', tone: 'warn' })
    expect(card.runsOut).toMatch(/^7 Nov/)
    expect(card.leftLine).toBe(`At about 1,350 a day, they run out about ${card.runsOut}, before the reset.`)
  })
  it('stays green when the balance lasts, or the pace is unknown', () => {
    for (const firecrawlPace of [{ perDay: 100, unused: 17_000 }, null, { perDay: 0, unused: 0 }]) {
      const [card] = creditCountdowns({ cursorKeys: [], firecrawl, firecrawlPace, now: NOW })
      expect(card).toMatchObject({ tone: 'ok', leftLine: '', runsOut: null })
    }
  })
})

describe('one value source on /credits (2026-11-19)', () => {
  // The owner's key: typed 4 January, and Cursor's meter knows 07:38 UTC. At 16:55 in Japan on the 2nd it said "3 days".
  it('counts real time: never more than is left', () => {
    const at = (creditsEndAt: string) => creditCountdowns({ cursorKeys: [{ id: 'k', label: null, keyHint: null, enabled: true, creditsExpireAt: '2027-01-04T23:59:59+00:00', creditsEndAt, dailyLimit: 100, dispatchedToday: 0, state: 'active', scoreboard: null }], firecrawl: null, now: new Date('2027-01-02T07:55:00Z') })[0]!
    expect(at('2027-01-04T07:38:22.000Z')).toMatchObject({ left: { n: 47, unit: 'hours' }, date: expect.stringMatching(/^\d Jan 2027 \d\d:38$/) })
    expect(at('2027-01-04T23:59:59+00:00')).toMatchObject({ left: { n: 2, unit: 'days' }, date: 'the end of 4 Jan 2027' })
    expect(timeLeftWords({ n: 0, unit: 'hours' })).toBe('under 1 hour')
  })

  it('shortens a key hint to its prefix and last characters', () => {
    expect(shortKeyHint('crsr_8821bf7...2487')).toBe('crsr_…2487')
    expect(shortKeyHint('crsr_e76…c203')).toBe('crsr_…c203')
    expect(shortKeyHint('custom-label')).toBe('custom-label')
  })

  it('counts hours under two days the way the worker flag rounds them', () => {
    const now = new Date('2026-11-18T00:00:00Z')
    // 32 h 40 min left: the flag says "32 h", so does the card.
    const [card] = creditCountdowns({
      cursorKeys: [{ id: 'k', label: 'kensaurus', keyHint: null, enabled: false, creditsExpireAt: '2026-11-19T08:40:00Z', dailyLimit: 40, dispatchedToday: 0, state: 'off', scoreboard: null }],
      firecrawl: null,
      now,
    })
    expect(card.left).toEqual({ n: 32, unit: 'hours' })
    expect(card.daysLeft).toBe(2)
  })
})

// Live walk 2026-12-01: Spend credits listed two Cursor keys "Expired" while
// Integrations said Cursor "Working". Both pages now say the same sentence.
describe('cursorCreditsEndedNote', () => {
  const k = (over: Partial<CountdownCursorKey & { status: string }>) => ({ creditsExpireAt: '2026-11-30T00:00:00Z', state: 'active', status: 'active', ...over })
  it('is null when no key has ended credits', () => {
    expect(cursorCreditsEndedNote([k({})], NOW)).toBeNull()
    expect(cursorCreditsEndedNote([k({ creditsExpireAt: null })], NOW)).toBeNull()
  })
  it('says the current key works when another key still has credits', () => {
    const old = { creditsExpireAt: '2026-10-01T00:00:00Z' }
    expect(cursorCreditsEndedNote([k(old), k({ ...old, state: 'expired' }), k({})], NOW)).toBe(
      'The free credits on 2 old Cursor keys ended. The current key works, so fixes still run.',
    )
  })
  it('never calls a refused or revoked key "current"', () => {
    const old = k({ creditsExpireAt: '2026-10-01T00:00:00Z' })
    expect(cursorCreditsEndedNote([old, k({ state: 'key_unusable' }), k({ status: 'revoked' })], NOW)).toBe(
      'The free credits on 1 old Cursor key ended. A key can keep working after its credits end; Integrations shows whether it does.',
    )
  })
})
