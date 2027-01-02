/**
 * FILE: ChromeBreadcrumb.tsx
 * PURPOSE: The page's name in the frame's one bar, with the way back before it, following the sidebar
 *          the user sees (lib/sidebarTree.ts). It is the page's first-level heading, so a screen reader that
 *          jumps to it hears where it is, not the brand:
 *            - a page of a step is one crumb, "Bugs" or "Robot tests": the menu already
 *              marks the step (ADR 0166);
 *            - a page listed under Home or Settings is "Parent › Page": "Settings", then "Team";
 *            - a view of a page names the page: "Fixes › Timeline".
 *          A URL that is not a page reads "Page not found". A redirect that
 *          is still a real address keeps "Console".
 *
 * Until 2026-10-28 every page took its cycle section (ADR 0027), which the
 * flat sidebar no longer shows: Home read "Bugs › Home", Bugs "Bugs › Bugs",
 * Content checks "Verify › Content checks".
 *
 * The project segment was dropped: the project switcher in the same row
 * already names the project, and in the 224px slot the three segments
 * truncated each other at 1440px ("Console / solo-boss-c… / Inb…").
 */

import { useEffect } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { usePageContext } from '../lib/pageContext'
import { BUILDER_CORE_NAV_PATHS, CORE_NAV_PATHS, JOURNEY_STEPS, MISSING_PAGE_TITLE, NAV_REGISTRY, routeChromeLabel, routeFallbackTitle, routeSection } from '../lib/navRegistry'
import { PageIcon } from './ui/titleIcons'
import { NAV_CHILDREN, activeParent, isNavPathActive, stepOf } from '../lib/sidebarTree'

function registryLabel(path: string): string | null {
  return NAV_REGISTRY.find((e) => e.path === path)?.label ?? null
}

interface Trail {
  parent: { label: string; to: string | null } | null
  current: string
}

/** A view of a page with tabs (Apps › Overview, Team › Billing) is not a sidebar child: its own registry entry names it. */
function hubViewEntry(pathname: string, search: string) {
  return NAV_REGISTRY.find((e) => e.path.startsWith(`${pathname}?`) && isNavPathActive(pathname, search, e.path)) ?? null
}

/** One bug's page (/reports/:id). */
const BUG_PAGE = /^\/reports\/[^/]+$/
const FIXES_PAGE = /^\/fixes(?:\/|\?|$)/

/**
 * Where the way back from a bug page goes (ADR 0131, live walk 2026-12-08, finding 6): the Fixes
 * queue when the person came from it (`?from=fixes`, or the page they were on before), else Bugs.
 * It read "Find & sort bugs › Bug report", a section name with no link, even from the Fixes queue.
 * @internal Exported for tests.
 */
function bugPageParent(search: string, cameFrom: string | null): { label: string; to: string } {
  if (new URLSearchParams(search).get('from') === 'fixes') return { label: 'Fixes', to: '/fixes' }
  if (cameFrom && FIXES_PAGE.test(cameFrom)) return { label: 'Fixes', to: cameFrom }
  return { label: 'Bugs', to: '/reports' }
}

/**
 * The page the person was on before they opened a bug, kept while they move from bug to bug
 * (a related report) and dropped when they leave. Module state: the header survives route changes.
 */
const visit = { path: '', full: '', origin: null as string | null }

/** @internal For tests: forget the pages seen so far. */
export function resetBugPageOrigin(): void {
  visit.path = ''
  visit.full = ''
  visit.origin = null
}

function bugPageOrigin(pathname: string): string | null {
  if (!BUG_PAGE.test(pathname)) return null
  if (visit.path === pathname) return visit.origin
  return BUG_PAGE.test(visit.path) ? visit.origin : visit.full || null
}

function useBugPageOrigin(pathname: string, search: string): string | null {
  const origin = bugPageOrigin(pathname)
  useEffect(() => {
    visit.origin = origin
    visit.path = pathname
    visit.full = `${pathname}${search}`
  }, [pathname, search, origin])
  return origin
}

