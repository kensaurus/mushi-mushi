/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/judge/JudgeAgreementOverview.test.tsx
 * PURPOSE: Triage grading answers "can I trust the diagnoses?" with an
 *          agreement trend and the 3 worst recent disagreements, and its
 *          status sentence names the window it counts (64c2b3df: the old
 *          banner said "recent" over an all-time count).
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ paths: [] as string[], evaluations: [] as unknown[] }))

vi.mock('../../lib/supabase', () => ({ apiFetch: vi.fn() }))
vi.mock('../../lib/usePageData', () => ({
  usePageData: (path: string | null) => {
    if (path) mocks.paths.push(path)
    return { data: { evaluations: mocks.evaluations }, loading: false, error: null, reload: vi.fn(), lastFetchedAt: null, isValidating: false }
  },
}))

import { JudgeAgreementOverview, agreementPoints, agreementStatus } from './JudgeAgreementOverview'
import { judgeStatusSentence } from './JudgeSnapshotStrip'
import { EMPTY_JUDGE_STATS, type JudgeStats } from './JudgeStatsTypes'
import type { PeopleAgreement } from '../../lib/judgeReview'

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  mocks.paths = []
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('agreementPoints', () => {
  it('turns weekly counts into an agreement percentage and skips empty weeks', () => {
    expect(
      agreementPoints([
        { weekStart: '2026-10-05', graded: 4, agreed: 3 },
        { weekStart: '2026-10-12', graded: 0, agreed: 0 },
        { weekStart: '2026-10-19', graded: 10, agreed: 5 },
      ]),
    ).toEqual([
      { ts: '2026-10-05T00:00:00Z', value: 75 },
      { ts: '2026-10-19T00:00:00Z', value: 50 },
    ])
  })
})

describe('agreementStatus', () => {
  // Review 2026-12-16: one rule from the 95% interval (lib/uncertainty.ts), never a flip at the line.
  it("is green when the whole interval meets 80%, red when it is all below, grey when it can't tell", () => {
    expect(agreementStatus(190, 200)).toBe('passed')
    expect(agreementStatus(12, 15)).toBe('idle')
    expect(agreementStatus(11, 14)).toBe('idle')
    expect(agreementStatus(5, 51)).toBe('failed')
    expect(agreementStatus(0, 0)).toBe('idle')
  })
})

describe('JudgeAgreementOverview', () => {
  it('draws the trend and lists the worst recent disagreements with their reason', () => {
    mocks.evaluations = [
      {
        id: 'e1',
        report_id: 'r1',
        judge_score: 0.12,
        judge_reasoning: 'The crash is in checkout, not auth. The stack trace names CartService.',
        report_summary: 'Pay button does nothing',
        created_at: '2026-10-25T00:00:00Z',
      },
    ]
    act(() =>
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(JudgeAgreementOverview, {
            weeks: [
              { weekStart: '2026-10-12', graded: 4, agreed: 4 },
              { weekStart: '2026-10-19', graded: 10, agreed: 6 },
            ],
            windowDays: 14,
          }),
        ),
      ),
    )
    // One column per week with both counts on it (2026-12-25): the height is the amount, so a good week
    // with four grades never looks like a good week with forty.
    const weeks = host.querySelector('[data-testid="part-columns"]')!
    expect([...weeks.querySelectorAll('li .sr-only')].map((w) => w.textContent)).toEqual(['Oct 12: 4 agreed of 4 graded', 'Oct 19: 6 agreed of 10 graded'])
    const worst = host.querySelector('[data-testid="judge-worst-disagreements"]')!
    expect(worst.textContent).toContain('Pay button does nothing')
    expect(worst.textContent).toContain('12%')
    // An older server sends no review fields: the row offers "Open report" only.
    expect(worst.textContent).toContain('Open report')
    expect(worst.textContent).not.toContain('Accept')
    expect(worst.textContent).toContain('The crash is in checkout, not auth.')
    expect(worst.textContent).not.toContain('CartService')
    expect(worst.querySelector('a')?.getAttribute('href')).toBe('/reports/r1')
    // Only disagreements, worst score first, three of them, inside the window.
    const path = mocks.paths.find((p) => p.startsWith('/v1/admin/judge/evaluations'))!
    const q = new URLSearchParams(path.split('?')[1])
    expect(q.get('disagreement')).toBe('1')
    expect(q.get('sort')).toBe('score_asc')
    expect(q.get('limit')).toBe('3')
    expect(Date.parse(q.get('to')!) - Date.parse(q.get('from')!)).toBe(14 * 86_400_000)
  })

  it('names the diagnosis and the grader on a disagreement, and labels the grade', () => {
    mocks.evaluations = [
      {
        id: 'e1',
        report_id: 'r1',
        judge_score: 0.49,
        judge_reasoning: 'The checkout crash is a visual break, and it is high severity.',
        report_summary: 'Pay button does nothing',
        report_category: 'bug',
        report_severity: 'medium',
        report_component: '/checkout',
        grader_patch: { category: 'visual', severity: 'high', component: 'Cart' },
        reviewed: false,
        created_at: '2026-10-25T00:00:00Z',
      },
    ]
    act(() =>
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(JudgeAgreementOverview, {
            weeks: [
              { weekStart: '2026-10-12', graded: 4, agreed: 4 },
              { weekStart: '2026-10-19', graded: 10, agreed: 6 },
            ],
            windowDays: 14,
          }),
        ),
      ),
    )
    const row = host.querySelector('[data-testid="judge-review-row"]')!
    expect(row.textContent).toContain('Grade 49%')
    expect(row.textContent).toContain('Diagnosis: Category bug · Severity medium · Area /checkout')
    expect(row.textContent).toContain('Grader: Category visual · Severity high · Area Cart')
  })
})

