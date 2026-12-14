/**
 * FILE: apps/admin/src/lib/sidebarTree.ts
 * PURPOSE: Where every console page sits in the sidebar (owner, 2026-10-27:
 *          "some of the pages and subpages are not showing on the sidebar").
 *
 *          - The top level (BUILDER_CORE_NAV_PATHS: Home, then the owner's North
 *            Star order, 2026-12-14, P3) is always listed.
 *          - Every other page sits under one top-level page, folded until you
 *            open it or are in that family (NAV_CHILDREN, by cycle section:
 *            SECTION_PARENT), so /qa-coverage shows Health › Scheduled tests.
 *            "More pages" is gone (ADR 0069 amendment 2026-12-14, Proposed).
 *          - A Lab the user keeps in the sidebar is listed in the Labs group
 *            and leaves its parent's list.
 *
 *          sidebarTree.test.ts proves every sidebar-eligible registry page has
 *          a place, so a new page cannot go missing again.
 */

import { LAB_FEATURES } from './labs'
import {
  BUILDER_CORE_NAV_PATHS,
  CHECK_GROUPS,
  CHECK_SUB_GROUPS,
  NAV_REGISTRY,
  NAV_SECTION_META,
  type CheckSubGroupId,
  type NavRegistryEntry,
  type NavSectionId,
} from './navRegistry'

/**
 * The top-level page each cycle section's pages sit under (owner's North Star UI spec, 2026-12-14,
 * P3; ADR 0069 amendment, Proposed): set-up and account pages under Settings, the other bug pages
 * under Bugs, the other fix pages under Fixes, and the checks and the ship-and-watch pages under
 * Health (/checks). The rule is by section, so a new page has a place the day it is registered.
 */
const SECTION_PARENT: Readonly<Record<NavSectionId, string>> = {
  start: '/settings',
  plan: '/reports',
  do: '/fixes',
  check: '/checks',
  act: '/checks',
  workspace: '/settings',
}

/** Pages the sidebar footer links to itself, so no parent lists them. */
const FOOTER_NAV_PATHS: readonly string[] = ['/feedback']

const TOP_LEVEL: ReadonlySet<string> = new Set(BUILDER_CORE_NAV_PATHS)

/** A registry page that sits under a top-level page: a sidebar page, not top level, not in the footer. */
function isSubPage(e: NavRegistryEntry): boolean {
  return e.inSidebar !== false && !TOP_LEVEL.has(e.path) && !FOOTER_NAV_PATHS.includes(e.path)
}

/** Health's group for a page: its CHECK_GROUPS group, a check of the app's own otherwise, or Ship & watch. */
function healthGroupOf(e: NavRegistryEntry): CheckSubGroupId | 'act' {
  if (e.sectionId === 'act') return 'act'
  return CHECK_GROUPS.find((g) => g.paths.includes(e.path))?.id ?? 'system-health'
}

/** Health's headed groups: the three check groups (CHECK_GROUPS order first), then Ship & watch. */
function healthGroups(): Array<{ id: string; title: string; paths: string[] }> {
  const subs = NAV_REGISTRY.filter((e) => isSubPage(e) && SECTION_PARENT[e.sectionId] === '/checks')
  const ordered = (id: CheckSubGroupId | 'act') => {
    const listed = CHECK_GROUPS.find((g) => g.id === id)?.paths ?? []
    const inGroup = subs.filter((e) => healthGroupOf(e) === id).map((e) => e.path)
    return [...listed.filter((p) => inGroup.includes(p)), ...inGroup.filter((p) => !listed.includes(p))]
  }
  return [
    ...CHECK_GROUPS.map((g) => ({ id: g.id, title: CHECK_SUB_GROUPS[g.id].title, paths: ordered(g.id) })),
    { id: 'act', title: NAV_SECTION_META.act.title, paths: ordered('act') },
  ].filter((g) => g.paths.length > 0)
}

/**
 * Headed groups for a parent's sub-pages: Health by check group then Ship & watch, Settings by
 * section. Bugs and Fixes list theirs with no heading.
 */
const NAV_CHILD_GROUPS: Readonly<Record<string, ReadonlyArray<{ id: string; title: string; paths: readonly string[] }>>> = {
  '/checks': healthGroups(),
  '/settings': (['start', 'workspace'] as const)
    .map((id) => ({
      id,
      title: NAV_SECTION_META[id].title,
      paths: NAV_REGISTRY.filter((e) => isSubPage(e) && e.sectionId === id).map((e) => e.path),
    }))
    .filter((g) => g.paths.length > 0),
}

/**
 * The sub-pages under each top-level page, every sidebar page that is not top level exactly once
 * (sidebarTree.test.ts proves it). Bugs, Fixes and Settings keep their own tabs at the top of the
 * page; these rows are other pages, never those tabs.
 */
export const NAV_CHILDREN: Readonly<Record<string, readonly string[]>> = (() => {
  const out: Record<string, string[]> = {}
  for (const [parent, groups] of Object.entries(NAV_CHILD_GROUPS)) out[parent] = groups.flatMap((g) => [...g.paths])
  for (const e of NAV_REGISTRY) {
    const parent = SECTION_PARENT[e.sectionId]
    if (!isSubPage(e) || NAV_CHILD_GROUPS[parent]) continue
    ;(out[parent] ??= []).push(e.path)
  }
  return out
})()

