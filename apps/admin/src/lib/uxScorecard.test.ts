import { describe, expect, it } from 'vitest'
import {
  runStateWord,
  causeCounted,
  causeFixedSince,
  downloadAllLabel,
  causeIsSerious,
  causeScreenList,
  cancelSiteCheckPath,
  COMPARE_MIN_CHANGE,
  compareSummary,
  compareTwoChecks,
  comparisonLine,
  crossCuttingCauses,
  deltaLabel,
  isNotLoaded,
  manyScreenCauses,
  moveLabel,
  accuracyLabel,
  causeDismissed,
  plainDevice,
  smallerThanLast,
  newerPartialCheck,
  notCheckedReason,
  notReachedLink,
  pagesKnownLine,
  problemsLabel,
  screensBandsLine,
  reportForCause,
  runAddress,
  runInProgress,
  runningCheckLine,
  splitCauseTitle,
  runTypical,
  sameAppVersion,
  scoreTone,
  screenDimensions,
  screenProblems,
  screensDate,
  siteCheckVersionLabel,
  versionFromReports,
  type UxScorecardCause,
  type UxScorecardRow,
  type UxScorecardRun,
} from './uxScorecard'

const cause = (patternKey: string, kind: UxScorecardCause['kind']): UxScorecardCause => ({
  patternKey,
  kind,
  dimension: 'copy',
  severity: 'medium',
  title: patternKey,
  problem: 'p',
  fix: 'f',
  pages: [],
  confidence: 0.8,
  evidenceSeen: true,
})

describe('uxScorecard', () => {
  it('tones a score by what it means for the user', () => {
    expect(scoreTone(3)).toBe('danger')
    expect(scoreTone(4)).toBe('danger')
    expect(scoreTone(5)).toBe('warn')
    expect(scoreTone(7)).toBe('ok')
  })

  it('labels a change since the last run, and says nothing for none', () => {
    expect(deltaLabel(2)).toBe('+2')
    expect(deltaLabel(-1)).toBe('−1')
    expect(deltaLabel(0)).toBeNull()
    expect(deltaLabel(null)).toBeNull()
  })

  it('keeps causes across pages and contradictions, and finds the report a cause was filed as', () => {
    const causes = [cause('ux:copy:a', 'shared'), cause('ux:copy:b', 'page'), cause('ux:truthfulness:c', 'contradiction')]
    expect(crossCuttingCauses(causes).map((c) => c.patternKey)).toEqual(['ux:copy:a', 'ux:truthfulness:c'])
    const reports = [{ id: 'r1', title: 't', status: 'new', severity: 'medium', pattern_key: 'ux:copy:a', created_at: '' }]
    expect(reportForCause(causes[0], reports)?.id).toBe('r1')
    expect(reportForCause(causes[1], reports)).toBeNull()
  })

  it('reads the typical score from the server, else the lower median of the rows that are not duplicates, never a mean', () => {
    expect(runTypical({ summary: { typical: 6 } as never, rows: [] })).toBe(6)
    expect(runTypical({ rows: [{ overall: 4 }, { overall: 7 }] as never })).toBe(4)
    expect(runTypical({ rows: [{ overall: 5 }, { overall: 9, sameAs: '/a' }, { overall: 6 }, { overall: 7 }] as never })).toBe(6)
    expect(runTypical({ rows: [] })).toBeNull()
  })

  it('counts serious as high impact seen on the screen, and words every count the same way', () => {
    const issue = (severity: 'high' | 'medium' | 'low', evidenceSeen: boolean) => ({ severity, evidenceSeen }) as never
    // A high issue whose evidence was not seen is "other", not serious (it was counted as serious before).
    expect(screenProblems({ issues: [issue('high', true), issue('high', false), issue('low', true)] })).toEqual({ serious: 1, other: 2 })
    expect(screenProblems({ issues: [], serious: 2, other: 1 })).toEqual({ serious: 2, other: 1 })
    expect(problemsLabel({ serious: 1, other: 2 })).toBe('1 serious, 2 other')
    expect(problemsLabel({ serious: 0, other: 2 })).toBe('2 other')
    expect(problemsLabel({ serious: 0, other: 0 })).toBeNull()
  })

  it('says a comparison in one line, with no mean delta', () => {
    expect(comparisonLine({ better: [{ key: '/a', from: 4, to: 7 }], worse: [], same: 9 })).toBe('1 better, the rest the same')
    expect(comparisonLine({ better: [], worse: [], same: 9 })).toBe('all about the same')
  })
})

