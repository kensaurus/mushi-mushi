/**
 * ADR 0131 N4: a reporter hears `fixed` when the fix is in the app (fix-live
 * proved it), or 7 days after ship when no deploy signal ever proves it, and
 * exactly once. The merge itself says `merged` (reporter-loop-notifications.test.ts).
 */
import { describe, it, expect, vi } from 'vitest'
import {
  awaitsReporterConfirmation,
  fixNoticeReason,
  fixRollout,
  markedFixed,
  fromEarlierRound,
  githubRepoKeys,
  phoneRollout,
  planFixNotices,
  reporterFacingStatus,
  reporterFixUrl,
  sweepReporterFixNotices,
  type FixLinkAttempt,
  type FixNoticeAttempt,
  type FixNoticeDeps,
  type FixNoticeReport,
  type PriorNoticeRow,
} from '../../supabase/functions/_shared/reporter-fix-notice.ts'
import type { PhoneUpdate } from '../../supabase/functions/_shared/phone-update.ts'

const NOW = new Date('2026-12-08T12:00:00Z')
const HOUR = 3_600_000
const DAY = 24 * HOUR
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString()

describe('fromEarlierRound', () => {
  it('is true only for a notice written before the last reopening', () => {
    expect(fromEarlierRound(ago(2 * HOUR), ago(HOUR))).toBe(true)
    expect(fromEarlierRound(ago(HOUR), ago(2 * HOUR))).toBe(false)
    expect(fromEarlierRound(ago(HOUR), ago(HOUR))).toBe(false)
  })

  it('is false when a date is missing or unreadable', () => {
    for (const bad of [null, undefined, '', 'soon']) {
      expect(fromEarlierRound(bad, ago(HOUR))).toBe(false)
      expect(fromEarlierRound(ago(HOUR), bad)).toBe(false)
      expect(fromEarlierRound(bad, bad)).toBe(false)
    }
  })
})

const attempt = (over: Partial<FixNoticeAttempt> = {}): FixNoticeAttempt => ({
  id: 'a1',
  project_id: 'p1',
  report_id: 'r1',
  shipped_at: ago(2 * HOUR),
  live_at: null,
  ...over,
})
const report = (over: Partial<FixNoticeReport> = {}): FixNoticeReport => ({
  id: 'r1',
  project_id: 'p1',
  status: 'fixed',
  reporter_token_hash: 'rk1_owner',
  fixed_release_id: null,
  ...over,
})
const toldMerged: PriorNoticeRow[] = [{ report_id: 'r1', notification_type: 'merged', reporter_token_hash: 'rk1_owner' }]

describe('awaitsReporterConfirmation / reporterFacingStatus (ADR 0139)', () => {
  const auto = (kind: string, verified_at: string | null = null) => ({ status: 'verified', custom_metadata: { resolution: { kind } }, verified_at })
  it('an automatic verified the reporter has not confirmed reads fixed to them', () => {
    expect(awaitsReporterConfirmation(auto('acceptance'))).toBe(true)
    expect(awaitsReporterConfirmation(auto('signal'))).toBe(true)
    expect(reporterFacingStatus(auto('signal'))).toBe('fixed')
  })
  it('a reporter or a person or a re-check that verified it reads verified', () => {
    expect(reporterFacingStatus(auto('acceptance', ago(HOUR)))).toBe('verified')
    expect(reporterFacingStatus(auto('ai_rescan'))).toBe('verified')
    expect(reporterFacingStatus({ status: 'verified', custom_metadata: null, verified_at: null })).toBe('verified')
    expect(reporterFacingStatus({ status: 'fixed', custom_metadata: { resolution: { kind: 'acceptance' } } })).toBe('fixed')
    expect(reporterFacingStatus({ status: 'dismissed', custom_metadata: { resolution: { kind: 'signal' } } })).toBe('dismissed')
  })
})

