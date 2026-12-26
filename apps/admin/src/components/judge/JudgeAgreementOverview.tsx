/**
 * FILE: apps/admin/src/components/judge/JudgeAgreementOverview.tsx
 * PURPOSE: "Can I trust Mushi Mushi's diagnoses?" in two pictures (console
 *          journeys 2026-10-27; review queue 2026-11-19); the disagreements lead since 2026-12-24:
 *            1. how often the grader agreed: the last days against the 80% target, then one column per
 *               week whose height is the number of grades and whose fill is the part that agreed, a week
 *               without grades staying as an empty place (PartColumns, lib/weekColumns.ts);
 *            2. the worst disagreements of the last 14 days as review rows with their decision
 *               buttons (JudgeReviewRows);
 *            3. (ADR 0131) one line: how often it agreed with how the person's experience broke,
 *               once a grade in the window graded one.
 *            4. (ADR 0133) agreement with people: of the reports a person corrected, how often the
 *               diagnosis had the same kind of breakdown and the same label, as bars with n;
 *               under 10 corrections, the count and "too few to rate", never a percentage.
 *
 * Data: `agreementWeeks` from GET /v1/admin/judge/stats, and
 *       GET /v1/admin/judge/evaluations?disagreement=1&sort=score_asc&limit=3&from&to
 */

import { InfoHint } from '../ui/fields'
import { useState } from 'react'
import { Loading, Section } from '../ui'
import { usePageData } from '../../lib/usePageData'
import { judgeEvaluationsPath } from '../../lib/judgeFilters'
import { AGREEMENT_TARGET_PCT, JUDGE_POPULATION, breakdownAgreementNote, type PeopleAgreement } from '../../lib/judgeReview'
import { MiniInlineBar } from '../ui/metrics'
import { ThresholdBar } from '../signal/BarCell'
import { PartColumns } from '../charts/PartColumns'
import { STATUS_FILL, type RunStatus } from '../signal/StatusMark'
import { weekColumns } from '../../lib/weekColumns'
import { judgeShare, SHARE_VERDICT_WORDS } from '../../lib/uncertainty'

import { JudgeReviewRows, type ReviewRow } from './JudgeReviewRows'

interface RecentGrades {
  agreed: number
  graded: number
  days: number | null
}

interface AgreementWeek {
  weekStart: string
  graded: number
  agreed: number
}

/** @internal Exported for tests only. Weekly agreement as a percentage; weeks with no grades are skipped. */
export function agreementPoints(weeks: readonly AgreementWeek[]): Array<{ ts: string; value: number }> {
  return weeks
    .filter((w) => w.graded > 0)
    .map((w) => ({ ts: `${w.weekStart}T00:00:00Z`, value: Math.round((w.agreed / w.graded) * 100) }))
}

/**
 * @internal Exported for tests only. A share's colour against the target, from its 95% interval
 * (lib/uncertainty.ts, review 2026-12-16): green when the whole interval meets it, red when it is all
 * below, grey when it can't tell yet. 12 of 15 and 11 of 14 are both grey, never green beside amber.
 */
export function agreementStatus(agreed: number, graded: number): RunStatus {
  const j = judgeShare(agreed, graded, AGREEMENT_TARGET_PCT / 100)
  if (!j) return 'idle'
  return j.verdict === 'meets' ? 'passed' : j.verdict === 'needs_you' ? 'failed' : 'idle'
}

/** The grades of the last days against the target: the number, the bar with its tick, and what it can't tell yet. */
function RecentAgreement({ agreed, graded, days }: RecentGrades) {
  const judged = judgeShare(agreed, graded, AGREEMENT_TARGET_PCT / 100)
  const pct = Math.round((agreed / graded) * 100)
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg-secondary" data-testid="judge-recent-agreement">
      <span className="text-2xl font-semibold text-fg tabular-nums">{pct}%</span>
      <span className="w-40">
        <ThresholdBar
          fill={agreed / graded}
          warn={AGREEMENT_TARGET_PCT / 100}
          crit={null}
          level={!judged || judged.verdict === 'cant_tell' ? 'unsure' : judged.verdict === 'meets' ? 'ok' : 'crit'}
          label={`${agreed} of ${graded}`}
        />
      </span>
      <span>
        Agreed · {JUDGE_POPULATION} · {days == null ? 'all time' : `${days} days`}. The tick is the {AGREEMENT_TARGET_PCT}% target.
      </span>
      {judged?.verdict === 'cant_tell' ? (
        <span data-testid="judge-agreed-unsure">
          {SHARE_VERDICT_WORDS.cant_tell}: {judged.reason}
        </span>
      ) : null}
    </div>
  )
}

/** "last 12 weeks" for a whole number of weeks, else "last N days". */
function windowWords(days: number): string {
  return days > 0 && days % 7 === 0 ? `last ${days / 7} weeks` : `last ${days} days`
}