// ── Batch 4 adapter: the server's new fields are read through lib/uxScorecard.ts only ──

const run = (over: Partial<UxScorecardRun>): UxScorecardRun => ({
  local_run_id: 'r',
  status: 'done',
  model: null,
  start_url: null,
  detail: null,
  counts: null,
  started_at: '2026-12-01T09:53:00Z',
  finished_at: null,
  error: null,
  ...over,
})

const row = (key: string, overall: number, over: Partial<UxScorecardRow> = {}): UxScorecardRow => ({
  key,
  label: key.replace('/', '') || 'Home',
  overall,
  scores: { clarity: 4, hierarchy: 5, consistency: 6, states: 7, truthfulness: 8, copy: 3, accessibility: 9, performance: 2 },
  issues: [],
  history: [],
  delta: null,
  ...over,
})

const siteCheck = (over: Partial<NonNullable<UxScorecardRun['siteCheck']>> = {}): NonNullable<UxScorecardRun['siteCheck']> => ({
  address: 'https://example.com/shop/',
  checked: 25,
  known: 44,
  notLoaded: 0,
  version: { appVersion: '1.2.0', buildNumber: null, from: 'reports' },
  versionLabel: '1.2.0 (from reports)',
  ...over,
})

describe('the owner’s re-check of 1 Dec 2026', () => {
  it('R9: says when a check has fewer screens than the last one of its platform', () => {
    const runs = [
      run({ local_run_id: 'new', started_at: '2026-12-01T14:02:00Z', platform: 'android', saved: 5 }),
      run({ local_run_id: 'web', started_at: '2026-12-01T10:00:00Z', platform: 'web', saved: 25 }),
      run({ local_run_id: 'old', started_at: '2026-11-30T02:07:00Z', platform: 'android', saved: 35 }),
    ]
    expect(smallerThanLast(runs[0]!, runs)).toEqual({ now: 5, before: 35 })
    expect(smallerThanLast(runs[2]!, runs)).toBeNull()
    expect(smallerThanLast(run({ local_run_id: 'x', started_at: '2026-12-02T00:00:00Z', platform: 'android', saved: 40 }), runs)).toBeNull()
  })

  it('R6: accuracy after 20 marks, else how many to mark', () => {
    expect(accuracyLabel(null)).toEqual({ value: '—', detail: 'Mark 20 findings to see accuracy' })
    expect(accuracyLabel({ confirmed: 3, notAProblem: 2 })).toEqual({ value: '—', detail: 'Mark 20 findings to see accuracy (5 marked)' })
    expect(accuracyLabel({ confirmed: 17, notAProblem: 3 })).toEqual({ value: '85%', detail: '17 of 20 marked findings were real' })
  })

  it('R5: a cause marked not a problem is set aside', () => {
    expect(causeDismissed({ mark: { verdict: 'not_a_problem', reason: 'capture_fault', note: null, at: '2026-12-01T00:00:00Z', reportId: null } })).toBe(true)
    expect(causeDismissed({ mark: { verdict: 'confirmed', reason: null, note: null, at: '2026-12-01T00:00:00Z', reportId: null } })).toBe(false)
    expect(causeDismissed({})).toBe(false)
  })

  it('R4: names an emulator plainly', () => {
    expect(plainDevice('twm_qa_os36 (API 36)')).toBe('Android 16 emulator')
    expect(plainDevice('glot_qa_os35 (API 35)')).toBe('Android 15 emulator')
    expect(plainDevice('Pixel 8')).toBe('Pixel 8')
    expect(plainDevice('  ')).toBeNull()
  })
})

