/**
 * FILE: apps/admin/src/components/reports/ReportsKpiStrip.tsx
 * PURPOSE: The severity counts on Bugs, as one line (ADR 0081, owner
 *          2026-12-02: "so much wastes space"):
 *
 *            Last 14 days, not fixed:  ● Critical 0 · ● High 0 · ● Medium 1 · ● Low 0
 *
 *          They were four tiles 96 px tall. Each count is still a toggle that
 *          filters the table to that severity and window; "N filed · N closed",
 *          the change on the week before and what the severity means are its
 *          hover text and are read after the count. A 14-day trend is a 36 px
 *          line beside the count, hidden when the scan was capped.
 */

import { useMemo } from 'react'
import { usePageData } from '../../lib/usePageData'
import { useAdminMode } from '../../lib/mode'
import { PageLoadError } from '../PageLoadError'
import { SEVERITY_TRAFFIC } from '../../lib/severityTraffic'
import { StatLine, type StatLineItem } from '../ui'
import { DayBars } from '../charts/DayBars'

type SeverityKey = 'critical' | 'high' | 'medium' | 'low'

interface SeverityStats {
  window_days: number
  bySeverity: Record<SeverityKey, number>
  /** Of those, still open (not fixed, resolved or verified). Absent from an older API. */
  openBySeverity?: Record<SeverityKey, number>
  byDay?: Array<{ day: string } & Record<SeverityKey | 'total', number>>
  /** All apps, and the day scan was shorter than the exact total. */
  byDayCapped?: boolean
  total: number
}

function buildSeveritySpark(
  byDay: SeverityStats['byDay'],
  key: SeverityKey,
): number[] {
  if (!byDay) return []
  return byDay.map((d) => d[key] ?? 0)
}

/** "▲ 67% on the week before": the last 7 days against the 7 before them; null when there is nothing to compare. */
function severityChange(values: number[]): string | null {
  if (values.length < 14) return null
  const last7 = values.slice(-7).reduce((a, n) => a + n, 0)
  const prev7 = values.slice(-14, -7).reduce((a, n) => a + n, 0)
  if (last7 === 0 && prev7 === 0) return null
  if (prev7 === 0) return `${last7} filed in the last 7 days, none the 7 days before`
  const pct = Math.round(((last7 - prev7) / prev7) * 100)
  if (pct === 0) return `${last7} filed in the last 7 days, the same as the 7 days before`
  return `${pct > 0 ? '▲' : '▼'} ${Math.abs(pct)}% on the 7 days before (${last7} vs ${prev7})`
}

interface Props {
  /** `enumeration` counts every app (All apps). Default is the pinned app. */
  scope?: 'enumeration' | 'project'
  /** Currently active severity filter (so we can highlight the matching tile). */
  activeSeverity?: string
  /** Click handler — the page applies the severity plus this tile's window
   *  and status (`days`, `status=active`) so the list matches the count. */
  onFilter: (severity: 'critical' | 'high' | 'medium' | 'low' | '', windowDays: number) => void
  windowDays?: number
}

/**
 * One severity palette for the whole console (lib/severityTraffic.ts, what
 * Home and the Bugs rows use): the tiles drew Medium blue and Low grey while
 * the rows beside them drew Medium yellow and Low green (R2 sweep
 * 2026-11-18). Each count's trend line takes its severity's hue; only the two
 * problem severities colour the number itself (critical red, high amber).
 * @internal Exported for tests.
 */
export function severityTileSparkAccent(key: SeverityKey): string {
  return SEVERITY_TRAFFIC[key].bg.replace(/^bg-/, 'text-')
}

const TILES_ADVANCED: Array<{
  key: 'critical' | 'high' | 'medium' | 'low'
  label: string
  /** Number colour; null keeps the number ink. */
  accent: 'danger' | 'warn' | null
  meaning: string
}> = [
  { key: 'critical', label: 'Critical', accent: 'danger',
    meaning: 'Critical reports from the window that are not fixed yet. These usually block user flow: triage first.' },
  { key: 'high', label: 'High', accent: 'warn',
    meaning: 'High-severity reports — broken functionality but with a workaround. Schedule a fix before next release.' },
  { key: 'medium', label: 'Medium', accent: null,
    meaning: 'Medium-severity reports — annoyance or polish. Batch-review at end of week.' },
  { key: 'low', label: 'Low', accent: null,
    meaning: 'Low-severity reports — usually visual nits or confusion. Useful signal, low individual urgency.' },
]

const TILES_PLAIN: typeof TILES_ADVANCED = [
  { key: 'critical', label: 'Critical', accent: 'danger',
    meaning: 'Bugs that block user flow — review these first.' },
  { key: 'high', label: 'High', accent: 'warn',
    meaning: 'Broken functionality with a workaround — fix before next release.' },
  { key: 'medium', label: 'Medium', accent: null,
    meaning: 'Annoyance or polish issues — batch-review at end of week.' },
  { key: 'low', label: 'Low', accent: null,
    meaning: 'Visual nits or confusion — low urgency individually.' },
]

