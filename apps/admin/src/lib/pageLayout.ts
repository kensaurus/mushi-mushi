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
 * How the main column is laid out. `page`: one padded sheet that scrolls (every other page).
 * `panes`: the page fills the window and its panes scroll on their own: the bug list and the open bug
 * (ADR 0153), the fix queue and the fix in hand, the signals, the sign-offs, the screens, the devices, the scheduled tests. The page draws the panes; Layout only stops adding its padding and its scroll.
 */
export type PageFrame = 'page' | 'panes'

/** Similar bugs' second view. `explore` is the address it had before 2026-12-24; the old `view=` links lead to the groups. */
export function isMapView(params: URLSearchParams): boolean {
  const tab = params.get('tab')
  return tab === 'map' || tab === 'explore'
}

export function pageFrameForPath(pathname: string, search = ''): PageFrame {
  if (/^\/(?:reports(?:\/[^/]+)?|signals|sign-offs|screens|anti-gaming|personas|qa-coverage|first-user-test|content|recipe|fullstack-audit)\/?$/.test(pathname)) return 'panes'
  // Fixes: the queue only. Its other views, and the old links that open them, are padded pages.
  if (/^\/fixes\/?$/.test(pathname)) return (new URLSearchParams(search).get('view') ?? 'queue') === 'queue' ? 'panes' : 'page'
  // Security: the findings; its other views have the page to themselves.
  if (/^\/security\/?$/.test(pathname)) return (new URLSearchParams(search).get('view') ?? 'findings') === 'findings' ? 'panes' : 'page'
  // User stories: its lists; Discovery and Map file are padded pages.
  if (/^\/inventory\/?$/.test(pathname)) return ['discovery', 'yaml'].includes(new URLSearchParams(search).get('tab') ?? '') ? 'page' : 'panes'
  // Design system: the tokens; the directions stand side by side on a padded page.
  if (/^\/design\/?$/.test(pathname)) return new URLSearchParams(search).get('view') === 'directions' ? 'page' : 'panes'
  // Similar bugs: the groups; the map is a padded page.
  if (/^\/graph\/?$/.test(pathname)) return isMapView(new URLSearchParams(search)) ? 'page' : 'panes'
  // Reporter updates: the sent list only.
  if (/^\/notifications\/?$/.test(pathname)) return new URLSearchParams(search).get('tab') === 'inbox' ? 'panes' : 'page'
  return 'page'
}

/** The one padding every page shares, so every page starts at the same x and y. */
const PAGE_PAD = 'px-4 sm:px-5 xl:px-6 py-4 phone:px-4 phone:pt-2'

/** The page's top line: its views and its actions, to the window's edges (ADR 0153). Empty while they stand in the frame's bar (lib/pageHeadSlot.tsx). */
const TOP_LINE = '@container shrink-0 border-b border-edge bg-surface-raised empty:hidden'
/**
 * On a padded page the line takes PAGE_PAD back on three sides, and stays while a wide page scrolls. On a phone
 * its box steps aside: the views stay (PHONE_VIEWS), the page's main button under them scrolls with the page.
 */
export const TOP_LINE_CLASS: Record<PageFrame, string> = {
  panes: TOP_LINE,
  page: `${TOP_LINE} lg:sticky lg:top-0 lg:z-10 phone:has-[[data-phone-line]]:contents -mx-4 -mt-4 sm:-mx-5 xl:-mx-6`,
}

/** A padded page's views on a phone: to the screen's edges, in view while the page scrolls. A bar that sticks there too takes `top-[var(--under-views,0px)]`. */
export const PHONE_VIEWS = 'sticky top-0 z-10 -mx-4 -mt-2 border-b border-edge bg-surface-raised'

/** Room for a list and its pane, in rem: the shortest list (30) and pane (28), and a little air. */
export const PANE_FROM_REM = 61

/** The same padding inside a pane, with room under the last line for the report launcher (Layout). */
export const PANE_PAD = `${PAGE_PAD} pb-20 sm:pb-24`

/**
 * A pane's own buttons, in view while the pane is read: to its edges, over the room PANE_PAD leaves at the
 * end, with the right corner free for the report launcher (52 px on a 24 px gutter). On a phone the launcher
 * stands above it instead (`data-launcher-clear`).
 */
export const PANE_FOOT = 'sticky bottom-0 z-10 -mx-4 -mb-20 min-h-10 border-edge pt-2 pb-[var(--safe-2-bottom)] px-4 sm:-mx-5 sm:-mb-24 sm:pr-24 sm:pl-5 xl:-mx-6 xl:pl-6 phone:-mx-4 phone:px-4'

/**
 * The one main step of what stands open on a phone: at the foot of the screen, clear of the phone's own bar
 * below. It is as wide as the screen: `data-launcher-clear` moves the report launcher above it. Gone while it
 * holds nothing. A menu in it opens upwards.
 */
export const PHONE_FOOT = 'no-print sticky bottom-0 z-10 border-t border-edge bg-surface-raised px-4 py-2 pb-[var(--safe-2-bottom)] [&:not(:has(a,button))]:hidden [&_button]:min-h-11 [&_button]:min-w-11 [&_[role=menu]]:top-auto [&_[role=menu]]:bottom-full [&_[role=menu]]:mb-1'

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
export const TESTER_SHELL_CLASS = 'w-full max-w-[min(100%,80rem)] mx-auto px-4 sm:px-6 lg:px-8 py-5 sm:py-7 phone:px-4 phone:pt-3 phone:pb-[calc(5rem+var(--safe-bottom))]'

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
export const LIST_ROWS_GRID = 'grid grid-cols-1 divide-y divide-rule-subtle sm:grid-cols-[auto_minmax(min(16rem,40%),1fr)_auto_auto]'