describe('a running check (live walk 2026-12-01: it replaced the finished one on Overview)', () => {
  it('says how far it got: pictures while it takes them, then pages reviewed', () => {
    const now = { runId: 'new', startedAt: '2026-12-01T09:53:00Z', total: 25, captured: 6, scored: 0, step: 'capture' }
    expect(runningCheckLine(now)).toBe('Checking now: 6 of 25')
    expect(runningCheckLine({ ...now, captured: 25, scored: 9, step: 'score' })).toBe('Checking now: 9 of 25')
    expect(runningCheckLine({ ...now, captured: 6, total: 6, scored: 2, handled: 3, step: 'score' })).toBe('Checking now: 3 of 6, 2 scored')
    expect(runningCheckLine({ ...now, captured: 6, total: 6, scored: 2, handled: 2, step: 'score' })).toBe('Checking now: 2 of 6')
    expect(runningCheckLine({ ...now, total: 0 })).toBe('Checking now')
    // R12: the last minute says what it is doing.
    expect(runningCheckLine({ ...now, captured: 25, scored: 25, step: 'group' })).toBe('Writing the summary…')
    expect(runningCheckLine({ ...now, captured: 6, scored: 6, handled: 6, total: 6, step: 'done', closeError: 'The run is locked.' })).toBe('The check could not be closed: The run is locked.')
    expect(runInProgress(run({ status: 'running' }))).toBe(true)
    expect(runInProgress(run({}))).toBe(false)
    expect(cancelSiteCheckPath('p1', 'run 1')).toBe('/v1/admin/projects/p1/ux-site-check/run%201/cancel')
  })
})

describe('the check line (W15)', () => {
  it('shows the full address, the pages it took of those known, and a version read from reports', () => {
    expect(runAddress(run({ siteCheck: siteCheck(), start_url: 'https://example.com/' }))).toBe('example.com/shop')
    expect(runAddress(run({ start_url: 'https://example.com/shop/?x=1' }))).toBe('example.com/shop')
    expect(runAddress(run({}))).toBeNull()
    expect(pagesKnownLine(run({ siteCheck: siteCheck() }))).toBe('25 of 44 pages')
    // Addresses that showed the site's not-found page are said (live re-score 2026-12-04, yen-yen).
    expect(pagesKnownLine(run({ siteCheck: siteCheck({ notFound: 17 }) }))).toBe('25 of 44 pages · 17 not found')
    expect(pagesKnownLine(run({ siteCheck: siteCheck({ known: null, notFound: 2 }) }))).toBe('2 not found')
    expect(pagesKnownLine(run({ siteCheck: siteCheck({ known: null }) }))).toBeNull()
    // ADR 0133, review P2-12: how the screens did is the spread over the bands, one shared wording.
    expect(screensBandsLine({ needsWork: 0, ok: 14, good: 56 })).toBe('0 need work · 14 OK with problems · 56 good')
    // The not-found probe runs before any picture: 0 of N, never N of N.
    expect(runningCheckLine({ total: 25, captured: 0, scored: 0, step: 'probe' })).toBe('Checking now: 0 of 25')
    // glot.it 2026-12-09: the line says what the check covered, and how many pages looked the same.
    expect(pagesKnownLine(run({ siteCheck: siteCheck({ scopeLabel: 'Your app, signed out', lookAlike: 2 }) }))).toBe('Your app, signed out: 25 of 44 pages · 2 look the same')
    expect(pagesKnownLine(run({ siteCheck: siteCheck({ scopeLabel: 'Public pages' }) }))).toBe('Public pages: 25 of 44 pages')
    expect(pagesKnownLine(run({}))).toBeNull()
    // R4: a phone capture says its coverage too: what it saved, of the screens the app is known to have.
    expect(pagesKnownLine(run({ appCapture: { planned: 5, known: 12 }, saved: 5 }))).toBe('5 of 12 screens')
    expect(pagesKnownLine(run({ appCapture: { planned: 25, known: 40 }, saved: 24 }))).toBe('24 of 40 screens')
    // An older capture that never counted the app's screens claims no coverage.
    expect(pagesKnownLine(run({ appCapture: { planned: 5, known: null }, saved: 5 }))).toBeNull()
    // ADR 0113: a capture that opened the app's own routes too, and screens its links did not reach.
    expect(pagesKnownLine(run({ appCapture: { planned: 1, known: 1 }, saved: 12 }), 3)).toBe('12 of 12 screens · 3 not checked')
    expect(pagesKnownLine(run({ appCapture: { planned: 25, known: 53 }, saved: 25 }), 0)).toBe('25 of 53 screens')
    expect(notCheckedReason('Not checked: The app showed Launch screen instead. It may need sign-in or onboarding first.')).toBe('The app showed Launch screen instead. It may need sign-in or onboarding first.')
    expect(notCheckedReason('Not checked: ')).toBe('The capture could not open this screen.')
    expect(notCheckedReason(null)).toBe('The capture could not open this screen.')
    expect(notReachedLink({ notReached: true, deepLink: '/changelog' })).toBe('/changelog')
    expect(notReachedLink({ notReached: true, note: "Didn't reach this screen: /open" })).toBe('/open')
    expect(notReachedLink({ notReached: false, deepLink: '/open' })).toBeNull()
    expect(versionFromReports(run({ siteCheck: siteCheck() }))).toBe(true)
    expect(versionFromReports(run({ siteCheck: siteCheck({ version: { appVersion: '1.2.0', buildNumber: null, from: 'site' } }) }))).toBe(false)
    expect(siteCheckVersionLabel(run({ siteCheck: siteCheck() }))).toBe('1.2.0 (from reports)')
  })

  it('writes dates one way across Screens', () => {
    expect(screensDate('2026-12-01T09:53:00Z', { timeZone: 'UTC' })).toBe('1 Dec')
    expect(screensDate('2026-12-01T09:53:00Z', { time: true, timeZone: 'UTC' })).toBe('1 Dec 09:53')
    expect(screensDate(null)).toBe('')
    expect(screensDate('nope')).toBe('')
  })
})

