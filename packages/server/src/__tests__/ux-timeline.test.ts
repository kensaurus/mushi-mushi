/**
 * FILE: packages/server/src/__tests__/ux-timeline.test.ts
 * PURPOSE: The iteration timeline's pure rules (Plan 025 P1/P8, ADR 0072):
 *            - a page is one screen across scorecard and loop runs;
 *            - the pinned shot is what users have: a loop's kept version
 *              only once its PR merged, a scorecard's settled shot at its viewport;
 *            - the rail is the releases (plus Unreleased), else the UX runs;
 *            - reports and run costs land on the right point, and the month
 *              summary picks the biggest score moves;
 *            - a scorecard page is re-scored only when its text or look changed,
 *              and a reused score is capped again by today's facts.
 */
import { describe, expect, it } from 'vitest'
import {
  baselineCapturePath,
  buildTimeline,
  captureFor,
  pickBaselineCaptures,
  railReleases,
  timelineSurfaceKey,
  validVersion,
  type CaptureSourceRow,
  type TimelineRunRow,
} from '../../supabase/functions/_shared/ux-timeline.ts'
import { addPageCost, reuseScore, runCostFromSurfaces, scoreCacheKey, withoutBuildTime } from '../../supabase/functions/_shared/ux-score-cache.ts'
import { UX_DIMENSIONS, UX_SCORECARD_PROMPT_VERSION, type UxPageFacts, type UxPageScore } from '../../supabase/functions/_shared/ux-scorecard.ts'

const P = '11111111-1111-1111-1111-111111111111'

function src(over: Partial<CaptureSourceRow>): CaptureSourceRow {
  return {
    run_id: 'run-a',
    run_kind: 'loop',
    run_pr_merged: false,
    surface_key: 'root-42099b',
    kind: 'page',
    path: '/',
    label: 'Home',
    status: 'accepted',
    score: null,
    penalty_before: 9,
    penalty_after: 2,
    capture_hash: null,
    cost_usd: null,
    thumbs: { 'before-desktop': `${P}/run-a/root-42099b/before-desktop.png`, 'after-desktop': `${P}/run-a/root-42099b/after-desktop.png` },
    facts_viewport_width: null,
    ...over,
  }
}

describe('screen identity and captures', () => {
  it('keys a page by its path, so the scorecard and the loop agree; other states keep their key', () => {
    expect(timelineSurfaceKey({ kind: 'page', path: '/team?view=sso', surface_key: 'team-x1' })).toBe('team-view-sso')
    expect(timelineSurfaceKey({ kind: 'dialog', path: '/team', surface_key: 'team-invite-dialog' })).toBe('team-invite-dialog')
  })

  it('pins the original until the run’s PR merged, then the kept version', () => {
    expect(captureFor(src({}), 'desktop', P)).toBe(`${P}/run-a/root-42099b/before-desktop.png`)
    expect(captureFor(src({ run_pr_merged: true }), 'desktop', P)).toBe(`${P}/run-a/root-42099b/after-desktop.png`)
    expect(captureFor(src({ run_pr_merged: true, status: 'reverted' }), 'desktop', P)).toBe(`${P}/run-a/root-42099b/before-desktop.png`)
    expect(captureFor(src({}), 'mobile', P)).toBeNull()
  })

  it('pins a scorecard page’s settled shot at the viewport it was taken', () => {
    const row = src({ run_kind: 'scorecard', thumbs: { scorecard: ['home/early.png', 'home/settled.png'] }, facts_viewport_width: 1440 })
    expect(captureFor(row, 'desktop', P)).toBe(`${P}/run-a/scorecard/home/settled.png`)
    expect(captureFor(row, 'mobile', P)).toBeNull()
    expect(captureFor({ ...row, facts_viewport_width: 390 }, 'mobile', P)).toBe(`${P}/run-a/scorecard/home/settled.png`)
    expect(captureFor({ ...row, thumbs: { scorecard: ['../x/settled.png'] } }, 'desktop', P)).toBeNull()
  })

  it('takes each screen and viewport once, from the newest run, and only this project’s files', () => {
    const newest = src({ run_id: 'run-b', thumbs: { 'before-desktop': `${P}/run-b/root-42099b/before-desktop.png` } })
    const older = src({})
    const foreign = src({ surface_key: 'about', path: '/about', thumbs: { 'before-desktop': 'other-project/run/about/before-desktop.png' } })
    const picks = pickBaselineCaptures([newest, older, foreign], P)
    expect(picks).toHaveLength(1)
    expect(picks[0]).toMatchObject({ surfaceKey: 'root', viewport: 'desktop', runId: 'run-b', penalty: 9, ext: 'png' })
  })

  it('names the copy under baselines/, per screen, viewport and version', () => {
    expect(baselineCapturePath(P, 'home', 'mobile', 'V1.4.0 beta', 'abcd1234-ef', 'png')).toBe(`${P}/baselines/home/mobile/v1.4.0-beta-abcd1234.png`)
    expect(validVersion('1.4.0')).toBe(true)
    expect(validVersion('build-812')).toBe(true)
    expect(validVersion('../etc')).toBe(false)
    expect(validVersion('')).toBe(false)
  })
})

