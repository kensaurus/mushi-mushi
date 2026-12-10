/**
 * FILE: apps/admin/src/lib/judgeReview.test.ts
 * PURPOSE: Triage grading as a review queue (2026-11-19): the lead's "Review N" count, the
 *          PATCH bodies behind "Accept grader's view" / "Keep diagnosis", and the line that
 *          names the diagnosis and the grader on a disagreement.
 */

import { describe, expect, it } from 'vitest'
import { EMPTY_JUDGE_STATS, type JudgeStats } from '../components/judge/JudgeStatsTypes'
import { agreementSummary, breakdownAgreement, disagreementPositions, peopleAgreement, firstSentence, judgeLead, patchWords, reviewBody } from './judgeReview'
import { unreviewedFirst } from '../components/judge/JudgeReviewRows'

const stats = (over: Partial<JudgeStats>): JudgeStats => ({
  ...EMPTY_JUDGE_STATS,
  hasAnyProject: true,
  totalEvaluations: 40,
  disagreementCount: 9,
  recentWindowDays: 14,
  recentEvaluations: 12,
  recentDisagreements: 7,
  ...over,
})

describe('judgeLead', () => {
  it('asks to review the disagreements nobody reviewed yet', () => {
    const lead = judgeLead(stats({ recentToReview: 7 }))
    expect(lead.toReview).toBe(7)
    expect(lead.agreementPct).toBe(42)
    expect(lead.tone).toBe('danger')
    expect(lead.sentence).toBe('7 of 12 diagnoses in the last 14 days disagreed with the grader. Review them before merging those fixes.')
  })

  it('falls back to the disagreement count when the server does not count reviews', () => {
    expect(judgeLead(stats({})).toReview).toBe(7)
  })

  it('never asks for more reviews than there are disagreements', () => {
    expect(judgeLead(stats({ recentToReview: 50 })).toReview).toBe(7)
  })

  it('is ok with no review owed, and says when the grader agreed with everything', () => {
    expect(judgeLead(stats({ recentToReview: 0 })).tone).toBe('ok')
    const agreed = judgeLead(stats({ recentDisagreements: 0, recentToReview: 0 }))
    expect(agreed.sentence).toBe('The grader agreed with all 12 diagnoses in the last 14 days.')
    expect(agreed.agreementPct).toBe(100)
  })

  // Review r4 (2026-12-10): "You reviewed them all" showed when none of the disagreements needed a
  // person. The line now says which is true, and never who reviewed.
  it('says none need review when no disagreement needed a person', () => {
    const lead = judgeLead(stats({ recentToReview: 0, recentNeedingReview: 0, recentReviewed: 0 }))
    expect(lead.toReview).toBe(0)
    expect(lead.tone).toBe('ok')
    expect(lead.sentence).toBe('7 of 12 diagnoses in the last 14 days disagreed with the grader. None of them need your review.')
    expect(lead.sentence).not.toMatch(/You reviewed/)
  })

  it('says all that needed review were reviewed, only when every one was', () => {
    expect(judgeLead(stats({ recentToReview: 0, recentNeedingReview: 2, recentReviewed: 2 })).sentence).toBe(
      '7 of 12 diagnoses in the last 14 days disagreed with the grader. All 2 that needed review were reviewed.',
    )
    expect(judgeLead(stats({ recentToReview: 0, recentNeedingReview: 1, recentReviewed: 1 })).sentence).toBe(
      '7 of 12 diagnoses in the last 14 days disagreed with the grader. The 1 that needed review was reviewed.',
    )
    // Some still open: the count to review, never "were reviewed".
    expect(judgeLead(stats({ recentToReview: 1, recentNeedingReview: 2, recentReviewed: 1 })).sentence).toBe(
      '7 of 12 diagnoses in the last 14 days disagreed with the grader. 1 still needs your review before you merge its fix.',
    )
  })

  it('claims no review from an older server that sends no counts', () => {
    expect(judgeLead(stats({ recentToReview: 0 })).sentence).toBe(
      '7 of 12 diagnoses in the last 14 days disagreed with the grader. None of them need your review.',
    )
  })

  it('has no review button before anything is graded', () => {
    const lead = judgeLead({ ...EMPTY_JUDGE_STATS, hasAnyProject: true, ungradedReports: 3 })
    expect(lead.toReview).toBe(0)
    expect(lead.agreementPct).toBeNull()
    expect(lead.sentence).toBe('Nothing graded yet; 3 diagnosed reports are ready.')
  })

  it('is amber, not red, while agreement is between 60% and the target', () => {
    expect(judgeLead(stats({ recentEvaluations: 10, recentDisagreements: 3 })).tone).toBe('warn')
  })
})

describe('reviewBody', () => {
  const row = { report_category: 'bug', grader_patch: { severity: 'high' }, reviewed: false, judge_reasoning: null }

  it('accepts the grader view with the category kept, so the row counts as reviewed', () => {
    expect(reviewBody(row, 'accept')).toEqual({ severity: 'high', category: 'bug', note: "Accepted the grader's view: Severity → high." })
    expect(reviewBody({ ...row, grader_patch: { category: 'visual' } }, 'accept')).toMatchObject({ category: 'visual' })
  })

  it('keeps the diagnosis by confirming the current category, with a note', () => {
    expect(reviewBody(row, 'keep')).toEqual({ category: 'bug', note: 'Kept the diagnosis after the grader disagreed.' })
  })

  it('offers nothing for a reviewed row, a row with no category, or an older server', () => {
    expect(reviewBody({ ...row, reviewed: true }, 'accept')).toBeNull()
    expect(reviewBody({ ...row, reviewed: true }, 'keep')).toBeNull()
    expect(reviewBody({ ...row, report_category: null }, 'keep')).toBeNull()
    expect(reviewBody({ ...row, report_category: null }, 'accept')).toBeNull()
    expect(reviewBody({ judge_reasoning: 'x' }, 'keep')).toBeNull()
    expect(reviewBody({ ...row, grader_patch: null }, 'accept')).toBeNull()
    expect(reviewBody({ ...row, grader_patch: {} }, 'accept')).toBeNull()
  })
})