describe('comparing checks (W4, B5)', () => {
  const c = { better: [{ key: '/a', from: 3, to: 7 }], worse: [{ key: '/b', from: 7, to: 4 }], same: 2 }

  it("follows the server's verdict: noise never says better or worse", () => {
    expect(compareSummary({ ...c, verdict: 'noise', summary: 'Same version: differences come from the review, not your app.' })).toEqual({
      noise: true,
      text: 'Same version: differences come from the review, not your app',
    })
    expect(compareSummary({ ...c, verdict: 'changes', summary: '1.1.0 → 1.2.0: 1 better, 1 worse, 2 within ±2.' })).toEqual({ noise: false, text: '1.1.0 → 1.2.0: 1 better, 1 worse, 2 within ±2' })
    expect(compareSummary(c)).toEqual({ noise: false, text: '1 better, 1 worse, the rest the same' })
  })

  it('calls two checks the same version only when both recorded one', () => {
    expect(sameAppVersion(run({ app_version: '1.2.0', build_number: '12' }), run({ app_version: '1.2.0', build_number: '12' }))).toBe(true)
    expect(sameAppVersion(run({ app_version: '1.2.0' }), run({ app_version: '1.3.0' }))).toBe(false)
    expect(sameAppVersion(run({}), run({}))).toBe(false)
  })

  it('puts two checks side by side, a move inside the margin is no change, duplicates left out', () => {
    const first = [row('/a', 4), row('/b', 7), row('/c', 6), row('/d', 5), row('/e', 5, { sameAs: '/d' })]
    const second = [row('/a', 7, { margin: 2 }), row('/b', 6), row('/c', 3), row('/f', 8)]
    const pairs = compareTwoChecks(first, second)
    expect(pairs.map((p) => [p.key, p.move])).toEqual([
      ['/c', 'worse'],
      ['/a', 'better'],
      ['/b', 'no change'],
      ['/f', 'new'],
      ['/d', 'gone'],
    ])
    expect(pairs.map(moveLabel)).toEqual(['−3', '+3', 'no change', 'new screen', 'not in the second check'])
    expect(COMPARE_MIN_CHANGE).toBe(2)
  })

  // R13 (owner's re-check 2026-12-01): two rows were both called "Explore".
  it('matches pages by their address, never their title', () => {
    const first = [row('/en/explore', 4, { label: 'Explore' }), row('/ja/explore', 6, { label: 'Explore' })]
    const second = [row('/en/explore', 6, { label: 'Explore the ideas' }), row('/ja/explore', 6, { label: 'Explore' })]
    const pairs = compareTwoChecks(first, second)
    expect(pairs.map((p) => [p.key, p.first, p.second])).toEqual([
      ['/en/explore', 4, 6],
      ['/ja/explore', 6, 6],
    ])
  })
})

