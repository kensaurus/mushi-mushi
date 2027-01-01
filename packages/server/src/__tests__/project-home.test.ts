/**
 * FILE: project-home.test.ts
 * PURPOSE: The per-app Home's decisions (_shared/project-home.ts): each
 *          health light, the release stations, "Needs you" ranking and
 *          counts (the same pipeline groups /pipeline shows), the sitemap
 *          tree and route normalising, week-over-week rows and grouped
 *          activity lines, platforms and the live URL, and when a thumbnail
 *          may be captured on view.
 */

import { describe, expect, it } from 'vitest'
import {
  buildActivity,
  buildNeedsYou,
  withoutLiveAutofixCause,
  appAddresses,
  belongsToApp,
  buildSitemap,
  buildStations,
  latestSeenVersion,
  releaseVersion,
  buildWeek,
  dailyCounts,
  dailyOriginCounts,
  reportOrigin,
  ciSignal,
  currentTrain,
  detectPlatforms,
  errorsSignal,
  keyKind,
  median,
  NEEDS_YOU_MAX,
  normalizeRoute,
  pickLiveUrl,
  sdkSignal,
  setupSignal,
  shouldAutoCapture,
  siteSignal,
  edgeCanarySummary,
  waitingBySeverity,
  type CiJobRow,
  type HealthSignal,
} from '../../supabase/functions/_shared/project-home.ts'
import type { PipelineStage } from '../../supabase/functions/_shared/pipeline-view.ts'
import { SITE_WATCH_SENTENCE, siteWatchFailedSentence } from '../../supabase/functions/_shared/check-outcome.ts'

const NOW = new Date('2026-10-27T12:00:00Z')
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString()
const H = 3600_000
const SDK_HREF = '/connect?project=p#connect-sdk-health'

describe('siteSignal', () => {
  // J7 (user-walk 2026-12-06): a local app was told to turn on the live-site watch.
  it('an app marked as having no live site: not applicable, no nag, and an undo', () => {
    const s = siteSignal({ watch: null, brokenPages: 0, medianLatencyMs: null, now: NOW, noLiveSite: true })
    expect(s).toMatchObject({ headline: 'Not applicable', status: 'ok', connect: null, liveSite: 'none' })
  })

  it('suggests the choice when every check-in was local, and never decides it', () => {
    const s = siteSignal({ watch: null, brokenPages: 0, medianLatencyMs: null, now: NOW, looksLocal: true })
    expect(s).toMatchObject({ headline: 'Not watched', liveSite: 'suggest' })
    expect(s.detail).toBe('Looks like a local app. Mark it as having no live site?')
    expect(siteSignal({ watch: null, brokenPages: 0, medianLatencyMs: null, now: NOW }).liveSite).toBeUndefined()
  })

  const watch = { base_url: 'https://glot.it', status: 'active', last_checked_at: ago(2 * H), last_error: null }

  it('is not connected without a watch, with how to connect', () => {
    const s = siteSignal({ watch: null, brokenPages: 0, medianLatencyMs: null, now: NOW })
    expect(s.status).toBe('not_connected')
    expect(s.light).toBe('off')
    expect(s.connect?.to).toBe('/inventory?tab=discovery#site-watch')
  })

  it('is red with the broken page count, before any other state', () => {
    const s = siteSignal({ watch: { ...watch, last_error: 'boom' }, brokenPages: 3, medianLatencyMs: null, now: NOW })
    expect(s.light).toBe('bad')
    expect(s.headline).toBe('3 pages broken')
  })

  it('is amber when the last check failed or is over 3 days old', () => {
    const failed = siteSignal({ watch: { ...watch, last_error: siteWatchFailedSentence('crawl timed out') }, brokenPages: 0, medianLatencyMs: null, now: NOW })
    expect(failed.light).toBe('warn')
    expect(failed.headline).toBe('Last check failed')
    expect(failed.detail).toBe('crawl timed out')
    expect(siteSignal({ watch: { ...watch, last_checked_at: ago(4 * 24 * H) }, brokenPages: 0, medianLatencyMs: null, now: NOW }).headline).toBe('Not checked lately')
  })

  // Review 2026-12-14 M3 (T4): all 8 live watches held "skipped: out of credits" and Home read
  // "Last check failed". A check that did not run says so, with its reason and no amber.
  it.each([
    SITE_WATCH_SENTENCE.skippedNoCredits,
    SITE_WATCH_SENTENCE.noCredits,
    SITE_WATCH_SENTENCE.authRejected,
    SITE_WATCH_SENTENCE.noKey,
    // A row written before the sentences moved to check-outcome.ts.
    'Mushi could not read the last check; the next hourly read retries.',
  ])('reads "did not run", never failed, for %s', (lastError) => {
    const s = siteSignal({ watch: { ...watch, last_error: lastError }, brokenPages: 0, medianLatencyMs: null, now: NOW })
    expect(s.headline).toBe('Last check did not run')
    expect(s.headline).not.toMatch(/fail/i)
    expect(s.light).toBe('off')
    expect(s.detail).toMatch(/Firecrawl|Mushi/)
  })

  // 2027-01-01: an app whose Firecrawl key was gone read "did not run" for three weeks, while the site answered.
  describe('the watch could not run, and a plain request to the front page did', () => {
    const noKey = (frontPage: { state: 'up' | 'down' | 'refused'; status: number | null; at: string }) =>
      siteSignal({ watch: { ...watch, last_checked_at: ago(20 * 24 * H), last_error: SITE_WATCH_SENTENCE.noKey, last_summary: { frontPage } }, brokenPages: 0, medianLatencyMs: null, now: NOW })

    it('says the front page is up, when, and that the other pages are not checked', () => {
      expect(noKey({ state: 'up', status: 200, at: ago(H) })).toMatchObject({
        light: 'good', headline: 'Front page is up', at: ago(H), detail: 'glot.it answers. Its other pages are not checked: No Firecrawl key for this app.',
      })
      expect(noKey({ state: 'up', status: 200, at: ago(5 * H) })).toMatchObject({ light: 'off', headline: 'Front page was up' })
    })

    it('is red only when it did not answer; a refused request is not "down"', () => {
      expect(noKey({ state: 'down', status: 502, at: ago(H) })).toMatchObject({ light: 'bad', headline: 'Front page is down' })
      expect(noKey({ state: 'down', status: null, at: ago(H) }).detail).toContain('glot.it did not answer, two times in a row.')
      expect(noKey({ state: 'refused', status: 403, at: ago(H) })).toMatchObject({ light: 'off', headline: 'Front page not checked' })
    })

    it('an old answer says nothing about today', () => {
      expect(noKey({ state: 'up', status: 200, at: ago(4 * 24 * H) }).headline).toBe('Last check did not run')
    })
  })

  it('reads slow over 3 s and green otherwise, naming the speed', () => {
    expect(siteSignal({ watch, brokenPages: 0, medianLatencyMs: 4200, now: NOW }).headline).toBe('Up, but slow')
    const ok = siteSignal({ watch, brokenPages: 0, medianLatencyMs: 820, now: NOW })
    expect(ok.light).toBe('good')
    expect(ok.detail).toContain('820 ms')
  })

  // Report e25f588f: "Up" beside "Updated now" on an 11-hour-old check read as current. r8 walk
  // (#21, (c)): "Up at last check · Checked 23 hours ago" was still drawn green; a stale pass is
  // neutral, never green.
  it('says the site was up at the last check when that check is hours old, with no green mark', () => {
    const old = siteSignal({ watch: { ...watch, last_checked_at: ago(23 * H) }, brokenPages: 0, medianLatencyMs: null, now: NOW })
    expect(old.light).toBe('off')
    expect(old.headline).toBe('Up at last check')
    const fresh = siteSignal({ watch, brokenPages: 0, medianLatencyMs: null, now: NOW })
    expect(fresh).toMatchObject({ headline: 'Up', light: 'good' })
  })

  // Report 7ad68429, r8 walk (b): pages the site's bot protection stopped were dropped and the
  // light read "Up". They were not checked: inconclusive, said as such.
  it('pages a bot wall stopped are not checked, never "Up"', () => {
    const s = siteSignal({ watch: { ...watch, last_summary: { blocked: 3 } }, brokenPages: 0, medianLatencyMs: null, now: NOW })
    expect(s).toMatchObject({ light: 'warn', headline: '3 pages not checked' })
    expect(s.detail).toContain('stopped the check on 3 pages, so they were not checked')
    // A broken page still leads.
    expect(siteSignal({ watch: { ...watch, last_summary: { blocked: 3 } }, brokenPages: 1, medianLatencyMs: null, now: NOW }).headline).toBe('1 page broken')
  })

  // r8 walk #50: kensaur.us Home read "Not watched" while its edge canaries ran and filed report 561d9f4b.
  it('an app with edge canaries and no page watch is checked at its edge, not "Not watched"', () => {
    const canaries = edgeCanarySummary([
      { fail_streak: 0, last_checked_at: ago(H) },
      { fail_streak: 3, last_checked_at: ago(2 * H) },
      { fail_streak: 1, last_checked_at: null },
    ])
    expect(canaries).toEqual({ count: 3, failing: 1, lastCheckedAt: ago(H) })
    const failing = siteSignal({ watch: null, canaries, brokenPages: 0, medianLatencyMs: null, now: NOW })
    expect(failing).toMatchObject({ status: 'ok', light: 'bad', headline: '1 edge check failing' })
    expect(failing.headline).not.toBe('Not watched')
    expect(failing.connect?.label).toBe('Watch its pages too')
    const passing = siteSignal({ watch: null, canaries: { ...canaries!, failing: 0 }, brokenPages: 0, medianLatencyMs: null, now: NOW })
    expect(passing).toMatchObject({ light: 'good', headline: 'Up', detail: '3 edge checks answered as expected. Its pages are not watched.' })
    expect(edgeCanarySummary([])).toBeNull()
    expect(siteSignal({ watch: null, canaries: null, brokenPages: 0, medianLatencyMs: null, now: NOW }).headline).toBe('Not watched')
  })
})

