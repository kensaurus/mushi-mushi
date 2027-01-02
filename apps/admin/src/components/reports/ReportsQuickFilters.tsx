/**
 * FILE: apps/admin/src/components/reports/ReportsQuickFilters.tsx
 * PURPOSE: Where the bugs stand (one tab per state, each with its picture, in the top bar) and how bad they
 *          are (one filled part per severity, over the list; ADR 0169). Every number is a filter and counts the rows its click lists: they come
 *          from the list's own answer (`facets=1`), so they follow every other filter too.
 *
 *          New and Classified are parts of Open, so they are not tabs beside it: they sit under More,
 *          and a link to one shows as a removable filter. Reopened is a part of Open too, and has its
 *          tab, next to Open, whenever a bug came back.
 */

import { Btn, SegmentedControl } from '../ui'
import { pausedWords } from '../ui/layout'
import { usePageData } from '../../lib/usePageData'
import { asUserRetry } from '../../lib/userRetry'
import { OPEN_PARTS, SEVERITY_CHIPS, STATUS_CHIPS, chipStats, openChipNote, severityChipScope, statusChipCount, statusChipShown, type ReportListFacets, type ReportStatusStats } from '../../lib/reportsListFilters'
import { StateMark } from '../bug/StateMark'
import { SeverityMark } from '../signal/SeverityMark'
import { DONE_STATUS_HINT } from '../../lib/doneWords'
import { severityLook } from '../../lib/severityTraffic'
import type { BugPlace } from '../../lib/bugLook'

interface Props {
  status: string
  severity: string
  /** The From filter and the days filter, which change what the tabs count. */
  source?: string
  days?: string
  /** `enumeration` counts every app (All apps). */
  scope?: 'enumeration' | 'project'
  onSetFilter: (key: string, value: string) => void
  /** Counts from the list: undefined while it loads, null when an older API sent none. */
  facets?: ReportListFacets | null
  /** The list could not be read, so nobody knows the numbers. Reads it again. */
  onRetry?: (() => void) | null
  /** Live updates stopped, and when the list was last read. A narrow strip says it here: the freshness words have no room, and a phone has no hover. */
  paused?: { at: string | null } | null
  /** `views`: only the tabs. `counts`: only the numbers. Without it, both on one line. */
  part?: 'views' | 'counts'
}

/** "All" needs an id of its own: an empty one is the tab strip's "none". */
const ALL = 'all'

/** The tabs whose number has a period on Home. */
const ALL_TIME: readonly string[] = ['fixed', 'verified']

/** The picture of each tab; All has none. */
const TAB_PLACE: Readonly<Record<string, BugPlace>> = { open: 'no_cause', reopened: 'new', fixing: 'fixing', fixed: 'live', verified: 'confirmed', dismissed: 'closed' }

/** The tabs shown until the counts come: the ones most lists have, so they do not jump. */
const LOADING_TABS = ['open', 'reopened', 'fixing', '']
/** Open, then what came back, then the way to done; All closes the row. */
const tabRank = (value: string) => (value === 'open' ? 0 : value === 'reopened' ? 1 : value === '' ? 3 : 2)

