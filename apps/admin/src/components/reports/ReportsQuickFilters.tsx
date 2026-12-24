/**
 * FILE: apps/admin/src/components/reports/ReportsQuickFilters.tsx
 * PURPOSE: The first line of Bugs: where the bugs stand (one tab per state) and how bad they are (one
 *          number per severity). Every number is a filter and counts the rows its click lists: they come
 *          from the list's own answer (`facets=1`), so they follow every other filter too.
 *
 *          New and Classified are parts of Open, so they are not tabs beside it: they sit under More,
 *          and a link to one shows as a removable filter. Reopened is a part of Open too, and has its
 *          tab, next to Open, whenever a bug came back.
 */

import { SegmentedControl } from '../ui'
import { usePageData } from '../../lib/usePageData'
import { GLYPH_TONE, severityTone } from '../../lib/chipTone'
import { OPEN_PARTS, SEVERITY_CHIPS, STATUS_CHIPS, chipStats, openChipNote, severityChipScope, statusChipCount, statusChipShown, type ReportListFacets, type ReportStatusStats } from '../../lib/reportsListFilters'
import { Sign } from '../signal/Sign'

interface Props {
  status: string
  severity: string
  /** `enumeration` counts every app (All apps). */
  scope?: 'enumeration' | 'project'
  onSetFilter: (key: string, value: string) => void
  /** Counts from the list: undefined while it loads, null when an older API sent none. */
  facets?: ReportListFacets | null
  /** Live updates stopped. A narrow strip says it here: the freshness words have no room, and a phone has no hover. */
  notLive?: boolean
  /** On a phone the tabs are the page's views and the counts stand with the filters, over the list. */
  part?: 'views' | 'counts'
}

/** "All" needs an id of its own: an empty one is the tab strip's "none". */
const ALL = 'all'

/** Open, then what came back, then the way to done; All closes the row. */
const tabRank = (value: string) => (value === 'open' ? 0 : value === 'reopened' ? 1 : value === '' ? 3 : 2)

export function ReportsQuickFilters({ status, severity, scope = 'project', onSetFilter, facets, notLive = false, part }: Props) {
  // Only an API that sends no facets is asked for the app's totals.
  const { data: fallback } = usePageData<ReportStatusStats>(facets === null ? '/v1/admin/stats' : null, { scope, deps: [scope] })
  const stats = chipStats(facets, fallback)
  const tab = OPEN_PARTS.includes(status) ? 'open' : status || ALL
  const inOrder = [...STATUS_CHIPS].sort((a, b) => tabRank(a.value) - tabRank(b.value))
  const tabs = inOrder.filter((b) => !OPEN_PARTS.includes(b.value) && statusChipShown(b.value, status === b.value, stats)).map((b) => ({
    id: b.value || ALL,
    label: b.label,
    count: stats ? statusChipCount(b.value, stats).toLocaleString('en-US') : '…',
    hint: b.value === 'open' ? (openChipNote(facets) ?? 'Bugs waiting for a decision') : b.hint,
  }))
  const sev = severityChipScope(status, stats)

  return (
    <div className="flex min-w-0 flex-wrap items-stretch gap-y-1 sm:flex-nowrap">
      {part === 'counts' ? null : <SegmentedControl value={tab} options={tabs} onChange={(id) => onSetFilter('status', id === ALL ? '' : id)} ariaLabel="Bugs by state" appearance="tabs" className="min-w-0 flex-1 max-sm:basis-full [&_[role=tablist]]:border-b-0! [&_[role=tab]]:mb-0!" />}
      {part === 'views' ? null : <div className="flex shrink-0 items-center gap-x-1 max-sm:-ml-1.5" role="group" aria-label={sev.label === 'Open:' ? 'Open bugs by severity' : 'Bugs of any status, by severity'} data-testid="reports-severity-counts">
        {sev.label === 'Open:' ? null : <span className="px-1 text-2xs text-fg-muted @max-[96rem]:sr-only">{sev.label}</span>}
        {SEVERITY_CHIPS.map(({ value, label }) => {
          const n = sev.counts[value] ?? 0
          const active = severity === value
          // A severity nobody has is not worth a number, unless the list is filtered to it.
          if (stats && n === 0 && !active) return null
          const s = severityTone(value)
          return (
            <button
              key={value}
              type="button"
              aria-pressed={active}
              title={active ? 'Show every severity' : `Show only ${label.toLowerCase()}`}
              onClick={() => onSetFilter('severity', active ? '' : value)}
              className={`inline-flex min-h-8 items-center gap-1.5 rounded-md px-2 text-sm whitespace-nowrap text-fg-secondary hover:bg-surface-overlay focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 max-sm:min-h-10 ${active ? 'bg-accent-muted text-fg' : ''}`}
            >
              <Sign char={s.glyph} className={GLYPH_TONE[s.tone]} />
              <span className="font-semibold tabular-nums text-fg">{stats ? n.toLocaleString('en-US') : '…'}</span>
              {/* The word gives way first on a narrow strip; the mark, the number and the hover stay. */}
              <span className="@max-[96rem]:sr-only">{label.toLowerCase()}</span>
            </button>
          )
        })}
      </div>}
      {/* Seen only: the freshness mark in the header tells a screen reader the same. */}
      {notLive && part !== 'views' ? (
        <span aria-hidden="true" data-testid="reports-not-live" className="ml-auto inline-flex shrink-0 items-center gap-1.5 pl-2 text-xs font-medium whitespace-nowrap text-danger-foreground @6xl:hidden">
          <span className="h-1.5 w-1.5 rounded-full bg-danger" />
          Not live
        </span>
      ) : null}
    </div>
  )
}
