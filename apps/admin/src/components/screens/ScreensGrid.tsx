/**
 * FILE: apps/admin/src/components/screens/ScreensGrid.tsx
 * PURPOSE: The Screens overview grid: status groups, worst score first, chips
 *          that filter, and Tiles or List for every group. A chip opens its
 *          group without saving that as the person's choice. Screens with no
 *          score use a small tile, so opening Not scored does not bring back
 *          the tall pictures.
 */

import { useEffect, useState, type ReactNode } from 'react'
import { ScoreBadge, SegmentedControl, SelectField } from '../ui'
import { IconChevronRight } from '../icons'
import { DOT_TONE } from '../../lib/chipTone'
import { groupHolds, groupNote, overviewGroups, type OverviewScreen, type ScreenGroup, type ScreenGroupId, type ScreenLayout, type ScreenSort } from '../../lib/screensOverview'

const SORTS: Array<{ id: ScreenSort; label: string }> = [
  { id: 'worst', label: 'Worst first' },
  { id: 'name', label: 'By name' },
  { id: 'area', label: 'By area' },
]

export function ScreensGrid<T extends OverviewScreen>({
  screens,
  focusKey,
  focusFinding,
  gridClass,
  onFocus,
  renderTile,
  caption,
  groupAction,
}: {
  screens: T[]
  focusKey: string | null
  focusFinding: string | null
  gridClass: string
  onFocus: (key: string | null) => void
  renderTile: (screen: T) => ReactNode
  caption: (screen: T) => string
  /** The one action under a closed group's header: Score the rest (Not scored), Score them anyway (launch). */
  groupAction?: (id: ScreenGroupId) => ReactNode
}) {
  const [sort, setSort] = useState<ScreenSort>('worst')
  const [layout, setLayout] = useState<ScreenLayout>('tiles')
  const [filter, setFilter] = useState<string | null>(null)
  // Open or closed only when the person toggles the group. A chip does not write this.
  const [opened, setOpened] = useState<Record<string, boolean>>({})
  const chips = overviewGroups(screens, sort)
  // Scoring the last screen of a filtered group removes the chip. Drop the filter or the grid stays empty.
  if (filter && !chips.some((g) => g.id === filter)) setFilter(null)
  const groups = chips.filter((g) => filter == null || g.id === filter)
  const shown = filter == null ? null : groups.flatMap((g) => g.items.map((s) => s.key)).join('\0')
  useEffect(() => {
    if (shown == null || !focusKey) return
    if (!shown.split('\0').includes(focusKey)) onFocus(null)
  }, [shown, focusKey, onFocus])
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Screen groups">
          {chips.map((g) => (
            <button
              key={g.id}
              type="button"
              aria-pressed={filter === g.id}
              data-testid={`screens-group-${g.id}`}
              onClick={() => setFilter((f) => (f === g.id ? null : g.id))}
              className="inline-flex min-h-8 items-center gap-1.5 rounded-full border border-edge-subtle bg-surface-raised px-2.5 text-sm text-fg hover:bg-surface-overlay max-sm:min-h-10"
            >
              <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${DOT_TONE[g.tone]}`} />
              {g.label}
              <span className="tabular-nums text-fg-muted">{g.count}</span>
            </button>
          ))}
        </div>
        <SegmentedControl<ScreenLayout>
          ariaLabel="Screen layout"
          size="sm"
          value={layout}
          options={[
            { id: 'tiles', label: 'Tiles' },
            { id: 'list', label: 'List' },
          ]}
          onChange={setLayout}
        />
        <div className="w-36 shrink-0">
          <SelectField aria-label="Sort screens" value={sort} onChange={(e) => setSort(e.target.value as ScreenSort)}>
            {SORTS.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </SelectField>
        </div>
      </div>
      {groups.map((g) => (
        <GroupSection
          key={g.id}
          group={g}
          open={filter === g.id || groupHolds(g.items, focusKey, focusFinding) || opened[g.id] === true || !g.collapsed}
          onChoose={() => {
            // A filter, or the open screen, holds the group open. That is not a choice to keep.
            if (filter === g.id || groupHolds(g.items, focusKey, focusFinding)) return
            setOpened((m) => ({ ...m, [g.id]: m[g.id] !== true }))
          }}
          layout={layout}
          gridClass={gridClass}
          focusKey={focusKey}
          onFocus={onFocus}
          renderTile={renderTile}
          caption={caption}
          action={groupAction?.(g.id) ?? null}
        />
      ))}
    </div>
  )
}

function GroupSection<T extends OverviewScreen>({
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
  if (!g.collapsed) {
    return (
      <section aria-label={g.label}>
        <h2 className="mb-3">{heading}</h2>
        {body}
      </section>
    )
  }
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
