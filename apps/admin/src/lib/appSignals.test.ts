/**
 * The Apps page ranking (2026-11-18): ten apps that all said "Bugs to fix"
 * now rank by what is actually wrong, unknown is never zero, and the headline
 * names the worst three instead of "All 10 apps need you".
 */
import { describe, expect, it } from 'vitest'
import type { PortfolioCard } from './portfolioTypes'
import type { SetupProject } from './useSetupStatus'
import { appSignals, appsLead, appsNeedingYou, clearSentence, lastCheckIns, lastShipOf, rankApps, shortAge } from './appSignals'

const NOW = Date.parse('2026-11-18T12:00:00Z')
const hoursAgo = (h: number) => new Date(NOW - h * 3600_000).toISOString()

const card = (over: Partial<PortfolioCard>): PortfolioCard => ({
  projectId: over.name ?? 'p',
  // The deploys were read and none was recorded (absent = not read, r8 follow-up 6).
  lastDeploy: null,
  name: 'p',
  slug: null,
  kind: 'app',
  kindSource: 'declared',
  worst: 'drift',
  elements: {},
  error: null,
  needsLook: [],
  openReports: 0,
  sdk: [{ projectId: 'p', package: '@mushi-mushi/web', version: '1.33.0', latest: '1.33.0', status: 'current', reason: 'Latest.' }],
  latestRelease: null,
  radar: { checkedAt: hoursAgo(3), status: 'pass', open: { error: 0, warn: 0, info: 0 }, unchecked: 0, errored: 0 },
  spend: { llmUsd30d: 0, llmCalls30d: 0, partial: false, autofixCapUsd: null, monthlyLlmBudgetUsd: null, capsKnown: true },
  unreadable: [],
  ciFailsToday: 0,
  ...over,
})

const NONE = new Map<string, string | null>()

describe('appSignals', () => {
  it('reads each signal, and an unknown one stays null instead of 0', () => {
    const s = appSignals(
      card({
        name: 'a',
        openReports: 7,
        unreadable: ['reports', 'ci'],
        ciFailsToday: 2,
        latestRelease: { version: 'v2', publishedAt: hoursAgo(24 * 10 + 1) },
        sdk: [{ projectId: 'a', package: '@mushi-mushi/web', version: '1.30.0', latest: '1.33.0', status: 'behind', reason: '' }],
      }),
      new Map([['a', hoursAgo(24 * 9)]]),
      NOW,
    )
    expect(s.openBugs).toEqual({ value: 7, atLeast: true })
    expect(s.ciFailsToday).toEqual({ value: 2, atLeast: true })
    expect(s.releaseAgeDays).toBe(10)
    expect(s.sdk).toBe('behind')
    expect(s.sdkNote).toBe('@mushi-mushi/web 1.30.0 → 1.33.0')
    expect(s.checkIn.freshness).toBe('cold')
    expect(s.reasons.map((r) => r.id)).toEqual(['ci', 'bugs', 'silent', 'sdk'])
    expect(s.reasons[0]!.short).toBe('2+ code checks failing')

    const blank = appSignals(card({ name: 'b', ciFailsToday: null, radar: { checkedAt: null, status: 'never_run', open: { error: 0, warn: 0, info: 0 }, unchecked: 0, errored: 0 }, sdk: [] }), NONE, NOW)
    expect(blank.ciFailsToday).toBeNull()
    expect(blank.risks).toBeNull()
    expect(blank.risksNote).toBe('The risk checks have not run yet')
    expect(blank.sdk).toBe('unknown')
    // Missing from the setup list: unknown, not "never checked in".
    expect(blank.checkIn.freshness).toBe('unknown')
    expect(blank.releaseAgeDays).toBeNull()
  })

  // Console walk r8 (2026-12-11, #10): "Release age mushi-mushi 204d" from v3.0.0 / "v2.0.0 Browser Test" /
  // "v1.5.0 QA Test Release" while the app deployed 1 h before. The newest ship counts, deploy or release.
  it('reads release age from the newest ship (a deploy an hour ago beats a release 204 days ago)', () => {
    const old = { version: 'v3.0.0', publishedAt: hoursAgo(24 * 204) }
    const deployed = appSignals(card({ name: 'm', latestRelease: old, lastDeploy: { label: '3568c91', at: hoursAgo(1) } }), NONE, NOW)
    expect(deployed.releaseAgeDays).toBe(0)
    expect(lastShipOf({ latestRelease: old, lastDeploy: { label: '3568c91', at: hoursAgo(1) } })).toEqual({ kind: 'deploy', label: '3568c91', at: hoursAgo(1) })
    // A release newer than the last deploy wins.
    expect(lastShipOf({ latestRelease: { version: 'v4', publishedAt: hoursAgo(2) }, lastDeploy: { label: 'abc1234', at: hoursAgo(30) } })).toMatchObject({ kind: 'release', label: 'v4' })
    // Neither dated: no age.
    expect(appSignals(card({ name: 'n', latestRelease: { version: 'v1', publishedAt: null }, lastDeploy: null }), NONE, NOW).releaseAgeDays).toBeNull()
    // No deploy recorded (read): the release is the newest ship.
    expect(appSignals(card({ name: 'o', latestRelease: old }), NONE, NOW).releaseAgeDays).toBe(204)
    // r8 follow-up 6: the deploys were not read (no lastDeploy sent): not read, never the 204-day release alone.
    const unread = { ...card({ name: 'u', latestRelease: old }) }
    delete unread.lastDeploy
    expect(lastShipOf(unread)).toBe('unread')
    expect(appSignals(unread, NONE, NOW).releaseAgeDays).toBeNull()
  })

  it('a failed risk check and an unreadable one are unknown, never "no risks"', () => {
    expect(appSignals(card({ name: 'c', radar: { checkedAt: hoursAgo(1), status: 'error', open: { error: 0, warn: 0, info: 0 }, unchecked: 0, errored: 2 } }), NONE, NOW).risks).toBeNull()
    expect(appSignals(card({ name: 'd', unreadable: ['findings'] }), NONE, NOW).risksNote).toBe('Not every risk check could be read')
  })
})