describe('errorsSignal', () => {
  // J8a (user-walk 2026-12-06): a 5-hour-old app read "8 new, rising" against 0 last week.
  it('says nothing is rising until the app has a week of history', () => {
    const young = errorsSignal({ ...base, today: 8, yesterday: 0, criticalToday: 0, everConnected: true, historyDays: 0.2 })
    expect(young.headline).toBe('8 new')
    expect(young.light).toBe('good')
    const settled = errorsSignal({ ...base, today: 8, yesterday: 0, criticalToday: 0, everConnected: true, historyDays: 7 })
    expect(settled.headline).toBe('8 new, rising')
  })

  const base = { everConnected: true, latestAt: null, sdkHref: SDK_HREF }
  it('is not connected before the first report or check-in', () => {
    const s = errorsSignal({ ...base, today: 0, yesterday: 0, criticalToday: 0, everConnected: false })
    expect(s.status).toBe('not_connected')
    expect(s.connect?.to).toBe(SDK_HREF)
  })
  it('is red on any critical, linking to the critical list', () => {
    const s = errorsSignal({ ...base, today: 4, yesterday: 1, criticalToday: 1 })
    expect(s.light).toBe('bad')
    expect(s.href).toBe('/reports?days=1&severity=critical')
  })
  it('is amber when reports at least double (5 or more)', () => {
    expect(errorsSignal({ ...base, today: 6, yesterday: 2, criticalToday: 0 }).light).toBe('warn')
    expect(errorsSignal({ ...base, today: 4, yesterday: 1, criticalToday: 0 }).light).toBe('good')
  })
  // Owner's walkthrough, 2026-11-17: "1 new · Good" beside "Report button: Never
  // checked in" read as a contradiction. Say where the bugs came from.
  it("says where today's reports came from when not all were from users", () => {
    const noSdk = errorsSignal({ ...base, today: 3, yesterday: 0, criticalToday: 0, fromUsersToday: 0, sdkSeen: false })
    expect(noSdk.detail).toBe('3 from Sentry, alarms or Mushi Mushi checks · no reports from users yet. 0 yesterday.')
    expect(errorsSignal({ ...base, today: 3, yesterday: 1, criticalToday: 0, fromUsersToday: 1, sdkSeen: true }).detail).toBe(
      '2 from Sentry, alarms or Mushi Mushi checks · 1 from users. 1 yesterday.',
    )
    // All from users, or not counted: no note.
    expect(errorsSignal({ ...base, today: 3, yesterday: 1, criticalToday: 0, fromUsersToday: 3 }).detail).toBe('1 yesterday.')
    expect(errorsSignal({ ...base, today: 3, yesterday: 1, criticalToday: 0 }).detail).toBe('1 yesterday.')
  })
})

describe('sdkSignal', () => {
  it('walks from no key to never seen to sending, quiet and silent', () => {
    expect(sdkSignal({ sdkKeys: 0, lastSeenAt: null, now: NOW, sdkHref: SDK_HREF }).headline).toBe('No SDK key')
    expect(sdkSignal({ sdkKeys: 1, lastSeenAt: null, now: NOW, sdkHref: SDK_HREF }).status).toBe('not_connected')
    expect(sdkSignal({ sdkKeys: 1, lastSeenAt: ago(H), now: NOW, sdkHref: SDK_HREF }).light).toBe('good')
    expect(sdkSignal({ sdkKeys: 1, lastSeenAt: ago(3 * 24 * H), now: NOW, sdkHref: SDK_HREF }).headline).toBe('Quiet for 3 d')
    expect(sdkSignal({ sdkKeys: 1, lastSeenAt: ago(9 * 24 * H), now: NOW, sdkHref: SDK_HREF }).light).toBe('bad')
  })
})

