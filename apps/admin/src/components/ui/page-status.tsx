/**
 * FILE: apps/admin/src/components/ui/page-status.tsx
 * PURPOSE: One "page status" block for the top of a page (pattern P1,
 *          console journeys 2026-10-27). Twenty pages opened on a strip of
 *          4–8 StatCard tiles: zeros, raw ratios, and an "Open page →" that
 *          usually jumped to a tab of the same page. A page now leads with:
 *
 *            - one plain-English sentence saying how things stand, and
 *            - at most three numbers that matter, each a link to the list
 *              it counts.
 *
 *          The metric list is typed to hold at most three. When every number
 *          is empty (0, "—", 0%), the numbers are dropped: with an `empty`
 *          card the page shows its one "do this first" step instead
 *          (PageFirstStep), otherwise just the sentence. A wall of zeros is
 *          never rendered.
 *
 *          Text walls (owner, 2026-12-15: "text walls? I thought we discussed this already"): when
 *          the numbers are shown and nothing needs the person (ok, info or neutral, no action), the
 *          sentence only restates them, so it is read to screen readers and not drawn. Round 2: in
 *          every tone, when no action goes with it; the number's own colour carries warn and danger.
 */

import type { ReactNode } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { statLinkLabel } from '../../lib/statCardLinks'
import { useInsideCard } from '../../lib/insideCard'
import { useHandedBannerAction, usePublishPageStatus } from '../../lib/pageStatusPresence'
import { StatusGlyph, type SignalTone } from '../signal/StatusGlyph'
import { InfoHint } from './fields'
import { FreshnessPill, type SectionFreshness } from './layout'
import { PageFirstStep, type PageFirstStepProps } from './page-first-step'

export type PageStatusTone = 'ok' | 'warn' | 'danger' | 'info' | 'neutral'

/** @public */
export interface PageStatusMetric {
  label: string
  value: number | string
  /** The list this number counts. Same-page tabs read "Show <tab>". */
  to?: string
  /** One plain sentence on what is counted; shown from an (i) beside the label. */
  hint?: string
  tone?: PageStatusTone
  /** A few words on the number, small beside it ("can't tell yet"). */
  note?: string
  /** Optional picture of the number (a bar, marks), drawn under it. */
  visual?: ReactNode
}

/** @public At most three numbers: a fourth is a type error, not a style choice. */
export type PageStatusMetrics =
  | readonly []
  | readonly [PageStatusMetric]
  | readonly [PageStatusMetric, PageStatusMetric]
  | readonly [PageStatusMetric, PageStatusMetric, PageStatusMetric]

/** A built list of tiles as the strip's 0-3 tuple: at most three, the first three win. */
export function toMetrics(list: readonly PageStatusMetric[]): PageStatusMetrics {
  return list.slice(0, 3) as unknown as PageStatusMetrics
}

export interface PageStatusProps {
  /** How things stand, in one plain sentence. */
  /** Null on a tab that only shows its tiles (the page's first tab already said how things stand). */
  sentence: ReactNode | null
  /** The sentence is already a row of status marks (▲ 1 failed): skip the tone dot so the
   *  strip does not read "● ▲ 1 failed" (round-2 review 2026-11-18). */
  marked?: boolean
  tone?: PageStatusTone
  metrics?: PageStatusMetrics
  /** One button for the sentence's next step. */
  action?: ReactNode
  freshness?: SectionFreshness
  /** Rendered instead of the status when every number is empty. */
  empty?: PageFirstStepProps
  /** Accessible name for the block. */
  ariaLabel?: string
  'data-testid'?: string
}

const TONE_DOT: Record<PageStatusTone, string> = {
  ok: 'bg-ok',
  warn: 'bg-warn',
  danger: 'bg-danger',
  info: 'bg-info',
  neutral: 'bg-fg-faint',
}

const TONE_VALUE: Record<PageStatusTone, string> = {
  ok: 'text-ok',
  warn: 'text-warn',
  danger: 'text-danger',
  info: 'text-info',
  neutral: 'text-fg',
}

/** The shape beside a number's name, so its state is never colour alone. Neutral and info need none. */
const METRIC_MARK: Partial<Record<PageStatusTone, SignalTone>> = { ok: 'ok', warn: 'warn', danger: 'danger' }

/** @internal Exported for tests only. 0, "0", "0%", "—", "-", "" and "n/a" carry no information on their own. */
export function isEmptyMetricValue(value: number | string | null | undefined): boolean {
  if (value == null) return true
  if (typeof value === 'number') return value === 0 || Number.isNaN(value)
  const v = value.trim().toLowerCase()
  return v === '' || v === '—' || v === '-' || v === 'n/a' || /^0+(\.0+)?\s*%?$/.test(v) || /^\$0+(\.0+)?$/.test(v)
}

