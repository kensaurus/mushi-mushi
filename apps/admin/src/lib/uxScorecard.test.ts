import { describe, expect, it } from 'vitest'
import { comparisonLine, crossCuttingCauses, deltaLabel, problemsLabel, reportForCause, runTypical, scoreTone, screenProblems, type UxScorecardCause } from './uxScorecard'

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
