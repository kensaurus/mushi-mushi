/**
 * FILE: ChartAccessibleSummary.tsx
 * PURPOSE: Screen-reader table alternative for sparklines and small charts (WCAG).
 */

import { consoleDate } from '../../lib/format'

export interface ChartAccessibleColumn {
  key: string
  label: string
}

export interface ChartAccessibleSummaryProps {
  caption: string
  columns: ChartAccessibleColumn[]
  rows: Array<Record<string, string | number>>
}

/** Hidden data table for assistive tech — must be a sibling of (not inside) the visual chart's role="img". */
export function ChartAccessibleSummary({
  caption,
  columns,
  rows,
}: ChartAccessibleSummaryProps) {
  if (rows.length === 0) return null
  // A table ignores sr-only's 1 px width (tables size to their cells), so the wrapper holds it:
  // a page never scrolls sideways because of a chart's hidden table.
  return (
    <div className="sr-only">
    <table className="sr-only">
      <caption>{caption}</caption>
      <thead>
        <tr>
          {columns.map((col) => (
            <th key={col.key} scope="col">
              {col.label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row, i) => (
          <tr key={i}>
            {columns.map((col) => (
              <td key={col.key}>{row[col.key] ?? '—'}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
    </div>
  )
}

/** "2026-11-12" or "2026-11-12T00:00:00+00:00": a day bucket key. */
const DAY_KEY_RE = /^\d{4}-\d{2}-\d{2}(?:T[\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)?$/

/**
 * Build rows from parallel day + value arrays (KPI sparklines, Devices a day). A day key reads in
 * the console's date format, "12 Nov", not the ISO key "2026-11-12T00:00:00+00:00" a screen
 * reader spelled out (walk r8/r9 #43). The keys are UTC day buckets, so the day is read in UTC:
 * in local time a viewer west of UTC heard the day before. Any other label is kept as it is.
 */
export function sparklineSummaryRows(
  days: string[] | undefined,
  values: number[],
  opts: { now?: Date } = {},
): Array<Record<string, string | number>> {
  return values.map((value, i) => {
    const day = days?.[i]
    const period = day == null
      ? `Point ${i + 1}`
      : DAY_KEY_RE.test(day) ? consoleDate(day, { timeZone: 'UTC', now: opts.now }) || day : day
    return { period, value }
  })
}