export function PageStatus({
  sentence,
  marked = false,
  tone = 'neutral',
  metrics = [],
  action,
  freshness,
  empty,
  ariaLabel = 'Page status',
  'data-testid': testId = 'page-status',
}: PageStatusProps) {
  usePublishPageStatus()
  const handedAction = useHandedBannerAction()
  const insideCard = useInsideCard()
  const allEmpty = metrics.length > 0 && metrics.every((m) => isEmptyMetricValue(m.value))
  if (allEmpty && empty) return <PageFirstStep {...empty} />
  const shown = allEmpty ? [] : metrics
  // Round 2 (owner, 2026-12-15): a warn or danger sentence over its own numbers restates them too
  // ("4 fix PRs failing CI" above a red 4). The coloured number carries the state; an action keeps it.
  const restates = shown.length > 0 && !action && !handedAction

  return (
    <section
      aria-label={ariaLabel}
      data-testid={testId}
      data-tone={tone}
      // Inside a section the section's line is enough.
      className={`@container/status relative w-full min-w-0 phone:w-auto ${insideCard ? '' : 'layout-section'}`}
    >
      <div className={`flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 ${restates ? 'empty:hidden' : ''}`}>
        {sentence == null ? null : restates ? (
          <p className="sr-only" data-testid="page-status-sentence">{sentence}</p>
        ) : (
          <p className="flex min-w-0 flex-1 basis-64 items-start gap-2 text-sm leading-snug text-fg" data-testid="page-status-sentence">
            {marked ? null : <span aria-hidden="true" className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${TONE_DOT[tone]}`} />}
            <span className="min-w-0 text-pretty">{sentence}</span>
          </p>
        )}
        {freshness || action || handedAction ? (
          // Over bare numbers the time sits in the corner of a wide panel; in a narrow one it would cover the last label.
          // It has a ground of its own only there: in a narrow coloured column that was a white patch (2026-12-30).
          <div className={`flex max-w-full shrink-0 flex-wrap items-center gap-2 ${restates ? 'mb-2 @4xl/status:bg-surface-raised @4xl/status:absolute @4xl/status:top-3 @4xl/status:right-4 @4xl/status:mb-0' : ''}`}>
            {freshness ? <FreshnessPill {...freshness} /> : null}
            {action}
            {handedAction}
          </div>
        ) : null}
      </div>
      {shown.length > 0 ? (
        // The numbers share the panel's width in fixed places, split by hairlines (ADR 0147): each one says
        // its own state with a mark and its colour.
        // A column is never narrower than its longest word: at 360 px "Working" broke into "Workin" and "g".
        // Two in a row on a phone at 150 %, where three pushed the page sideways.
        <dl className={`grid ${shown.length === 2 ? 'grid-cols-[repeat(2,minmax(min-content,1fr))]' : 'grid-cols-[repeat(3,minmax(min-content,1fr))] max-[18rem]:grid-cols-[repeat(2,minmax(min-content,1fr))]'} gap-x-2 gap-y-2 sm:gap-x-0 sm:divide-x sm:divide-rule-subtle ${sentence != null && !restates ? 'mt-3 border-t border-rule-subtle pt-3' : ''}`}>
          {shown.map((m) => (
            <MetricItem key={m.label} metric={m} rows={shown.some((s) => s.visual) ? 'max-sm:row-span-3' : 'max-sm:row-span-2'} />
          ))}
        </dl>
      ) : null}
    </section>
  )
}

function MetricItem({ metric, rows }: { metric: PageStatusMetric; rows: string }) {
  // One box for every figure, linked or not, so a row of them stays level. It ends where the figure
  // does: a link's spare hit area goes up, never over the (i) of the label below (2.5.8 spacing).
  const valueClass = `inline-block text-2xl font-semibold leading-none tracking-tight tabular-nums ${TONE_VALUE[metric.tone ?? 'neutral']}`
  const mark = METRIC_MARK[metric.tone ?? 'neutral']
  return (
    // On a phone names of one and of three lines stand side by side: the rows are shared, so the numbers keep one line.
    <div className={`flex min-w-0 flex-col gap-1.5 max-sm:grid max-sm:grid-rows-subgrid sm:px-4 sm:first:pl-0 ${rows}`}>
      <dt className="flex items-center max-sm:self-end gap-1 text-sm sm:gap-1.5 text-fg-secondary">
        {mark ? <StatusGlyph tone={mark} /> : null}
        <span className="min-w-0 leading-tight wrap-break-word">{metric.label}</span>
        {metric.hint ? <InfoHint content={metric.hint} /> : null}
      </dt>
      <dd className="m-0 flex flex-wrap items-baseline gap-x-2 gap-y-1">
        {metric.to ? <MetricLink metric={metric} to={metric.to} className={valueClass} /> : <span className={valueClass}>{metric.value}</span>}
        {metric.note ? <span className="text-sm text-fg-secondary">{metric.note}</span> : null}
      </dd>
      {/* On a phone a bar never widens its column: it wraps under itself instead. */}
      {metric.visual ? <dd className="m-0 py-0.5 max-sm:contain-inline-size max-sm:[&>*]:max-w-full max-sm:[&>*]:flex-wrap">{metric.visual}</dd> : null}
    </div>
  )
}

function MetricLink({ metric, to, className }: { metric: PageStatusMetric; to: string; className: string }) {
  const { pathname, search } = useLocation()
  const linkText = statLinkLabel(to, `${pathname}${search}`)
  return (
    <Link
      to={to}
      aria-label={`${metric.value} ${metric.label} — ${linkText}`}
      title={linkText}
      className={`${className} hit-up rounded-sm underline decoration-edge decoration-1 underline-offset-4 hover:decoration-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50`}
    >
      {metric.value}
    </Link>
  )
}
