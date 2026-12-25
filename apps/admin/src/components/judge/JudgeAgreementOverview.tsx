/**
 * FILE: apps/admin/src/components/judge/JudgeAgreementOverview.tsx
 * PURPOSE: "Can I trust Mushi Mushi's diagnoses?" in two pictures (console
 *          journeys 2026-10-27; review queue 2026-11-19); the disagreements lead since 2026-12-24:
 *            1. how often the grader agreed with the diagnosis, one bar per week, with its
 *               percent and counts, against the 80% target line (green at or over it, amber under, red under 60%);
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
import { useState, type CSSProperties } from 'react'
import { Loading, Section } from '../ui'
import { usePageData } from '../../lib/usePageData'
import { judgeEvaluationsPath } from '../../lib/judgeFilters'
import { AGREEMENT_TARGET_PCT, breakdownAgreementNote, type PeopleAgreement } from '../../lib/judgeReview'
import { MiniInlineBar } from '../ui/metrics'
import { STATUS_FILL, type RunStatus } from '../signal/StatusMark'
import { judgeShare, SHARE_VERDICT_WORDS, type ShareVerdict } from '../../lib/uncertainty'

const verdictOf = (s: RunStatus): ShareVerdict => (s === 'passed' ? 'meets' : s === 'failed' ? 'needs_you' : 'cant_tell')
import { JudgeReviewRows, type ReviewRow } from './JudgeReviewRows'
import { consoleDate } from '../../lib/format'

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

/** "2026-11-09" → "9 Nov" (the console's date format). */
function shortWeek(iso: string): string {
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`)
  return Number.isNaN(d.getTime()) ? iso : consoleDate(d, { timeZone: 'UTC' })
}

const WEEK_MS = 7 * 24 * 60 * 60_000
const weekAt = (w: AgreementWeek) => Date.parse(`${w.weekStart.slice(0, 10)}T00:00:00Z`)

/**
 * The graded weeks in order, with the weeks between them that have no grades as one gap: without it
 * 2 November and 30 November stood side by side as if nothing were missing.
 * @internal Exported for tests only.
 */
export function agreementRuns(weeks: readonly AgreementWeek[]): Array<AgreementWeek | { missing: number }> {
  const graded = weeks.filter((w) => w.graded > 0).sort((a, b) => weekAt(a) - weekAt(b))
  return graded.flatMap((w, i) => {
    const missing = i === 0 ? 0 : Math.round((weekAt(w) - weekAt(graded[i - 1]!)) / WEEK_MS) - 1
    return missing > 0 ? [{ missing }, w] : [w]
  })
}

function AgreementBars({ weeks }: { weeks: readonly AgreementWeek[] }) {
  return (
    <figure className="m-0" data-testid="judge-agreement-bars">
      {/* Every bar carries its number, a week at 0% too: a red line on the floor said nothing (2026-12-24). */}
      <div className="flex gap-1 sm:gap-2" role="list" aria-label={`Agreement per week, target ${AGREEMENT_TARGET_PCT}%`}>
        {agreementRuns(weeks).map((w, i) => {
          if ('missing' in w) {
            const words = `${w.missing} ${w.missing === 1 ? 'week' : 'weeks'} without grades`
            return (
              // As wide as its weeks where there is room; on a phone as wide as one.
              <span key={`gap-${i}`} role="listitem" title={words} aria-label={words} className="flex min-w-0 flex-1 flex-col items-center gap-1 sm:grow-(--weeks)" style={{ '--weeks': w.missing } as CSSProperties} data-testid="judge-agreement-gap">
                <span className="flex h-24 w-full items-end justify-center border-b border-dashed border-edge pb-1 text-center text-xs leading-tight text-fg-secondary max-sm:items-center max-sm:[writing-mode:vertical-rl]" aria-hidden="true">
                  no grades
                </span>
                <span className="text-center text-xs leading-tight text-fg-secondary tabular-nums max-sm:hidden" aria-hidden="true">
                  {w.missing} {w.missing === 1 ? 'week' : 'weeks'}
                </span>
              </span>
            )
          }
          const pct = Math.round((w.agreed / w.graded) * 100)
          const status = agreementStatus(w.agreed, w.graded)
          const words = SHARE_VERDICT_WORDS[verdictOf(status)].toLowerCase()
          return (
            <span
              key={w.weekStart}
              role="listitem"
              className="flex min-w-0 flex-1 flex-col items-center gap-1"
              title={`Week of ${shortWeek(w.weekStart)}: ${pct}% agreed (${w.agreed} of ${w.graded}), ${words}`}
              aria-label={`Week of ${shortWeek(w.weekStart)}: ${pct}% agreed, ${w.agreed} of ${w.graded}, ${words}`}
              data-status={status}
            >
              <span className="relative flex h-24 w-full items-end border-b border-edge pt-5" aria-hidden="true">
                <span className="relative flex h-full w-full items-end">
                  <span className={`ci-rise w-full rounded-t-xs ${STATUS_FILL[status]}`} style={{ height: `${Math.max(2, pct)}%` }} />
                  <span className="pointer-events-none absolute -inset-x-1 border-t border-dashed border-fg-secondary" style={{ bottom: `${AGREEMENT_TARGET_PCT}%` }} data-testid="judge-agreement-target" />
                  {/* On its own ground, so the target line never strikes through a number. */}
                  <span className={`absolute inset-x-0 text-center text-2xs leading-5 font-semibold tabular-nums sm:text-xs ${status === 'failed' ? 'text-danger' : 'text-fg'}`} style={{ bottom: `${Math.max(2, pct)}%` }}>
                    <span className="bg-surface-raised px-0.5">{pct}%</span>
                  </span>
                </span>
              </span>
              <span className="text-center text-2xs leading-tight text-fg-secondary tabular-nums" aria-hidden="true">
                {w.agreed}/{w.graded}
                <br />
                {shortWeek(w.weekStart)}
              </span>
            </span>
          )
        })}
      </div>
      <figcaption className="mt-2 text-xs text-fg-secondary">Under each week: agreed / graded. The dashed line is the {AGREEMENT_TARGET_PCT}% target.</figcaption>
    </figure>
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
      {single && !breakdown && !people ? null : (
        <Section title="How often the grader agrees">
          <div className="flex flex-col gap-4">
            {single ? null : points.length > 0 ? (
              <div>
                <AgreementBars weeks={weeks} />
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
