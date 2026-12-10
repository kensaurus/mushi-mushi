/**
 * FILE: apps/admin/src/components/ui/page-layout.tsx
 * PURPOSE: Desktop is not a wide phone (owner, 2026-12-10, eight pages at 1280 px: "why is
 *          everything simply stacked on top of each other aligned to the left?"). The layout
 *          primitives every page body uses, under PageHeaderBar and its numbers:
 *
 *            PageColumns  the main column and, from a 56rem body, an aside beside it
 *            ListRows     a list whose rows share columns: mark · title · meta · actions
 *            ListRow      one line per row at sm+, the rest behind a click (never stacked lines)
 *            PageEmpty    an empty page: centred, one sentence, one next step
 *
 *          Dense, not bloated: no box, no padding added, no bigger type. Space is used by
 *          alignment (columns), not by size. check:page-layout C7 measures it at 1440.
 */

import { useId, useState, type MouseEvent, type ReactNode } from 'react'
import { AUTO_CARD_GRID, LIST_ROWS_GRID, PAGE_COLUMNS_GRID } from '../../lib/pageLayout'

/* ── PageColumns ────────────────────────────────────────────────────────── */

export interface PageColumnsProps {
  /** The page's job: its list, its map, its findings. */
  children: ReactNode
  /** Filters, context, how it works, secondary panels. Nothing here is the page's next step. */
  aside?: ReactNode
  /** Names the aside for assistive tech ("Personas: presets and test accounts"). */
  asideLabel?: string
  'data-testid'?: string
}

/**
 * Main column plus aside. The aside's track exists from the first render whenever `aside` is given,
 * so content that loads into it never shifts the main column (C6). Without an aside it is a stack.
 */
export function PageColumns({ children, aside, asideLabel = 'More on this page', 'data-testid': testId }: PageColumnsProps) {
  const hasAside = aside != null && aside !== false
  return (
    // The container is this wrapper; the grid inside reads it (container-query-self-trap).
    <div className="@container min-w-0" data-page-columns="" data-testid={testId}>
      <div className={hasAside ? PAGE_COLUMNS_GRID : 'grid grid-cols-1'}>
        <div className="flex min-w-0 flex-col gap-6" data-page-main="">
          {children}
        </div>
        {hasAside ? (
          <aside aria-label={asideLabel} className="flex min-w-0 flex-col gap-6" data-page-aside="">
            {aside}
          </aside>
        ) : null}
      </div>
    </div>
  )
}

/* ── ListRows / ListRow ─────────────────────────────────────────────────── */

export function ListRows({ children, className = '', 'aria-label': ariaLabel, 'data-testid': testId }: { children: ReactNode; className?: string; 'aria-label'?: string; 'data-testid'?: string }) {
  return (
    <ul className={`${LIST_ROWS_GRID} ${className}`} aria-label={ariaLabel} data-testid={testId}>
      {children}
    </ul>
  )
}

export interface ListRowProps {
  /** The state, drawn (StatusGlyph, a severity Badge, a checkbox and a mark). Fixed column. */
  mark?: ReactNode
  /** What it is: one line from sm, the whole text on hover (pass a `title` on the link). */
  title: ReactNode
  /** One muted line under the title: the reason or the evidence, cut to one line until the row opens. */
  sub?: ReactNode
  /** Short facts in their own column: a count, a time, a warning chip. Never a sentence. */
  meta?: ReactNode
  /** The row's next step and its quiet neighbours, at the row's right edge. */
  actions?: ReactNode
  /** What the row holds beyond its line. Shown when the row opens (a click on the row or its toggle). */
  detail?: ReactNode
  /** Start open (a row the page wants seen). */
  defaultOpen?: boolean
  /** Name of the toggle for assistive tech: "More on <title>". */
  toggleLabel?: string
  className?: string
  'data-testid'?: string
  /** Extra attributes for tests and styling (`data-state`). */
  dataState?: string
}

const INTERACTIVE = 'a, button, input, select, textarea, label, summary, [role="button"], [role="menuitem"], [role="dialog"]'

/**
 * One row of a ListRows: one line from sm. A click anywhere on the row that is not a link or a
 * control opens its detail; the ▸ toggle does the same for keyboards and screen readers.
 */