function breadcrumbTrail(pathname: string, search: string, cameFrom: string | null = null): Trail {
  if (BUG_PAGE.test(pathname)) return { parent: bugPageParent(search, cameFrom), current: routeFallbackTitle(pathname) ?? 'Bug report' }
  const parent = activeParent(pathname, search)
  if (parent) {
    const child = (NAV_CHILDREN[parent] ?? []).find((c) => isNavPathActive(pathname, search, c))
    const parentLabel = registryLabel(parent) ?? routeFallbackTitle(parent) ?? 'Console'
    if (!child) {
      const view = parent === pathname ? hubViewEntry(pathname, search) : null
      return view ? { parent: { label: parentLabel, to: parent }, current: view.label } : { parent: null, current: parentLabel }
    }
    // A sub-page that is a hub (Apps, Team) names its view under itself: "Team › Billing", without "Settings" before it.
    const childView = child.split('?')[0] === pathname ? hubViewEntry(pathname, search) : null
    if (childView && childView.path !== child) return { parent: { label: registryLabel(child) ?? routeFallbackTitle(pathname) ?? 'Console', to: child }, current: childView.label }
    const current = registryLabel(child) ?? routeFallbackTitle(pathname, search) ?? 'Console'
    // The menu marks the step, so the page stands alone.
    const inStep = stepOf(pathname, search) !== null
    return { parent: inStep ? null : { label: parentLabel, to: parent }, current }
  }
  const title = routeFallbackTitle(pathname, search)
  // A page the console does not know (the 404 page) read "Console", which
  // did not say which page was open. A redirect keeps "Console".
  if (!title) return { parent: null, current: routeChromeLabel(pathname, search) ?? 'Console' }
  // A sidebar page (Screens is one since 2026-11-30) names itself: it read "Verify › Screens" (live walk 2026-12-01).
  if (CORE_NAV_PATHS.includes(pathname) || BUILDER_CORE_NAV_PATHS.includes(pathname)) {
    const view = hubViewEntry(pathname, search)
    return view ? { parent: { label: registryLabel(pathname) ?? title, to: pathname }, current: view.label } : { parent: null, current: title }
  }
  const section = routeSection(pathname, search)
  return { parent: { label: section?.title ?? 'Console', to: section ? null : '/dashboard' }, current: title }
}

export function ChromeBreadcrumb() {
  const { pathname, search } = useLocation()
  const ctx = usePageContext()
  const cameFrom = useBugPageOrigin(pathname, search)
  const trail = breadcrumbTrail(pathname, search, cameFrom)
  // /users has no public name, so it matches a missing page until the
  // directory publishes "All users" for a super-admin.
  const ctxMatches = !!ctx && (ctx.route === pathname || pathname.startsWith(`${ctx.route}/`))
  const namedByPage = trail.current === MISSING_PAGE_TITLE && ctxMatches
  const parent = namedByPage ? null : trail.parent
  const current = namedByPage && ctx ? ctx.title : trail.current
  const step = stepOf(pathname, search)

  return (
    <nav
      aria-label="Breadcrumb"
      className="flex min-w-0 max-w-80 shrink items-center gap-1.5 text-sm text-fg-secondary"
    >
      {step ? <span className="step-number" data-number={JOURNEY_STEPS.indexOf(step) + 1} aria-hidden="true" /> : null}
      <span className="shrink-0 text-fg [&>svg]:size-4.5" aria-hidden="true"><PageIcon pathname={pathname} /></span>
      {parent ? (
        <>
          {parent.to ? (
            <Link
              to={parent.to}
              className="inline-flex min-h-6 items-center hover:text-fg motion-safe:transition-opacity shrink-0"
            >
              {parent.label}
            </Link>
          ) : (
            <span className="inline-flex min-h-6 items-center shrink-0">{parent.label}</span>
          )}
          <span aria-hidden className="text-fg-faint">›</span>
        </>
      ) : null}
      {/* The look stays on the span: a heading's own CSS (base-and-density.css) would let a long name wrap. */}
      <h1 className="flex min-w-0">
        <span className="truncate text-base font-semibold tracking-tight text-fg" aria-current="page" title={current}>
          {current}
        </span>
      </h1>
    </nav>
  )
}