describe('JudgeAgreementOverview: the last days against the target', () => {
  const draw = (recent: { agreed: number; graded: number; days: number | null } | null) =>
    act(() => root.render(createElement(MemoryRouter, null, createElement(JudgeAgreementOverview, { weeks: [], windowDays: 14, recent }))))
  it('says the share, both counts, whose grades and the target, and when it cannot tell yet', () => {
    mocks.evaluations = []
    draw({ agreed: 12, graded: 15, days: 14 })
    const line = host.querySelector('[data-testid="judge-recent-agreement"]')!
    expect(line.textContent).toContain('80%')
    expect(line.textContent).toContain('12 of 15')
    expect(line.textContent).toContain('Agreed · Everyone · 14 days. The tick is the 80% target.')
    expect(line.querySelector('[data-testid="judge-agreed-unsure"]')).not.toBeNull()
  })
  it('is absent when nothing was graded', () => {
    mocks.evaluations = []
    draw(null)
    expect(host.querySelector('[data-testid="judge-recent-agreement"]')).toBeNull()
  })
})

describe('JudgeAgreementOverview with one graded week', () => {
  it('shows no chart and no "0% agreed" line: the status line already counts the disagreements', () => {
    mocks.evaluations = []
    act(() =>
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(JudgeAgreementOverview, { weeks: [{ weekStart: '2026-11-09', graded: 2, agreed: 0 }], windowDays: 14 }),
        ),
      ),
    )
    expect(host.querySelector('[data-testid="part-columns"]')).toBeNull()
    expect(host.querySelector('[data-testid="judge-agreement-single"]')).toBeNull()
    expect(host.textContent).not.toContain('agreed, week of')
  })
})

describe('judgeStatusSentence', () => {
  const base: JudgeStats = {
    ...EMPTY_JUDGE_STATS,
    hasAnyProject: true,
    totalEvaluations: 57,
    latestWeekScore: 0.66,
    latestWeekLabel: 'this week',
    latestWeekEvalCount: 53,
    disagreementCount: 18,
    disagreementRatePct: 32,
  }

  it('counts disagreements over the recent window and says so, without repeating the grade', () => {
    expect(judgeStatusSentence({ ...base, recentWindowDays: 14, recentEvaluations: 10, recentDisagreements: 1 })).toBe(
      '1 of 10 diagnoses in the last 14 days disagreed with the grader. Review them before merging those fixes.',
    )
  })

  it('says "so far" for an all-time count from an older server', () => {
    expect(judgeStatusSentence(base)).toBe(
      '18 of 57 diagnoses so far disagreed with the grader. Review them before merging those fixes.',
    )
  })

  it('says how many still need review, and only what is true when none do', () => {
    const recent = { ...base, recentWindowDays: 14, recentEvaluations: 12, recentDisagreements: 7 }
    expect(judgeStatusSentence({ ...recent, recentToReview: 3 })).toBe(
      '7 of 12 diagnoses in the last 14 days disagreed with the grader. 3 still need your review before you merge their fixes.',
    )
    // Review r4: none needed a person, so nobody "reviewed them all".
    expect(judgeStatusSentence({ ...recent, recentToReview: 0, recentNeedingReview: 0, recentReviewed: 0 })).toBe(
      '7 of 12 diagnoses in the last 14 days disagreed with the grader. None of them need your review.',
    )
    expect(judgeStatusSentence({ ...recent, recentToReview: 0, recentNeedingReview: 2, recentReviewed: 2 })).toBe(
      '7 of 12 diagnoses in the last 14 days disagreed with the grader. All 2 that needed review were reviewed.',
    )
  })
})

