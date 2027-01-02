/**
 * FILE: apps/admin/src/lib/sidebarTree.ts
 * PURPOSE: Where every console page sits in the sidebar (owner, 2026-10-27:
 *          "some of the pages and subpages are not showing on the sidebar";
 *          owner, 2026-12-18: "the grouping the ordering is weird").
 *
 *          - The places are Home, the five steps of the work (Catch, Fix, Check, Ship, Improve) and
 *            Settings (ADR 0166). The menu lists them (nav/PlaceMenu, ADR 0168).
 *          - Every page sits in one place, in one group. The page's registry `navGroup` decides both
 *            (ADR 0148), so the menu, the phone's menu, "Choose sidebar
 *            pages", ⌘K and the breadcrumb read the same place.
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
  JOURNEY_STEPS,
  NAV_GROUPS,
  NAV_PARENTS,
  NAV_PARENT_ORDER,
  NAV_REGISTRY,
  navGroupEntries,
  navParentOf,
  pageEntryFor,
  pathQueryMatches,
  type JourneyStepId,
  type NavParentId,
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

/** Each place's groups with every page in them, its first page included; Operator is kept apart. */
const PLACE_GROUPS: ReadonlyArray<{ place: NavParentId; groups: readonly ChildGroupDef[] }> = NAV_PARENT_ORDER.filter((id) => id !== 'operator').map((place) => ({
  place,
  groups: NAV_GROUPS.filter((g) => g.parent === place).map((g) => ({
    id: g.id,
    title: g.title,
    paths: navGroupEntries(g.id).filter((e) => !FOOTER_NAV_PATHS.includes(e.path)).map((e) => e.path),
  })),
}))

/** The same groups by first page, without that page. */
const NAV_CHILD_GROUPS: Readonly<Record<string, readonly ChildGroupDef[]>> = Object.fromEntries(
  PLACE_GROUPS.flatMap(({ place, groups }) => {
    const first = NAV_PARENTS[place].path
    const rest = groups.map((g) => ({ ...g, paths: g.paths.filter((p) => p !== first) })).filter((g) => g.paths.length > 0)
    return first && rest.length > 0 ? [[first, rest] as const] : []
  }),
)

/** The Operator section's groups (ADR 0148): Mushi Mushi's own machinery. */
const OPERATOR_NAV_GROUPS: readonly ChildGroupDef[] = NAV_GROUPS.filter((g) => g.parent === 'operator').map((g) => ({
  id: g.id,
  title: g.title,
  paths: navGroupEntries(g.id).filter(isSubPage).map((e) => e.path),
}))

/** Every path in the Operator section. @internal Exported for tests. */
export const OPERATOR_NAV_PATHS: readonly string[] = OPERATOR_NAV_GROUPS.flatMap((g) => [...g.paths])

/**
 * The other pages of each place, by its first page: every page of the menu that is no first page, not
 * in the footer and not an Operator page exactly once (sidebarTree.test.ts proves it).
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
  return pathQueryMatches(navPath, search)
}

/**
 * The first page of a place that is the page you are on, when one is: the most specific match.
 * @internal Exported for tests.
 */
function activeTopLevel(pathname: string, search: string): string | null {
  const hits = BUILDER_CORE_NAV_PATHS.filter((p) => isNavPathActive(pathname, search, p))
  if (hits.length === 0) return null
  return hits.find((p) => p.includes('?')) ?? hits.sort((a, b) => b.length - a.length)[0]!
}

/**
 * Whether a menu row is the page you are on. A view that is a page of its own (`/health?view=code`)
 * is that page only: the operators' row for `/health` stays unmarked there.
 */
export function isSidebarRowCurrent(pathname: string, search: string, navPath: string): boolean {
  if (!isNavPathActive(pathname, search, navPath)) return false
  const open = pageEntryFor(pathname, search)
  if (open?.path.includes('?') && open.path !== navPath) return false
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

/** The place the page you are on belongs to: Home, a step, Settings or Operator. Null for an address with no page. */
export function activePlace(pathname: string, search: string): NavParentId | null {
  const entry = pageEntryFor(pathname, search)
  return !entry || entry.superAdmin ? null : navParentOf(entry)
}

/** The step the page you are on belongs to, for its colour. Null on Home, Settings and Operator pages. */
export function stepOf(pathname: string, search: string): JourneyStepId | null {
  const place = activePlace(pathname, search)
  return JOURNEY_STEPS.find((id) => id === place) ?? null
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

/** One place with the pages this viewer may open in it, its first page among them (ADR 0166). */
export interface SidebarPlace {
  id: NavParentId
  groups: SidebarChildGroup[]
}

/** Every place in order, for the menu beside the page and the phone's menu. */
export function sidebarPlaces(viewer: SidebarViewer, choices: SidebarChoices): SidebarPlace[] {
  const hidden = hiddenOptionalPaths(choices)
  return PLACE_GROUPS.map(({ place, groups }) => ({ id: place, groups: groupsFor(groups, viewer, hidden) }))
}

/**
 * The places with the page you are on among them. A page you hid, or one the menu does not list for you, still
 * opens by a link: for that visit it has its row under its step, so the menu always says where you are (ADR 0176 §3).
 * Operator's own pages have no step, and "Help & support" has its row at the foot.
 */
export function withOpenPage(places: SidebarPlace[], pathname: string, search: string): SidebarPlace[] {
  const open = pageEntryFor(pathname, search)
  const at = activePlace(pathname, search)
  if (!open || at === null || FOOTER_NAV_PATHS.includes(open.path)) return places
  if (places.some((p) => p.groups.some((g) => g.entries.some((e) => isSidebarRowCurrent(pathname, search, e.path))))) return places
  return places.map((p) => (p.id === at ? { ...p, groups: [...p.groups, { id: `${at}-open`, title: null, entries: [open] }] } : p))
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
