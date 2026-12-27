/**
 * FILE: apps/admin/src/components/home/WeekCard.tsx
 * PURPOSE: This week against last week for the numbers an owner checks:
 *          bug reports, critical bugs, fixes merged and (with the SDK's
 *          session tracker) user visits. The change is coloured by whether
 *          more is good for that row, and every number links to its list.
 *          Each row also draws its 14 days as tiny columns (2026-11-18,
 *          "pictures instead of sentences"): last week in grey, this week in
 *          ink, so the week's shape reads before the numbers do.
 */

import { Link } from 'react-router-dom'
import { Badge, Section } from '../ui'
import { weekDelta, type HomeSection, type WeekRow } from '../../lib/projectHome'
import { splitWeekRows } from '../../lib/homeView'
import { CountVisitsSwitchedOff } from '../CountVisitsOffNotice'
import { HomeSectionBody } from './HomeSectionBody'
import { DayColumns, type DayPart } from '../charts/DayColumns'

const DELTA_TONE = { ok: 'ok', warn: 'warn', neutral: 'neutral' } as const

const BAR_W = 5
const BAR_GAP = 2
/** Extra space between last week and this week, where the week divider sits. */
const WEEK_GAP = 5
const SPARK_H = 20
/** Width of one digit of the y-axis tick (the busiest day's count) at 12 px; the gutter fits the number, so "170" is never cut. */
const DIGIT_W = 7.5

/**
 * One row's days as a small column chart on its own scale (ADR 0099: a trend
 * gets an axis): a tick with the busiest day's count, a baseline, a divider
 * between the weeks, last week grey and this week ink. An empty day is a 1 px
 * tick so the baseline reads. The aria-label lists every day.
 */
function WeekSpark({ label, daily }: { label: string; daily: readonly number[] }) {
  const split = Math.max(0, daily.length - 7)
  const max = Math.max(1, ...daily)
  const axisW = Math.ceil(String(max).length * DIGIT_W) + 3
  const plotW = daily.length * (BAR_W + BAR_GAP) - BAR_GAP + (split > 0 ? WEEK_GAP : 0)
  const width = axisW + plotW
  const dividerX = axisW + split * (BAR_W + BAR_GAP) - BAR_GAP + WEEK_GAP / 2
  const aria = `${label} per day, last week: ${daily.slice(0, split).join(', ') || 'none'}; this week: ${daily.slice(split).join(', ')}`
  return (
    <svg role="img" aria-label={aria} viewBox={`0 0 ${width} ${SPARK_H}`} width={width} height={SPARK_H} className="inline-block align-middle max-[22rem]:h-auto max-[22rem]:w-20" data-testid={`home-week-spark-${label}`}>
      <text x={axisW - 3} y={9} textAnchor="end" fontSize={12} className="fill-fg-faint tabular-nums" aria-hidden="true">
        {max}
      </text>
      <line x1={axisW - 1} x2={width} y1={SPARK_H - 0.5} y2={SPARK_H - 0.5} stroke="currentColor" className="text-rule" aria-hidden="true" />
      {split > 0 && (
        <line x1={dividerX} x2={dividerX} y1={0} y2={SPARK_H} stroke="currentColor" strokeDasharray="2 2" className="text-rule" aria-hidden="true" />
      )}
      {daily.map((v, i) => {
        const h = v <= 0 ? 1 : Math.max(2, Math.round((v / max) * SPARK_H))
        const x = axisW + i * (BAR_W + BAR_GAP) + (i >= split && split > 0 ? WEEK_GAP : 0)
        return <rect key={i} x={x} y={SPARK_H - h} width={BAR_W} height={h} fill="currentColor" className={i >= split ? 'text-fg' : 'text-fg-faint'} data-week={i >= split ? 'this' : 'last'} />
      })}
    </svg>
  )
}

/**
 * Who filed each day's reports, the app's people first (console review 2026-12-18 G2: one 60-report
 * audit day flattened the rest). Tested ramps with a shape each (ADR 0147 §6).
 */
function originParts(p: NonNullable<WeekRow['dailyParts']>): DayPart[] {
  return [
    { key: 'people', label: 'from people', values: p.people, barClass: 'bg-part-teal-2', textClass: 'text-part-teal-2', glyph: '●' },
    { key: 'team', label: 'from your team', values: p.team, barClass: 'bg-part-grey-2', textClass: 'text-part-grey-2', glyph: '■' },
    { key: 'audits', label: 'from audits and agents', values: p.audits, barClass: 'bg-part-grey-1', textClass: 'text-part-grey-1', glyph: '▲' },
  ]
}