describe('causes and screens (B4, B9)', () => {
  const rows = [row('/a', 5), row('/b', 5), row('/b2', 5, { sameAs: '/b' }), row('/c', 5)]
  const withPages = (keys: string[], over: Partial<UxScorecardCause> = {}): UxScorecardCause => ({
    ...cause(`ux:copy:${keys.join('')}`, 'shared'),
    pages: keys.map((key) => ({ key, label: key, issueTitle: 't', evidence: 'e' })),
    ...over,
  })

  it("lists every screen a cause was seen on: the server's screenList, else each page once with duplicates folded in", () => {
    const list = [
      { key: '/a', label: 'Home' },
      { key: '/c', label: 'Cart' },
      { key: '/d', label: 'Done' },
    ]
    expect(causeScreenList(withPages(['/a'], { screens: 3, screenList: list }), rows)).toEqual(list)
    expect(causeScreenList(withPages(['/a', '/b', '/b2', '/a']), rows)).toEqual([
      { key: '/a', label: 'a' },
      { key: '/b', label: 'b' },
    ])
  })

  it('counts "on many screens" exactly as the list shows it, and serious as the server says', () => {
    const causes = [withPages(['/b', '/b2']), withPages(['/a', '/c']), { ...withPages(['/a', '/b']), kind: 'contradiction' as const }]
    // A contradiction on two screens reads "Seen on 2 screens", so the tile counts it (owner's re-check 2026-12-01: 12 vs 13).
    expect(manyScreenCauses(causes, rows).map((c) => c.patternKey)).toEqual(['ux:copy:/a/c', 'ux:copy:/a/b'])
    expect(causeIsSerious({ serious: true, severity: 'low', evidenceSeen: false })).toBe(true)
    expect(causeIsSerious({ serious: false, severity: 'high', evidenceSeen: true })).toBe(false)
    expect(causeIsSerious({ severity: 'high', evidenceSeen: true })).toBe(true)
  })

  it("shows a screen's score per part with the reviewer's reason, and a part not measured says so", () => {
    const dims = screenDimensions(row('/a', 4, { notCounted: ['performance'], why: { copy: 'Two names for one button.' } }))
    expect(dims.find((d) => d.dimension === 'copy')).toEqual({ dimension: 'copy', label: 'Copy', score: 3, why: 'Two names for one button.' })
    expect(dims.find((d) => d.dimension === 'performance')?.score).toBeNull()
    expect(dims).toHaveLength(8)
  })

  it('reads "did not finish loading" from the unscored page', () => {
    expect(isNotLoaded({ notLoaded: true })).toBe(true)
    expect(isNotLoaded({})).toBe(false)
    expect(isNotLoaded(undefined)).toBe(false)
  })
})

describe('splitCauseTitle', () => {
  it('moves the bracketed technical name behind Show more', () => {
    expect(splitCauseTitle('Scope banner ignores mixed or global content (Shared app-scope banner and route scope metadata)')).toEqual({
      short: 'Scope banner ignores mixed or global content',
      detail: 'Shared app-scope banner and route scope metadata',
    })
  })
  it('splits on a dash too', () => {
    expect(splitCauseTitle('Headline says keys are spent — Spend summary wording')).toEqual({ short: 'Headline says keys are spent', detail: 'Spend summary wording' })
  })
  it('keeps a title with nothing to split, and a short bracket inside a sentence', () => {
    expect(splitCauseTitle('Offline lanes appear to be taking reports')).toEqual({ short: 'Offline lanes appear to be taking reports', detail: null })
    expect(splitCauseTitle('Ok (x)')).toEqual({ short: 'Ok (x)', detail: null })
  })
})

