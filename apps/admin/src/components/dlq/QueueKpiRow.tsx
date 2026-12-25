/**
 * FILE: apps/admin/src/components/dlq/QueueKpiRow.tsx
 * PURPOSE: 5-tile KPI strip: pending / running / completed / failed / DLQ.
 *          Pure presentation. The counts come from QueueStats, the same
 *          source as the status banner, so the page never shows two numbers
 *          for one lane ("Completed 0" next to "COMPLETED 2" until 2026-10-04).
 */

import { useMemo } from 'react'
import { KpiTile, type KpiDelta, type Tone } from '../charts'
import { MetricStrip } from '../MetricStrip'
import type { ThroughputDay } from './types'
import type { QueueStats } from './QueueStatsTypes'
import { StatusGlyph } from '../signal/StatusGlyph'

interface Props {
  stats: QueueStats
  throughput?: ThroughputDay[]
}

function pctDelta(values: number[], opts: { invert?: boolean } = {}): KpiDelta | null {
  if (values.length < 14) return null
  const half = Math.floor(values.length / 2)
  const last = values.slice(-half).reduce((a, n) => a + n, 0)
  const prev = values.slice(0, values.length - half).reduce((a, n) => a + n, 0)
  if (last === 0 && prev === 0) return null
  if (prev === 0) return { value: 'new', direction: 'up', tone: opts.invert ? 'warn' : 'ok' }
  const pct = Math.round(((last - prev) / prev) * 100)
  if (pct === 0) return { value: '0%', direction: 'flat', tone: 'muted' }
  return {
    value: `${Math.abs(pct)}%`,
    direction: pct > 0 ? 'up' : 'down',
    tone: opts.invert ? (pct > 0 ? 'warn' : 'ok') : (pct > 0 ? 'ok' : 'warn'),
  }
}

export function QueueKpiRow({ stats, throughput = [] }: Props) {
  // Throughput data is per-day created/completed/failed. We project each KPI
  // to its matching daily series so the tile spark matches the row underneath.
  const completedSeries = useMemo(() => throughput.map((d) => d.completed), [throughput])
  const failedSeries = useMemo(() => throughput.map((d) => d.failed), [throughput])

  const dlqCount = stats.deadLetter

  // Nothing waiting, running or failing (2026-11-18): four tiles of 0 become one line.
  if (stats.pending + stats.running + stats.failed + dlqCount === 0) {
    return (
      <p className="flex flex-wrap items-center gap-x-1.5 text-sm text-fg" data-testid="queue-quiet-line">
        <StatusGlyph tone="ok" />
        <span className="tabular-nums whitespace-nowrap">0 pending · 0 failed · 0 gave up</span>
        <span className="tabular-nums whitespace-nowrap text-fg-muted">· {stats.completed.toLocaleString()} completed</span>
      </p>
    )
  }

  return (
    <MetricStrip cols={5} ariaLabel="Queue processing metrics">
      <KpiTile
        label="Pending"
        value={stats.pending}
        accent={stats.pending > 0 ? 'info' : 'muted'}
        sublabel="waiting to start"
        // No trend here: intake growth on this tile read as "Pending 0 ↑774%".
        meaning="Jobs that wait to start. They clear within minutes when all is well; a number that stays means more reports arrive than are read."
      />
      <KpiTile
        label="Running"
        value={stats.running}
        accent={stats.running > 0 ? 'brand' : 'muted'}
        sublabel="at work now"
        meaning="Jobs at work now. One that runs for over 5 minutes is usually waiting for an AI that does not answer."
      />
      <KpiTile
        label="Completed"
        value={stats.completed}
        accent={'ok' as Tone}
        sublabel="since the start"
        series={completedSeries}
        delta={pctDelta(completedSeries)}
        seriesAriaLabel="Daily completed jobs, last window"
        meaning="Jobs that finished. The line shows how many finished each day."
      />
      <KpiTile
        label="Failed"
        value={stats.failed}
        accent={stats.failed > 0 ? 'warn' : 'muted'}
        sublabel="tried again by itself"
        series={failedSeries}
        delta={pctDelta(failedSeries, { invert: true })}
        seriesAriaLabel="Daily failed jobs, last window"
        meaning="Jobs that failed and are tried again by themselves. A number that keeps rising points to one cause outside them, such as an AI that refuses calls."
      />
      <KpiTile
        label="Gave up"
        value={dlqCount}
        accent={dlqCount > 0 ? 'danger' : 'muted'}
        sublabel="out of tries"
        meaning="Jobs that used every try. They do not run again until a person tries them again."
        variant={dlqCount > 0 ? 'primary' : 'default'}
      />
    </MetricStrip>
  )
}
