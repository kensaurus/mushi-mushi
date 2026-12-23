/**
 * FILE: pageLayout.ts
 * PURPOSE: The console's one page-width rule (ADR 0125), and the card grid.
 *
 * OVERVIEW:
 * - Every console page gets the same shell: the main column's full width up to
 *   160rem (2560 px), the same side and top padding, the same left edge. Before
 *   2026-12-05 only /ci had it; every other page sat in an 80rem centred column
 *   with wider padding, so pages started at different x and a wide screen left
 *   most of the page empty (owner: "some of the UI/UX is laid out properly like
 *   CI runners, but why are some weird like Checks?").
 * - Canvases (/explore, /graph) take the same padding with no cap at all.
 * - Prose stays readable per element (`max-w-reading`, 70ch), never by a
 *   narrower page column.
 *
 * USAGE:
 * - Layout reads `pageLayoutWidthForPath(pathname)` for the inner container.
 *   A page never sets its own width or padding on its root (eslint
 *   `mushi-mushi/no-page-root-padding`, design-system/page-width.test.ts).
 */

/** Routes that benefit from full-width workbench layouts (maps, chat, graphs). */
const FLUID_WIDTH_PREFIXES = ['/explore', '/graph'] as const

export type PageLayoutWidth = 'standard' | 'fluid'

function matches(pathname: string, prefixes: readonly string[]): boolean {
  return prefixes.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`))
}

export function pageLayoutWidthForPath(pathname: string): PageLayoutWidth {
  if (matches(pathname, FLUID_WIDTH_PREFIXES)) return 'fluid'
  return 'standard'
}

/**
 * Every console page's sections are panels on the grey page (ADR 0147; one rule in styles/components.css).
 * Canvases keep their own surface: a map is not a page of sections.
 */
export type PageSurface = 'panels' | 'canvas'

export function pageSurfaceForPath(pathname: string): PageSurface {
  return pageLayoutWidthForPath(pathname) === 'fluid' ? 'canvas' : 'panels'
}

/**
 * How the main column is laid out. `page`: one padded sheet that scrolls (every page but Bugs).
 * `panes`: the page fills the window and its panes scroll on their own: the bug list and the open bug
 * (ADR 0153). The page draws the panes; Layout only stops adding its padding and its scroll.
 */
export type PageFrame = 'page' | 'panes'

export function pageFrameForPath(pathname: string): PageFrame {
  return /^\/reports(?:\/[^/]+)?\/?$/.test(pathname) ? 'panes' : 'page'
}

/** The one padding every page shares, so every page starts at the same x and y. */
const PAGE_PAD = 'px-4 sm:px-5 xl:px-6 py-4'

/** The same padding inside a pane, with room under the last line for the report launcher (Layout). */
export const PANE_PAD = `${PAGE_PAD} pb-20 sm:pb-24`

export const PAGE_SHELL_CLASS: Record<PageLayoutWidth, string> = {
  // 160rem (2560 px) stops an ultrawide monitor from spreading one table across 3440 px;
  // below that every page fills the main column, as /ci did (ADR 0125).
  standard: `w-full max-w-[min(100%,160rem)] mx-auto ${PAGE_PAD}`,
  fluid: `w-full max-w-none mx-auto ${PAGE_PAD} motion-safe:transition-[transform,opacity] motion-safe:duration-base`,
}

/**
 * The tester portal (TesterLayout) is not the console: an outside tester works through one task,
 * form or wallet at a time, in the 80rem centred column it has always had (ADR 0125).
 */
export const TESTER_SHELL_CLASS = 'w-full max-w-[min(100%,80rem)] mx-auto px-4 sm:px-6 lg:px-8 py-5 sm:py-7'

/**
 * The card grid (ADR 0125): 1 column, 2 from a 36rem container, 3 from 56rem. Alert cards and the
 * card lists under them use this one template, so their columns line up and a lone last card sits
 * in the first column at the width of the cards above it. /checks put a 2-column list (3 only from
 * 64rem) under 3 alert cards: between 56 and 64rem a lone card sat at half width under a row of
 * three. Needs an `@container` parent.
 */
export const CARD_GRID = 'grid grid-cols-1 gap-x-4 gap-y-2 @xl:grid-cols-2 @4xl:grid-cols-3'

/** Full-width page body stack — matches shell padding, no extra horizontal inset. */
// The header bar keeps its own bottom margin for pages that are not a stack;
// inside one, the gap already spaces it, so the margin is dropped (a double
// 32px gap under every page title, owner 2026-10-30).
// 24 px between a page's sections (ADR 0078, the 8 px rhythm): white space groups, not borders.
// The header sits 12 px over what it heads (its tabs, its numbers): the full 24 px read as a
// gap between two sections (ADR 0081, 2026-12-02).
export const PAGE_CONTENT_STACK = 'flex w-full min-w-0 flex-col gap-[var(--page-gap,1.5rem)] [&>[data-page-header]]:-mb-[var(--page-header-pull,0.75rem)]'

/**
 * Desktop is not a wide phone (owner, 2026-12-10: "why is everything simply stacked on top of each
 * other aligned to the left?"). A page body is a main column and, from a 56rem body (a 1280 px
 * screen with the sidebar open), an aside of 20rem beside it: filters, context, how it works and
 * the secondary panels. Below that it is today's single column, the aside after the main column.
 * The `@container` is on PageColumns' wrapper, never on this grid (a container query never matches
 * its own element), and the base is `grid-cols-1` so a wide child cannot grow an implicit track.
 * check:page-layout C7 measures the result at 1440.
 */
export const PAGE_COLUMNS_GRID = 'grid grid-cols-1 items-start gap-[var(--page-gap,1.5rem)] @4xl:grid-cols-[minmax(0,1fr)_var(--container-aside)] @4xl:gap-x-[var(--page-column-gap,2rem)]'

/**
 * The wide aside (`--container-panel`, 30rem) for a side column that holds a table or a list with its
 * own columns (Releases' notes beside what is live). It starts at a 64rem body so the main column keeps
 * at least about 32rem; below that, one column.
 */
export const PAGE_COLUMNS_PANEL_GRID = 'grid grid-cols-1 items-start gap-[var(--page-gap,1.5rem)] @5xl:grid-cols-[minmax(0,1fr)_var(--container-panel)] @5xl:gap-x-[var(--page-column-gap,2rem)]'

/**
 * Rows that line up (ADR 0081, 2026-12-10): mark · title · meta · actions, each in its own column
 * from `sm`, the columns shared by every row of the list (subgrid), so every title starts at the
 * same x and every action ends at the right edge. On a phone a row wraps: mark and title, then
 * meta and actions.
 */
export const LIST_ROWS_GRID = 'grid grid-cols-1 divide-y divide-rule-subtle sm:grid-cols-[auto_minmax(0,1fr)_auto_auto]'