describe('patchWords and firstSentence', () => {
  it('names each change in plain words', () => {
    expect(patchWords({ category: 'visual', severity: 'high', component: 'Cart' })).toBe('Category → visual · Severity → high · Area → Cart')
    expect(patchWords(null)).toBe('')
  })

  it('names the diagnosis and the grader on each field they differ on', () => {
    expect(
      disagreementPositions({
        report_category: 'bug',
        report_severity: 'medium',
        report_component: '/checkout',
        grader_patch: { category: 'visual', severity: 'high', component: 'Cart' },
      }),
    ).toBe('Diagnosis: Category bug · Severity medium · Area /checkout. Grader: Category visual · Severity high · Area Cart.')
    expect(
      disagreementPositions({ report_category: 'bug', report_severity: '  ', grader_patch: { severity: 'high' } }),
    ).toBe('Diagnosis: Severity not set. Grader: Severity high.')
    expect(disagreementPositions({ report_category: 'bug', grader_patch: null })).toBeNull()
    expect(disagreementPositions({ report_category: 'bug', grader_patch: {} })).toBeNull()
  })

  it('cuts the grader reason to its first sentence', () => {
    expect(firstSentence('The crash is in checkout, not auth. The stack trace names CartService.')).toBe('The crash is in checkout, not auth.')
    expect(firstSentence('   ')).toBeNull()
  })
})

describe('unreviewedFirst', () => {
  it('puts rows still waiting for a decision first and keeps their order', () => {
    const rows = [{ id: 'a', reviewed: true }, { id: 'b', reviewed: false }, { id: 'c' }, { id: 'd', reviewed: true }]
    expect(unreviewedFirst(rows).map((r) => r.id)).toEqual(['b', 'c', 'a', 'd'])
  })
})

// Outside review §4.11 (ADR 0075 batch 2): the tab title said "57% this week" (a week's
// average score) above "10% (5 of 51)" over 14 days. The title now says the headline's number.
describe('agreementSummary', () => {
  it('says the agreement of the headline window, with its counts', () => {
    expect(agreementSummary(stats({ recentEvaluations: 51, recentDisagreements: 46 }))).toBe('10% agreed · last 14 days (5 of 51)')
    expect(agreementSummary(stats({ recentEvaluations: 51, recentDisagreements: 46 }))).toContain(`${judgeLead(stats({ recentEvaluations: 51, recentDisagreements: 46 })).agreementPct}%`)
  })

  it('falls back to all time without a recent window, and says when nothing was graded', () => {
    expect(agreementSummary(stats({ recentEvaluations: null, recentDisagreements: null }))).toBe('78% agreed · so far (31 of 40)')
    expect(agreementSummary(stats({ totalEvaluations: 0, recentEvaluations: 0, recentDisagreements: 0 }))).toBe('Nothing graded yet')
    expect(agreementSummary(stats({ recentEvaluations: 0, recentDisagreements: 0 }))).toBe('Nothing graded in the last 14 days')
  })
})

// ADR 0131 (N7): agreement on how the experience broke, over grades that graded one.
describe('breakdownAgreement', () => {
  it('is null until a grade in the window graded a breakdown (an older server sends nothing)', () => {
    expect(breakdownAgreement(stats({}))).toBeNull()
    expect(breakdownAgreement(stats({ recentBreakdownGraded: 0, recentBreakdownAgreed: 0 }))).toBeNull()
    expect(breakdownAgreement(stats({ recentBreakdownGraded: null, recentBreakdownAgreed: null }))).toBeNull()
  })

  it('rounds the share and never exceeds the graded count', () => {
    expect(breakdownAgreement(stats({ recentBreakdownGraded: 8, recentBreakdownAgreed: 6 }))).toEqual({ pct: 75, agreed: 6, graded: 8 })
    expect(breakdownAgreement(stats({ recentBreakdownGraded: 3, recentBreakdownAgreed: 9 }))).toEqual({ pct: 100, agreed: 3, graded: 3 })
  })
})

// ADR 0133: the diagnosis's breakdown against people's corrections.
describe('peopleAgreement', () => {
  const people = (corrected: number, sameFamily: number, sameCode: number) =>
    stats({ personBreakdown: { corrected, sameFamily, sameCode, windowDays: 84 } })

  it('is null when the server sent nothing or nobody corrected a breakdown', () => {
    expect(peopleAgreement(stats({}))).toBeNull()
    expect(peopleAgreement(stats({ personBreakdown: null }))).toBeNull()
    expect(peopleAgreement(people(0, 0, 0))).toBeNull()
  })

  it('gives the count and no share under 10 corrections', () => {
    expect(peopleAgreement(people(9, 7, 1))).toEqual({ corrected: 9, windowDays: 84, family: null, code: null })
  })

  it('gives the family and exact-code shares from 10 corrections, never above the count', () => {
    expect(peopleAgreement(people(12, 9, 1))).toEqual({
      corrected: 12,
      windowDays: 84,
      family: { pct: 75, agreed: 9 },
      code: { pct: 8, agreed: 1 },
    })
    expect(peopleAgreement(people(10, 15, 0))!.family).toEqual({ pct: 100, agreed: 10 })
  })
})
