/**
 * FILE: apps/admin/src/components/screens/ScreensGrid.tsx
 * PURPOSE: The Screens overview grid: status groups, worst score first, chips
 *          that filter, and Tiles or List for every group. Every group is a
 *          closed details on first load (a scored group used to be an open
 *          section, so a full check was a stack of pictures). A chip opens
 *          its group without saving that as the person's choice. A scored
 *          group's heading link, or a hash to that heading, opens the group
 *          and scrolls to it. A filter, an open screen, or a selected finding
 *          holds the group open and says how to close it. Screens with no
 *          score use a small tile, so opening Not scored does not bring back
 *          the tall pictures.
 */

import { useEffect, useState, type ReactNode } from 'react'
import { SegmentedControl, SelectField } from '../ui'
import { StatusGlyph } from '../signal/StatusGlyph'
import { groupHeldNote, groupHolds, groupSign, overviewGroups, screenGroupHeadingId, screenGroupIdFromHash, type OverviewScreen, type ScreenGroupId, type ScreenLayout, type ScreenSort } from '../../lib/screensOverview'
import { ScreensGroupSection } from './ScreensGroupSection'

const SORTS: Array<{ id: ScreenSort; label: string }> = [
  { id: 'worst', label: 'Worst first' },
  { id: 'name', label: 'By name' },
  { id: 'area', label: 'By area' },
]

/** Scroll the scored group's heading into view. The heading sits at the top of the group. */
function scrollScreenGroup(id: ScreenGroupId) {
  const el = document.getElementById(screenGroupHeadingId(id))
  if (!el) return
  const reduce = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' })
}

export function ScreensGrid<T extends OverviewScreen & { url?: string | null }>({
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
  // Picking a filter that hides the open screen closes it. A new score that moves the open screen to
  // another group does not: the person is still reading it.
  const pickFilter = (id: ScreenGroupId) => {
    const next = filter === id ? null : id
    setFilter(next)
    if (next && focusKey && !chips.find((g) => g.id === next)?.items.some((s) => s.key === focusKey)) onFocus(null)
  }
  // A heading link writes the hash. Loading with it, or changing it, opens that group and scrolls to
  // its heading. Closing the group afterwards stays closed until the hash changes again.
  useEffect(() => {
    const apply = () => {
      const id = screenGroupIdFromHash(window.location.hash)
      if (!id) return
      setOpened((m) => (m[id] === true ? m : { ...m, [id]: true }))
      scrollScreenGroup(id)
    }
    apply()
    window.addEventListener('hashchange', apply)
    window.addEventListener('popstate', apply)
    return () => {
      window.removeEventListener('hashchange', apply)
      window.removeEventListener('popstate', apply)
    }
  }, [])
  const openFromHeading = (id: ScreenGroupId) => {
    setOpened((m) => ({ ...m, [id]: true }))
    const hash = `#${screenGroupHeadingId(id)}`
    if (window.location.hash !== hash) window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}${hash}`)
    scrollScreenGroup(id)
  }
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto text-sm font-semibold text-fg">
          Every screen <span className="font-normal tabular-nums text-fg-muted">{screens.length}</span>
        </h2>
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
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Screen groups">
        {chips.map((g) => (
          <button
            key={g.id}
            type="button"
            aria-pressed={filter === g.id}
            data-testid={`screens-group-${g.id}`}
            onClick={() => pickFilter(g.id)}
            className="inline-flex min-h-8 items-center gap-1.5 rounded-full border border-edge-subtle bg-surface-raised px-2.5 text-sm text-fg hover:bg-surface-overlay max-sm:min-h-10"
          >
            <StatusGlyph tone={groupSign(g.tone)} />
            {g.label}
            <span className="tabular-nums text-fg-muted">{g.count}</span>
          </button>
        ))}
      </div>
      {groups.map((g) => {
        const screenOpen = focusKey != null && g.items.some((s) => s.key === focusKey)
        const findingSelected = !screenOpen && groupHolds(g.items, null, focusFinding)
        const held = filter === g.id || screenOpen || findingSelected
        return (
          <ScreensGroupSection
            key={g.id}
            group={g}
            open={held || opened[g.id] === true}
            heldNote={groupHeldNote(g.label, filter === g.id, screenOpen, findingSelected)}
            onOpenHeading={() => openFromHeading(g.id)}
            onChoose={() => {
              // A filter, an open screen, or a selected finding holds the group open. That is not a choice to keep.
              if (held) return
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
        )
      })}
    </div>
  )
}