function run(over: Partial<TimelineRunRow>): TimelineRunRow {
  return { id: 'r', local_run_id: '20261101-000000-aaaa', kind: 'scorecard', status: 'done', started_at: '2026-11-01T00:00:00Z', cost_usd: null, cost: null, mean_score: null, improved: 0, ...over }
}

describe('buildTimeline', () => {
  const now = new Date('2026-11-27T00:00:00Z')

  it('falls back to UX runs when the app has no releases, with reports fixed between runs', () => {
    const tl = buildTimeline({
      releases: [],
      runs: [
        run({ id: 'r2', started_at: '2026-11-20T00:00:00Z', cost_usd: '0.42', cost: { judged: 3, cached: 9 }, mean_score: 7.25 }),
        run({ id: 'r1', started_at: '2026-11-10T00:00:00Z', cost_usd: 1.1, mean_score: 5 }),
        run({ id: 'r0', started_at: '2026-11-26T00:00:00Z', status: 'running' }),
      ],
      // r8 #1 and follow-up: the stops and the month count bugs with a fix by Judge's rule (report_repair);
      // a dismissal (path none) is in neither; a fix older than 30 days is on its stop but not in the month.
      reports: [
        { id: 'b1', title: 'Save button does nothing', path: 'agent_fix', repaired_at: '2026-11-15T00:00:00Z' },
        { id: 'd1', title: 'Not a bug', path: 'none', repaired_at: '2026-11-16T00:00:00Z' },
        { id: 'o1', title: 'Old fix', path: 'owner_fix', repaired_at: '2026-10-01T00:00:00Z' },
      ],
      baselines: [],
      pageScores: [],
      now,
    })
    expect(tl.rail).toBe('runs')
    expect(tl.points.map((p) => p.id)).toEqual(['run:r1', 'run:r2'])
    expect(tl.points[0]).toMatchObject({ reports_closed: 1, reports: [{ id: 'o1', title: 'Old fix' }] })
    expect(tl.points[1]).toMatchObject({ cost_usd: 0.42, judged: 3, cached: 9, score: 7.3, reports_closed: 1, reports: [{ id: 'b1', title: 'Save button does nothing' }] })
    expect(tl.month).toMatchObject({ runs: 2, cost_usd: 1.52, reports_closed: 1, judged: 3, cached: 9, top_reports: [{ id: 'b1', title: 'Save button does nothing' }] })
  })

  it('says Not checked (null), never 0, on the stops and the month when the repairs were not read', () => {
    const tl = buildTimeline({ releases: [], runs: [run({ id: 'r1', started_at: '2026-11-10T00:00:00Z' })], reports: null, baselines: [], pageScores: [], now })
    expect(tl.month.reports_closed).toBeNull()
    expect(tl.month.top_reports).toEqual([])
    expect(tl.points[0]!.reports_closed).toBeNull()
  })

  it('puts runs and reports on the release they shipped in, and later work on Unreleased', () => {
    const tl = buildTimeline({
      releases: [
        { id: 'v2', version: '1.1.0', title: 'Faster checkout', status: 'published', published_at: '2026-11-20T00:00:00Z', created_at: '2026-11-19T00:00:00Z', fixed_report_ids: ['b2'] },
        { id: 'v1', version: '1.0.0', title: null, status: 'published', published_at: null, created_at: '2026-11-05T00:00:00Z', fixed_report_ids: [] },
      ],
      runs: [run({ id: 'a', started_at: '2026-11-10T00:00:00Z', kind: 'loop', improved: 2, cost_usd: 0.5 }), run({ id: 'b', started_at: '2026-11-24T00:00:00Z' })],
      reports: [
        { id: 'b1', title: 'Old bug', path: 'agent_fix', repaired_at: '2026-11-03T00:00:00Z' },
        { id: 'b2', title: 'Checkout spinner', path: 'agent_fix', repaired_at: '2026-11-12T00:00:00Z' },
        { id: 'b3', title: 'Typo on pricing', path: 'agent_fix', repaired_at: '2026-11-25T00:00:00Z' },
      ],
      baselines: [
        { id: 'x1', surface_key: 'checkout', path: '/checkout', label: 'Checkout', viewport: 'desktop', version: '1.0.0', release_id: null, run_id: null, score: 5, penalty: null, cost_usd: null, pinned: false, created_at: '2026-11-05T00:00:00Z', capture_path: 'p/baselines/a.png' },
        { id: 'x2', surface_key: 'checkout', path: '/checkout', label: 'Checkout', viewport: 'desktop', version: '1.1.0', release_id: 'v2', run_id: null, score: 8, penalty: null, cost_usd: null, pinned: true, created_at: '2026-11-20T00:00:00Z', capture_path: 'p/baselines/b.png' },
      ],
      pageScores: [],
      now,
    })
    expect(tl.rail).toBe('releases')
    expect(tl.points.map((p) => [p.id, p.reports_closed, p.runs.length])).toEqual([
      ['release:v1', 1, 0],
      ['release:v2', 1, 1],
      ['unreleased', 1, 1],
    ])
    expect(tl.points[1]).toMatchObject({ improved_screens: 2, cost_usd: 0.5, baselines: 1, reports: [{ id: 'b2', title: 'Checkout spinner' }] })
    expect(tl.surfaces[0]).toMatchObject({ key: 'checkout', first_score: 5, latest_score: 8 })
    expect(tl.surfaces[0].frames.map((f) => f.point_id)).toEqual(['release:v1', 'release:v2'])
  })

  it('orders the release stops by version, keeping each stop’s date-window work and Unreleased last', () => {
    // glot.it, 2026-05-19: 1.3.0 published, then a 1.0.1 hotfix, then 1.2.3 drafted.
    const tl = buildTimeline({
      releases: [
        { id: 'r130', version: '1.3.0', title: null, status: 'published', published_at: '2026-05-19T02:32:56Z', created_at: '2026-05-19T02:32:44Z', fixed_report_ids: [] },
        { id: 'r101', version: '1.0.1', title: null, status: 'published', published_at: '2026-05-19T08:28:39Z', created_at: '2026-05-19T04:06:36Z', fixed_report_ids: [] },
        { id: 'r123', version: '1.2.3', title: null, status: 'draft', published_at: null, created_at: '2026-05-19T08:31:01Z', fixed_report_ids: [] },
      ],
      runs: [run({ id: 'a', started_at: '2026-05-19T05:00:00Z' }), run({ id: 'b', started_at: '2026-05-20T00:00:00Z' })],
      reports: [],
      baselines: [],
      pageScores: [],
      // Read the week they were made: older than 60 days, rows with nothing behind them leave the rail (below).
      now: new Date('2026-05-21T00:00:00Z'),
    })
    expect(tl.points.map((p) => [p.label, p.runs.map((r) => r.id)])).toEqual([
      ['1.0.1', ['a']],
      ['1.2.3', []],
      ['1.3.0', []],
      ['Unreleased', ['b']],
    ])
  })

  it('leaves out old releases with nothing behind them, and shows the runs instead (re-check 2026-12-01 night, #17)', () => {
    // glot.it on 2 Dec: the same three May rows, no report and no screenshot behind any, while the app ships 1.117.0.
    const may = [
      { id: 'r130', version: '1.3.0', title: 'UI improvements', status: 'published', published_at: '2026-05-19T02:32:56Z', created_at: '2026-05-19T02:32:44Z', fixed_report_ids: [] },
      { id: 'r101', version: '1.0.1', title: null, status: 'published', published_at: '2026-05-19T08:28:39Z', created_at: '2026-05-19T04:06:36Z', fixed_report_ids: [] },
      { id: 'r123', version: '1.2.3', title: null, status: 'draft', published_at: null, created_at: '2026-05-19T08:31:01Z', fixed_report_ids: [] },
    ]
    const tl = buildTimeline({ releases: may, runs: [run({ id: 'n1', started_at: '2026-11-30T00:00:00Z' })], reports: [], baselines: [], pageScores: [], now: new Date('2026-12-02T00:00:00Z') })
    expect(tl.rail).toBe('runs')
    expect(tl.points.map((p) => p.id)).toEqual(['run:n1'])
    // A release that lists a fixed report, or pins a screenshot, keeps its stop at any age.
    expect(railReleases([{ ...may[0], fixed_report_ids: ['b1'] }], [], new Date('2026-12-02T00:00:00Z'))).toHaveLength(1)
    expect(railReleases([may[1]], [{ release_id: null, version: '1.0.1' }], new Date('2026-12-02T00:00:00Z'))).toHaveLength(1)
  })

  it('keeps date order when any release version is not semver', () => {
    const tl = buildTimeline({
      releases: [
        { id: 'n2', version: '2026.05', title: null, status: 'published', published_at: '2026-05-02T00:00:00Z', created_at: '2026-05-02T00:00:00Z', fixed_report_ids: [] },
        { id: 'n1', version: 'spring launch', title: null, status: 'published', published_at: '2026-05-01T00:00:00Z', created_at: '2026-05-01T00:00:00Z', fixed_report_ids: [] },
        { id: 'n0', version: '9.0.0', title: null, status: 'published', published_at: '2026-04-01T00:00:00Z', created_at: '2026-04-01T00:00:00Z', fixed_report_ids: [] },
      ],
      runs: [],
      reports: [],
      baselines: [],
      pageScores: [],
      now: new Date('2026-05-03T00:00:00Z'),
    })
    expect(tl.points.map((p) => p.label)).toEqual(['9.0.0', 'spring launch', '2026.05'])
  })

  it('lists the month’s biggest score moves first, only moves of 2 or more across a version change', () => {
    const tl = buildTimeline({
      releases: [],
      runs: [],
      reports: [],
      baselines: [],
      pageScores: [
        { run_id: 'a', started_at: '2026-11-02T00:00:00Z', surface_key: 'home', label: 'Home', score: 4, build: '1.3.0' },
        { run_id: 'b', started_at: '2026-11-20T00:00:00Z', surface_key: 'home', label: 'Home', score: 8, build: '1.4.0' },
        { run_id: 'a', started_at: '2026-11-02T00:00:00Z', surface_key: 'pay', label: 'Pay', score: 7, build: '1.3.0' },
        { run_id: 'b', started_at: '2026-11-20T00:00:00Z', surface_key: 'pay', label: 'Pay', score: 5, build: '1.4.0' },
        // Moved by 1: within the review's margin.
        { run_id: 'a', started_at: '2026-11-02T00:00:00Z', surface_key: 'team', label: 'Team', score: 6, build: '1.3.0' },
        { run_id: 'b', started_at: '2026-11-20T00:00:00Z', surface_key: 'team', label: 'Team', score: 5, build: '1.4.0' },
        // Moved by 4 on the same build: the review, not a change for users.
        { run_id: 'c', started_at: '2026-11-21T00:00:00Z', surface_key: 'faq', label: 'FAQ', score: 3, build: '1.4.0' },
        { run_id: 'd', started_at: '2026-11-21T06:00:00Z', surface_key: 'faq', label: 'FAQ', score: 7, build: '1.4.0' },
        // No version recorded on either check: cannot say the app changed.
        { run_id: 'e', started_at: '2026-11-03T00:00:00Z', surface_key: 'help', label: 'Help', score: 2 },
        { run_id: 'f', started_at: '2026-11-22T00:00:00Z', surface_key: 'help', label: 'Help', score: 9 },
        { run_id: 'z', started_at: '2026-09-01T00:00:00Z', surface_key: 'old', label: 'Old', score: 1, build: '1.0.0' },
      ],
      now,
    })
    expect(tl.month.movers).toEqual([
      { key: 'home', label: 'Home', from: 4, to: 8, from_version: '1.3.0', to_version: '1.4.0' },
      { key: 'pay', label: 'Pay', from: 7, to: 5, from_version: '1.3.0', to_version: '1.4.0' },
    ])
    // Review r8 #16: the tile counts the same moves, all of them (movers lists the top five).
    expect(tl.month).toMatchObject({ screens_up: 1, screens_down: 1 })
  })

  it('review r8 #16: counts every screen that moved, past the five it lists', () => {
    const pageScores = Array.from({ length: 7 }, (_, i) => [
      { run_id: 'a', started_at: '2026-11-02T00:00:00Z', surface_key: `s${i}`, label: `S${i}`, score: 4, build: '1.3.0' },
      { run_id: 'b', started_at: '2026-11-20T00:00:00Z', surface_key: `s${i}`, label: `S${i}`, score: i < 6 ? 7 : 1, build: '1.4.0' },
    ]).flat()
    const tl = buildTimeline({ releases: [], runs: [], reports: [], baselines: [], pageScores, now })
    expect(tl.month.movers).toHaveLength(5)
    expect(tl.month).toMatchObject({ screens_up: 6, screens_down: 1, screens_improved: 0 })
  })
})

