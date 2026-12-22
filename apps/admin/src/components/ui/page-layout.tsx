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
import { IconChevronRight } from '../icons'
import { CARD_GRID, LIST_ROWS_GRID, PAGE_COLUMNS_GRID, PAGE_COLUMNS_PANEL_GRID } from '../../lib/pageLayout'

/* ── PageColumns ────────────────────────────────────────────────────────── */

export interface PageColumnsProps {
  /** The page's job: its list, its map, its findings. */
  children: ReactNode
  /** Filters, context, how it works, secondary panels. Nothing here is the page's next step. */
  aside?: ReactNode
  /** Names the aside for assistive tech ("Personas: presets and test accounts"). */
  asideLabel?: string
  /**
   * The aside comes first in the page's order: on a phone it sits above the main column, and a
   * screen reader or the Tab key reaches it first; on a desktop it still sits on the right. For
   * an aside that says what the main column is about (which check, which run, the page map), so
   * a phone keeps the order it had before the columns. The DOM sets the order, never CSS `order`.
   */
  asideFirst?: boolean
  /** `panel`: a 30rem aside for a table or a list with its own columns (PAGE_COLUMNS_PANEL_GRID). */
  asideWidth?: 'aside' | 'panel'
  'data-testid'?: string
}

/**
 * Main column plus aside. The aside's track exists from the first render whenever `aside` is given,
 * so content that loads into it never shifts the main column (C6). Without an aside it is a stack.
 */
export function PageColumns({ children, aside, asideLabel = 'More on this page', asideFirst = false, asideWidth = 'aside', 'data-testid': testId }: PageColumnsProps) {
  const hasAside = aside != null && aside !== false
  const panel = asideWidth === 'panel'
  // Both placed on row 1 once there are two columns, so the DOM order (aside first or last) never moves them on a desktop.
  const main = (
    <div className={`flex min-w-0 flex-col gap-[var(--page-gap,1.5rem)] ${panel ? '@5xl:col-start-1 @5xl:row-start-1' : '@4xl:col-start-1 @4xl:row-start-1'}`} data-page-main="">
      {children}
    </div>
  )
  const side = hasAside ? (
    <aside aria-label={asideLabel} className={`flex min-w-0 flex-col gap-[var(--page-gap,1.5rem)] ${panel ? '@5xl:col-start-2 @5xl:row-start-1' : '@4xl:col-start-2 @4xl:row-start-1'}`} data-page-aside="">
      {aside}
    </aside>
  ) : null
  return (
    // The container is this wrapper; the grid inside reads it (container-query-self-trap).
    <div className="@container min-w-0" data-page-columns="" data-testid={testId}>
      <div className={hasAside ? (panel ? PAGE_COLUMNS_PANEL_GRID : PAGE_COLUMNS_GRID) : 'grid grid-cols-1'}>
        {asideFirst ? side : null}
        {main}
        {asideFirst ? null : side}
      </div>
    </div>
  )
}

/* ── ListRows / ListRow ─────────────────────────────────────────────────── */