describe('bugs and library updates', () => {
  it('counts them apart, and a few urgent bugs weigh more than many updates', () => {
    const noisy = card({ name: 'noisy', openReports: 11, libraryUpdates: 9 })
    const urgent = card({ name: 'urgent', openReports: 2, libraryUpdates: 0, urgentBugs: 2 })
    const s = appSignals(noisy, NONE, NOW)
    expect(s.openBugs.value).toBe(2)
    expect(s.updates).toBe('9 library updates')
    expect(s.reasons.map((r) => r.short)).toEqual(['2 open bugs', '9 library updates'])
    expect(s.reasons.map((r) => r.to)).toEqual(['/reports', '/reports?status=open&source=update'])
    expect(rankApps([noisy, urgent], NONE, NOW).map((r) => r.card.name)).toEqual(['urgent', 'noisy'])
    expect(appSignals(urgent, NONE, NOW).reasons[0]!.short).toBe('2 open bugs (2 urgent)')
  })
})

describe('rankApps', () => {
  // Every one of these used to read "Bugs to fix" with nothing standing out.
  const apps = [
    card({ name: 'many-bugs', openReports: 12 }),
    card({ name: 'ci-red', openReports: 2, ciFailsToday: 4 }),
    card({ name: 'risky', openReports: 1, radar: { checkedAt: hoursAgo(1), status: 'fail', open: { error: 3, warn: 0, info: 0 }, unchecked: 0, errored: 0 } }),
    card({ name: 'one-bug', openReports: 1 }),
    card({ name: 'clear', openReports: 0, worst: 'ok' }),
    card({ name: 'broken', error: 'could not be composed', worst: 'error' }),
  ]

  it('broken first, then by score: CI failing today and serious risks outrank a long bug list', () => {
    const ranked = rankApps(apps, NONE, NOW)
    expect(ranked.map((r) => r.card.name)).toEqual(['broken', 'ci-red', 'risky', 'many-bugs', 'one-bug', 'clear'])
    expect(ranked[0]!.tier).toBe(0)
    expect(ranked.at(-1)!.reasons).toEqual([])
  })

  it('or A to Z', () => {
    expect(rankApps(apps, NONE, NOW, 'name').map((r) => r.card.name)).toEqual(['broken', 'ci-red', 'clear', 'many-bugs', 'one-bug', 'risky'])
  })
})

describe('which apps need you', () => {
  it('lists them worst first, each with its reasons and their numbers', () => {
    const ranked = rankApps(
      [card({ name: 'a', openReports: 1 }), card({ name: 'b', openReports: 2, ciFailsToday: 1 }), card({ name: 'c', openReports: 9 }), card({ name: 'd', openReports: 3 }), card({ name: 'ok', worst: 'ok' })],
      NONE,
      NOW,
    )
    const needing = appsNeedingYou(ranked)
    expect(needing.map((r) => r.card.name)).toEqual(['b', 'c', 'd', 'a'])
    expect(needing[0]!.reasons.map((r) => r.short)).toEqual(['1 code check failing', '2 open bugs'])
  })

  // Console review 2026-12-18 G4: the day after a weekly release, every app was "behind".
  it('an app one release behind, that release out this week, is "new", with no SDK chore', () => {
    const r = rankApps([card({ name: 'a', sdk: [{ projectId: 'a', package: 'x', version: '1.48.0', latest: '1.49.0', status: 'behind', fresh: true, reason: '' }] })], NONE, NOW)[0]!
    expect(r.sdk).toBe('new')
    expect(r.sdkNote).toBe('x 1.48.0; 1.49.0 came out this week')
    expect(r.reasons.map((x) => x.id)).not.toContain('sdk')
  })

  it('never says an app needs you when only chores are left', () => {
    const chores = rankApps([card({ name: 'a', sdk: [{ projectId: 'a', package: 'x', version: '1', latest: '2', status: 'behind', reason: '' }] }), card({ name: 'b' })], NONE, NOW)
    expect(appsNeedingYou(chores)).toEqual([])
    expect(clearSentence(chores)).toBe('No app needs you right now. 1 app has small chores, like an SDK update.')
    expect(clearSentence(rankApps([card({ name: 'ok', worst: 'ok' })], NONE, NOW))).toBe('ok is clear.')
  })
})