describe('ciSignal', () => {
  const job = (over: Partial<CiJobRow>): CiJobRow => ({
    run_id: 2,
    run_attempt: 1,
    job_name: 'build',
    status: 'completed',
    conclusion: 'success',
    infra: false,
    gh_created_at: ago(H),
    completed_at: ago(H / 2),
    ...over,
  })

  it('needs a repo, then a run', () => {
    expect(ciSignal({ repo: null, branch: null, jobs: [] }).status).toBe('not_connected')
    expect(ciSignal({ repo: 'o/r', branch: 'main', jobs: [] }).headline).toBe('No runs seen')
  })

  it('reads only the newest run, latest attempt per job', () => {
    const s = ciSignal({
      repo: 'o/r',
      branch: 'main',
      jobs: [
        job({ run_id: 1, conclusion: 'failure' }), // older run: ignored
        job({ run_attempt: 1, conclusion: 'failure' }), // re-run passed
        job({ run_attempt: 2, conclusion: 'success' }),
        job({ job_name: 'test' }),
      ],
    })
    expect(s.light).toBe('good')
    expect(s.label).toBe('CI on main')
  })

  // All apps said "2 code checks failing" while Home said "Passing": a red nightly scan is an older run than the last push.
  it("another workflow's failed newest run is red too, an old one is not, and the update bot is not counted", () => {
    const now = new Date(Date.parse(ago(0)))
    const push = job({ run_id: 9, workflow_name: 'CI', event: 'push' })
    const scan = (over: Record<string, unknown>) => job({ run_id: 5, workflow_name: 'Security scans', event: 'schedule', job_name: 'CVE scan', conclusion: 'failure', ...over })
    const light = (jobs: unknown[]) => ciSignal({ repo: 'o/r', branch: 'main', jobs: jobs as never, now })
    expect(light([push, scan({})])).toMatchObject({ light: 'bad', detail: '1 check failed: CVE scan.' })
    expect(light([push, scan({}), scan({ run_id: 6, conclusion: 'success' })]).light).toBe('good')
    expect(light([push, scan({ gh_created_at: ago(9 * 24 * H) })]).light).toBe('good')
    expect(light([push, scan({ run_id: 10, workflow_name: 'npm updates', event: 'dynamic' })]).light).toBe('good')
  })

  it('a code failure is red; a test machine stop is amber (ADR 0033)', () => {
    expect(ciSignal({ repo: 'o/r', branch: 'main', jobs: [job({ conclusion: 'failure' })] }).light).toBe('bad')
    const infra = ciSignal({ repo: 'o/r', branch: 'main', jobs: [job({ conclusion: 'failure', infra: true })] })
    expect(infra.light).toBe('warn')
    expect(infra.headline).toBe('Machine stopped')
  })

  // ADR 0131 N4 (yen-yen Home 2026-12-08): "3 checks failed:" then two names.
  it('names every failing check it counts, or says how many more', () => {
    const red = (names: string[]) => ciSignal({ repo: 'o/r', branch: 'main', jobs: names.map((n) => job({ job_name: n, conclusion: 'failure' })) })
    expect(red(['Filesystem CVE scan', 'Supabase security advisors (remote)', 'Unit tests']).detail).toBe(
      '3 checks failed: Filesystem CVE scan, Supabase security advisors (remote) and Unit tests.',
    )
    expect(red(['lint']).detail).toBe('1 check failed: lint.')
    expect(red(['a', 'b', 'c', 'd', 'e']).detail).toBe('5 checks failed: a, b and 3 more.')
  })

  // ADR 0131 N4 / ADR 0118: Home said "3 checks failed: …" on the Health row and again in Needs you.
  it('the Needs you line does not repeat the Health row sentence', () => {
    const ci = ciSignal({ repo: 'o/r', branch: 'main', jobs: ['a', 'b', 'c'].map((n) => job({ job_name: n, conclusion: 'failure' })) })
    const [item] = buildNeedsYou({ projectId: 'p1', health: [ci], criticalWaiting: null, pipeline: null, sdk: null })
    expect(item).toMatchObject({ id: 'ci_red', count: 3, text: '3 code checks fail on your main branch.' })
    expect(item.text).not.toContain(ci.detail!)
  })

  it('is busy while a job runs', () => {
    expect(ciSignal({ repo: 'o/r', branch: 'main', jobs: [job({ status: 'in_progress', conclusion: null })] }).light).toBe('busy')
  })

  // Report e25f588f: "Running" from a job that started hours ago and never reported back.
  it('is amber, not running, when an unfinished job started hours ago', () => {
    const s = ciSignal({ repo: 'o/r', branch: 'main', now: NOW, jobs: [job({ status: 'in_progress', conclusion: null, gh_created_at: ago(3 * H), completed_at: null })] })
    expect(s.light).toBe('warn')
    expect(s.headline).toBe('No result yet')
    expect(s.detail).toContain('3 h ago')
  })
})

const stage = (id: string, count: number, stuck: number, groups: PipelineStage['groups'] = []): PipelineStage =>
  ({ id, label: id, count, stuck, oldestAt: null, groups }) as PipelineStage
const group = (id: string, label: string, count: number, tone: 'stuck' | 'moving' | 'done' = 'stuck') =>
  ({ id, stage: 'review', tone, label, count, oldestAt: null, actions: [], settings: null, items: [] }) as PipelineStage['groups'][number]

describe('release', () => {
  it('adds pipeline stages into five stations in pipeline order', () => {
    const stations = buildStations([stage('reported', 9, 0), stage('pr', 2, 1), stage('review', 3, 2), stage('ci', 1, 0), stage('train', 4, 0), stage('merged', 5, 0), stage('deployed', 6, 0)])
    expect(stations.map((s) => [s.id, s.count, s.stuck])).toEqual([
      ['waiting', 9, 0],
      ['fix', 5, 3],
      ['ci', 1, 0],
      ['train', 4, 0],
      ['merged', 5, 0],
      ['deployed', 6, 0],
    ])
  })

  it('names the stations for what they count (journey walk 2026-11-28)', () => {
    // "Fix PRs" counted reports with no PR (running agents, failed attempts),
    // and "In train" was internal jargon. "47 Fixes, all stuck" sat beside
    // "3 fix PRs open" (live walk 2026-12-01): the station says what it counts.
    const labels = buildStations([stage('pr', 1, 0)]).map((s) => s.label)
    expect(labels).toEqual(['Waiting for a fix', 'Being written or reviewed', 'CI', 'Waiting to merge', 'Merged, not deployed yet', 'Fixes deployed'])
  })

  it("adds up to Progress's Stuck: the stuck before a fix starts sit in Waiting for a fix (re-check 2026-12-01 night)", () => {
    const stages = [stage('reported', 2, 0), stage('triaged', 12, 1), stage('pr', 13, 13), stage('review', 3, 3), stage('train', 2, 2)]
    const stationStuck = buildStations(stages).reduce((n, s) => n + s.stuck, 0)
    expect(stationStuck).toBe(stages.reduce((n, s) => n + s.stuck, 0))
  })

  // F4 (user-walk 2026-12-06): an app with no live site never deploys, so nothing waits for a deploy.
  it('an app with no live site has no deploy step: one Fixes merged station, never stuck', () => {
    const stages = [stage('pr', 1, 0), stage('merged', 1, 1), stage('deployed', 2, 0)]
    expect(buildStations(stages).map((s) => [s.id, s.count, s.stuck])).toEqual([
      ['waiting', 0, 0], ['fix', 1, 0], ['ci', 0, 0], ['train', 0, 0], ['merged', 1, 1], ['deployed', 2, 0],
    ])
    const none = buildStations(stages, { noLiveSite: true })
    expect(none.map((s) => s.id)).not.toContain('deployed')
    expect(none.find((s) => s.id === 'merged')).toMatchObject({ label: 'Fixes merged (no live site)', count: 3, stuck: 0 })
    expect(none.some((s) => /not deployed/i.test(s.label))).toBe(false)
  })

  it('J8b: a station counts failed fix runs apart from stuck ones', () => {
    const pr = { ...stage('pr', 3, 1), failed: 2 } as PipelineStage
    expect(buildStations([pr]).find((s) => s.id === 'fix')).toMatchObject({ count: 3, stuck: 1, failed: 2 })
  })

  // Lead's walk 2026-12-10 (mushi-mushi Home): "Merged, not deployed yet 0 · all stuck". One held revert
  // is listed at Merged and stuck there, but counted as a fix at Deployed (NOT_COUNTED_IN_STAGE).
  it('a held revert is a stuck revert, never "stuck" on a station that counts 0', () => {
    const merged = { ...stage('merged', 0, 1), stuckApart: 1 } as PipelineStage
    const station = buildStations([merged]).find((s) => s.id === 'merged')
    expect(station).toMatchObject({ count: 0, stuck: 0, reverts: 1 })
    for (const s of buildStations([merged, { ...stage('pr', 2, 2) } as PipelineStage])) expect(s.stuck).toBeLessThanOrEqual(s.count - (s.failed ?? 0))
  })

  it('stations still add up to the Pipeline Stuck total once reverts are named apart', () => {
    const stages = [stage('triaged', 16, 11), stage('pr', 2, 2), { ...stage('merged', 0, 1), stuckApart: 1 } as PipelineStage]
    const stations = buildStations(stages)
    expect(stations.reduce((n, s) => n + s.stuck + s.reverts, 0)).toBe(14)
  })

  it('prefers the train on the tracks, else the latest', () => {
    const t = (state: string, createdAt: string) => ({ state, prNumber: 1, members: 3, createdAt, repo: 'o/r' })
    expect(currentTrain([t('merged', ago(H)), t('testing', ago(3 * H))])).toMatchObject({ state: 'testing', active: true })
    expect(currentTrain([t('merged', ago(3 * H)), t('failed', ago(H))])).toMatchObject({ state: 'failed', active: false })
    expect(currentTrain([])).toBeNull()
  })

  it('fills every severity and totals them', () => {
    expect(waitingBySeverity({ critical: 1, low: 2 })).toEqual({ counts: { critical: 1, high: 0, medium: 0, low: 2, unrated: 0 }, total: 3, updates: { critical: 0, high: 0, medium: 0, low: 0, unrated: 0 } })
  })

  it('says how many of them are library updates', () => {
    expect(waitingBySeverity({ high: 2, medium: 9 }, { medium: 8 })).toMatchObject({ total: 11, updates: { high: 0, medium: 8 } })
  })
})

