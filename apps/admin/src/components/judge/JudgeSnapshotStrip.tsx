/**
 * FILE: JudgeSnapshotStrip.tsx
 * PURPOSE: Triage grading status: what is wrong ("7 of 12 diagnoses disagreed with the
 *          grader"), the one button that fixes it ("Review 7"), and three numbers: agreement as a
 *          bar against the 80% target, disagreements still to review, reports ready to grade.
 *
 *          Review 2026-12-14 M1, M2 (North Star G3, T2, T3): the numbers count every grade, and
 *          the agreement says so ("Everyone"), so it never stands unlabelled beside Promise
 *          health's Your users row. The time beside them is when the grader last graded, never the
 *          page load; past half the window the strip says the numbers are stale, the date, and why.
 */

import { Btn, PageStatus, type PageStatusMetric } from '../ui'
import { ThresholdBar } from '../signal/BarCell'
import { AGREEMENT_TARGET_PCT, JUDGE_POPULATION, judgeLead, judgeStaleness } from '../../lib/judgeReview'
import { judgeShare, SHARE_VERDICT_WORDS } from '../../lib/uncertainty'
import type { JudgeStats } from './JudgeStatsTypes'
import { judgeLinks } from '../../lib/statCardLinks'

interface Props {
  stats: JudgeStats
  statsValidating?: boolean
  statLabels?: Record<string, string>
  /** Opens the disagreements list: the page's one action while any exist. */
  onSeeDisagreements?: () => void
  /** The verdict sentence shows on Overview only; other tabs keep the numbers (2026-11-19). */
  showSentence?: boolean
}

/**
 * @internal Exported for tests only. The lead sentence: how many diagnoses the grader disagreed
 * with, then what to do (lib/judgeReview.ts holds the rule; this keeps the old export name).
 */
export function judgeStatusSentence(stats: JudgeStats): string {
  return judgeLead(stats).sentence
}

export function JudgeSnapshotStrip({ stats, statsValidating, statLabels, onSeeDisagreements, showSentence = true }: Props) {
  const lead = judgeLead(stats)
  const stale = judgeStaleness(stats)
  const recent = stats.recentEvaluations != null && stats.recentDisagreements != null
  const days = stats.recentWindowDays ?? 14
  // Review 2026-12-16: one rule for a share against its target, the promise tiles' (lib/uncertainty.ts).
  const judged = lead.agreementPct != null ? judgeShare(lead.graded - lead.disagreed, lead.graded, AGREEMENT_TARGET_PCT / 100) : null
  const agreement: PageStatusMetric = {
    label: recent ? `Agreed · ${JUDGE_POPULATION} · ${days} days` : `Agreed · ${JUDGE_POPULATION}, all time`,
    value: lead.agreementPct != null ? `${lead.agreementPct}%` : '—',
    tone: !judged ? 'neutral' : judged.verdict === 'meets' ? 'ok' : judged.verdict === 'needs_you' ? 'danger' : 'neutral',
    hint: `How often the grader agreed with the diagnosis, over every graded report (your users', your team's and checks'). The tick is the ${AGREEMENT_TARGET_PCT}% target.${judged ? ` On ${lead.graded} grades it ${judged.reason}.` : ''}`,
    to: judgeLinks.disagree,
    visual:
      lead.agreementPct != null ? (
        // The number stands alone; what it rests on, and that it can't tell yet, is one small line under it.
        <span className="flex flex-col gap-1">
          <ThresholdBar
            fill={lead.agreementPct / 100}
            warn={AGREEMENT_TARGET_PCT / 100}
            crit={null}
            level={!judged || judged.verdict === 'cant_tell' ? 'unsure' : judged.verdict === 'meets' ? 'ok' : 'crit'}
            label={`${lead.graded - lead.disagreed} of ${lead.graded}`}
          />
          {judged?.verdict === 'cant_tell' && (
            <span className="text-xs text-fg-secondary" data-testid="judge-agreed-unsure">
              {SHARE_VERDICT_WORDS.cant_tell}: {judged.reason}
            </span>
          )}
        </span>
      ) : undefined,
  }
  const disagreements: PageStatusMetric = {
    label: lead.toReview > 0 && lead.toReview < lead.disagreed ? `To review · ${days} days` : recent ? `Disagreed · ${days} days` : (statLabels?.disagree ?? 'Disagreements, all time'),
    value: lead.toReview > 0 && lead.toReview < lead.disagreed ? lead.toReview : lead.disagreed,
    tone: lead.toReview > 0 ? 'warn' : 'neutral',
    hint: 'Grades where the second model disagreed with the diagnosis. Review these before merging their fixes.',
    to: judgeLinks.disagree,
  }
  // Zero-only strips hide until there is data (owner's sieve rule, ADR 0081 amended 2026-12-06):
  // the page's empty state comes first.
  if (!(stats.totalEvaluations > 0 || stats.ungradedReports > 0 || (stats.recentEvaluations ?? 0) > 0)) return null
  return (
    <PageStatus
      ariaLabel="Triage grading status"
      // A stale strip needs you (T3): its numbers are kept, with when and why.
      tone={stale && lead.tone !== 'danger' ? 'warn' : lead.tone}
      marked={!showSentence}
      sentence={showSentence ? (stale ? `${lead.sentence} ${stale.sentence}` : lead.sentence) : null}
      freshness={{ at: stats.lastEvalAt, isValidating: statsValidating, verb: 'Last graded' }}
      action={
        onSeeDisagreements && lead.toReview > 0 ? (
          <Btn kind="open" size="sm" variant="primary" onClick={onSeeDisagreements} data-testid="judge-review-action">
            Review {lead.toReview}
          </Btn>
        ) : undefined
      }
      metrics={[
        agreement,
        disagreements,
        {
          label: statLabels?.classified ?? 'Ready to grade',
          value: stats.ungradedReports,
          hint: 'Diagnosed reports the grader has not scored yet.',
          to: judgeLinks.classified,
        },
      ]}
    />
  )
}
