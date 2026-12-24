/**
 * FILE: apps/admin/src/lib/sidebarTree.ts
 * PURPOSE: Where every console page sits in the sidebar (owner, 2026-10-27:
 *          "some of the pages and subpages are not showing on the sidebar";
 *          owner, 2026-12-18: "the grouping the ordering is weird").
 *
 *          - The top level (BUILDER_CORE_NAV_PATHS) is always listed, in the order of the job:
 *            Home | Bugs, Signals | Fixes, Sign-offs | Screens, Health, Promises | Settings.
 *          - Every other page sits under one top-level page, in one headed group, folded until you
 *            open it or are in that family. The page's registry `navGroup` decides both (ADR 0148),
 *            so the sidebar, "Choose sidebar pages", ⌘K and the breadcrumb read the same place.
 *          - Mushi Mushi's own machinery sits in the Operator section, for operators only. Operator
 *            is not a page, so it is not in NAV_CHILDREN (keyed by top-level path).
 *          - An optional page the person hid (lib/sidebarPages.ts) has no row; it still opens by URL
 *            and ⌘K.
 *
 *          sidebarTree.test.ts proves every sidebar-eligible registry page has
 *          a place, so a new page cannot go missing again.
 */

import { hiddenOptionalPaths, type SidebarChoices } from './sidebarPages'
import {
  BUILDER_CORE_NAV_PATHS,
  NAV_GROUPS,
  NAV_PARENTS,
  NAV_REGISTRY,
  navGroupEntries,
  type NavRegistryEntry,
} from './navRegistry'

/** Pages the sidebar footer links to itself, so no parent lists them. */
const FOOTER_NAV_PATHS: readonly string[] = ['/feedback']

const TOP_LEVEL: ReadonlySet<string> = new Set(BUILDER_CORE_NAV_PATHS)

/** A registry page that sits under a parent: a sidebar page, not top level, not in the footer. */
function isSubPage(e: NavRegistryEntry): boolean {
  return e.inSidebar !== false && !TOP_LEVEL.has(e.path) && !FOOTER_NAV_PATHS.includes(e.path)
}

/** A headed run of a parent's sub-pages, before the viewer's role and choices are applied. */
interface ChildGroupDef {
  id: string
  title: string | null
  paths: readonly string[]
}

/** Each top-level page's groups, in NAV_GROUPS order; Operator is kept apart (OPERATOR_NAV_GROUPS). */
const NAV_CHILD_GROUPS: Readonly<Record<string, readonly ChildGroupDef[]>> = (() => {
  const out: Record<string, ChildGroupDef[]> = {}
  for (const g of NAV_GROUPS) {
    const parentPath = NAV_PARENTS[g.parent].path
    if (!parentPath) continue
    const paths = navGroupEntries(g.id).filter(isSubPage).map((e) => e.path)
    if (paths.length > 0) (out[parentPath] ??= []).push({ id: g.id, title: g.title, paths })
  }
  return out
})()

/** The Operator section's groups (ADR 0148): Mushi Mushi's own machinery. */
const OPERATOR_NAV_GROUPS: readonly ChildGroupDef[] = NAV_GROUPS.filter((g) => g.parent === 'operator').map((g) => ({
  id: g.id,
  title: g.title,
  paths: navGroupEntries(g.id).filter(isSubPage).map((e) => e.path),
}))

/** Every path in the Operator section. @internal Exported for tests. */
export const OPERATOR_NAV_PATHS: readonly string[] = OPERATOR_NAV_GROUPS.flatMap((g) => [...g.paths])

/**
 * The sub-pages under each top-level page, every sidebar page that is not top level, not in the
 * footer and not an Operator page exactly once (sidebarTree.test.ts proves it). Bugs, Fixes and
 * Settings keep their own tabs at the top of the page; these rows are other pages, never those tabs.
 */
export const NAV_CHILDREN: Readonly<Record<string, readonly string[]>> = Object.fromEntries(
  Object.entries(NAV_CHILD_GROUPS).map(([parent, groups]) => [parent, groups.flatMap((g) => [...g.paths])]),
)

export interface SidebarViewer {
  isOperator: boolean
  isSuperAdmin: boolean
  /** Someone else's console: the pages of Mushi Mushi Cloud's own services are not in it. */
  isSelfHosted?: boolean
}

function visibleToViewer(entry: Pick<NavRegistryEntry, 'superAdmin' | 'operatorOnly' | 'cloudOnly'>, viewer: SidebarViewer): boolean {
  return (!entry.superAdmin || viewer.isSuperAdmin) && (!entry.operatorOnly || viewer.isOperator) && !(entry.cloudOnly && viewer.isSelfHosted)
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
 * Signals row (/signals) is current on its page and Bugs (/reports) is not.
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

/** A headed run of sub-pages under a top-level page (Health › Tests, …); `title` null = no heading. */
export interface SidebarChildGroup {
  id: string
  title: string | null
  entries: NavRegistryEntry[]
}

const BY_PATH: ReadonlyMap<string, NavRegistryEntry> = new Map(NAV_REGISTRY.map((e) => [e.path, e] as const))

function groupsFor(defs: readonly ChildGroupDef[], viewer: SidebarViewer, hidden: ReadonlySet<string>): SidebarChildGroup[] {
  return defs
    .map((g) => ({
      id: g.id,
      title: g.title,
      entries: g.paths
        .map((p) => BY_PATH.get(p))
        .filter((e): e is NavRegistryEntry => e != null && !hidden.has(e.path) && visibleToViewer(e, viewer)),
    }))
    .filter((g) => g.entries.length > 0)
}

/**
 * The sub-pages each top-level page lists for this viewer: every page they may open that is not
 * top level and that they have not hidden (lib/sidebarPages.ts). Keyed by parent; a parent with
 * nothing to list is left out.
 */
export function sidebarChildren(viewer: SidebarViewer, choices: SidebarChoices): Readonly<Record<string, SidebarChildGroup[]>> {
  const hidden = hiddenOptionalPaths(choices)
  const out: Record<string, SidebarChildGroup[]> = {}
  for (const [parent, defs] of Object.entries(NAV_CHILD_GROUPS)) {
    const shown = groupsFor(defs, viewer, hidden)
    if (shown.length > 0) out[parent] = shown
  }
  return out
}

/**
 * The Operator section's rows for this viewer (ADR 0148): empty for anyone who is not an operator,
 * so a builder never sees the word. All users needs a super-admin.
 */
export function sidebarOperatorGroups(viewer: SidebarViewer, choices: SidebarChoices): SidebarChildGroup[] {
  if (!viewer.isOperator && !viewer.isSuperAdmin) return []
  return groupsFor(OPERATOR_NAV_GROUPS, viewer, hiddenOptionalPaths(choices))
}

/**
 * Every path the sidebar lists under a top-level page for this viewer.
 * @internal Exported for tests.
 */
export function sidebarChildPaths(children: Readonly<Record<string, SidebarChildGroup[]>>): string[] {
  return Object.values(children).flatMap((groups) => groups.flatMap((g) => g.entries.map((e) => e.path)))
}
