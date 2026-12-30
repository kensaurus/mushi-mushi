/**
 * FILE: apps/admin/src/components/graph/GroupPlaces.tsx
 * PURPOSE: Where one group of bugs shows: the group, and a line to each part and page of the app its
 *          reports name, with how many name it. It is a list with lines, drawn like the map, so what a
 *          person sees is also what a screen reader reads.
 */

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { pluralizeWithCount } from '../../lib/format'
import { placeName } from '../../lib/placeName'
import { componentReportsHref } from '../../lib/reportsListFilters'
import type { GroupPlace } from '../../lib/bugGroups'
import { IconGraph } from '../icons'
import { PLACE_WORD, PlaceSign } from './PlaceSign'

/** Rows are one height, so a line can be drawn to each without measuring. */
const ROW = 32
const SHOWN = 5

export function GroupPlaces({ places, members }: { places: readonly GroupPlace[]; members: number }) {
  const [all, setAll] = useState(false)
  // One more than fits is drawn too: "Show 1 more" would take its room.
  const shown = all || places.length <= SHOWN + 1 ? places : places.slice(0, SHOWN)
  const height = Math.max(shown.length, 2) * ROW
  const top = (height - shown.length * ROW) / 2
  return (
    <div className="min-w-0" data-testid="group-places">
      {/* mushi-mushi-allowlist: the lines need a gutter of a fixed width */}
      <div className="grid grid-cols-[auto_2.25rem_minmax(0,1fr)] items-center">
        <span className="inline-flex flex-col items-center gap-0.5 rounded-md border border-edge bg-surface-raised px-2.5 py-1.5 text-sm font-semibold whitespace-nowrap text-fg">
          <IconGraph size={16} className="text-accent-foreground" />
          {pluralizeWithCount(members, 'report')}
        </span>
        <svg aria-hidden="true" viewBox={`0 0 36 ${height}`} className="w-full text-fg-muted" style={{ height }}>
          {shown.map((p, i) => {
            const y = top + ROW * (i + 0.5)
            return <path key={p.kind + p.name} d={`M0 ${height / 2} C18 ${height / 2} 14 ${y} 32 ${y}`} fill="none" stroke="currentColor" strokeWidth={1.5} />
          })}
        </svg>
        <ul aria-label="Parts and pages of the app" className="min-w-0">
          {shown.map((p) => <li key={p.kind + p.name} className="flex min-w-0 items-center" style={{ height: ROW }}><Place place={p} /></li>)}
        </ul>
      </div>
      {places.length > SHOWN + 1 ? (
        <button type="button" onClick={() => setAll((v) => !v)} aria-expanded={all} className="inline-flex min-h-8 items-center rounded-xs text-sm font-medium text-accent-foreground hover:underline max-sm:min-h-10">
          {all ? 'Show fewer' : `Show ${places.length - shown.length} more`}
        </button>
      ) : null}
    </div>
  )
}

function Place({ place: p }: { place: GroupPlace }) {
  const { short } = placeName(p.name)
  return (
    <span className="inline-flex max-w-full min-w-0 items-center gap-1.5 text-sm" title={`${p.name}, named by ${pluralizeWithCount(p.reports, 'report')}`}>
      <PlaceSign kind={p.kind} />
      <span className="sr-only">{PLACE_WORD[p.kind]}</span>
      {p.kind === 'part'
        ? <Link to={componentReportsHref(p.name)} className="min-w-0 truncate rounded-xs font-medium text-accent-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60">{short}</Link>
        : <span className="min-w-0 truncate font-medium text-fg">{short}</span>}
      {p.reports > 1 ? <span className="shrink-0 tabular-nums text-fg-secondary">× {p.reports}</span> : null}
    </span>
  )
}