export function ReportsKpiStrip({ scope = 'project', activeSeverity, onFilter, windowDays = 14 }: Props) {
  const { isAdvanced } = useAdminMode()
  const tiles = isAdvanced ? TILES_ADVANCED : TILES_PLAIN
  const { data, loading, error, reload } = usePageData<SeverityStats>(
    `/v1/admin/reports/severity-stats?days=${windowDays}`,
    { deps: [windowDays, scope], scope },
  )

  const counts = data?.bySeverity ?? { critical: 0, high: 0, medium: 0, low: 0 }
  // A capped scan would draw a trend that does not add up to the tiles.
  const trendHidden = Boolean(data?.byDayCapped)
  const sparks = useMemo(
    () => ({
      critical: buildSeveritySpark(data?.byDay, 'critical'),
      high: buildSeveritySpark(data?.byDay, 'high'),
      medium: buildSeveritySpark(data?.byDay, 'medium'),
      low: buildSeveritySpark(data?.byDay, 'low'),
    }),
    [data?.byDay],
  )

  // Surface fetch failures inline instead of silently rendering zeros — the
  // audit found this row claiming "0 critical · 0 high" when the endpoint
  // 500'd, which is actively misleading. .
  if (error) {
    // Plain-English cause and fix, never the raw `message (CODE)` string.
    return (
      <div className="mb-3">
        <PageLoadError error={error} resource="severity counts" onRetry={reload} />
      </div>
    )
  }

  const scoped = data?.openBySeverity != null
  // Only the two problem severities colour their number, and only when it is not zero.
  const VALUE_INK = { danger: 'text-danger-foreground', warn: 'text-warn-foreground' } as const
  const DOT = { critical: 'danger', high: 'warn', medium: 'medium', low: 'ok' } as const
  const items: StatLineItem[] = tiles.map((tile) => {
    const isActive = activeSeverity === tile.key
    const total = data?.total ?? 0
    const count = counts[tile.key]
    // Lead with what is still open; how many came in, and the week's change, are the hover text.
    const openCount = data?.openBySeverity?.[tile.key]
    const value = openCount ?? count
    const sharePct = total > 0 ? Math.round((count / total) * 100) : 0
    const filed = loading
      ? null
      : openCount != null
        ? `${count} filed · ${count - openCount} closed`
        : total > 0
          ? `${sharePct}% of ${total} in ${windowDays} days`
          : `none in ${windowDays} days`
    const change = trendHidden ? null : severityChange(sparks[tile.key])
    const series = trendHidden ? [] : sparks[tile.key]
    return {
      key: tile.key,
      label: tile.label,
      value: loading ? '…' : value,
      dot: DOT[tile.key],
      valueClassName: tile.accent && typeof value === 'number' && value > 0 ? VALUE_INK[tile.accent] : undefined,
      detail: [filed, change, tile.meaning, isActive ? 'Filtering the list: click again to clear' : null].filter(Boolean).join('. '),
      active: isActive,
      onClick: () => onFilter(isActive ? '' : tile.key, windowDays),
      trailing: series.some((n) => n > 0) ? (
        // ADR 0099: a per-day column chart with its busiest-day tick and a baseline, not a bare squiggle.
        // Decoration for screen readers: the counts and the hover text say it in words.
        <span aria-hidden="true" className={`hidden sm:inline-flex ${severityTileSparkAccent(tile.key)}`}>
          <DayBars values={series} label={`${tile.label} bugs per day`} barWidth={2} height={14} />
        </span>
      ) : null,
      testId: `reports-kpi-${tile.key}`,
    }
  })

  return (
    <div className="min-w-0">
      <StatLine
        items={items}
        label="Bugs by severity"
        // The scope, said once before the counts (live walk 2026-12-01, U2): the filter chips count every day.
        lead={
          <span data-testid="reports-kpi-scope" title="The filter chips count every day, not only this window.">
            {scoped ? `Last ${windowDays} days, not fixed:` : `Last ${windowDays} days, filed:`}
          </span>
        }
      />
      {!trendHidden && items.some((i) => i.trailing) ? (
        // The bars and their busiest-day number said nothing on their own (Screens check 2026-12-05).
        <p className="hidden text-2xs text-fg-muted sm:block" data-testid="reports-kpi-trend-key">
          Bars: bugs filed each day over the last {windowDays} days; the small number is the busiest day.
        </p>
      ) : null}
      {trendHidden ? (
        <p className="text-2xs text-fg-muted" data-testid="reports-kpi-trend-cap">
          Daily trend is hidden: this window has more bugs than the chart can read. The counts include every bug.
        </p>
      ) : null}
    </div>
  )
}
