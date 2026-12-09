/**
 * FILE: apps/admin/src/components/screens/ScreensGroupSection.tsx
 * PURPOSE: One Screens overview group. It is a closed details on first load.
 *          A scored group uses a tall tile once opened. A group with no score
 *          uses a small tile, so opening it does not fill the page with pictures.
 *
 * DEPENDENCIES: ScoreBadge, IconChevronRight, screensOverview (groupNote).
 * USAGE: ScreensGrid renders one section per status group.
 */

import type { ReactNode } from 'react'
import { ScoreBadge } from '../ui'
import { IconChevronRight } from '../icons'
import { DOT_TONE } from '../../lib/chipTone'
import { groupNote, type OverviewScreen, type ScreenGroup, type ScreenLayout } from '../../lib/screensOverview'

export function ScreensGroupSection<T extends OverviewScreen>({
  group: g,
  open,
  onChoose,
  layout,
  gridClass,
  focusKey,
  onFocus,
  renderTile,
  caption,
  action,
}: {
  group: ScreenGroup<T>
  open: boolean
  onChoose: () => void
  layout: ScreenLayout
  gridClass: string
  focusKey: string | null
  onFocus: (key: string | null) => void
  renderTile: (screen: T) => ReactNode
  caption: (screen: T) => string
  action: ReactNode
}) {
  const heading = (
    <span className="text-base font-semibold text-fg">
      {g.label}
      <span className="ml-2 text-sm font-normal text-fg-muted">{g.count}</span>
    </span>
  )
  // Tiles or List decides every group. A group with no score uses a small tile, never the tall picture.
  const picture = layout === 'tiles' && !g.collapsed
  const compact = layout === 'tiles' && g.collapsed
  const body = (
    <ul
      data-layout={layout}
      className={picture ? `grid gap-4 ${gridClass}` : compact ? 'grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5' : 'flex flex-col divide-y divide-edge-subtle'}
    >
      {g.items.map((s) => (
        <li key={s.key} className="min-w-0">
          {picture ? (
            renderTile(s)
          ) : compact ? (
            <button
              type="button"
              data-tile="compact"
              onClick={() => onFocus(s.key === focusKey ? null : s.key)}
              aria-pressed={s.key === focusKey}
              className="flex w-full min-w-0 flex-col items-start gap-0.5 py-1.5 text-left"
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${DOT_TONE[g.tone]}`} />
                <span className="truncate text-sm font-semibold text-fg">{s.label}</span>
              </span>
              <span className="truncate text-xs text-fg-muted">{caption(s)}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onFocus(s.key === focusKey ? null : s.key)}
              aria-pressed={s.key === focusKey}
              className="flex w-full items-center gap-2 py-1.5 text-left pointer-coarse:min-h-11"
            >
              {/* The score badge carries its own dot: one dot per row. */}
              {s.row && !s.row.sameAs ? <ScoreBadge score={s.row.overall} /> : <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${DOT_TONE[g.tone]}`} />}
              <span className="truncate text-sm font-semibold text-fg">{s.label}</span>
              <span className="truncate text-xs text-fg-muted">{caption(s)}</span>
            </button>
          )}
        </li>
      ))}
    </ul>
  )
  // Why the group has no score, and its one action, sit under the header whether it is open or closed.
  const note = groupNote(g.id)
  const extra =
    note || action ? (
      <div className="mt-1 flex flex-col items-start gap-1.5" data-testid={`screens-group-extra-${g.id}`}>
        {note ? <p className="max-w-reading text-xs text-fg-muted">{note}</p> : null}
        {action}
      </div>
    ) : null
  return (
    <div>
      <details className="group text-sm" open={open} data-testid={`screens-group-section-${g.id}`}>
        <summary
          className="inline-flex min-h-8 cursor-pointer list-none items-center gap-1.5 max-sm:min-h-10 [&::-webkit-details-marker]:hidden"
          onClick={(e) => {
            e.preventDefault()
            onChoose()
          }}
        >
          {/* inline-flex drops the browser's triangle: without this a closed group reads as an empty heading. */}
          <IconChevronRight size={14} className="shrink-0 text-fg-muted motion-safe:transition-transform group-open:rotate-90" />
          {heading}
        </summary>
        {open ? extra : null}
        <div className="mt-2">{body}</div>
      </details>
      {open ? null : extra}
    </div>
  )
}