// Scorecard 2026-12-02: "Screens 73 · 1 duplicate set aside" beside "Download all 74".
describe('downloadAllLabel', () => {
  const shot = (sameAs: string | null, scored = true) => ({ url: 'https://cdn.test/a.png', row: scored ? { sameAs } : null })
  it('names the pictures the Screens count sets aside', () => {
    expect(downloadAllLabel([shot(null), shot(null), shot('/a')])).toBe('Download all 3 (with 1 duplicate)')
    expect(downloadAllLabel([shot(null), shot(null, false)])).toBe('Download all 2 (with 1 not scored)')
    expect(downloadAllLabel([shot(null), shot(null)])).toBe('Download all 2')
    expect(downloadAllLabel([{ url: null, row: null }])).toBe('Download all')
  })

  it('counts a screen that did not reach apart from one the budget left', () => {
    const tile = (notReached: string | null, scored = false) => ({ url: 'https://cdn.test/a.png', row: scored ? { sameAs: null } : null, notReached })
    const shots = [tile(null, true), tile(null, true), ...Array.from({ length: 16 }, () => tile(null)), ...Array.from({ length: 7 }, () => tile('/x'))]
    expect(downloadAllLabel(shots, { notReached: 7 })).toBe("Download all 25 (with 16 not scored, 7 didn't reach)")
    expect(downloadAllLabel([...shots, { ...tile(null), looksLikeHome: true }], { notReached: 7, looksLikeHome: 1 })).toBe("Download all 26 (with 16 not scored, 1 like the launch screen, 7 didn't reach)")
  })
})

// Owner 2026-12-04: a finding whose bug's fix shipped after the check is not an open serious problem.
describe('a finding fixed since the check', () => {
  const at = '2026-11-21T13:03:57Z'
  const bug = (fixed: { pr: number | null; url: string | null; at: string | null } | null) => ({
    mark: { verdict: 'bug' as const, reason: null, note: null, at: '2026-12-02T00:00:00Z', reportId: 'r', fixed },
  })
  it('is set apart and not counted until a new check confirms it', () => {
    expect(causeFixedSince(bug({ pr: 1346, url: null, at: '2026-12-03T00:00:00Z' }), at)).toBe(true)
    expect(causeCounted(bug({ pr: 1346, url: null, at: '2026-12-03T00:00:00Z' }), at)).toBe(false)
    expect(causeFixedSince(bug({ pr: null, url: null, at: null }), at)).toBe(true)
  })
  it('stays open when the fix shipped before the check that still sees it, or never shipped', () => {
    expect(causeFixedSince(bug({ pr: 1200, url: null, at: '2026-11-20T00:00:00Z' }), at)).toBe(false)
    expect(causeCounted(bug(null), at)).toBe(true)
    expect(causeCounted({ mark: { verdict: 'not_a_problem', reason: 'wrong', note: null, at, reportId: null } }, at)).toBe(false)
    expect(causeCounted({ mark: null }, at)).toBe(true)
  })
})

describe('newerPartialCheck (re-score 2026-12-04)', () => {
  it('names a newer partial check beside the fuller one shown, and nothing else', () => {
    const shown = { started_at: '2026-11-30T10:00:00Z' }
    const runs = [
      { local_run_id: 'auto', started_at: '2026-12-01T14:02:00Z', partial: true, saved: 5 },
      { local_run_id: 'full', started_at: '2026-11-30T10:00:00Z', partial: false, saved: 37 },
      { local_run_id: 'older', started_at: '2026-11-20T10:00:00Z', partial: true, saved: 2 },
    ] as never
    expect(newerPartialCheck(shown, runs)?.local_run_id).toBe('auto')
    expect(newerPartialCheck({ started_at: '2026-12-02T00:00:00Z' }, runs)).toBeNull()
  })
})

// Completion review 2026-12-14: a website check Firecrawl stopped reads "did not run" in the checks list.
describe('runStateWord', () => {
  it('says did not run for a check Firecrawl stopped, else the status', () => {
    const site = { address: 'https://a.example/', checked: 1, known: 1, notLoaded: 0, version: null, versionLabel: null }
    expect(runStateWord({ status: 'stopped', siteCheck: { ...site, didNotRun: 'The Firecrawl account is out of credits.' } })).toBe('did not run')
    expect(runStateWord({ status: 'stopped', siteCheck: { ...site, didNotRun: null } })).toBe('stopped')
    expect(runStateWord({ status: 'failed', siteCheck: null })).toBe('failed')
  })
})