function PeopleShare({ label, share, of, fill, title }: { label: string; share: { pct: number; agreed: number }; of: number; fill: string; title?: string }) {
  return (
    <span className="inline-flex items-center gap-1.5" title={title}>
      <span>{label}</span>
      <MiniInlineBar value={share.pct} barClassName={fill} aria-label={`${label}: ${share.pct}%`} />
      <span className="font-semibold tabular-nums">{share.pct}%</span>
      <span className="text-fg-muted tabular-nums">
        ({share.agreed} of {of})
      </span>
    </span>
  )
}

/** Stage 2's breakdown against people's corrections (ADR 0133). */
function PeopleAgreementLine({ people }: { people: PeopleAgreement }) {
  return (
    <p className="m-0 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg-secondary" data-testid="judge-people-agreement">
      <span>Agreement with people:</span>
      {people.family && people.code ? (
        <>
          <PeopleShare label="Same kind" share={people.family} of={people.corrected} fill={STATUS_FILL[agreementStatus(people.family.agreed, people.corrected)]} />
          <PeopleShare
            label="Same label"
            share={people.code}
            of={people.corrected}
            fill="bg-fg-muted"
            title="People correct only labels they think are wrong, so an exact match is rare."
          />
          <span className="text-fg-muted">{windowWords(people.windowDays)}</span>
        </>
      ) : (
        <span className="text-fg-muted tabular-nums">
          {people.corrected} corrected · too few to rate · {windowWords(people.windowDays)}
        </span>
      )}
    </p>
  )
}

export function JudgeAgreementOverview({
  weeks,
  windowDays,
  capped,
  canEdit = false,
  onChanged = () => {},
  breakdown = null,
  people = null,
  recent = null,
}: {
  weeks: readonly AgreementWeek[]
  windowDays: number
  /** The server read its row cap, so the oldest week may be partial. */
  capped?: boolean
  canEdit?: boolean
  /** A row was decided: reload the counts. */
  onChanged?: () => void
  /** Agreement on how the experience broke over windowDays (lib/judgeReview breakdownAgreement); null hides the line. */
  breakdown?: { pct: number; agreed: number; graded: number } | null
  /** The diagnosis's breakdown against people's corrections (lib/judgeReview peopleAgreement); null hides the line. */
  people?: PeopleAgreement | null
  /** The grades of the last days (null days: all time, from an older server); null with none. */
  recent?: RecentGrades | null
}) {
  // Fixed once per mount: a moving `from` would change the path every render.
  const [range] = useState(() => {
    const now = Date.now()
    return { from: new Date(now - windowDays * 86_400_000).toISOString(), to: new Date(now).toISOString() }
  })
  const worst = usePageData<{ evaluations: ReviewRow[] }>(
    judgeEvaluationsPath({ sort: 'score_asc', page: 1, pageSize: 3, disagreementOnly: true, prompt: null, from: range.from, to: range.to }),
  )
  const points = agreementPoints(weeks)
  const breakdownNote = breakdown ? breakdownAgreementNote(breakdown, windowDays) : null
  const rows = worst.data?.evaluations ?? []
  // One graded week is the status line's number already: no chart until there are two.
  const single = points.length === 1

  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="judge-agreement-overview">
      {/* What waits for a person first, at full width: beside the chart its words were cut (2026-12-24). */}
      <Section title={`Worst disagreements, last ${windowDays} days`}>
        {worst.loading && !worst.data ? (
          <Loading text="Reading the disagreements…" />
        ) : rows.length === 0 ? (
          <p className="text-sm text-fg-secondary">No disagreements in the last {windowDays} days.</p>
        ) : (
          <JudgeReviewRows
            rows={rows}
            canEdit={canEdit}
            onChanged={() => {
              worst.reload()
              onChanged()
            }}
            data-testid="judge-worst-disagreements"
          />
        )}
      </Section>
      {(single || points.length === 0) && !recent && !breakdown && !people ? null : (
        <Section title="How often the grader agrees">
          <div className="flex flex-col gap-4">
            {recent ? <RecentAgreement {...recent} /> : null}
            {single ? null : points.length > 0 ? (
              <div>
                <PartColumns label="By week" partWord="agreed" wholeWord="graded" columns={weekColumns(weeks)} />
                {capped ? <p className="mt-1 text-xs text-fg-secondary">The oldest week may be missing some grades.</p> : null}
              </div>
            ) : (
              <p className="text-sm text-fg-secondary">No grades in the last 12 weeks.</p>
            )}
            {breakdown ? (
              <p className="m-0 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-sm text-fg-secondary" data-testid="judge-breakdown-agreement">
                <span className={`inline-block size-2 rounded-full ${STATUS_FILL[agreementStatus(breakdown.agreed, breakdown.graded)]}`} aria-hidden="true" />
                <span>{breakdownNote!.lead}</span>
                <span className="font-semibold text-fg tabular-nums">{breakdownNote!.value}</span>
                <span className="tabular-nums">{breakdownNote!.detail}</span>
                {/* What this line grades, in its (i) (text walls round 2); read in full to screen readers. */}
                <span className="sr-only" data-testid="judge-breakdown-agreement-note">{breakdownNote!.note}</span>
                <InfoHint content={breakdownNote!.note} />
              </p>
            ) : null}
            {people ? <PeopleAgreementLine people={people} /> : null}
          </div>
        </Section>
      )}
    </div>
  )
}
