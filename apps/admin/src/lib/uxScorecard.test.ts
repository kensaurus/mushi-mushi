import { describe, expect, it } from 'vitest'
import {
  causeIsSerious,
  causeScreenList,
  cancelSiteCheckPath,
  COMPARE_MIN_CHANGE,
  hasServerProgress,
  compareSummary,
  compareTwoChecks,
  comparisonLine,
  crossCuttingCauses,
  deltaLabel,
  isNotReady,
  latestFinishedRun,
  manyScreenCauses,
  moveLabel,
  moverAcrossVersions,
  pagesKnownLine,
  problemsLabel,
  reportForCause,
  runAddress,
  runInProgress,
  runningCheck,
  runningCheckLine,
  runTypical,
  SAME_VERSION_NOTE,
  sameAppVersion,
  scoreTone,
  screenDimensions,
  screenProblems,
  screensDate,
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

// ── Batch 4 adapter: every new server field is optional and read here only ──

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

describe('a running check (live walk 2026-12-01: it replaced the finished one on Overview)', () => {
  it('keeps the last finished check, and says how far the running one got', () => {
    const runs = [run({ local_run_id: 'new', status: 'running', saved: 6, counts: { pages: 25 } }), run({ local_run_id: 'empty', saved: 0 }), run({ local_run_id: 'old', saved: 24 })]
    expect(runInProgress(runs[0])).toBe(true)
    expect(latestFinishedRun(runs)?.local_run_id).toBe('old')
    // Today's server: what the run saved of the pages it was sent.
    expect(runningCheck(runs)).toEqual({ runId: 'new', captured: 6, total: 25 })
    // The batch 4 server: its own progress wins.
    expect(runningCheck(runs, { runId: 'new', status: 'running', progress: { captured: 9, total: 25 } })).toEqual({ runId: 'new', captured: 9, total: 25 })
    expect(runningCheckLine({ captured: 6, total: 25 })).toBe('Checking now: 6 of 25')
    expect(runningCheckLine({ captured: null, total: null })).toBe('Checking now')
    expect(runningCheck([run({})])).toBeNull()
    // Without the server's progress the console steps the check itself.
    expect(hasServerProgress({ progress: { captured: 1, total: 2 } })).toBe(true)
    expect(hasServerProgress({ progress: null })).toBe(false)
    expect(hasServerProgress(null)).toBe(false)
    expect(cancelSiteCheckPath('p1', 'run 1')).toBe('/v1/admin/projects/p1/ux-site-check/run%201/cancel')
  })
})

describe('the check line (W15)', () => {
  it('shows the full address, the pages it took of those known, and a version read from reports', () => {
    expect(runAddress(run({ start_url: 'https://example.com/shop/?x=1' }))).toBe('example.com/shop')
    expect(runAddress(run({ address: 'https://example.com/app/home', start_url: 'https://example.com/' }))).toBe('example.com/app/home')
    expect(runAddress(run({}))).toBeNull()
    expect(pagesKnownLine(run({ saved: 25, pages_known: 44 }))).toBe('25 of 44 pages')
    expect(pagesKnownLine(run({ saved: 25 }))).toBeNull()
    expect(versionFromReports(run({ app_version: '1.2.0', app_version_source: 'reports' }))).toBe(true)
    expect(versionFromReports(run({ app_version: '1.2.0' }))).toBe(false)
  })

  it('writes dates one way across Screens', () => {
    expect(screensDate('2026-12-01T09:53:00Z', { timeZone: 'UTC' })).toBe('1 Dec')
    expect(screensDate('2026-12-01T09:53:00Z', { time: true, timeZone: 'UTC' })).toBe('1 Dec 09:53')
    expect(screensDate(null)).toBe('')
    expect(screensDate('nope')).toBe('')
  })
})

describe('comparing checks (W4, B5)', () => {
  it('calls a same-version difference the review, never "5 better, 1 worse"', () => {
    const c = { better: [{ key: '/a', from: 3, to: 7 }], worse: [{ key: '/b', from: 7, to: 4 }], same: 2 }
    expect(compareSummary({ ...c, kind: 'noise' }, null, null)).toEqual({ noise: true, text: SAME_VERSION_NOTE })
    expect(compareSummary(c, run({ app_version: '1.2.0', build_number: '12' }), run({ app_version: '1.2.0', build_number: '12' })).noise).toBe(true)
    expect(compareSummary(c, run({ app_version: '1.2.0' }), run({ app_version: '1.3.0' }))).toEqual({ noise: false, text: '1 better, 1 worse, the rest the same' })
    // Two checks that recorded no version are not "the same version".
    expect(sameAppVersion(run({}), run({}))).toBe(false)
  })

  it('puts two checks side by side, a move inside the margin is no change, duplicates and unloaded pages left out', () => {
    const first = [row('/a', 4), row('/b', 7), row('/c', 6), row('/d', 5), row('/e', 5, { sameAs: '/d' })]
    const second = [row('/a', 7), row('/b', 6), row('/c', 3), row('/f', 8), row('/d', 6, { not_ready: true })]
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
})

describe('causes and screens (B4, B9)', () => {
  const rows = [row('/a', 5), row('/b', 5), row('/b2', 5, { sameAs: '/b' }), row('/c', 5)]
  const withPages = (keys: string[], over: Partial<UxScorecardCause> = {}): UxScorecardCause => ({
    ...cause(`ux:copy:${keys.join('')}`, 'shared'),
    pages: keys.map((key) => ({ key, label: key, issueTitle: 't', evidence: 'e' })),
    ...over,
  })

  it('lists each screen a cause was seen on once, a duplicate folded into the screen it copies', () => {
    expect(causeScreenList(withPages(['/a', '/b', '/b2', '/a']), rows)).toEqual([
      { key: '/a', label: 'a' },
      { key: '/b', label: 'b' },
    ])
    // The batch 4 server sends the list itself (keys or objects); a count is the old shape.
    expect(causeScreenList(withPages(['/a'], { screens: ['/a', '/c', { key: '/b', label: 'Bee' }] }), rows).map((s) => s.label)).toEqual(['a', 'c', 'Bee'])
    expect(causeScreenList(withPages(['/a', '/c'], { screens: 2 }), rows)).toHaveLength(2)
  })

  it('counts "on many screens" exactly as the list shows it, and serious as the server says', () => {
    const causes = [withPages(['/b', '/b2']), withPages(['/a', '/c']), { ...withPages(['/a', '/b']), kind: 'contradiction' as const }]
    expect(manyScreenCauses(causes, rows).map((c) => c.patternKey)).toEqual(['ux:copy:/a/c'])
    expect(causeIsSerious({ serious: true, severity: 'low', evidenceSeen: false })).toBe(true)
    expect(causeIsSerious({ severity: 'high', evidenceSeen: true })).toBe(true)
    expect(causeIsSerious({ severity: 'high', evidenceSeen: false })).toBe(false)
  })

  it("shows a screen's score per part, and a part not measured says so", () => {
    const dims = screenDimensions(row('/a', 4, { notCounted: ['performance'] }))
    expect(dims.find((d) => d.dimension === 'copy')).toEqual({ dimension: 'copy', label: 'Copy', score: 3 })
    expect(dims.find((d) => d.dimension === 'performance')?.score).toBeNull()
    expect(screenDimensions({ scores: {} as never, dimensions: { clarity: 6 } }).map((d) => d.score)).toEqual([6])
    expect(isNotReady(row('/a', 4, { not_ready: true }))).toBe(true)
    expect(isNotReady(null)).toBe(false)
  })

  it('shows Timeline moves as changes only when the server marks them across versions', () => {
    expect(moverAcrossVersions({ key: '/a', across_versions: true })).toBe(true)
    expect(moverAcrossVersions({ key: '/a', acrossVersions: false })).toBe(false)
    expect(moverAcrossVersions({ key: '/a' })).toBeNull()
  })
})