export function ListRow({ mark, title, sub, meta, actions, detail, defaultOpen = false, toggleLabel, className = '', 'data-testid': testId, dataState }: ListRowProps) {
  const [open, setOpen] = useState(defaultOpen)
  const id = useId()
  const hasDetail = detail != null && detail !== false
  const onRowClick = (e: MouseEvent<HTMLElement>) => {
    if (!hasDetail) return
    const target = e.target as HTMLElement
    if (target.closest(INTERACTIVE)) return
    // A text selection is not a click.
    if (window.getSelection?.()?.toString()) return
    setOpen((v) => !v)
  }
  return (
    <li
      className={`flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5 sm:col-span-full sm:grid sm:grid-cols-subgrid ${hasDetail ? 'cursor-pointer' : ''} ${className}`}
      onClick={onRowClick}
      data-list-row=""
      data-open={hasDetail ? (open ? 'true' : 'false') : undefined}
      data-testid={testId}
      data-state={dataState}
    >
      <span className="flex shrink-0 items-center gap-1.5 empty:hidden sm:empty:block">{mark}</span>
      <div className="min-w-0 flex-1 basis-48 sm:basis-auto">
        <div className="min-w-0 truncate text-sm font-medium text-fg max-sm:line-clamp-2 max-sm:whitespace-normal">{title}</div>
        {sub != null && sub !== false ? <div className="min-w-0 truncate text-xs text-fg-secondary">{sub}</div> : null}
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-2xs text-fg-secondary empty:hidden max-sm:basis-full sm:justify-end sm:empty:block">{meta}</div>
      <div className="flex shrink-0 items-center justify-end gap-1.5 max-sm:ml-auto">
        {actions}
        {hasDetail ? (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={id}
            aria-label={toggleLabel ?? 'More'}
            onClick={() => setOpen((v) => !v)}
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-sm text-fg-secondary hover:bg-surface-overlay hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 max-sm:size-10"
            data-testid="list-row-toggle"
          >
            <span aria-hidden="true" className={`inline-block motion-safe:transition-transform ${open ? 'rotate-90' : ''}`}>▸</span>
          </button>
        ) : null}
      </div>
      {hasDetail && open ? (
        <div id={id} className="min-w-0 basis-full cursor-auto pb-1 text-sm sm:col-span-3 sm:col-start-2" data-list-row-detail="">
          {detail}
        </div>
      ) : null}
    </li>
  )
}

/* ── Card grid ──────────────────────────────────────────────────────────── */

/** Cards that fill the width: as many 18rem-or-wider columns as fit (AUTO_CARD_GRID). */
export function CardGrid({ children, className = '', 'data-testid': testId }: { children: ReactNode; className?: string; 'data-testid'?: string }) {
  return (
    <ul className={`${AUTO_CARD_GRID} ${className}`} data-testid={testId}>
      {children}
    </ul>
  )
}

/* ── PageEmpty ──────────────────────────────────────────────────────────── */

export interface PageEmptyProps {
  title: string
  /** One sentence: what is missing and what the next step does. */
  sentence?: ReactNode
  /** The one next step. */
  action?: ReactNode
  /** A quieter second way in ("Or write the map file yourself"). */
  secondary?: ReactNode
  'data-testid'?: string
}

/**
 * An empty page or view: centred in the space the content would fill, one sentence, one next step.
 * Never a lone sentence at the top left of an empty screen (owner, 2026-12-10).
 */
export function PageEmpty({ title, sentence, action, secondary, 'data-testid': testId = 'page-empty' }: PageEmptyProps) {
  return (
    <div className="flex min-h-72 w-full min-w-0 flex-col items-center justify-center gap-2 py-8 text-center" data-testid={testId} data-page-empty="">
      <p className="text-base font-semibold text-fg text-balance">{title}</p>
      {sentence ? <p className="max-w-reading text-sm leading-relaxed text-fg-secondary text-pretty wrap-break-word">{sentence}</p> : null}
      {action || secondary ? (
        <div className="mt-2 flex flex-wrap items-center justify-center gap-x-4 gap-y-2">
          {action}
          {secondary}
        </div>
      ) : null}
    </div>
  )
}