export function ReportsQuickFilters({ status, severity, source = '', days = '', scope = 'project', onSetFilter, facets, onRetry = null, paused = null, part }: Props) {
  // Only an API that sends no facets is asked for the app's totals.
  const { data: fallback, error: fallbackError, reload: readFallback } = usePageData<ReportStatusStats>(facets === null ? '/v1/admin/stats' : null, { scope, deps: [scope] })
  const stats = chipStats(facets, fallback)
  const loading = facets === undefined
  // A number that could not be read is not "still loading", and never 0 (ADR 0163 §9).
  const retry = stats ? null : onRetry ?? (fallbackError ? readFallback : null)
  const tab = OPEN_PARTS.includes(status) ? 'open' : status || ALL
  const inOrder = [...STATUS_CHIPS].sort((a, b) => tabRank(a.value) - tabRank(b.value))
  const sev = severityChipScope(status, stats)
  // The bugs in the pictures wear the worst colour that is open.
  const worst = SEVERITY_CHIPS.find(({ value }) => (sev.counts[value] ?? 0) > 0)?.value
  const tabs = inOrder.filter((b) => !OPEN_PARTS.includes(b.value) && (loading ? LOADING_TABS.includes(b.value) || status === b.value : statusChipShown(b.value, status === b.value, stats))).map((b) => ({
    id: b.value || ALL,
    // Home counts the same two words over 30 days: "3 Confirmed" here stood beside "0 confirmed" there.
    label: ALL_TIME.includes(b.value) && !days ? `${b.label}, all time` : b.label,
    icon: Object.hasOwn(TAB_PLACE, b.value) ? <StateMark place={TAB_PLACE[b.value]!} severity={worst} className="h-5 w-11.5" /> : undefined,
    count: stats ? statusChipCount(b.value, stats).toLocaleString('en-US') : retry ? undefined : '…',
    hint: b.value === 'open' ? (openChipNote(facets, status, source) ?? 'Bugs waiting for a decision') : b.hint,
  }))

  // Many rows of Live say Closed or Merged, and All is more than the other tabs together (BL-458). A phone shows no hint (ADR 0139 §3, 0169).
  const means = tab === 'fixed' ? DONE_STATUS_HINT.fixed : tab === ALL && !source && (facets?.bySourceKind?.update ?? 0) > 0 ? 'All also counts library updates. Open does not.' : null

  return (
    <div className={`flex min-w-0 flex-wrap items-stretch gap-y-1 ${part === 'views' ? 'grow' : 'sm:flex-nowrap'}`}>
      {part === 'counts' ? null : <SegmentedControl value={tab} options={tabs} onChange={(id) => onSetFilter('status', id === ALL ? '' : id)} ariaLabel="Bugs by state" appearance="tabs" className="ground-tabs min-w-0 max-sm:basis-full" />}
      {part === 'counts' || !means ? null : <p className="min-w-0 grow basis-60 self-center px-3 text-xs leading-4 text-fg max-sm:basis-full max-sm:px-0 max-sm:pb-1.5 max-sm:text-sm" data-testid="reports-tab-means">{means}</p>}
      {part === 'views' ? null : retry ? (
        <p className="flex min-h-9 min-w-0 flex-1 items-center gap-2 bg-surface-overlay px-3 text-sm text-fg" data-testid="reports-counts-unknown">
          How many bugs: not known
          <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={() => asUserRetry(retry)}>Retry</Btn>
        </p>
      ) : <div className="sev-strip" role="group" aria-label={sev.label === 'Open:' ? 'Open bugs by severity' : 'Bugs of any status, by severity'} data-picked={severity || undefined} data-testid="reports-severity-counts">
        {/* On a tab other than Open these count closed bugs too; without the words "200 high" stands beside "Fixing 12". */}
        {!stats || sev.label === 'Open:' ? null : <span className="sev-strip-label">{sev.label}</span>}
        {SEVERITY_CHIPS.map(({ value, label }) => {
          const n = sev.counts[value] ?? 0
          const active = severity === value
          // A severity nobody has is not worth a number, unless the list is filtered to it.
          if (stats && n === 0 && !active) return null
          const look = severityLook(value)
          return (
            <button
              key={value}
              type="button"
              aria-pressed={active}
              title={active ? 'Show every severity' : `Show only ${label.toLowerCase()}`}
              onClick={() => onSetFilter('severity', active ? '' : value)}
              // As wide as its share, and never narrower than its words.
              style={{ flexGrow: stats ? n : 1 }}
              className={`${look.bg} ${look.on}`}
            >
              <SeverityMark severity={value} flat className="size-3.25" />
              <span className="ground-figure">{stats ? n.toLocaleString('en-US') : '…'}</span>
              {/* The totals of every status have no room for their words on a phone; the shape says it. */}
              <span className={sev.label === 'Open:' ? '' : 'max-sm:sr-only'}>{label.toLowerCase()}</span>
            </button>
          )
        })}
      </div>}
      {/* Seen only: the freshness mark in the header tells a screen reader the same. On a phone that mark is behind
          "…", which gets its dot once the numbers are old; here the note would push Filters to a line of its own. */}
      {paused && part !== 'views' ? (
        <span aria-hidden="true" data-testid="reports-not-live" className="ml-auto inline-flex shrink-0 items-center gap-1.5 bg-surface-raised px-3 text-xs whitespace-nowrap text-fg-secondary max-lg:hidden @6xl:hidden">
          <span className="h-1.5 w-1.5 rounded-full bg-fg-faint" />
          {pausedWords(paused.at)}
        </span>
      ) : null}
    </div>
  )
}