export function ListRows({ children, className = '', ordered = false, 'aria-label': ariaLabel, 'data-testid': testId }: { children: ReactNode; className?: string; /** A ranked list (worst first): an `<ol>`. */ ordered?: boolean; 'aria-label'?: string; 'data-testid'?: string }) {
  const List = ordered ? 'ol' : 'ul'
  return (
    <List className={`group/rows ${LIST_ROWS_GRID} ${className}`} aria-label={ariaLabel} data-testid={testId}>
      {children}
    </List>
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
  /**
   * Open until the person toggles it (a row the page wants seen, such as one with a warning). Read
   * on every render, so a warning that arrives with a reload opens its row; once the person has
   * opened or closed the row, their choice holds.
   */
  defaultOpen?: boolean
  /** Name of the toggle for assistive tech: "More on <title>". */
  toggleLabel?: string
  className?: string
  /** The row's anchor (`#cause-…`), for links to it. */
  id?: string
  'data-testid'?: string
  /** Extra attributes for tests and styling (`data-state`). */
  dataState?: string
  /** More `data-*` attributes on the row (`{ finding: key }` → `data-finding`). */
  data?: Record<string, string | undefined>
}

// A click on these, or anywhere in the open detail (a person reading it), never toggles the row.
const INTERACTIVE = 'a, button, input, select, textarea, label, summary, [role="button"], [role="menuitem"], [role="dialog"], [data-list-row-detail]'

/**
 * One row of a ListRows: one line from sm. A click anywhere on the row that is not a link or a
 * control opens its detail; the chevron does the same for keyboards and screen readers.
 */
export function ListRow({ mark, title, sub, meta, actions, detail, defaultOpen = false, toggleLabel, className = '', id: anchor, 'data-testid': testId, dataState, data }: ListRowProps) {
  // null: the person has not toggled the row, so the page's wish (defaultOpen) decides.
  const [toggled, setToggled] = useState<boolean | null>(null)
  const open = toggled ?? defaultOpen
  const toggle = () => setToggled(!open)
  const id = useId()
  const hasDetail = detail != null && detail !== false
  // No facts column: the title takes every pixel up to this row's own buttons, so one long button in
  // another row never cuts it (the lead, 2026-12-18). Titles still start, and buttons still end, at the same x.
  const noMeta = meta == null || meta === false
  const onRowClick = (e: MouseEvent<HTMLElement>) => {
    if (!hasDetail) return
    const target = e.target as HTMLElement
    if (target.closest(INTERACTIVE)) return
    // A text selection is not a click.
    if (window.getSelection?.()?.toString()) return
    toggle()
  }
  return (
    <li
      className={`group/row flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5 sm:col-span-full sm:grid sm:grid-cols-subgrid ${hasDetail ? 'cursor-pointer' : ''} ${className}`}
      onClick={onRowClick}
      data-list-row=""
      data-open={hasDetail ? (open ? 'true' : 'false') : undefined}
      id={anchor}
      data-testid={testId}
      data-state={dataState}
      {...Object.fromEntries(Object.entries(data ?? {}).map(([k, v]) => [`data-${k}`, v]))}
    >
      <span className="flex shrink-0 items-center gap-1.5 empty:hidden sm:empty:block">{mark}</span>
      <div className={noMeta ? 'contents sm:col-span-3 sm:flex sm:min-w-0 sm:items-center sm:gap-x-3' : 'contents'} data-list-row-line="">
      <div className="min-w-0 flex-1 basis-40 sm:basis-auto">
        {/* One line until the row opens (two on a phone); open, the whole title shows. */}
        <div className={`min-w-0 text-sm font-medium text-fg ${open ? 'wrap-break-word' : 'truncate max-sm:line-clamp-2 max-sm:whitespace-normal'}`}>{title}</div>
        {/* Cut to one line until the row opens; open, the whole line shows (ROW_SUB_OPEN for a child that cuts itself). */}
        {sub != null && sub !== false ? <div className={`min-w-0 text-xs text-fg-secondary ${open ? 'wrap-break-word' : 'truncate'}`} data-list-row-sub="">{sub}</div> : null}
      </div>
      {noMeta ? null : <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-2xs text-fg-secondary empty:hidden max-sm:basis-full sm:justify-end sm:empty:block">{meta}</div>}
      {/* On a phone the buttons wrap inside the row: as one unbreakable line they pushed the page 50 px sideways (live, 2026-12-22). */}
      <div className="flex shrink-0 items-center justify-end gap-1.5 max-sm:ml-auto max-sm:max-w-full max-sm:flex-wrap">
        {actions}
        {hasDetail ? (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={id}
            aria-label={toggleLabel ?? 'More'}
            onClick={toggle}
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-sm border border-edge-subtle bg-surface-raised text-fg-secondary hover:bg-surface-overlay hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 max-sm:size-10"
            data-testid="list-row-toggle"
          >
            <span aria-hidden="true" className={`inline-flex motion-safe:transition-transform ${open ? 'rotate-90' : ''}`}>
              <IconChevronRight size={16} />
            </span>
          </button>
        ) : (
          // A row with nothing to open keeps the toggle's place, so every row's button ends at the same x.
          <span aria-hidden="true" className="hidden size-8 shrink-0 sm:group-has-[[data-testid=list-row-toggle]]/rows:block" />
        )}
      </div>
      </div>
      {hasDetail && open ? (
        <div id={id} className="min-w-0 basis-full cursor-auto pb-1 text-sm sm:col-span-3 sm:col-start-2" data-list-row-detail="">
          {detail}
        </div>
      ) : null}
    </li>
  )
}

/** For a `sub` child that cuts itself (a `<p>`): one line while the row is closed, whole once it opens. */
export const ROW_SUB_CUT = 'truncate group-data-[open=true]/row:whitespace-normal group-data-[open=true]/row:wrap-break-word'

/* ── Card grid ──────────────────────────────────────────────────────────── */

/**
 * Cards that follow the space they are given (CARD_GRID, ADR 0125): 2 columns from a 36rem
 * container, 3 from 56rem, so a lone last card keeps the width of the cards above it. The
 * container is the wrapper, never the list (container-query-self-trap).
 */
export function CardGrid({ children, className = '', 'data-testid': testId }: { children: ReactNode; className?: string; 'data-testid'?: string }) {
  return (
    <div className="@container min-w-0">
      <ul className={`${CARD_GRID} ${className}`} data-testid={testId}>
        {children}
      </ul>
    </div>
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
    <div className="page-block flex min-h-72 w-full min-w-0 flex-col items-center justify-center gap-2 py-8 text-center" data-testid={testId} data-page-empty="">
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