describe('buildNeedsYou', () => {
  const sig = (id: HealthSignal['id'], light: HealthSignal['light'], status: HealthSignal['status'] = 'ok'): HealthSignal => ({
    id,
    label: id,
    status,
    light,
    headline: id === 'site' ? '2 pages broken' : 'x',
    detail: null,
    at: null,
    href: `/${id}`,
    connect: null,
  })

  // ADR 0176: All apps put failing checks first and Home put them last; five heavier rows even cut them off the list.
  it('puts failing checks first, also over five heavier things', () => {
    const items = buildNeedsYou({
      projectId: 'p1',
      health: [sig('site', 'bad'), { ...sig('ci', 'bad'), failing: 1 }],
      criticalWaiting: 2,
      fixQueue: { needs_you: 3, working: 0, done: 0 } as never,
      pipeline: [stage('review', 2, 2, [group('review_no_key', '1 PR: no key', 1), group('hold', '1 PR: you decide', 1)])],
      sdk: null,
      safetyStops: [{ id: 's1', scope: 'project', message: 'Merged fixes broke things.' }],
      approvalsWaiting: 4,
    })
    expect(items).toHaveLength(NEEDS_YOU_MAX)
    expect(items[0]).toMatchObject({ id: 'ci_red', count: 1, text: '1 code check fails on your main branch.', action: { label: 'See what failed', to: '/ci?project=p1&broke=main#ci-broke' } })
  })

  it('ranks by impact, caps at five, and keeps the pipeline group label and count', () => {
    const items = buildNeedsYou({
      projectId: 'p1',
      health: [sig('site', 'bad'), sig('ci', 'bad'), sig('sdk', 'good'), sig('errors', 'good')],
      criticalWaiting: 2,
      pipeline: [
        stage('review', 45, 45, [group('hold', '45 PRs: the review says do not merge; you decide', 45), group('fix_first_working', '3 PRs: moving', 3, 'moving')]),
        stage('pr', 7, 7, [group('agent_failed', '7 fixes: agent failed, no PR opened', 7)]),
        stage('train', 2, 2, [group('not_queued', '2 PRs: approved and green, not queued to merge', 2)]),
      ],
      sdk: { status: 'outdated', version: '1.30.0', latest: '1.33.0' },
    })
    expect(items).toHaveLength(NEEDS_YOU_MAX)
    expect(items.map((i) => i.id)).toEqual(['ci_red', 'site_broken', 'critical_waiting', 'pipeline_hold', 'pipeline_agent_failed'])
    const hold = items.find((i) => i.id === 'pipeline_hold')!
    expect(hold.text).toBe('45 PRs: the review says do not merge; you decide.')
    expect(hold.action.to).toBe('/pipeline?project=p1&group=hold')
    expect(items.find((i) => i.id === 'critical_waiting')!.action).toEqual({ label: 'Open the bugs', to: '/reports?project=p1&status=open&severity=critical' })
  })

  it('F4 and J8b: no "merged, not deployed" ask for an app with no live site; a failed fix run is still asked', () => {
    const pipeline = [
      stage('merged', 2, 2, [group('not_deployed', '2 fixes: merged, not deployed after a day', 2)]),
      stage('pr', 1, 0, [group('agent_failed_person', '1 report: the agent says a person must do it, no PR opened', 1, 'failed' as never)]),
    ]
    const base = { projectId: 'p1', health: [], criticalWaiting: 0, pipeline, sdk: null }
    expect(buildNeedsYou(base).map((i) => i.id)).toEqual(expect.arrayContaining(['pipeline_not_deployed', 'pipeline_agent_failed_person']))
    const none = buildNeedsYou({ ...base, noLiveSite: true }).map((i) => i.id)
    expect(none).not.toContain('pipeline_not_deployed')
    expect(none).toContain('pipeline_agent_failed_person')
    // Deployed since, but no deploy is confirmed to contain the fix: the same ask, the same exception, and it stays beside the Fixes count.
    const unconfirmed = { ...base, pipeline: [stage('merged', 1, 1, [group('not_confirmed_live', '1 fix: merged over a day ago, and no later deploy is confirmed to contain it', 1)])], fixQueue: { needs_you: 0 } }
    expect(buildNeedsYou(unconfirmed).find((i) => i.id === 'pipeline_not_confirmed_live')?.action.label).toBe('Check deploys')
    expect(buildNeedsYou({ ...unconfirmed, noLiveSite: true }).map((i) => i.id)).not.toContain('pipeline_not_confirmed_live')
  })

  it('never lists a moving group, and asks for the SDK when it is not connected', () => {
    const items = buildNeedsYou({
      projectId: 'p1',
      health: [sig('sdk', 'off', 'not_connected')],
      criticalWaiting: 0,
      pipeline: [stage('train', 3, 0, [group('in_train', '3 PRs: riding a release train', 3, 'moving')])],
      sdk: null,
    })
    expect(items.map((i) => i.id)).toEqual(['sdk_silent'])
    // Never set up is a step to take, not "Fix it".
    expect(items[0]!.action.label).toBe('Set up the SDK')
  })

  // P1.9 (console-housekeep, 2026-12-06): a key's merge or fix request waited only on /approvals.
  it('lists approval requests waiting for an OK, above lessons, with a link to Approvals', () => {
    const items = buildNeedsYou({ projectId: 'p1', health: [], criticalWaiting: null, pipeline: null, sdk: null, approvalsWaiting: 2, lessonsWaiting: 1 })
    expect(items.map((i) => i.id)).toEqual(['approvals_waiting', 'lessons_waiting'])
    expect(items[0]).toMatchObject({ count: 2, text: '2 requests from an agent or script wait for your OK.', action: { label: 'Review requests', to: '/approvals?project=p1' } })
    expect(buildNeedsYou({ projectId: 'p1', health: [], criticalWaiting: null, pipeline: null, sdk: null, approvalsWaiting: 0 })).toEqual([])
  })

  // F7: repo clean-ups and CI runner changes are the other queues a person decides.
  it('lists repo clean-ups and CI runner changes waiting for an OK, each with its own page', () => {
    const items = buildNeedsYou({ projectId: 'p1', health: [], criticalWaiting: null, pipeline: null, sdk: null, cleanupWaiting: 1, placementWaiting: 2 })
    expect(items.map((i) => [i.id, i.text, i.action.to])).toEqual([
      ['cleanup_waiting', '1 repo clean-up waits for your OK.', '/fixes?view=prs&tab=cleanup&project=p1'],
      ['placement_waiting', '2 CI runner changes wait for your OK.', '/ci?view=settings&project=p1'],
    ])
  })

  it('ignores a signal whose read failed', () => {
    expect(buildNeedsYou({ projectId: 'p', health: [sig('site', 'bad', 'error')], criticalWaiting: null, pipeline: null, sdk: null })).toEqual([])
  })

  // Scorecard 2026-12-02: two worker rows ("Worker on your computer: k is offline", "… overloaded")
  // pushed the bugs down Needs you, and the worker ran on another machine, not "your computer".
  it('carries local worker problems in one row that counts the rest (ADR 0048 amendment 2026-10-28)', () => {
    const workers = [
      { id: 'run_stuck:c1', severity: 'danger' as const, title: 'glot: a run has held an agent space for 4 h' },
      { id: 'lanes_waiting:h1', severity: 'danger' as const, title: '6 lanes on alienware have waited 3 h for an agent space' },
      { id: 'account_check:h1', severity: 'warn' as const, title: 'The Cursor account check timed out on alienware' },
    ]
    const items = buildNeedsYou({ projectId: 'p1', health: [], criticalWaiting: 0, pipeline: null, sdk: null, workers })
    expect(items.map((i) => i.id)).toEqual(['worker_run_stuck:c1'])
    expect(items[0]).toMatchObject({
      text: 'Local worker: glot: a run has held an agent space for 4 h. (2 more worker problems on Workers)',
      action: { label: 'Open Workers', to: '/pipeline?tab=workers&project=p1' },
    })
    expect(buildNeedsYou({ projectId: 'p1', health: [], criticalWaiting: 0, pipeline: null, sdk: null, workers: workers.slice(0, 1) })[0]!.text).toBe(
      'Local worker: glot: a run has held an agent space for 4 h.',
    )
    // A stuck worker outranks a held PR: the PRs wait on it.
    const ranked = buildNeedsYou({ projectId: 'p1', health: [], criticalWaiting: 0, pipeline: [stage('review', 4, 4, [group('hold', '4 PRs: The AI review says hold; a person decides', 4)])], sdk: null, workers: workers.slice(0, 1) })
    expect(ranked.map((i) => i.id)).toEqual(['worker_run_stuck:c1', 'pipeline_hold'])
  })

  // Scorecard 2026-12-03: the one primary button (the console gives it to the first row) sat on
  // "host-a is offline", above 47 bugs that needed a decision and a red CI.
  it('ranks a worker problem that holds no work up under a red CI and the bugs that need you', () => {
    const offline = { id: 'host_offline:h1', severity: 'danger' as const, title: 'host-a is offline' }
    const stuck = { id: 'run_stuck:c1', severity: 'danger' as const, title: 'a run has held an agent space for 4 h' }
    const base = { projectId: 'p1', health: [sig('ci', 'bad')], criticalWaiting: 0, pipeline: null, sdk: null, fixQueue: { needs_you: 47 } }
    expect(buildNeedsYou({ ...base, workers: [offline] }).map((i) => i.id)).toEqual(['ci_red', 'fixes_need_you', 'worker_host_offline:h1'])
    // A run that holds work up still leads, and it is the worker row shown even when listed second.
    const both = buildNeedsYou({ ...base, workers: [offline, stuck] })
    expect(both.map((i) => i.id)).toEqual(['ci_red', 'worker_run_stuck:c1', 'fixes_need_you'])
    expect(both[1]!.text).toContain('(1 more worker problem on Workers)')
  })

  it('a worker key near its end has a row of its own beside a louder worker problem', () => {
    const stuck = { id: 'run_stuck:c1', severity: 'danger' as const, title: 'a run has held an agent space for 4 h' }
    const soon = { id: 'key_ending:h1', severity: 'warn' as const, title: 'The worker key of host-a ends on 3 January 2027, 09:38 UTC', hostname: 'host-a', endsAt: '2027-01-03T09:38:00Z' }
    const items = buildNeedsYou({ projectId: 'p1', health: [], criticalWaiting: 0, pipeline: null, sdk: null, workers: [stuck, soon] })
    expect(items.map((i) => i.text)).toEqual(['Local worker: a run has held an agent space for 4 h.', 'The worker key of host-a ends soon.'])
    // The console writes the date, in the reader's time zone.
    expect(items[1]!.endsAt).toBe('2027-01-03T09:38:00Z')
    expect(items[1]!.action.to).toBe('/pipeline?tab=workers&project=p1')
    expect(buildNeedsYou({ projectId: 'p1', health: [], criticalWaiting: 0, pipeline: null, sdk: null, workers: [{ ...soon, severity: 'danger' }] })[0]!.text).toBe('The worker key of host-a has ended.')
  })

  it('a saved provider key near its end has one row with every app that holds it, and the way to AI keys', () => {
    const row = (over: Record<string, unknown> = {}) => ({ id: 'k1', provider: 'Supabase', apps: ['Cheezu'], shared: false, endsAt: '2027-01-29T23:59:59Z', ended: false, ...over })
    const items = (...providerKeys: ReturnType<typeof row>[]) => buildNeedsYou({ projectId: 'p1', health: [], criticalWaiting: 0, pipeline: null, sdk: null, providerKeys })
    expect(items(row())).toEqual([
      { id: 'provider_key_ending:k1', impact: 66, text: 'The Supabase key of Cheezu ends soon.', endsAt: '2027-01-29T23:59:59Z', action: { label: 'Open AI keys', to: '/settings?tab=byok&project=p1' } },
    ])
    expect(items(row({ apps: ['Cheezu', 'glot.it', 'Kenji', 'Mushi', 'Solo Boss', 'yen-yen'] }))[0]!.text).toBe('The Supabase key of Cheezu, glot.it, Kenji, Mushi, Solo Boss and yen-yen ends soon.')
    expect(items(row({ ended: true }))[0]).toMatchObject({ impact: 70, text: 'The Supabase key of Cheezu has ended.' })
    expect(items(row({ apps: [], shared: true, provider: 'Cursor' }))[0]!.text).toBe('The Cursor key your apps share ends soon.')
    const two = items(row(), row({ id: 'k2' }), row({ id: 'k3' }))
    expect(two.map((i) => i.text)).toEqual(['The Supabase key of Cheezu ends soon. (2 more keys on AI keys)'])
    expect(items()).toEqual([])
  })

  it('a pause or a repo to clean holds every review, so its row stays beside the Fixes count', () => {
    const pipeline = [stage('review', 2, 2, [group('review_paused', '1 PR: not reviewed', 1), group('review_no_agent', '1 PR: not reviewed', 1)])]
    const items = buildNeedsYou({ projectId: 'p1', health: [], criticalWaiting: 0, pipeline, sdk: null, fixQueue: { needs_you: 0 } })
    expect(items.map((i) => i.id)).toEqual(expect.arrayContaining(['pipeline_review_paused', 'pipeline_review_no_agent']))
  })

  // ADR 0075 batch 2: "things that need you" read 52 / 76 / 4 / 39 on Home, Fixes and To-do.
  it('with the Fixes queue, shows its one count instead of the per-bug pipeline groups', () => {
    const pipeline = [
      stage('review', 47, 47, [
        group('hold', '45 PRs: the review says do not merge; you decide', 45),
        // Not one bug's status: a missing key blocks every review, so it stays.
        group('review_no_key', '2 PRs: not reviewed: no working Claude key in Settings, AI keys', 2),
      ]),
    ]
    const items = buildNeedsYou({ projectId: 'p1', health: [], criticalWaiting: 0, pipeline, sdk: null, fixQueue: { needs_you: 4 } })
    expect(items.map((i) => i.id)).toEqual(['pipeline_review_no_key', 'fixes_need_you'])
    expect(items[1]).toMatchObject({
      text: '4 bugs need your decision',
      action: { label: 'Open Fixes', to: '/fixes?project=p1' },
      // The number itself, for Home's "+3 since you last looked" (live walk 2026-12-01).
      count: 4,
    })
    expect(buildNeedsYou({ projectId: 'p1', health: [], criticalWaiting: 0, pipeline: pipeline.map((s) => ({ ...s, groups: s.groups.slice(0, 1) })), sdk: null, fixQueue: { needs_you: 0 } })).toEqual([])
  })

  it('names each Cursor key that stopped automatic fixes and shows its repair', () => {
    const g = group('autofix_no_agent', '1 app: auto-fix is on but has no Cursor key to start fixes; no fix started in the last 2 days', 1)
    g.items = [
      {
        id: 'p1',
        projectId: 'p1',
        reportId: null,
        title: 'glot.it',
        repo: null,
        prNumber: null,
        prUrl: null,
        queueId: null,
        since: '2026-10-27T00:00:00Z',
        lastError: 'Automatic fixes are stopped. Key "main" is used up until 22 Nov.',
        lastEventAt: null,
        lastEventLabel: null,
        failingChecks: [],
        review: null,
        blocked: {},
        queueDetail: null,
        repairs: ['Key "main": wait until 22 Nov, or add another Cursor key.'],
      } as PipelineStage['groups'][number]['items'][number],
    ]
    const [row] = buildNeedsYou({
      projectId: 'p1',
      health: [],
      criticalWaiting: 0,
      pipeline: [stage('pr', 1, 1, [g])],
      sdk: null,
      fixQueue: { needs_you: 0 },
    })
    expect(row?.text).toContain('Automatic fixes are stopped.')
    expect(row?.text).toContain('Key "main" is used up until 22 Nov.')
    expect(row?.text).not.toMatch(/before it breaks|off or spend-down/)
    expect((row as { steps?: string[] }).steps).toEqual(['Key "main": wait until 22 Nov, or add another Cursor key.'])
    expect(row?.action).toEqual({ label: 'Fix keys', to: '/credits#cursor-fix-bugs' })
    // A stored "Fix these first" row for the same cause does not hide the live repairs.
    const withCause = buildNeedsYou({
      projectId: 'p1',
      health: [],
      criticalWaiting: 0,
      pipeline: [stage('pr', 1, 1, [{ ...g, rootCause: { checkId: 'autofix_agent_key', count: 1 } }])],
      sdk: null,
      fixQueue: { needs_you: 0 },
      fixFirst: [{ id: 'autofix_agent_key' }],
    })
    expect(withCause[0]?.steps).toEqual(['Key "main": wait until 22 Nov, or add another Cursor key.'])
    expect(withoutLiveAutofixCause([{ id: 'autofix_agent_key', key: 'autofix_agent_key', part: 'ai_keys', severity: 'critical', title: 'No Cursor key can start fixes', detail: '2 keys are off, used up, or have spend-down off.', affects: 1, fix: null }], withCause).map((f) => f.id)).toEqual([])
  })
})

