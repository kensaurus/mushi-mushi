/**
 * FILE: apps/admin/src/components/qa-coverage/RunStrip.tsx
 * PURPOSE: A story's last 7 days at a glance: one heat cell per UTC day with a
 *          glyph, so colour is never the only signal (2026-11-19: seven empty
 *          boxes sat under "24 runs · 24h" with no reason).
 *            ✕ red    any run failed that day
 *            ✓ grey   every finished run passed (colour is for what broke, 2026-12-25)
 *            ⊘ grey   only skipped runs (the runner never ran it)
 *            ○ blank  no run at all
 *          Skipped runs never count as failures (server: buildRunStrips in
 *          qa-coverage.ts; an older server sends no `skipped`, read as 0).
 */

import { StatusMark, STATUS_SOFT } from '../signal/StatusMark'
import { stripDayStatus, type StripDayCounts } from '../../lib/qaSkipReason'
import { consoleDate, consoleWeekday } from '../../lib/format'

export type RunStripDay = StripDayCounts

type DayTone = 'pass' | 'fail' | 'skip' | 'none'

/** The ground of a day: only a day that broke has a colour. */
const GROUND: Record<DayTone, string> = {
  fail: STATUS_SOFT.failed,
  skip: STATUS_SOFT.cancelled,
  pass: 'border-edge-subtle bg-surface',
  none: 'border-edge-subtle bg-surface-overlay',
}

/** @internal Exported for tests only. */
export function dayTone(d: RunStripDay): DayTone {
  const s = stripDayStatus(d)
  return s === 'failed' ? 'fail' : s === 'passed' ? 'pass' : s === 'cancelled' ? 'skip' : 'none'
}

function dayLabel(d: RunStripDay): string {
  const date = `${consoleWeekday(`${d.day}T12:00:00Z`, { timeZone: 'UTC' })} ${consoleDate(`${d.day}T12:00:00Z`, { timeZone: 'UTC' })}`
  const skipped = d.skipped ?? 0
  if (d.passed + d.failed === 0) return skipped > 0 ? `${date}: ${skipped} skipped, nothing checked` : `${date}: no runs`
  return `${date}: ${d.passed} passed, ${d.failed} failed${skipped > 0 ? `, ${skipped} skipped` : ''}`
}

export function RunStrip({ days, large = false }: { days: readonly RunStripDay[]; /** The test in hand: bigger days, each with its weekday under it. */ large?: boolean }) {
  if (days.length === 0) return null
  return (
    <ol className={`flex shrink-0 list-none p-0 ${large ? 'gap-1' : 'gap-0.5'}`} aria-label="Result per day, last 7 days" data-testid="qa-run-strip">
      {days.map((d) => {
        const status = stripDayStatus(d)
        return (
          <li
            key={d.day}
            title={dayLabel(d)}
            data-tone={dayTone(d)}
            className="flex flex-col items-center gap-0.5"
          >
            <span className={`sig-cell flex items-center justify-center rounded-xs border ${large ? 'h-7 w-10' : 'h-4 w-4'} ${GROUND[dayTone(d)]}`}>
              {status !== 'idle' && <StatusMark status={status} size={large ? 13 : 9} className={status === 'passed' ? 'text-fg-muted!' : ''} />}
            </span>
            {large ? <span aria-hidden className="text-xs text-fg-secondary">{consoleWeekday(`${d.day}T12:00:00Z`, { timeZone: 'UTC' })}</span> : null}
            <span className="sr-only">{dayLabel(d)}</span>
          </li>
        )
      })}
    </ol>
  )
}
