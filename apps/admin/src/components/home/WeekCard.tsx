/**
 * FILE: apps/admin/src/components/home/WeekCard.tsx
 * PURPOSE: This week against last week for the numbers an owner checks: bug reports, critical bugs, fixes merged
 *          and (with the SDK's session tracker) user visits. Each is one column: the number, what it was, and
 *          the two weeks as bars on one scale (ADR 0169). Every number opens its list.
 */

import { Link } from 'react-router-dom'
import { Badge, Section } from '../ui'
import { weekDelta, type HomeSection, type WeekRow } from '../../lib/projectHome'
import { splitWeekRows } from '../../lib/homeView'
import { CountVisitsSwitchedOff } from '../CountVisitsOffNotice'
import { HomeSectionBody } from './HomeSectionBody'

/**
 * Who filed this week's reports, the app's people first: one 60-report audit day is not 60 people with a problem
 * (console review 2026-12-18 G2). Null from an older server, or when nothing came.
 */
function filedBy(parts: WeekRow['dailyParts']): string | null {
  if (!parts) return null
  const week = (days: readonly number[]) => days.slice(-7).reduce((n, d) => n + d, 0)
  return [[week(parts.people), 'from people'], [week(parts.team), 'from your team'], [week(parts.audits), 'from audits and agents']]
    .filter(([n]) => Number(n) > 0).map(([n, who]) => `${n!.toLocaleString('en-US')} ${who}`).join(', ') || null
}

function WeekColumn({ row }: { row: WeekRow }) {
  const d = weekDelta(row)
  const most = Math.max(row.thisWeek, row.lastWeek, 1)
  const by = row.id === 'reports' ? filedBy(row.dailyParts) : null
  return (
    <li className="min-w-0" data-testid={`home-week-${row.id}`}>
      <span className="block text-sm text-fg">{row.label}</span>
      <p className="flex flex-wrap items-baseline gap-x-1.5 text-sm text-fg-secondary">
        <Link to={row.href} className="ground-figure home-figure text-fg hover:underline max-sm:inline-flex max-sm:min-h-10 max-sm:items-center">{row.thisWeek.toLocaleString('en-US')}</Link>
        <span className="sr-only">this week, </span>
        <span>was {row.lastWeek.toLocaleString('en-US')}</span>
        <span className="sr-only">last week</span>
        {/* Only the change somebody should look at: the bars show the rest. */}
        {d.tone === 'warn' ? <Badge tone="warn">{d.text}</Badge> : null}
      </p>
      <span className="week-bars" aria-hidden="true">
        <span data-week="this" style={{ width: `${(row.thisWeek / most) * 100}%` }} />
        <span data-week="last" style={{ width: `${(row.lastWeek / most) * 100}%` }} />
      </span>
      {by ? <span className="mt-1 block text-xs text-fg-secondary" data-testid="home-week-by">{by}</span> : null}
    </li>
  )
}

export function WeekCard({ section, visitsOffFor = null }: { section: HomeSection<WeekRow[]>; /** The app, when its visits are switched off. */ visitsOffFor?: string | null }) {
  return (
    <Section title="This week" id="home-week">
      <HomeSectionBody section={section} what="this week's numbers" notConnectedText="No numbers yet.">
        {(all) => {
          // What was 0 both weeks is one line, not a column of nothing (round-2 sweep 2026-11-18).
          const { active, quiet } = splitWeekRows(all)
          return (
            <>
              {active.length > 0 ? <ul className="week-columns" data-testid="home-week">{active.map((r) => <WeekColumn key={r.id} row={r} />)}</ul> : null}
              {quiet.length > 0 ? (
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
              ) : null}
              {visitsOffFor ? (
                <p className="pt-1.5 text-xs text-fg-muted" data-meta>
                  <CountVisitsSwitchedOff what="App sessions" projectId={visitsOffFor} />
                </p>
              ) : null}
            </>
          )
        }}
      </HomeSectionBody>
    </Section>
  )
}