describe('sitemap', () => {
  it('normalises URLs and routes to page paths with ids collapsed', () => {
    expect(normalizeRoute('https://glot.it/lessons/42?x=1#top')).toBe('/lessons/:id')
    expect(normalizeRoute('/u/0b6f3c8e-1d2a-4b3c-8d9e-0f1a2b3c4d5e/settings')).toBe('/u/:id/settings')
    // A long kebab-case slug of words is a page; a long token with digits is an id.
    expect(normalizeRoute('/docs/director-housing-rent-and-company-cars')).toBe('/docs/director-housing-rent-and-company-cars')
    expect(normalizeRoute('/share/aB3dE5fG7hJ9kL1mN3pQ5rS7tU')).toBe('/share/:id')
    expect(normalizeRoute('practice')).toBe('/practice')
    expect(normalizeRoute('')).toBeNull()
    expect(normalizeRoute('https://')).toBeNull()
  })

  it('builds a two-level tree of the busiest pages with bug and broken badges', () => {
    const map = buildSitemap({
      views: ['/', '/', '/lessons/1', '/lessons/2', '/lessons', '/settings', '/settings/profile'],
      viewsCapped: false,
      bugUrls: ['https://glot.it/lessons/7', 'https://glot.it/checkout'],
      brokenUrls: ['https://glot.it/pricing'],
    })
    expect(map.pages[0]).toMatchObject({ path: '/', label: 'Home', depth: 0, views: 2 })
    const lessons = map.pages.find((p) => p.path === '/lessons/:id')!
    expect(lessons).toMatchObject({ depth: 2, views: 2, bugs: 1 })
    expect(map.pages.find((p) => p.path === '/pricing')).toMatchObject({ depth: 1, broken: true })
    // Every child follows its section.
    const idx = (p: string) => map.pages.findIndex((x) => x.path === p)
    expect(idx('/lessons/:id')).toBeGreaterThan(idx('/lessons'))
    expect(map.totalPages).toBe(7)
  })

  // A hash router keeps the path at "/", so every screen's bugs landed on Home (user-walk UW-P5).
  it('a hash route counts on its own page; "#/" is the home page and "#top" an anchor', () => {
    const map = buildSitemap({
      views: ['/', '/', '/lessons'],
      viewsCapped: false,
      bugUrls: ['https://app.test/#/', 'https://app.test/#/accounts', 'https://app.test/?ref=x#/accounts?tab=2', '/#/posts/42', 'https://app.test/lessons?x=1#top', 'https://app.test/lessons?to=/a'],
      brokenUrls: [],
    })
    expect(map.pages.map((p) => [p.path, p.depth, p.views, p.bugs])).toEqual([
      ['/', 0, 2, 1],
      ['/lessons', 1, 1, 2],
      ['/#/accounts', 1, 0, 2],
      ['/#/posts', 1, 0, 0],
      ['/#/posts/:id', 2, 0, 1],
    ])
    expect(map.totalPages).toBe(4)
  })

  it('is empty with no signal at all', () => {
    expect(buildSitemap({ views: [], viewsCapped: false, bugUrls: [], brokenUrls: [] }).pages).toEqual([])
  })

  it('leaves out report URLs on other sites (an imported GitHub link is not an app page)', () => {
    const map = buildSitemap({
      views: [],
      viewsCapped: false,
      bugUrls: ['https://github.com/kensaurus/mushi-mushi/blob/master/docs/BACKLOG.md', 'https://github.com/o/r/issues/12', 'https://glot.it/lessons/7'],
      brokenUrls: [],
      addresses: appAddresses(['https://glot.it']),
    })
    expect(map.pages.map((p) => p.path)).toEqual(['/', '/lessons', '/lessons/:id'])
  })
})