/** "82 this week, 45 last week, +37" over the days themselves. */
function LeadTrend({ row }: { row: WeekRow }) {
  const d = weekDelta(row)
  return (
    <div data-testid="home-week-lead">
      <p className="mb-3 flex flex-wrap items-baseline gap-x-2 text-sm text-fg-secondary">
        <Link to={row.href} className="inline-flex min-h-6 items-center font-semibold tabular-nums text-fg hover:underline max-sm:min-h-10">
          {row.thisWeek.toLocaleString('en-US')}
        </Link>
        {row.thisWeek === 1 ? row.label.toLowerCase().replace(/^fixes\b/, 'fix').replace(/s$/, '') : row.label.toLowerCase()} this week, {row.lastWeek.toLocaleString('en-US')} last week
        <Badge tone={DELTA_TONE[d.tone]}>{d.text}</Badge>
      </p>
      <DayColumns values={row.daily ?? []} label={row.label} parts={row.dailyParts ? originParts(row.dailyParts) : undefined} />
    </div>
  )
}

export function WeekCard({ section, visitsOffFor = null }: { section: HomeSection<WeekRow[]>; /** The app, when its visits are switched off. */ visitsOffFor?: string | null }) {
  return (
    <Section title="This week vs last week" id="home-week">
      <HomeSectionBody section={section} what="this week's numbers" notConnectedText="No numbers yet.">
        {(all) => {
          // Rows that were 0 both weeks fold to one line: two "0 / 0 / same"
          // rows with flat dashed charts said nothing (round-2 sweep 2026-11-18).
          const { active, quiet } = splitWeekRows(all)
          // Bug reports are the page's one trend, drawn at the panel's width; the rest stay rows (ADR 0147).
          const lead = active.find((r) => r.id === 'reports' && r.daily && r.daily.length > 1)
          const rows = active.filter((r) => r !== lead)
          const quietLine =
            quiet.length > 0 ? (
              <p className="pt-1.5 text-xs text-fg-muted" data-meta data-testid="home-week-quiet">
                None either week:{' '}
                {quiet.map((r, i) => (
                  <span key={r.id}>
                    {i > 0 && ', '}
                    <Link to={r.href} className="hover:underline max-sm:py-3">
                      {r.label.toLowerCase()}
                    </Link>
                  </span>
                ))}
              </p>
            ) : null
          const switchedOff = visitsOffFor ? (
            <p className="pt-1.5 text-xs text-fg-muted" data-meta>
              <CountVisitsSwitchedOff what="App sessions" projectId={visitsOffFor} />
            </p>
          ) : null
          if (rows.length === 0 && !lead) return <>{quietLine}{switchedOff}</>
          return (
          <>
          {lead ? <LeadTrend row={lead} /> : null}
          {rows.length === 0 ? null : (
          <table className={`w-full text-sm ${lead ? 'mt-2 border-t border-rule-subtle' : ''}`} data-testid="home-week">
            {/* Under the chart the rows say their own words, so the header is for assistive tech only. */}
            <thead className={lead ? 'sr-only' : undefined}>
              <tr className="border-b border-rule-subtle text-left text-2xs text-fg-secondary font-semibold [&>th]:pt-1.5">
                <th scope="col" className="pb-1 font-medium">What</th>
                <th scope="col" className="pb-1 text-right font-medium" title="Each day of the last two weeks: last week grey, this week dark; the number is the busiest day">
                  Per day, last · this week
                </th>
                <th scope="col" className="pb-1 text-right font-medium">This week</th>
                <th scope="col" className="pb-1 text-right font-medium">Last week</th>
                <th scope="col" className="pb-1 text-right font-medium">
                  <span className="sr-only">Change</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-rule-subtle">
              {rows.map((r) => {
                const d = weekDelta(r)
                return (
                  <tr key={r.id}>
                    <th scope="row" className="py-1 pr-2 text-left font-normal text-fg-secondary">{r.label}</th>
                    <td className="py-1 pr-1 text-right">{r.daily && r.daily.length > 1 ? <WeekSpark label={r.label} daily={r.daily} /> : null}</td>
                    <td className="py-1 text-right font-semibold tabular-nums text-fg">
                      <Link to={r.href} className="hover:underline max-sm:inline-flex max-sm:min-h-10 max-sm:items-center max-sm:min-w-10 max-sm:justify-end">{r.thisWeek}</Link>
                    </td>
                    <td className="py-1 pl-1.5 text-right tabular-nums text-fg-faint">{lead ? 'was ' : ''}{r.lastWeek}</td>
                    <td className="py-1 pl-2 text-right">
                      <Badge tone={DELTA_TONE[d.tone]}>{d.text}</Badge>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          )}
          {quietLine}
          {switchedOff}
          </>
          )
        }}
      </HomeSectionBody>
    </Section>
  )
}