describe('fixNoticeReason', () => {
  it('live within 24 h of the deploy that proved it', () => {
    expect(fixNoticeReason({ shipped_at: ago(3 * HOUR), live_at: ago(10 * 60_000) }, NOW)).toBe('live')
    expect(fixNoticeReason({ shipped_at: ago(3 * HOUR), live_at: ago(23 * HOUR) }, NOW)).toBe('live')
  })

  it('a live sighting more than 24 h old is not announced on its own', () => {
    expect(fixNoticeReason({ shipped_at: ago(3 * DAY), live_at: ago(25 * HOUR) }, NOW)).toBeNull()
  })

  it('a late live sighting still gets its one `fixed` at 7 days, worded "in the app"', () => {
    expect(fixNoticeReason({ shipped_at: ago(7.5 * DAY), live_at: ago(5 * DAY) }, NOW)).toBe('live')
  })

  it('unproven only between 7 and 8 days after ship', () => {
    expect(fixNoticeReason({ shipped_at: ago(6.9 * DAY), live_at: null }, NOW)).toBeNull()
    expect(fixNoticeReason({ shipped_at: ago(7 * DAY), live_at: null }, NOW)).toBe('unproven')
    expect(fixNoticeReason({ shipped_at: ago(7.9 * DAY), live_at: null }, NOW)).toBe('unproven')
    // A sweep that was down that whole day sends nothing rather than a stale message.
    expect(fixNoticeReason({ shipped_at: ago(8.1 * DAY), live_at: null }, NOW)).toBeNull()
  })
})

