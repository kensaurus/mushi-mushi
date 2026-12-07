/**
 * FILE: apps/admin/src/components/screens/ScreensGrid.tsx
 * PURPOSE: The Screens overview grid: status groups, worst score first, chips
 *          that filter, and a list of rows instead of tall tiles.
 */

import { useState, type ReactNode } from 'react'
import { ScoreBadge, SegmentedControl } from '../ui'
import { DOT_TONE } from '../../lib/chipTone'
import { groupHolds, overviewGroups, type OverviewScreen, type ScreenGroup, type ScreenLayout, type ScreenSort } from '../../lib/screensOverview'

const SORTS: Array<{ id: ScreenSort; label: string }> = [
  { id: 'worst', label: 'Worst first' },
  { id: 'name', label: 'Name' },
  { id: 'area', label: 'Area' },
]

export function ScreensGrid<T extends OverviewScreen>({
  screens,
  focusKey,
  focusFinding,
  gridClass,
  onFocus,
  renderTile,
  caption,
}: {
  screens: T[]
  focusKey: string | null
  focusFinding: string | null
  gridClass: string
  onFocus: (key: string | null) => void
  renderTile: (screen: T) => ReactNode
  caption: (screen: T) => string
}) {
  const [sort, setSort] = useState<ScreenSort>('worst')
  const [layout, setLayout] = useState<ScreenLayout>('tiles')
  const [filter, setFilter] = useState<string | null>(null)
  const [opened, setOpened] = useState<Record<string, boolean>>({})
  const chips = overviewGroups(screens, sort)
  // Scoring the last screen of a filtered group removes the chip. Drop the filter or the grid stays empty.
  if (filter && !chips.some((g) => g.id === filter)) setFilter(null)
  const groups = chips.filter((g) => filter == null || g.id === filter)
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
              {g.id === 'unscored' ? null : <span className="tabular-nums text-fg-muted">{g.count}</span>}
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
        <select aria-label="Sort screens" className="min-h-8 rounded-md border border-edge bg-surface-raised px-2 text-sm text-fg" value={sort} onChange={(e) => setSort(e.target.value as ScreenSort)}>
          {SORTS.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>
      </div>
      {groups.map((g) => (
        <GroupSection
          key={g.id}
          group={g}
          open={filter === g.id || groupHolds(g.items, focusKey, focusFinding) || opened[g.id] === true || !g.collapsed}
          onToggle={(open) => setOpened((m) => ({ ...m, [g.id]: open }))}
          layout={layout}
          gridClass={gridClass}
          focusKey={focusKey}
          onFocus={onFocus}
          renderTile={renderTile}
          caption={caption}
        />
      ))}
    </div>
  )
}

function GroupSection<T extends OverviewScreen>({
  group: g,
  open,
  onToggle,
  layout,
  gridClass,
  focusKey,
  onFocus,
  renderTile,
  caption,
}: {
  group: ScreenGroup<T>
  open: boolean
  onToggle: (open: boolean) => void
  layout: ScreenLayout
  gridClass: string
  focusKey: string | null
  onFocus: (key: string | null) => void
  renderTile: (screen: T) => ReactNode
  caption: (screen: T) => string
}) {
  const heading = (
    <span className="text-base font-semibold text-fg">
      {g.label}
      {g.id === 'unscored' ? null : <span className="ml-2 text-sm font-normal text-fg-muted">{g.count}</span>}
    </span>
  )
  const body = (
    <ul data-layout={layout} className={layout === 'list' || g.collapsed ? 'flex flex-col divide-y divide-edge-subtle' : `grid gap-4 ${gridClass}`}>
      {g.items.map((s) => (
        <li key={s.key} className="min-w-0">
          {layout === 'tiles' && !g.collapsed ? (
            renderTile(s)
          ) : (
            <button type="button" onClick={() => onFocus(s.key === focusKey ? null : s.key)} aria-pressed={s.key === focusKey} className="flex w-full items-center gap-2 py-1.5 text-left">
              <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${DOT_TONE[g.tone]}`} />
              {s.row && !s.row.sameAs ? <ScoreBadge score={s.row.overall} /> : null}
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
  return (
    <details className="text-sm" open={open} onToggle={(e) => onToggle((e.target as HTMLDetailsElement).open)}>
      <summary className="inline-flex min-h-8 cursor-pointer items-center max-sm:min-h-10">{heading}</summary>
      <div className="mt-2">{body}</div>
    </details>
  )
}
