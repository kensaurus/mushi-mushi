/**
 * FILE: apps/admin/src/lib/appChrome.ts
 * PURPOSE: Shared layout offsets for fixed overlays (drawers, panels)
 *          so they clear the desktop sub-header (and the beta strip offset,
 *          which stays 0 since the strip was removed on 2026-10-20).
 */

/**
 * Desktop sub-header height (Search + toolbar row in Layout).
 * @internal Exported for tests only.
 */
export const DESKTOP_SUBHEADER_OFFSET = 'var(--chrome-row-height,2.5rem)'

/**
 * Tailwind top offset shared by every fixed overlay below persistent chrome.
 *
 * Written out in full, with no spaces inside the brackets: Tailwind reads
 * class names from the source text, so a class built with `${…}` or holding
 * a space is never generated. Until 2026-10-22 the md: offset was built that
 * way, so every desktop drawer started at the top of the window and the
 * header covered its title.
 */
const topBelowAppChromeClass =
  'top-[var(--mushi-beta-banner-offset,0px)] md:top-[calc(var(--mushi-beta-banner-offset,0px)+var(--chrome-row-height,2.5rem))]'

/**
 * Stacking order for the authenticated shell.
 *
 * Without `appChromeMainClass` (`isolate` + `z-0`), descendants inside
 * `<main>` that set z-20/z-30 (e.g. sticky table headers, popovers)
 * participate in the *layout column's* root stacking context — same
 * level as the sub-header — and paint over header dropdowns because
 * `<main>` follows the header in DOM order.
 */
export const appChromeHeaderClass =
  'relative z-40 overflow-visible shrink-0 bg-surface-raised'
export const appChromeMainClass = 'relative z-0 isolate'

/** Shared panel surface for header switcher / version menus. */
export const headerDropdownPanelClass =
  'absolute right-0 top-full z-50 mt-1 overflow-hidden rounded-md border border-edge-subtle bg-surface-raised shadow-raised'

/** The app list under the menu's app button: it opens to the right, over the page. */
export const menuDropdownPanelClass =
  'absolute left-2 top-full z-50 mt-1 overflow-hidden rounded-md border border-edge-subtle bg-surface-raised text-fg shadow-raised'

/** The same lists on a phone: across the whole width, under the header line, as tall as the screen allows. */
export const phonePanelClass = 'absolute inset-x-0 top-full z-50 border-b border-edge bg-surface-raised shadow-raised max-h-[calc(100dvh-3.5rem-var(--safe-top)-var(--safe-bottom))] overflow-y-auto'

/**
 * Right-anchored drawer shell that starts below persistent top chrome.
 * The beta-strip offset variable is kept for the fixed overlays' math; nothing
 * publishes a non-zero value any more.
 */
export const drawerBelowAppChromeClass = [
  'fixed inset-x-0 bottom-0 z-50 flex justify-end',
  topBelowAppChromeClass,
].join(' ')

/** PDCA stage drawer — bottom sheet on mobile, right rail on desktop. */
export const stageDrawerBelowAppChromeClass = [
  'fixed inset-x-0 bottom-0 z-40 flex items-end pb-[var(--safe-bottom)] sm:items-stretch sm:justify-end motion-safe:animate-mushi-drawer-backdrop-in',
  topBelowAppChromeClass,
].join(' ')

/** Mobile navigation overlay (left rail). */
export const mobileNavBelowAppChromeClass = [
  // On a phone the menu lies over the header line: its first row is the only place with the logo.
  'fixed inset-x-0 bottom-0 z-40 md:hidden phone:z-50 phone:block',
  topBelowAppChromeClass,
  // Held sideways it is wider than `md`, and still starts at the top.
  'phone:top-[var(--mushi-beta-banner-offset,0px)]',
].join(' ')


/**
 * Underline tabs (owner 2026-12-06: every page's section tabs look like batch 2's TabbedSubNav,
 * not a boxed segmented track). TabbedSubNav (links) and SegmentedControl appearance="tabs"
 * (buttons) share these, so the two never drift.
 */
/** Room above the tabs inside the strip that cuts them off, for their 44 px tap area on a phone. It takes no height. */
export const TAB_ROOM = 'max-sm:-mt-1.25 max-sm:pt-1.25'
export const TAB_STRIP_CLASS =
  `${TAB_ROOM} ` +
  'flex min-w-0 max-w-full items-center gap-1 overflow-x-auto overflow-y-hidden border-b border-edge [scrollbar-width:none] [&::-webkit-scrollbar]:hidden'
export const TAB_CLASS =
  'tap hit-up max-sm:min-h-10 inline-flex shrink-0 items-center gap-2 whitespace-nowrap px-3 py-2 -mb-px text-xs font-medium border-b-2 rounded-t-sm motion-safe:transition-[transform,opacity] motion-safe:duration-[var(--duration-fast,200ms)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50'
export const TAB_ACTIVE_CLASS = 'border-brand text-fg shadow-brand-glow-sm'
export const TAB_IDLE_CLASS = 'border-transparent forced-colors:border-[Canvas] text-fg-muted hover:text-fg hover:bg-surface-overlay/50'