describe('planFixNotices', () => {
  const plan = (over: { attempts?: FixNoticeAttempt[]; reports?: FixNoticeReport[]; prior?: PriorNoticeRow[]; newer?: Array<Pick<FixNoticeAttempt, 'report_id' | 'shipped_at'>> } = {}) =>
    planFixNotices({
      attempts: over.attempts ?? [attempt({ live_at: ago(HOUR) })],
      reports: over.reports ?? [report()],
      prior: over.prior ?? toldMerged,
      newer: over.newer,
      now: NOW,
    })

  it('after a reopening, only what shipped and was said since then counts', () => {
    const reopened = [report({ reopened_at: ago(2 * HOUR) })]
    const said = (type: string, at: string) => ({ report_id: 'r1', notification_type: type, reporter_token_hash: 'rk1_owner', status: 'sent', created_at: at })
    const first = [said('merged', ago(9 * HOUR)), said('fixed', ago(8 * HOUR))]
    const second = [attempt({ shipped_at: ago(1.5 * HOUR), live_at: ago(HOUR) })]
    // The second fix was announced as merged: its "fixed" goes out too, once.
    expect(plan({ reports: reopened, attempts: second, prior: [...first, said('merged', ago(1.5 * HOUR))] })).toEqual([
      { projectId: 'p1', reportId: 'r1', reporterTokenHash: 'rk1_owner', reason: 'live', reopenedAt: ago(2 * HOUR) },
    ])
    expect(plan({ reports: reopened, attempts: second, prior: [...first, said('merged', ago(1.5 * HOUR)), said('fixed', ago(HOUR))] })).toEqual([])
    // A "merged" from before the reopening promises nothing now.
    expect(plan({ reports: reopened, attempts: second, prior: first })).toEqual([])
    // The first fix, closed by hand again before it was live: "we'll tell you once it's in the app" is kept.
    const old = [attempt({ shipped_at: ago(9 * HOUR), live_at: ago(HOUR) })]
    const prior = [...first, said('merged', ago(1.5 * HOUR))]
    expect(plan({ reports: reopened, attempts: old, prior })).toHaveLength(1)
    // A second fix shipped since: the first one going live says nothing about it.
    expect(plan({ reports: reopened, attempts: old, prior, newer: [{ report_id: 'r1', shipped_at: ago(1.5 * HOUR) }, ...old] })).toEqual([])
  })

  it('first live sighting: one `fixed` for the reporter told `merged`', () => {
    expect(plan()).toEqual([{ projectId: 'p1', reportId: 'r1', reporterTokenHash: 'rk1_owner', reason: 'live' }])
  })

  it('a report an agent filed asks its followers only, once', () => {
    const reports = [report({ reporter_kind: 'agent', source: 'widget' })]
    const said = (type: string, who: string) => ({ report_id: 'r1', notification_type: type, reporter_token_hash: who, status: 'sent', created_at: ago(2 * HOUR) })
    // The agent was still told `merged` before the rule: that opens nothing.
    expect(plan({ reports, prior: [said('merged', 'rk1_owner')] })).toEqual([])
    const person = said('merged', 'rk1_person')
    expect(plan({ reports, prior: [person, said('fixed', 'rk1_owner')] })).toEqual([
      { projectId: 'p1', reportId: 'r1', reporterTokenHash: 'rk1_owner', reason: 'live', followersOnly: true },
    ])
    expect(plan({ reports, prior: [person, said('fixed', 'rk1_person')] })).toEqual([])
  })

  it('no `merged` notice, no `fixed`: late-silenced merges, left-open findings, pre-change reports', () => {
    expect(plan({ prior: [] })).toEqual([])
  })

  it("the owner's `fixed` already written (any key, any status) is not sent again", () => {
    expect(plan({ prior: [...toldMerged, { report_id: 'r1', notification_type: 'fixed', reporter_token_hash: 'rk1_owner', status: 'sent' }] })).toEqual([])
  })

  it('a `fixed` that did not reach the owner (pending, failed, skipped) is retried', () => {
    for (const status of ['pending', 'failed', 'skipped']) {
      expect(plan({ prior: [...toldMerged, { report_id: 'r1', notification_type: 'fixed', reporter_token_hash: 'rk1_owner', status }] })).toHaveLength(1)
    }
    for (const status of ['sent', 'held', 'discarded', 'deferred']) {
      expect(plan({ prior: [...toldMerged, { report_id: 'r1', notification_type: 'fixed', reporter_token_hash: 'rk1_owner', status }] })).toEqual([])
    }
  })

  it('a `merged` seen only in the ledger (in-app off) opens the gate', () => {
    expect(plan({ prior: [{ report_id: 'r1', notification_type: 'merged', reporter_token_hash: 'rk1_owner', status: 'skipped' }] })).toHaveLength(1)
  })

  it("a follower's `fixed` copy does not stop the owner's retry", () => {
    expect(plan({ prior: [...toldMerged, { report_id: 'r1', notification_type: 'fixed', reporter_token_hash: 'rk1_follower' }] })).toHaveLength(1)
  })

  it('only while the report is still fixed, has a reporter and no release told them', () => {
    for (const status of ['verified', 'reopened', 'dismissed', 'fixing']) expect(plan({ reports: [report({ status })] })).toEqual([])
    expect(plan({ reports: [report({ status: 'resolved' })] })).toHaveLength(1)
    expect(plan({ reports: [report({ reporter_token_hash: null })] })).toEqual([])
    expect(plan({ reports: [report({ fixed_release_id: 'rel-1' })] })).toEqual([])
  })

  it('a report fix-verifier verified from an acceptance check or a quiet signal is still told; a person-verified one is not', () => {
    // ADR 0139: the reporter confirmed nothing, so "fixed in the app, tap to confirm" is still news.
    for (const kind of ['acceptance', 'signal']) {
      expect(plan({ reports: [report({ status: 'verified', custom_metadata: { resolution: { kind } } })] })).toHaveLength(1)
    }
    for (const kind of ['ai_rescan', 'ai_probe', undefined]) {
      expect(plan({ reports: [report({ status: 'verified', custom_metadata: { resolution: { kind } } })] })).toEqual([])
    }
    expect(plan({ reports: [report({ status: 'reopened', custom_metadata: { resolution: { kind: 'acceptance' } } })] })).toEqual([])
    // The reporter already said it works (verified_at): the notice is stale.
    expect(plan({ reports: [report({ status: 'verified', custom_metadata: { resolution: { kind: 'acceptance' } }, verified_at: ago(HOUR) })] })).toEqual([])
  })

  it('never crosses projects', () => {
    expect(plan({ reports: [report({ project_id: 'p2' })] })).toEqual([])
  })

  it('one notice per report; live wins over unproven', () => {
    const out = plan({
      attempts: [attempt({ id: 'old', shipped_at: ago(7.5 * DAY) }), attempt({ id: 'new', live_at: ago(HOUR) })],
    })
    expect(out).toEqual([expect.objectContaining({ reportId: 'r1', reason: 'live' })])
  })

  it('a combined fix: the lead and each child report are told', () => {
    const out = plan({
      attempts: [attempt({ live_at: ago(HOUR) }), attempt({ id: 'child', report_id: 'r2', live_at: ago(HOUR) })],
      reports: [report(), report({ id: 'r2', reporter_token_hash: 'rk1_child' })],
      prior: [...toldMerged, { report_id: 'r2', notification_type: 'merged', reporter_token_hash: 'rk1_child' }],
    })
    expect(out.map((n) => n.reportId)).toEqual(['r1', 'r2'])
  })
})