describe('belongsToApp', () => {
  const app = appAddresses(['https://www.example.com', 'https://preview-123.vercel.app', null, 'not a url'])

  it('keeps the app hosts, www or not, any default port', () => {
    expect(belongsToApp('https://example.com/a', app)).toBe(true)
    expect(belongsToApp('https://WWW.Example.com:443/a', app)).toBe(true)
    expect(belongsToApp('https://preview-123.vercel.app/x', app)).toBe(true)
    expect(belongsToApp('https://github.com/o/r/blob/main/x.md', app)).toBe(false)
    // A subdomain of the app's host is the app's too (an apex watch covers app.example.com).
    expect(belongsToApp('https://app.example.com/settings', app)).toBe(true)
    expect(belongsToApp('https://notexample.com/x', app)).toBe(false)
  })

  it('keeps paths, local development and app schemes; drops browser-internal URLs', () => {
    expect(belongsToApp('/settings', app)).toBe(true)
    expect(belongsToApp('settings/profile', app)).toBe(true)
    expect(belongsToApp('http://localhost:3000/x', app)).toBe(true)
    expect(belongsToApp('http://127.0.0.1:5173/', app)).toBe(true)
    expect(belongsToApp('capacitor://localhost/tabs/home', app)).toBe(true)
    expect(belongsToApp('ionic://localhost/home', app)).toBe(true)
    expect(belongsToApp('file:///android_asset/www/index.html', app)).toBe(true)
    expect(belongsToApp('about:blank', app)).toBe(false)
    expect(belongsToApp('chrome-extension://abc/popup.html', app)).toBe(false)
    expect(belongsToApp('https://exa mple.com', app)).toBe(false)
  })

  it('on a shared host, only the app\'s base path counts, even next to a pathless SDK origin', () => {
    const mushi = appAddresses(['https://kensaur.us/mushi-mushi/', 'https://kensaur.us'])
    expect(belongsToApp('https://kensaur.us/mushi-mushi', mushi)).toBe(true)
    expect(belongsToApp('https://kensaur.us/mushi-mushi/admin/fixes', mushi)).toBe(true)
    expect(belongsToApp('https://kensaur.us/glot-it/practice', mushi)).toBe(false)
    expect(belongsToApp('https://kensaur.us/mushi-mushi-old/x', mushi)).toBe(false)
  })

  it('a base that is a page or a language still covers the app, not one page', () => {
    // Only the first segment scopes: a watch on /app/login covers all of /app.
    const deep = appAddresses(['https://example.com/app/login'])
    expect(belongsToApp('https://example.com/app/settings', deep)).toBe(true)
    expect(belongsToApp('https://example.com/blog', deep)).toBe(false)
    // A locale is a language, not a place on the host.
    for (const base of ['https://example.com/en', 'https://example.com/ja-JP/']) {
      expect(belongsToApp('https://example.com/pricing', appAddresses([base]))).toBe(true)
    }
  })

  it('keeps everything when no address is known (as before)', () => {
    expect(belongsToApp('https://anything.example/x', [])).toBe(true)
  })
})