// ADR 0131 (N7): one line for agreement on how the experience broke, beside the agreement chart.
describe('JudgeAgreementOverview: how the experience broke', () => {
  const draw = (breakdown: { pct: number; agreed: number; graded: number } | null) =>
    act(() =>
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(JudgeAgreementOverview, {
            weeks: [
              { weekStart: '2026-10-12', graded: 4, agreed: 4 },
              { weekStart: '2026-10-19', graded: 10, agreed: 6 },
            ],
            windowDays: 14,
            breakdown,
          }),
        ),
      ),
    )

  it('says the share with its counts and window', () => {
    mocks.evaluations = []
    draw({ pct: 75, agreed: 6, graded: 8 })
    const line = host.querySelector('[data-testid="judge-breakdown-agreement"]')!
    expect(line.textContent).toContain('How the experience broke:')
    expect(line.textContent).toContain('75% agreed')
    expect(line.textContent).toContain('(6 of 8) · Everyone · last 14 days')
  })

  it('review r8 #28: says why it differs from the header\'s Agreed (79% beside 36%)', () => {
    mocks.evaluations = []
    draw({ pct: 36, agreed: 5, graded: 14 })
    const note = host.querySelector('[data-testid="judge-breakdown-agreement-note"]')!
    expect(note.textContent).toBe('Agreed above grades the category, severity and area. This line grades only how the experience broke, on the same diagnoses.')
  })

  it('is absent when no grade graded a breakdown', () => {
    mocks.evaluations = []
    draw(null)
    expect(host.querySelector('[data-testid="judge-breakdown-agreement"]')).toBeNull()
  })
})

// ADR 0133: agreement with people, beside the grader's rate.
describe('JudgeAgreementOverview: agreement with people', () => {
  const draw = (people: PeopleAgreement | null, breakdown: { pct: number; agreed: number; graded: number } | null = null) =>
    act(() =>
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(JudgeAgreementOverview, {
            weeks: [
              { weekStart: '2026-10-12', graded: 4, agreed: 4 },
              { weekStart: '2026-10-19', graded: 10, agreed: 6 },
            ],
            windowDays: 14,
            breakdown,
            people,
          }),
        ),
      ),
    )

  it('draws the same-kind and same-label shares as bars with their counts and window', () => {
    mocks.evaluations = []
    draw({ corrected: 12, windowDays: 84, family: { pct: 75, agreed: 9 }, code: { pct: 8, agreed: 1 } }, { pct: 80, agreed: 8, graded: 10 })
    const line = host.querySelector('[data-testid="judge-people-agreement"]')!
    expect(line.textContent).toContain('Agreement with people:')
    expect(line.textContent).toContain('Same kind75%(9 of 12)')
    expect(line.textContent).toContain('Same label8%(1 of 12)')
    expect(line.textContent).toContain('last 12 weeks')
    const bars = line.querySelectorAll('[role="meter"]')
    expect(bars).toHaveLength(2)
    expect(bars[0]!.getAttribute('aria-label')).toBe('Same kind: 75%')
    expect(bars[0]!.getAttribute('aria-valuenow')).toBe('75')
    // Beside the grader's line, not instead of it.
    expect(host.querySelector('[data-testid="judge-breakdown-agreement"]')).not.toBeNull()
  })

  it('shows the count and "too few to rate", never a percentage, under 10 corrections', () => {
    mocks.evaluations = []
    draw({ corrected: 4, windowDays: 84, family: null, code: null })
    const line = host.querySelector('[data-testid="judge-people-agreement"]')!
    expect(line.textContent).toContain('4 corrected · too few to rate · last 12 weeks')
    expect(line.textContent).not.toMatch(/%/)
    expect(line.querySelector('[role="meter"]')).toBeNull()
  })

  it('is absent when the server sent nothing', () => {
    mocks.evaluations = []
    draw(null)
    expect(host.querySelector('[data-testid="judge-people-agreement"]')).toBeNull()
  })
})