const facts: UxPageFacts = {
  key: '/settings',
  path: '/settings',
  label: 'Settings',
  title: 'Settings',
  headings: ['Settings'],
  text: 'Checks: Not run yet',
  controls: ['Save'],
  settleMs: 900,
  axe: { critical: 0, serious: 0, rules: [] },
  overflowX: false,
  consoleErrors: 0,
  cls: 0,
  viewport: { width: 1440, height: 900 },
}

describe('scorecard verdict cache (P8)', () => {
  it('keys on text and look, not on settle time or layout shift; no shot hash means no cache', async () => {
    const k = await scoreCacheKey(facts, 'a1b2c3d4e5f60718')
    expect(k).toMatch(/^[0-9a-f]{64}$/)
    expect(await scoreCacheKey({ ...facts, settleMs: 4000, cls: 0.3 }, 'a1b2c3d4e5f60718')).toBe(k)
    // A copy change the 64-bit image hash cannot see is a new key.
    expect(await scoreCacheKey({ ...facts, text: 'Checks: 7 of 7 passed' }, 'a1b2c3d4e5f60718')).not.toBe(k)
    expect(await scoreCacheKey(facts, 'ffffffffffffffff')).not.toBe(k)
    expect(await scoreCacheKey(facts, 'a1b2c3d4e5f60718', 'ux-scorecard-next')).not.toBe(k)
    expect(await scoreCacheKey(facts, undefined)).toBeNull()
    expect(await scoreCacheKey(facts, 'not-a-hash')).toBeNull()
  })

  describe('the build time beside a version label', () => {
    const SHOT = 'a1b2c3d4e5f60718'
    const key = (text: string, more: Partial<UxPageFacts> = {}) => scoreCacheKey({ ...facts, ...more, text }, SHOT)
    const page = (stamp: string, rest = 'Plan renews on 2026.12.14') => `Outside the page content: Settings dev · ${stamp}\n${rest}`

    it('is not a change: the same page from two builds has one key', async () => {
      expect(await key(page('vdev (2026.12.14.1104)'))).toBe(await key(page('vdev (2026.12.15.0932)')))
      expect(await key(page('v1.4.0 (2026.12.14.1104)'))).toBe(await key(page('v1.4.0 (2026.12.15.0932)')))
      expect(await key('x', { controls: ['About v1.4.0 (2026.12.14.1104)'] })).toBe(await key('x', { controls: ['About v1.4.0 (2026.12.15.0932)'] }))
    })

    it('a date, a price or a count in the page’s own words is still a change', async () => {
      const at = page('vdev (2026.12.14.1104)')
      expect(await key(page('vdev (2026.12.14.1104)', 'Plan renews on 2026.12.15'))).not.toBe(await key(at))
      // The same shape of number, with no version label in front of it.
      for (const [a, b] of [
        ['Backup (2026.12.14.1104)', 'Backup (2026.12.15.0932)'],
        ['Last visited (2026.12.14.1104)', 'Last visited (2026.12.15.0932)'],
        ['Total (12.40)', 'Total (13.40)'],
        ['Version 7 (12 reports)', 'Version 7 (13 reports)'],
      ] as const) {
        expect(await key(a), a).not.toBe(await key(b))
      }
    })

    it('a changed word beside it, or a new version, is still a change', async () => {
      const at = await key(page('vdev (2026.12.14.1104)'))
      expect(await key(page('vdev (2026.12.15.0932) Offline'))).not.toBe(at)
      expect(await key(page('vdev (2026.12.15.0932)').replace('Settings dev', 'Settings Plus dev'))).not.toBe(at)
      expect(await key(page('v1.5.0 (2026.12.14.1104)'))).not.toBe(await key(page('v1.4.0 (2026.12.14.1104)')))
    })

    it('a page without one keeps its words as they are', () => {
      for (const t of ['Checks: 7 of 7 passed', 'v1.4.0', 'Released 2026.12.14 (v1.4.0)', 'vdev (today)']) expect(withoutBuildTime(t)).toBe(t)
    })

    it('a finding that quotes the old build time stays, so the reused score is the same', () => {
      const scores = Object.fromEntries(UX_DIMENSIONS.map((d) => [d, 9])) as UxPageScore['scores']
      const quote = { dimension: 'copy', severity: 'high', title: 'Build text shows', evidence: '"vdev (2026.12.14.1104)"', fix: 'Hide it' } as unknown as UxPageScore['issues'][number]
      const cached: UxPageScore = { key: '/settings', page: 'Settings', scores, why: {}, capped: {}, overall: 9, issues: [quote], claims: [], promptVersion: UX_SCORECARD_PROMPT_VERSION }
      const before = reuseScore(cached, { ...facts, text: page('vdev (2026.12.14.1104)') })!
      const after = reuseScore(cached, { ...facts, text: page('vdev (2026.12.15.0932)') })!
      expect(before.issues[0]!.evidenceSeen).toBe(true)
      expect(after).toEqual(before)
      // A quote that is really gone is still dropped.
      expect(reuseScore(cached, { ...facts, text: 'Settings' })!.issues[0]!.evidenceSeen).toBe(false)
    })
  })

  it('re-applies today’s caps to the reused score', () => {
    const scores = Object.fromEntries(UX_DIMENSIONS.map((d) => [d, 9])) as UxPageScore['scores']
    const cached: UxPageScore = { key: '/settings', page: 'Settings', scores, why: {}, capped: {}, overall: 9, issues: [], claims: [], promptVersion: UX_SCORECARD_PROMPT_VERSION }
    const fast = reuseScore(cached, facts)
    expect(fast?.scores.performance).toBe(9)
    const slow = reuseScore(cached, { ...facts, settleMs: 9000 })
    expect(slow?.scores.performance).toBe(3)
    expect(slow?.capped.performance).toBe(9)
    expect(slow!.overall).toBeLessThan(fast!.overall)
    // A score capped last time recovers once the page is fast again.
    expect(reuseScore(slow, facts)?.scores.performance).toBe(9)
    expect(reuseScore({ ...cached, promptVersion: 'old' }, facts)).toBeNull()
  })

  it('totals a run: model calls priced, reused pages free, unpriced counted', () => {
    expect(
      runCostFromSurfaces([
        { cost_usd: '0.0123', judge_cached: false, score: 7 },
        { cost_usd: 0, judge_cached: true, score: 8 },
        { cost_usd: null, judge_cached: false, score: 6 },
        { cost_usd: null, judge_cached: false, score: null },
      ]),
    ).toEqual({ cost_usd: 0.0123, cost: { judged: 2, cached: 1, unpriced: 1 } })
  })

  it('a second look adds to its page’s cost, also on a reused page; an unpriced half leaves the page unpriced', () => {
    expect(addPageCost('0.0123', 0.01)).toBe(0.0223)
    expect(addPageCost(0, 0.01)).toBe(0.01)
    expect(addPageCost(null, 0.01)).toBeNull()
    expect(addPageCost(0.01, null)).toBeNull()
    expect(
      runCostFromSurfaces([
        { cost_usd: 0.01, judge_cached: true, score: 8 },
        { cost_usd: null, judge_cached: true, score: 7 },
        { cost_usd: 0.02, judge_cached: false, score: 6 },
      ]),
    ).toEqual({ cost_usd: 0.03, cost: { judged: 1, cached: 2, unpriced: 1 } })
  })
})