describe('week and activity', () => {
  it('hides visits when the session tracker has nothing', () => {
    expect(buildWeek({ reports: [3, 5], critical: [0, 1], merged: [2, 0], sessions: null }).map((r) => r.id)).toEqual(['reports', 'critical', 'merged'])
    const withVisits = buildWeek({ reports: [3, 5], critical: [0, 1], merged: [2, 0], sessions: [40, 30] })
    expect(withVisits.at(-1)).toMatchObject({ id: 'sessions', thisWeek: 40, lastWeek: 30, moreIsBetter: true })
  })

  it('buckets timestamps per UTC day from the first midnight, oldest first', () => {
    const start = '2026-10-14T00:00:00.000Z'
    const d = dailyCounts(['2026-10-14T00:00:00Z', '2026-10-14T23:59:59Z', '2026-10-27T11:00:00Z', '2026-10-13T23:59:59Z', '2026-10-28T00:00:00Z', null, 'not a date'], start)
    expect(d).toHaveLength(14)
    expect(d[0]).toBe(2)
    expect(d[13]).toBe(1)
    // Before the window, past it, missing or broken: not counted.
    expect(d.reduce((a, b) => a + b, 0)).toBe(3)
  })

  it('carries a daily series only on rows that have one', () => {
    const daily = Array.from({ length: 14 }, (_, i) => (i === 13 ? 2 : 0))
    const rows = buildWeek({ reports: [2, 0], critical: [0, 0], merged: [1, 0], sessions: null, daily: { reports: daily, merged: null } })
    expect(rows.find((r) => r.id === 'reports')!.daily).toEqual(daily)
    expect('daily' in rows.find((r) => r.id === 'merged')!).toBe(false)
    expect('daily' in rows.find((r) => r.id === 'critical')!).toBe(false)
  })

  it('says today when something happened today, else this week, and drops zeros', () => {
    const lines = buildActivity({ reportsToday: 0, reportsWeek: 12, mergedToday: 3, mergedWeek: 9, prsOpenedWeek: 1, versionsWeek: 2, lastDeploy: { at: ago(H), version: 'v1.4.0' } })
    expect(lines.map((l) => l.text)).toEqual(['3 fixes merged today', '1 fix PR opened this week', '12 bug reports came in this week', '2 new versions went live this week, latest v1.4.0'])
    expect(buildActivity({ reportsToday: 0, reportsWeek: 0, mergedToday: 0, mergedWeek: 0, prsOpenedWeek: 0, versionsWeek: 0, lastDeploy: null })).toEqual([])
  })
})

describe('app info', () => {
  it('detects platforms from the live URL, store icon and SDK agents', () => {
    expect(detectPlatforms({ liveUrl: null, iconSource: 'app_store', agents: ['okhttp/4.12'], origins: ['http://localhost:3000'] })).toEqual(['ios', 'android'])
    expect(detectPlatforms({ liveUrl: 'https://glot.it', iconSource: null, agents: [], origins: [] })).toEqual(['web'])
  })

  it('picks the watched site, then the audited one, then a public SDK origin', () => {
    expect(pickLiveUrl({ watch: 'https://a.app', audit: 'https://b.app', origins: [] })).toBe('https://a.app')
    expect(pickLiveUrl({ watch: null, audit: null, origins: ['http://localhost:5173', 'https://c.app'] })).toBe('https://c.app')
    expect(pickLiveUrl({ watch: null, audit: null, origins: ['http://c.app'] })).toBeNull()
    // One order for every caller (r8 walk #22): watch, audit, Settings' address, declared, SDK origin.
    expect(pickLiveUrl({ watch: null, audit: null, crawler: 'https://s.app', declared: ['https://d.app'], origins: ['https://c.app'] })).toBe('https://s.app')
    expect(pickLiveUrl({ watch: null, audit: null, crawler: null, declared: [null, 'https://d.app'], origins: ['https://c.app'] })).toBe('https://d.app')
    expect(pickLiveUrl({ watch: null, audit: null, declared: ['not a url'], origins: ['https://c.app'] })).toBe('https://c.app')
  })

  it('captures on view only with the watch on, an own key, and a stale capture', () => {
    const base = { watchActive: true, ownKey: true, pageUrl: 'https://a.app', capturedAt: null, lastAttemptAt: null, now: NOW }
    expect(shouldAutoCapture(base)).toBe(true)
    expect(shouldAutoCapture({ ...base, ownKey: false })).toBe(false)
    expect(shouldAutoCapture({ ...base, watchActive: false })).toBe(false)
    expect(shouldAutoCapture({ ...base, capturedAt: ago(2 * 24 * H) })).toBe(false)
    expect(shouldAutoCapture({ ...base, capturedAt: ago(8 * 24 * H) })).toBe(true)
    expect(shouldAutoCapture({ ...base, lastAttemptAt: ago(H) })).toBe(false)
  })

  it('names key kinds and takes a median', () => {
    expect(keyKind(['report:write'])).toBe('sdk')
    expect(keyKind(['mcp:read', 'report:write'])).toBe('mcp')
    expect(keyKind([])).toBe('other')
    expect(median([3, 1, 2])).toBe(2)
    expect(median([])).toBeNull()
  })
})

