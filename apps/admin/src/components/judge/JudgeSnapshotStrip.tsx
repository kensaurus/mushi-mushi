/**
 * FILE: JudgeSnapshotStrip.tsx
 * PURPOSE: The first line of Triage grading: what is wrong ("7 of 12 diagnoses disagreed with the grader")
 *          and the one button that fixes it ("Review 7"). The numbers stand with the picture under it
 *          (JudgeAgreementOverview), never a second time here.
 *
 *          Review 2026-12-14 M2 (North Star T3): the time beside it is when the grader last graded, never
 *          the page load; past half the window it says the numbers are stale, the date, and why.
 */

import { Btn, PageStatus } from '../ui'
import { judgeLead, judgeStaleness } from '../../lib/judgeReview'
import type { JudgeStats } from './JudgeStatsTypes'

interface Props {
  stats: JudgeStats
  statsValidating?: boolean
  /** Opens the disagreements list: the page's one action while any exist. */
  onSeeDisagreements?: () => void
}

/**
 * @internal Exported for tests only. The lead sentence: how many diagnoses the grader disagreed
 * with, then what to do (lib/judgeReview.ts holds the rule; this keeps the old export name).
 */
export function judgeStatusSentence(stats: JudgeStats): string {
  return judgeLead(stats).sentence
}

export function JudgeSnapshotStrip({ stats, statsValidating, onSeeDisagreements }: Props) {
  const lead = judgeLead(stats)
  const stale = judgeStaleness(stats)
  // Nothing graded and nothing to grade: the page's empty state speaks (ADR 0081 amended 2026-12-06).
  if (!(stats.totalEvaluations > 0 || stats.ungradedReports > 0 || (stats.recentEvaluations ?? 0) > 0)) return null
  return (
    <PageStatus
      ariaLabel="Triage grading status"
      // A stale line needs you (T3): its numbers are kept, with when and why.
      tone={stale && lead.tone !== 'danger' ? 'warn' : lead.tone}
      sentence={stale ? `${lead.sentence} ${stale.sentence}` : lead.sentence}
      freshness={{ at: stats.lastEvalAt, isValidating: statsValidating, verb: 'Last graded' }}
      action={
        onSeeDisagreements && lead.toReview > 0 ? (
          <Btn kind="open" size="sm" variant="primary" onClick={onSeeDisagreements} data-testid="judge-review-action">
            Review {lead.toReview}
          </Btn>
        ) : undefined
      }
    />
  )
}
