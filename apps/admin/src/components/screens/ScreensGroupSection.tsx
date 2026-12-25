/**
 * FILE: apps/admin/src/components/screens/ScreensGroupSection.tsx
 * PURPOSE: One Screens overview group. It is a closed details on first load.
 *          A scored group keeps a level-two heading beside that disclosure,
 *          with a link to the heading, so heading navigation still reaches
 *          it while the pictures stay closed. A group with no score uses a
 *          small tile, so opening it does not fill the page with pictures.
 *          When a filter, an open screen, or a selected finding holds the
 *          group open, the disclosure says so and how to close it.
 *
 * DEPENDENCIES: ScoreBadge, IconChevronRight, screensOverview (groupNote, screenGroupHeadingId).
 * USAGE: ScreensGrid renders one section per status group.
 */

import type { ReactNode } from 'react'
import { ScoreBadge } from '../ui'
import { IconChevronRight } from '../icons'
import { StatusGlyph } from '../signal/StatusGlyph'
import { groupNote, groupSign, screenGroupHeadingId, unscoredReasons, type OverviewScreen, type ScreenGroup, type ScreenLayout } from '../../lib/screensOverview'

/**
 * The group's share of every screen, at the heading row's right end (text walls, owner 2026-12-15):
 * the width the explanations used to fill now holds data. A bar (svg, so it is ink) and "N of M".
 */
function GroupShare({ count, total }: { count: number; total: number }) {
  if (total <= 0) return null
  const w = Math.max(count > 0 ? 2 : 0, Math.round((count / total) * 120))
  return (
    <span className="ml-auto inline-flex shrink-0 items-center gap-2 text-xs tabular-nums text-fg-muted" data-testid="screens-group-share">
      <svg width="120" height="6" viewBox="0 0 120 6" aria-hidden="true" className="max-sm:hidden">
        <rect width="120" height="6" rx="3" className="fill-surface-overlay" />
        <rect width={w} height="6" rx="3" className="fill-fg-muted" />
      </svg>
      {count} of {total}
    </span>
  )
}

export function ScreensGroupSection<T extends OverviewScreen>({
  group: g,
  open,
  heldNote,
  onOpenHeading,
  onChoose,
  layout,
  gridClass,
  focusKey,
  onFocus,
  renderTile,
  caption,
  action,
  total = 0,
}: {
  group: ScreenGroup<T>
  open: boolean
  /** Set while something other than this disclosure keeps the group open. */
  heldNote: string | null
  /** A scored group's heading link: open the group, set its hash, and scroll to the heading. */
  onOpenHeading: () => void
  onChoose: () => void
  layout: ScreenLayout
  gridClass: string
  focusKey: string | null
  onFocus: (key: string | null) => void
  renderTile: (screen: T) => ReactNode
  caption: (screen: T) => string
  action: ReactNode
  /** Every screen across the groups, for the share at the heading row's right end. */
  total?: number
}) {
  const headingText = (
    <span className="text-sm font-semibold text-fg">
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
      className={picture ? `grid gap-4 ${gridClass}` : compact ? 'grid grid-cols-2 gap-2 @md:grid-cols-3 @3xl:grid-cols-4 @5xl:grid-cols-5' : 'flex flex-col divide-y divide-rule-subtle'}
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
                <StatusGlyph tone={groupSign(g.tone)} />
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
              {s.row && !s.row.sameAs ? <ScoreBadge score={s.row.overall} /> : <StatusGlyph tone={groupSign(g.tone)} />}
              <span className="truncate text-sm font-semibold text-fg">{s.label}</span>
              <span className="truncate text-xs text-fg-muted">{caption(s)}</span>
            </button>
          )}
        </li>
      ))}
    </ul>
  )
  // Why the group has no score, and its one action, sit under the header whether it is open or closed:
  // one line from sm, the reason at the left and the action at the right edge (2026-12-10), so a
  // closed group is not three lines stacked down the left.
  const note = groupNote(g.id) ?? (g.id === 'unscored' ? unscoredReasons(g.items) : null)
  const extra =
    note || action ? (
      <div className="mt-1 flex flex-col items-start gap-1.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4" data-testid={`screens-group-extra-${g.id}`}>
        {note ? <p className="max-w-reading text-xs text-fg-muted">{note}</p> : null}
        {action}
      </div>
    ) : null
  const heldId = `screens-group-held-${g.id}`
  const held = (
    heldNote ? (
      <p id={heldId} className="mt-1 max-w-reading text-xs text-fg-muted" data-testid={heldId}>
        {heldNote}
      </p>
    ) : null
  )
  const summary = (
    <summary
      className={`${g.collapsed ? 'flex w-full' : 'inline-flex max-sm:-ml-4 max-sm:pl-4 max-sm:pr-1.5 max-sm:after:h-11'} min-h-8 list-none items-center gap-1.5 max-sm:min-h-10 [&::-webkit-details-marker]:hidden ${heldNote ? 'cursor-default' : 'cursor-pointer'}`}
      aria-disabled={heldNote ? true : undefined}
      onClick={(e) => {
        e.preventDefault()
        onChoose()
      }}
    >
      {/* inline-flex drops the browser's triangle: without this a closed group reads as an empty heading. */}
      <IconChevronRight size={14} className="shrink-0 text-fg-muted motion-safe:transition-transform group-open:rotate-90" />
      {/* A scored group's name is the h2 beside this control. The summary stays a disclosure, not the heading. */}
      {g.collapsed ? headingText : <span className="sr-only">{heldNote ?? (open ? `Hide ${g.label}` : `Show ${g.label}`)}</span>}
      {g.collapsed ? <GroupShare count={g.count} total={total} /> : null}
    </summary>
  )
  // A heading inside a closed details, or inside the summary, drops out of heading navigation.
  // Scored groups keep the h2 outside the details, next to the disclosure, and the pictures in the document
  // so a closed group still has its tiles for layout while `hidden` keeps them off the page.
  if (!g.collapsed) {
    const headingId = screenGroupHeadingId(g.id)
    return (
      <section aria-labelledby={headingId}>
        {/* On a phone the control takes the room from the screen's edge up to the name, not a part of the name: a tap there is the name's. */}
        <div className="flex items-center gap-1.5 max-sm:gap-0">
          {/* Heading first in the document so heading navigation reaches it before the disclosure. The chevron stays on the left. */}
          <h2 id={headingId} className="order-2 scroll-mt-6 text-sm font-semibold text-fg">
            <a
              href={`#${headingId}`}
              className="rounded-sm text-fg hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60"
              onClick={(e) => {
                e.preventDefault()
                onOpenHeading()
              }}
            >
              {g.label}
            </a>
            <span className="ml-2 text-sm font-normal text-fg-muted">{g.count}</span>
          </h2>
          <details className="group order-1 shrink-0 text-sm" open={open} data-testid={`screens-group-section-${g.id}`}>
            {summary}
          </details>
          <span className="order-3 ml-auto">
            <GroupShare count={g.count} total={total} />
          </span>
        </div>
        {held}
        {open ? null : extra}
        <div className="mt-2" hidden={!open}>
          {open ? extra : null}
          {body}
        </div>
      </section>
    )
  }
  return (
    <div>
      <details className="group text-sm" open={open} data-testid={`screens-group-section-${g.id}`}>
        {summary}
        {held}
        {open ? extra : null}
        <div className="mt-2">{body}</div>
      </details>
      {open ? null : extra}
    </div>
  )
}