describe('sweepReporterFixNotices', () => {
  const deps = (over: Partial<FixNoticeDeps> = {}): FixNoticeDeps => ({
    now: NOW,
    readLiveAttempts: vi.fn(async () => [attempt({ live_at: ago(HOUR) })]),
    readShippedAttempts: vi.fn(async () => []),
    readReports: vi.fn(async () => [report()]),
    readPriorNotices: vi.fn(async () => toldMerged),
    readShippedOf: vi.fn(async () => []),
    readPhoneUpdates: vi.fn(async () => []),
    firstUpdateWithFix: vi.fn(async (_a, updates) => updates[0]?.at ?? null),
    send: vi.fn(async () => {}),
    ...over,
  })

  it('reads the right windows and sends the live notice', async () => {
    const d = deps()
    const out = await sweepReporterFixNotices(d)
    expect(out).toMatchObject({ candidates: 1, sent: 1, live: 1, unproven: 0, failed: 0 })
    expect(d.readLiveAttempts).toHaveBeenCalledWith(ago(DAY))
    expect(d.readShippedAttempts).toHaveBeenCalledWith(ago(8 * DAY), ago(7 * DAY))
    expect(d.send).toHaveBeenCalledWith({ projectId: 'p1', reportId: 'r1', reporterTokenHash: 'rk1_owner', reason: 'live' })
  })

  it('asks for newer fixes of a reopened report only', async () => {
    const d = deps()
    await sweepReporterFixNotices(d)
    expect(d.readShippedOf).not.toHaveBeenCalled()
    const back = deps({ readReports: vi.fn(async () => [report({ reopened_at: ago(3 * HOUR) })]), readShippedOf: vi.fn(async () => [{ report_id: 'r1', shipped_at: ago(1) }]) })
    expect(await sweepReporterFixNotices(back)).toMatchObject({ sent: 0 })
    expect(back.readShippedOf).toHaveBeenCalledWith(['r1'])
  })

  it('an app with no deploy signal: the 7-day notice, once the `fixed` row exists it stops', async () => {
    const prior: PriorNoticeRow[] = [...toldMerged]
    const send = vi.fn(async () => {
      prior.push({ report_id: 'r1', notification_type: 'fixed', reporter_token_hash: 'rk1_owner', status: 'sent' })
    })
    const d = deps({
      readLiveAttempts: vi.fn(async () => []),
      readShippedAttempts: vi.fn(async () => [attempt({ shipped_at: ago(7.2 * DAY) })]),
      readPriorNotices: vi.fn(async () => [...prior]),
      send,
    })
    expect(await sweepReporterFixNotices(d)).toMatchObject({ sent: 1, unproven: 1 })
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ reason: 'unproven' }))
    expect(await sweepReporterFixNotices(d)).toMatchObject({ sent: 0 })
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('a failed send is counted and retried next tick, never thrown', async () => {
    const d = deps({ send: vi.fn(async () => { throw new Error('in-app write failed') }) })
    expect(await sweepReporterFixNotices(d)).toMatchObject({ sent: 0, failed: 1 })
  })

  describe('a report from a phone app goes by phone updates, not by the web deploy', () => {
    const phone = { platform: 'android', url: '' }
    const update = (at: string, over: Partial<PhoneUpdate> = {}): PhoneUpdate => ({ projectId: 'p1', at, runId: '1', platforms: ['ios', 'android'], commit: 'abc1234', ...over })
    const from = (environment: unknown, over: Partial<FixNoticeDeps> = {}) => deps({ readReports: vi.fn(async () => [report({ environment })]), ...over })

    it('a web deploy alone sends nothing yet, and the 7-day sentence on time', async () => {
      const d = from(phone)
      expect(await sweepReporterFixNotices(d)).toMatchObject({ sent: 0 })
      const weekOld = attempt({ shipped_at: ago(7.2 * DAY), live_at: ago(7 * DAY) })
      const late = from(phone, { readLiveAttempts: vi.fn(async () => []), readShippedAttempts: vi.fn(async () => [weekOld]) })
      expect(await sweepReporterFixNotices(late)).toMatchObject({ sent: 1, unproven: 1, live: 0 })
    })

    it('an update for its platform that contains the fix sends "in the app", also days after the web deploy', async () => {
      const shipped = attempt({ shipped_at: ago(3 * DAY), live_at: ago(3 * DAY - HOUR) })
      const d = from(phone, { readLiveAttempts: vi.fn(async () => []), readShippedAttempts: vi.fn(async (_f, _t, ids) => (ids ? [shipped] : [])), readPhoneUpdates: vi.fn(async () => [update(ago(HOUR))]) })
      expect(await sweepReporterFixNotices(d)).toMatchObject({ sent: 1, live: 1 })
      expect(d.readShippedAttempts).toHaveBeenCalledWith(ago(8 * DAY), ago(0), ['p1'])
    })

    it('an app without a website: the update is enough', async () => {
      const shipped = attempt({ shipped_at: ago(5 * HOUR), live_at: null })
      const over = { readLiveAttempts: vi.fn(async () => []), readShippedAttempts: vi.fn(async (_f: string, _t: string, ids?: string[]) => (ids ? [shipped] : [])) }
      expect(await sweepReporterFixNotices(from(phone, { ...over, readPhoneUpdates: vi.fn(async () => [update(ago(HOUR))]) }))).toMatchObject({ sent: 1, live: 1 })
      expect(await sweepReporterFixNotices(from(phone, over))).toMatchObject({ sent: 0 })
    })

    it('not for the other platform, an update from before the fix, or one that does not contain it', async () => {
      const readPhoneUpdates = (u: PhoneUpdate) => ({ readPhoneUpdates: vi.fn(async () => [u]) })
      expect(await sweepReporterFixNotices(from(phone, readPhoneUpdates(update(ago(HOUR), { platforms: ['ios'] }))))).toMatchObject({ sent: 0 })
      const older = from(phone, { ...readPhoneUpdates(update(ago(3 * HOUR))), readLiveAttempts: vi.fn(async () => [attempt({ shipped_at: ago(2 * HOUR), live_at: ago(HOUR) })]) })
      expect(await sweepReporterFixNotices(older)).toMatchObject({ sent: 0 })
      expect(older.firstUpdateWithFix).not.toHaveBeenCalled()
      expect(await sweepReporterFixNotices(from(phone, { ...readPhoneUpdates(update(ago(HOUR))), firstUpdateWithFix: vi.fn(async () => null) }))).toMatchObject({ sent: 0 })
    })

    it('a website, and a report that does not say, are told by the web deploy as before', async () => {
      for (const env of [{ platform: 'Win32', url: 'https://app.example.com/x', native: { capacitor: true } }, { platform: 'manual' }, null, undefined]) {
        expect(await sweepReporterFixNotices(from(env)), JSON.stringify(env)).toMatchObject({ sent: 1, live: 1 })
      }
    })

    it('asks GitHub only about a fix that would be announced', async () => {
      const told = from(phone, { readPhoneUpdates: vi.fn(async () => [update(ago(HOUR))]), readPriorNotices: vi.fn(async () => [...toldMerged, { report_id: 'r1', notification_type: 'fixed', reporter_token_hash: 'rk1_owner', status: 'sent' }]) })
      expect(await sweepReporterFixNotices(told)).toMatchObject({ sent: 0 })
      expect(told.firstUpdateWithFix).not.toHaveBeenCalled()
    })
  })

  it('nothing to read: no report or notice reads', async () => {
    const d = deps({ readLiveAttempts: vi.fn(async () => []) })
    expect(await sweepReporterFixNotices(d)).toMatchObject({ candidates: 0, sent: 0 })
    expect(d.readReports).not.toHaveBeenCalled()
  })
})