describe('setupSignal (fresh-eyes, ADR 0053)', () => {
  const run = { ttfv_seconds: 372, steps: 11, reached: 2, stalled_at: null, finished_at: '2026-10-27T21:00:00.000Z', counts: { sessions: 3 } }

  it('shows nothing for an app that never ran one', () => {
    expect(setupSignal({ run: null })).toBeNull()
  })

  it('reads minutes and steps, with the light by time', () => {
    const s = setupSignal({ run })!
    expect(s).toMatchObject({ id: 'setup', label: 'First-time setup', headline: '6 min, 11 steps', light: 'warn', href: '/first-user-test' })
    expect(s.detail).toBe('2 of 3 first-time visitors reached the goal in the last run.')
    expect(setupSignal({ run: { ...run, ttfv_seconds: 200 } })!.light).toBe('good')
    expect(setupSignal({ run: { ...run, ttfv_seconds: 1200 } })!.light).toBe('bad')
  })

  it('names the screen when nobody reached the goal', () => {
    const s = setupSignal({ run: { ...run, reached: 0, ttfv_seconds: null, stalled_at: { screen: '/admin/login', reason: 'signup_wall' } } })!
    expect(s).toMatchObject({ light: 'bad', headline: 'Stalls at /admin/login' })
  })
})

describe('latestSeenVersion (live walk 2026-12-01: "1.105.0 seen live 2 months ago")', () => {
  const deploy = { at: '2026-10-13T11:12:27Z', version: '1.105.0', ok: true }

  it('a bug report that carried a newer release wins over an old deploy check', () => {
    expect(latestSeenVersion(deploy, [{ created_at: '2026-11-29T19:23:06Z', app_version: null, sentry_release: 'glot-it@1.117.0' }])).toEqual({
      version: '1.117.0',
      at: '2026-11-29T19:23:06Z',
      seenIn: 'report',
    })
  })

  it('takes the highest version, not the newest sighting: an old native shell never pulls it back', () => {
    const reports = [
      { created_at: '2026-11-30T10:00:00Z', sentry_release: 'glot-it@1.99.0' },
      { created_at: '2026-11-29T19:00:00Z', sentry_release: 'glot-it@1.117.0' },
    ]
    expect(latestSeenVersion(deploy, reports)?.version).toBe('1.117.0')
    // A report from an older version than the deploy check, newer in time, keeps the deploy's version.
    expect(latestSeenVersion({ ...deploy, version: '1.118.0' }, [{ created_at: '2026-12-01T00:00:00Z', sentry_release: 'glot-it@1.117.0' }])).toMatchObject({ version: '1.118.0', seenIn: 'deploy' })
  })

  it('a tie goes to the newer sighting; app_version beats the Sentry release', () => {
    expect(latestSeenVersion(deploy, [{ created_at: '2026-11-29T00:00:00Z', app_version: '1.105.0' }])).toMatchObject({ seenIn: 'report', at: '2026-11-29T00:00:00Z' })
    expect(latestSeenVersion(null, [{ created_at: '2026-11-29T00:00:00Z', app_version: '2.0.0', sentry_release: 'x@1' }])?.version).toBe('2.0.0')
  })

  it('a failed deploy check or a report without a version is not a version seen', () => {
    expect(latestSeenVersion({ ...deploy, ok: false }, [])).toBeNull()
    expect(latestSeenVersion(null, [{ created_at: '2026-11-29T00:00:00Z', app_version: ' ', sentry_release: null }])).toBeNull()
  })

  it('reads the version out of a release tag', () => {
    expect(releaseVersion('glot-it@1.117.0')).toBe('1.117.0')
    expect(releaseVersion('@scope/app@3.1.0')).toBe('3.1.0')
    expect(releaseVersion('1.2.3')).toBe('1.2.3')
    expect(releaseVersion('')).toBeNull()
  })
})


// Console review 2026-12-18 G2: one 60-report audit day flattened every other day of the week's chart.
describe('the week by who filed it', () => {
  const AGENT = '6c799457-32dc-4582-8a21-c877d252f1e6'
  const agents = new Set([AGENT])

  it("people are the app's users and testers; the team is the team; audits are agents and machines", () => {
    expect(reportOrigin({ reporter_kind: 'end_user' }, agents)).toBe('people')
    expect(reportOrigin({ reporter_kind: 'tester' }, agents)).toBe('people')
    expect(reportOrigin({ reporter_kind: 'operator' }, agents)).toBe('team')
    expect(reportOrigin({ reporter_kind: 'agent' }, agents)).toBe('audits')
    expect(reportOrigin({ reporter_kind: 'machine' }, agents)).toBe('audits')
    // An agent's own account filing through the console is stored as the team's; it is an audit here.
    expect(reportOrigin({ reporter_kind: 'operator', filed_by: AGENT }, agents)).toBe('audits')
    // No stored kind: the same rules as reporter-kind.ts.
    expect(reportOrigin({ source: 'widget' }, agents)).toBe('people')
    expect(reportOrigin({ source: 'sentry' }, agents)).toBe('audits')
  })

  it('the three parts add up to the day, and the reports row carries them', () => {
    const start = '2026-12-05T00:00:00.000Z'
    const rows = [
      { at: '2026-12-17T03:00:00Z', origin: 'audits' as const },
      { at: '2026-12-17T04:00:00Z', origin: 'audits' as const },
      { at: '2026-12-17T05:00:00Z', origin: 'people' as const },
      { at: '2026-12-18T05:00:00Z', origin: 'team' as const },
    ]
    const parts = dailyOriginCounts(rows, start)
    const all = dailyCounts(rows.map((r) => r.at), start)
    expect(all.map((_, i) => parts.people[i]! + parts.team[i]! + parts.audits[i]!)).toEqual(all)
    expect(parts.audits[12]).toBe(2)
    const week = buildWeek({ reports: [4, 0], critical: [0, 0], merged: [0, 0], sessions: null, daily: { reports: all }, reportParts: parts })
    expect(week.find((r) => r.id === 'reports')!.dailyParts).toEqual(parts)
    // No daily series: no parts either.
    expect(buildWeek({ reports: [4, 0], critical: [0, 0], merged: [0, 0], sessions: null, reportParts: parts }).find((r) => r.id === 'reports')!.dailyParts).toBeUndefined()
  })
})
