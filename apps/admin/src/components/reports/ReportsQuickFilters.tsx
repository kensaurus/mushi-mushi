/**
 * FILE: apps/admin/src/components/reports/ReportsQuickFilters.tsx
 * PURPOSE: Linear-style quick-filter chip rail above the reports table.
 *          Shows per-status counts pulled from /v1/admin/stats and keeps
 *          them fresh via realtime so the "New 12" chip reflects what's
 *          actually sitting in the inbox right now, not what it looked
 *          like when the user first loaded the page.
 *
 *          Design intent:
 *            - Discoverability: users shouldn't need to open a <Select>
 *              to see how big the "new" bucket is.
 *            - One-click triage pivot: every chip is a toggle — click to
 *              filter, click again to clear.
 *            - Quiet when empty: a status bucket with 0 reports hides
 *              (All, Open and the active chip always show).
 *            - Narrow viewports: status and severity are separate groups
 *              stacked in a column. The divider lives in the severity
 *              group and only shows from the sm breakpoint, so a wrap
 *              cannot leave it alone at the start of the next line.
 */

import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { apiFetch } from '../../lib/supabase'
import { useActiveProjectSignal } from '../../lib/activeProject'
import { useRealtimeReload } from '../../lib/realtime'
import { useFocusRefresh } from '../../lib/useFocusRefresh'
import { FilterChip } from '../ui'
import { FilterChipCell, FilterChipRail } from '../FilterChipRail'
import { SEVERITY_CHIPS, STATUS_CHIPS, chipStats, severityChipScope, statusChipCount, statusChipShown, type ReportStatusStats } from '../../lib/reportsListFilters'

type StatsResponse = ReportStatusStats

interface Props {
  status: string
  severity: string
  /** `enumeration` counts every app (All apps). Default is the pinned app. */
  scope?: 'enumeration' | 'project'
  onSetFilter: (key: string, value: string) => void
  /**
   * Inside the filter bar's one row (owner, 2026-11-18: two filter rows became
   * one): no sticky box of its own, and the chip groups flow inline.
   */
  inline?: boolean
  /** Counts from the list itself (`facets=1`): they follow every filter. Absent or null: /v1/admin/stats. */
  facets?: ReportStatusStats | null
  /** A short line after the chips ("12 shown", "2 test reports hidden"). */
  note?: ReactNode
}


export function ReportsQuickFilters({ status, severity, scope = 'project', onSetFilter, inline = false, facets, note }: Props) {
  const [fetched, setStats] = useState<StatsResponse | null>(null)
  const stats = chipStats(facets, fetched)
  const activeProjectSignal = useActiveProjectSignal()

  const load = useCallback(async () => {
    const res = await apiFetch<StatsResponse>('/v1/admin/stats', { scope })
    if (res.ok && res.data) setStats(res.data)
  }, [activeProjectSignal, scope])

  useEffect(() => {
    setStats(null)
  }, [scope])

  useEffect(() => {
    void load()
  }, [load])

  // useActiveProjectSignal is the open app's id ('' when none), with no router needed.
  // One app's reports, at most every 5-15 s (MB-089); across all apps, on focus and every minute.
  const oneApp = scope === 'project' && !!activeProjectSignal
  useRealtimeReload(['reports'], load, { debounceMs: 5000, maxWaitMs: 15_000, projectId: activeProjectSignal || null, enabled: oneApp })
  useFocusRefresh(load, { enabled: !oneApp, intervalMs: 60_000 })

  const sevScope = severityChipScope(status, stats)

  return (
    <div
      className={
        inline
          ? 'flex min-w-0 flex-wrap items-center gap-1.5'
          : 'sticky top-0 z-10 -mx-1 mb-2 flex flex-col gap-1.5 rounded-sm border border-edge-subtle/60 bg-surface/95 px-2 py-2 backdrop-blur-sm sm:flex-row sm:items-center'
      }
      role="toolbar"
      aria-label="Quick filters"
    >
      <FilterChipRail trackId="reports-status" aria-label="Status filters">
        {STATUS_CHIPS.map((b) => {
          const count = stats ? statusChipCount(b.value, stats) : 0
          if (!statusChipShown(b.value, status === b.value, stats)) return null
          return (
            <FilterChipCell key={b.value || 'all'} active={status === b.value}>
              <FilterChip
                label={b.label}
                count={stats ? count : null}
                active={status === b.value}
                // Clicking the active chip goes back to the default list (Open).
                onClick={() => onSetFilter('status', status === b.value ? 'open' : b.value)}
                tone={b.tone}
                hint={
                  b.value === ''
                    ? 'Show every report regardless of status'
                    : b.value === 'open'
                      ? 'Show every report still waiting on a decision — anything not being fixed, done or dismissed'
                      : (b.hint ?? `Show reports with status "${b.value}"`)
                }
              />
            </FilterChipCell>
          )
        })}
      </FilterChipRail>
      <div className="flex flex-wrap items-center gap-1.5 sm:shrink-0" role="group" aria-label="Severity filters">
        <span aria-hidden className="mx-1 hidden h-4 w-px shrink-0 bg-edge/60 sm:inline-block" />
        {/* Under Open they count open bugs, the rows a click lists; otherwise every
            status, fixed ones too, and the word says so (severityChipScope). */}
        <span className="text-2xs font-medium text-fg-muted">{sevScope.label}</span>
        {SEVERITY_CHIPS.map((b) => (
          <FilterChip
            key={b.value}
            label={b.label}
            count={stats ? (sevScope.counts[b.value] ?? 0) : null}
            active={severity === b.value}
            onClick={() => onSetFilter('severity', severity === b.value ? '' : b.value)}
            tone={b.tone}
            hint={sevScope.label === 'Open:' ? `Filter to open ${b.value}-severity bugs` : `Filter to ${b.value}-severity reports, open or closed`}
          />
        ))}
      </div>
      {note}
    </div>
  )
}
