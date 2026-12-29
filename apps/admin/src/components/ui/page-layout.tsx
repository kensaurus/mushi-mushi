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
import { EmptyWay, type EmptyKind } from '../signal/EmptyWay'
import { LIST_ROWS_GRID, PAGE_COLUMNS_GRID, PAGE_COLUMNS_PANEL_GRID } from '../../lib/pageLayout'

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
    <aside aria-label={asideLabel} className={`flex min-w-0 flex-col gap-[var(--page-gap,1.5rem)] ${panel ? '@5xl:col-start-2 @5xl:row-start-1' : '@4xl:col-start-2 @4xl:row-start-1'}`} data-page-aside={asideWidth}>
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

/**
 * Several sections as one panel, with a hairline between them. For parts that belong together and
 * were a box each: a status line, what is ready, what is folded. Give it the sections as they are.
 */
export function PanelGroup({ children, 'data-testid': testId }: { children: ReactNode; 'data-testid'?: string }) {
  return <div className="layout-section panel-group" data-testid={testId}>{children}</div>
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
  // On a phone a row with facts and something to open: title and chevron on one line, facts under the
  // title, buttons last. As one wrapping line a long button left the chevron alone on a row of its own.
  const stacked = hasDetail && !noMeta
  const noMark = mark == null || mark === false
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
      className={`group/row flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5 sm:col-span-full sm:grid sm:grid-cols-subgrid ${stacked ? 'max-sm:grid max-sm:grid-cols-(--list-row-phone)' : ''} ${hasDetail ? 'cursor-pointer' : ''} ${className}`}
      onClick={onRowClick}
      data-list-row=""
      data-open={hasDetail ? (open ? 'true' : 'false') : undefined}
      id={anchor}
      data-testid={testId}
      data-state={dataState}
      {...Object.fromEntries(Object.entries(data ?? {}).map(([k, v]) => [`data-${k}`, v]))}
    >
      {/* On a phone a state in words takes its own line: beside the title it moved every title to a different x. */}
      <span className="flex shrink-0 items-center gap-1.5 empty:hidden max-sm:has-[[data-badge]]:basis-full max-sm:has-[[data-badge]]:col-span-full sm:empty:block">{mark}</span>
      <div className={noMeta ? 'contents sm:col-span-3 sm:flex sm:min-w-0 sm:items-center sm:gap-x-3' : 'contents'} data-list-row-line="">
      <div className={`min-w-0 flex-1 basis-40 sm:basis-auto ${stacked ? (noMark ? 'max-sm:col-span-2 max-sm:col-start-1' : 'max-sm:col-start-2') : ''}`}>
        {/* One line until the row opens (two on a phone); open, the whole title shows. */}
        <div className={`min-w-0 text-sm font-medium text-fg ${open ? 'wrap-break-word' : 'truncate max-sm:line-clamp-2 max-sm:whitespace-normal'}`}>{title}</div>
        {/* Cut to one line until the row opens; open, the whole line shows (ROW_SUB_OPEN for a child that cuts itself). */}
        {sub != null && sub !== false ? <div className={`min-w-0 text-xs text-fg-secondary ${open ? 'wrap-break-word' : 'truncate'}`} data-list-row-sub="">{sub}</div> : null}
      </div>
      {noMeta ? null : <div className={`flex min-w-0 flex-wrap items-center gap-1.5 text-2xs text-fg-secondary empty:hidden max-sm:basis-full sm:justify-end sm:empty:block ${stacked ? `max-sm:order-2 max-sm:-col-end-1 ${noMark ? 'max-sm:col-start-1' : 'max-sm:col-start-2'}` : ''}`}>{meta}</div>}
      {/* On a phone the buttons wrap inside the row: as one unbreakable line they pushed the page 50 px sideways (live, 2026-12-22). */}
      {/* Beside facts the buttons wrap too when the row has no room: the title keeps its share (LIST_ROWS_GRID). Three or more
          take a line of their own below 1024 px; in their column they stood one under the other. */}
      <div className={`flex items-center justify-end gap-1.5 ${noMeta ? 'shrink-0' : 'max-sm:shrink-0 sm:min-w-0 sm:flex-wrap sm:max-lg:has-[>:nth-child(4)]:col-span-full sm:max-lg:has-[>div>:nth-child(3)]:col-span-full'} ${stacked ? 'max-sm:contents' : 'max-sm:ml-auto max-sm:max-w-full max-sm:flex-wrap'}`}>
        {stacked ? <div className="contents empty:hidden max-sm:order-3 max-sm:col-span-full max-sm:flex max-sm:flex-wrap max-sm:justify-end max-sm:gap-1.5">{actions}</div> : actions}
        {hasDetail ? (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={id}
            aria-label={toggleLabel ?? 'More'}
            onClick={toggle}
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-sm border border-edge-subtle bg-surface-raised text-fg-secondary hover:bg-surface-overlay hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 phone:size-11 phone:border-0 phone:bg-transparent max-sm:order-1"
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
        <div id={id} className="min-w-0 basis-full cursor-auto pb-1 text-sm max-sm:order-4 max-sm:col-span-full sm:col-span-3 sm:col-start-2" data-list-row-detail="">
          {detail}
        </div>
      ) : null}
    </li>
  )
}

/** For a `sub` child that cuts itself (a `<p>`): one line while the row is closed, whole once it opens. */
export const ROW_SUB_CUT = 'truncate group-data-[open=true]/row:whitespace-normal group-data-[open=true]/row:wrap-break-word'

/* ── PageEmpty ──────────────────────────────────────────────────────────── */

export interface PageEmptyProps {
  title: string
  /** One sentence: what is missing and what the next step does. */
  sentence?: ReactNode
  /** The one next step. */
  action?: ReactNode
  /** A quieter second way in ("Or write the map file yourself"). */
  secondary?: ReactNode
  /** Which kind of empty (components/signal/EmptyWay.tsx). `clear` only where every read has answered. */
  kind?: EmptyKind
  'data-testid'?: string
}

/**
 * An empty page or view: centred in the space the content would fill, the picture of its kind, one sentence,
 * one next step. An empty part inside a page is an `EmptyState`: a line of text, no picture.
 * Never a lone sentence at the top left of an empty screen (owner, 2026-12-10).
 */
export function PageEmpty({ title, sentence, action, secondary, kind = 'new', 'data-testid': testId = 'page-empty' }: PageEmptyProps) {
  return (
    <div className="page-block flex min-h-72 w-full min-w-0 flex-col phone:w-auto phone:self-stretch items-center justify-center gap-2 py-8 text-center" data-testid={testId} data-page-empty="">
      <EmptyWay kind={kind} />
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