describe('fixRollout (the widget state)', () => {
  it('live once the newest shipped attempt was seen live', () => {
    expect(fixRollout([{ shipped_at: ago(2 * DAY), live_at: null }, { shipped_at: ago(DAY), live_at: ago(HOUR) }], NOW)).toBe('live')
  })

  it('fixed again by a new merge: checking, whatever the old fix did', () => {
    expect(fixRollout([{ shipped_at: ago(20 * DAY), live_at: ago(19 * DAY) }, { shipped_at: ago(HOUR), live_at: null }], NOW)).toBe('checking')
  })

  it('checking while shipped less than 7 days ago and not seen live', () => {
    expect(fixRollout([{ shipped_at: ago(2 * DAY), live_at: null }], NOW)).toBe('checking')
  })

  it('unproven after 7 days, matching the 7-day notice', () => {
    expect(fixRollout([{ shipped_at: ago(7 * DAY), live_at: null }], NOW)).toBe('unproven')
  })

  it('a phone report reads live only once its reporter was told so for this fix', () => {
    const live = [attempt({ shipped_at: ago(2 * DAY), live_at: ago(DAY) })]
    const sent = (fixReason: string, at: string) => [{ notification_type: 'fixed', payload: { fixReason }, created_at: at }]
    const phone = { platform: 'ios' }
    expect(fixRollout(live, NOW, phoneRollout(phone, []))).toBe('checking')
    expect(fixRollout(live, NOW, phoneRollout(phone, sent('live', ago(HOUR))))).toBe('live')
    expect(fixRollout(live, NOW, phoneRollout(phone, sent('unproven', ago(HOUR))))).toBe('checking')
    // Told about an earlier fix of the same bug.
    expect(fixRollout(live, NOW, phoneRollout(phone, sent('live', ago(3 * DAY))))).toBe('checking')
    expect(fixRollout([attempt({ shipped_at: ago(9 * DAY), live_at: ago(8 * DAY) })], NOW, phoneRollout(phone, []))).toBe('unproven')
    expect(fixRollout(live, NOW, phoneRollout({ platform: 'Win32' }, []))).toBe('live')
  })

  it('a person marked it fixed: in the app, never "coming in the next update"', () => {
    const byPerson = markedFixed([{ notification_type: 'fixed', payload: { message: 'm' } }])
    expect(fixRollout([], NOW, null, byPerson)).toBe('live')
    // A merged fix that is not live yet still says so.
    expect(fixRollout([{ shipped_at: ago(HOUR), live_at: null }], NOW, null, byPerson)).toBe('checking')
    expect(markedFixed([{ notification_type: 'fixed', payload: { fixReason: 'unproven' } }])).toBe(false)
    expect(markedFixed([{ notification_type: 'merged', payload: {} }])).toBe(false)
  })

  it('null without a shipped attempt or a person who marked it (fixed by a release)', () => {
    expect(fixRollout([], NOW)).toBeNull()
    expect(fixRollout([{ shipped_at: null, live_at: null }], NOW)).toBeNull()
  })
})