describe('helpers', () => {
  it('shortAge fits a heat cell', () => {
    expect(shortAge(hoursAgo(0.2), NOW)).toBe('12m')
    expect(shortAge(hoursAgo(5), NOW)).toBe('5h')
    expect(shortAge(hoursAgo(24 * 9 + 2), NOW)).toBe('9d')
    expect(shortAge(null, NOW)).toBe('never')
  })

  it('lastCheckIns reads the SDK step of each setup project', () => {
    const p = (id: string, seen: string | null | undefined): SetupProject => ({
      project_id: id, project_name: id, project_slug: id, created_at: '', required_total: 0, required_complete: 0, total: 0, complete: 0, done: true, report_count: 0, fix_count: 0, merged_fix_count: 0,
      steps: seen === undefined ? [] : [{ id: 'sdk_installed', label: '', description: '', complete: true, required: true, cta_to: '', cta_label: '', diagnostic: { last_sdk_seen_at: seen, last_sdk_origin: null, last_sdk_user_agent: null, last_sdk_endpoint_host: null } }],
    })
    const m = lastCheckIns([p('a', hoursAgo(1)), p('b', null), p('c', undefined)])
    expect(m.get('a')).toBe(hoursAgo(1))
    expect(m.has('b') && m.get('b')).toBeNull()
    expect(m.get('c')).toBeNull()
    expect(m.has('z')).toBe(false)
  })
})

describe('what is said first on All apps (ADR 0167, 0168)', () => {
  const lead = (cards: PortfolioCard[]) => appsLead(rankApps(cards, NONE, NOW))

  it('names the worst app, what is wrong with it, and how many need you; the button opens that app', () => {
    const said = lead([card({ name: 'calm' }), card({ name: 'ci-red', ciFailsToday: 4, openReports: 1 }), card({ name: 'buggy', openReports: 2 })])!
    expect(said.headline).toBe('Start with ci-red: 4 code checks failing.')
    expect(said.facts).toContain('2 of 3 apps need you. Worst first counts failed checks, risks and open bugs together.')
    const plain = lead([card({ name: 'a', openReports: 5 }), card({ name: 'b', openReports: 2 })])!
    expect(plain.facts).toContain('The worst one is first.')
    expect(said.action).toMatchObject({ label: 'See what failed', projectId: 'ci-red' })
    // The CI page shows 2 hours by itself: failures from this morning were not there (2026-12-27).
    expect(said.action!.to).toBe('/ci?broke=today&project=ci-red#ci-broke')
  })

  it('has no button when no app needs you, and says nothing with no apps', () => {
    expect(lead([card({ name: 'a' }), card({ name: 'b' })])).toEqual({ headline: 'All 2 apps are clear.' })
    expect(lead([])).toBeNull()
  })

  it('red CI alone is told as what it is, not as a small chore', () => {
    expect(lead([card({ name: 'a', ciFailsToday: 4 }), card({ name: 'b' })])).toEqual({ headline: 'No app needs you right now.', facts: '1 app had code checks fail today.' })
  })

  it('never says clear over a read that failed, and counts a group as a group', () => {
    expect(lead([card({ name: 'a', unreadable: ['ci'] }), card({ name: 'b' })])).toBeNull()
    expect(appsLead(rankApps([card({ name: 'a' })], NONE, NOW), { complete: false })).toBeNull()
    // One app needs you and another could not be read: he names the one, and says nothing about the rest.
    const partly = rankApps([card({ name: 'a', openReports: 4 }), card({ name: 'b', unreadable: ['reports'] })], NONE, NOW)
    expect(appsLead(partly)).toMatchObject({ headline: 'Start with a: 4 open bugs.', facts: undefined })
    expect(clearSentence(rankApps([card({ name: 'a', unreadable: ['ci'] })], NONE, NOW))).toBe('No app needs you, in what could be read just now.')
    expect(appsLead(rankApps([card({ name: 'a', openReports: 4 }), card({ name: 'b' })], NONE, NOW), { inGroup: true })!.facts).toBe('No other app in this group needs you.')
  })
})