export interface SidebarViewer {
  isOperator: boolean
  isSuperAdmin: boolean
}

function visibleToViewer(entry: Pick<NavRegistryEntry, 'superAdmin' | 'operatorOnly'>, viewer: SidebarViewer): boolean {
  return (!entry.superAdmin || viewer.isSuperAdmin) && (!entry.operatorOnly || viewer.isOperator)
}

/**
 * Whether a nav path is the page you are on. A path with `?view=` or `?tab=`
 * matches only that view; a bare path matches itself and anything under it.
 */
export function isNavPathActive(pathname: string, search: string, navPath: string): boolean {
  const [base, query] = navPath.split('?') as [string, string | undefined]
  const onBase = base === '/' ? pathname === '/' : pathname === base || pathname.startsWith(`${base}/`)
  if (!onBase) return false
  if (!query) return true
  const want = new URLSearchParams(query)
  const have = new URLSearchParams(search)
  for (const [key, value] of want) if (have.get(key) !== value) return false
  return true
}

/**
 * The top-level row that is the page you are on, when one is: the most specific match, so the
 * Signals row (/reports?view=signals) is current on that view and Bugs (/reports) is not.
 * @internal Exported for tests.
 */
export function activeTopLevel(pathname: string, search: string): string | null {
  const hits = BUILDER_CORE_NAV_PATHS.filter((p) => isNavPathActive(pathname, search, p))
  if (hits.length === 0) return null
  return hits.find((p) => p.includes('?')) ?? hits.sort((a, b) => b.length - a.length)[0]!
}

/** Whether a sidebar row is current: a top-level row only when it is the most specific match. */
export function isSidebarRowCurrent(pathname: string, search: string, navPath: string): boolean {
  if (!isNavPathActive(pathname, search, navPath)) return false
  return !TOP_LEVEL.has(navPath) || activeTopLevel(pathname, search) === navPath
}

/**
 * Super-admin pages answer everyone else with a look-alike 404 (UsersPage), so no family is named
 * for them: naming "Settings" there would give the page away (as buildRouteTitleMatchers does).
 */
const SUPER_ADMIN_PATHS: ReadonlySet<string> = new Set(NAV_REGISTRY.filter((e) => e.superAdmin).map((e) => e.path))

/** The top-level page whose family the current page belongs to, if any. */
export function activeParent(pathname: string, search: string): string | null {
  for (const [parent, children] of Object.entries(NAV_CHILDREN)) {
    if (children.some((child) => !SUPER_ADMIN_PATHS.has(child) && isNavPathActive(pathname, search, child))) return parent
  }
  const top = activeTopLevel(pathname, search)
  return top && NAV_CHILDREN[top] ? top : null
}

/** A headed run of sub-pages under a top-level page (Health › Your app, …); `title` null = no heading. */
export interface SidebarChildGroup {
  id: string
  title: string | null
  entries: NavRegistryEntry[]
}

/**
 * The sub-pages each top-level page lists for this viewer (spec P3): every page they may open that is
 * not top level, not a Lab kept in the Labs group, and not a Lab hidden while off. Keyed by parent;
 * a parent with nothing to list is left out.
 */
export function sidebarChildren(viewer: SidebarViewer, pinnedLabIds: ReadonlySet<string>): Readonly<Record<string, SidebarChildGroup[]>> {
  const pinned = new Set(LAB_FEATURES.filter((f) => pinnedLabIds.has(f.id)).map((f) => f.paths[0]))
  // A Lab marked hiddenWhenOff has no row while it is off (housekeeping 2026-12-06): URL, ⌘K and
  // Settings › Labs still open it.
  const hiddenWhileOff = new Set(LAB_FEATURES.filter((f) => f.hiddenWhenOff && !pinnedLabIds.has(f.id)).flatMap((f) => f.paths))
  const byPath = new Map(NAV_REGISTRY.map((e) => [e.path, e] as const))
  const pick = (paths: readonly string[]) =>
    paths
      .map((p) => byPath.get(p))
      .filter((e): e is NavRegistryEntry => e != null && !pinned.has(e.path) && !hiddenWhileOff.has(e.path) && visibleToViewer(e, viewer))
  const out: Record<string, SidebarChildGroup[]> = {}
  for (const [parent, kids] of Object.entries(NAV_CHILDREN)) {
    const headed = NAV_CHILD_GROUPS[parent]
    const groups = headed
      ? headed.map((g) => ({ id: g.id, title: g.title, entries: pick(g.paths) }))
      : [{ id: parent, title: null, entries: pick(kids) }]
    const shown = groups.filter((g) => g.entries.length > 0)
    if (shown.length > 0) out[parent] = shown
  }
  return out
}

/**
 * Every path the sidebar lists under a top-level page for this viewer.
 * @internal Exported for tests.
 */
export function sidebarChildPaths(children: Readonly<Record<string, SidebarChildGroup[]>>): string[] {
  return Object.values(children).flatMap((groups) => groups.flatMap((g) => g.entries.map((e) => e.path)))
}