// Plan A2, §I.5: a report closed through another PR links to the change that fixed it.
describe('reporterFixUrl (the widget\'s "See the fix")', () => {
  const OWN = 'https://github.com/acme/app/pull/1391'
  const BATCH = 'https://github.com/acme/app/pull/1392'
  const link = (over: Partial<FixLinkAttempt> = {}): FixLinkAttempt => ({
    shipped_at: ago(HOUR),
    pr_url: OWN,
    pr_state: 'merged',
    merged_at: ago(HOUR),
    merged_via_pr_url: null,
    ...over,
  })
  const REPOS = githubRepoKeys(['https://github.com/Acme/App.git'])
  const fix = (attempts: FixLinkAttempt[]) => reporterFixUrl(attempts, REPOS)

  it("the fix's own PR when it merged", () => {
    expect(fix([link()])).toBe(OWN)
    expect(fix([link({ merged_at: null })])).toBe(OWN)
  })

  it('the PR it shipped through when its own PR was closed unmerged', () => {
    expect(fix([link({ pr_state: 'closed', merged_at: null, merged_via_pr_url: BATCH })])).toBe(BATCH)
    // A closed, unmerged PR is never the link, even with nothing else to show.
    expect(fix([link({ pr_state: 'closed', merged_at: null })])).toBeNull()
  })

  it('the newest shipped attempt decides, as for fixRollout', () => {
    const old = link({ shipped_at: ago(20 * DAY), pr_url: 'https://github.com/acme/app/pull/10' })
    expect(fix([link(), old])).toBe(OWN)
    expect(fix([old, link({ pr_state: 'closed', merged_at: null, merged_via_pr_url: BATCH })])).toBe(BATCH)
  })

  it('only a plain GitHub pull request page', () => {
    for (const bad of [
      'http://github.com/acme/app/pull/1',
      'https://github.com/acme/app/pull/1?x=1',
      'https://github.com/acme/app/pull/1#frag',
      'https://github.com/acme/app/commit/abc',
      'https://evil.example/acme/app/pull/1',
      'https://github.com.evil.example/acme/app/pull/1',
      'javascript:alert(1)',
      '',
    ]) {
      expect(fix([link({ pr_url: bad })])).toBeNull()
      expect(fix([link({ pr_state: 'closed', merged_at: null, merged_via_pr_url: bad })])).toBeNull()
    }
  })

  it("only a PR in one of the project's connected repos", () => {
    expect(fix([link({ pr_url: 'https://github.com/other/app/pull/1' })])).toBeNull()
    expect(fix([link({ pr_state: 'closed', merged_at: null, merged_via_pr_url: 'https://github.com/acme/other/pull/2' })])).toBeNull()
    expect(reporterFixUrl([link()], new Set())).toBeNull()
  })

  it('githubRepoKeys reads repo URLs the way github.ts does, lower-cased', () => {
    expect([...githubRepoKeys(['https://github.com/Acme/App', 'https://www.github.com/acme/web.git/', null, 'https://gitlab.com/a/b', ''])])
      .toEqual(['acme/app', 'acme/web'])
  })

  it('null without a shipped attempt (fixed by hand)', () => {
    expect(fix([])).toBeNull()
    expect(fix([link({ shipped_at: null })])).toBeNull()
  })
})
