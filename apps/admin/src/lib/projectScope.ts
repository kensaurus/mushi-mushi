/**
 * FILE: apps/admin/src/lib/projectScope.ts
 * PURPOSE: The header's "All apps" choice: which apps a page shows.
 *
 * Scope is `{ mode: 'project', projectId }` (one app, the default) or
 * `{ mode: 'all' }` (every app the caller can open, combined). All-apps mode
 * sits ON TOP of the active project instead of replacing it:
 *
 *   - `?project=<uuid>` and `mushi:active_project_id` keep the last concrete
 *     app, so `useActiveProjectId()`, `getActiveProjectIdForApi()` and every
 *     page that has not opted in behave exactly as before.
 *   - The all-apps flag lives in its own param, `?apps=all`, and its own
 *     storage key. `?project=all` would not survive: the URL sanitiser and
 *     the switcher's hydrate effect strip any non-UUID `?project=` value, and
 *     apiFetch would lose its project header on every unopted page.
 *
 * Precedence mirrors the project pin: `?apps=all` in the URL wins (shared
 * links), otherwise the stored choice (in-app links drop the query string;
 * ProjectSwitcher writes the param back). Picking an app clears both.
 *
 * Pages opt in through ALL_APPS_ROUTES and read `useProjectScope()`. On a
 * one-app page the header chip names the app and `?apps=all` leaves the URL
 * (the choice stays stored); there is no banner (owner 2026-12-06). A mixed
 * page (/checks) shows no All apps chip: some of its cards are one app, some
 * are not.
 */

import { useCallback, useSyncExternalStore } from 'react'
import { createSearchParams, useLocation, useNavigate, useSearchParams, type SetURLSearchParams } from 'react-router-dom'
import { PHONE_QUERY } from './phone'
import {
  ACTIVE_PROJECT_QUERY_PARAM,
  getActiveProjectIdSnapshot,
  isValidProjectId,
  pickActiveProject,
  useActiveProjectSignal,
} from './activeProject'

export const PROJECT_SCOPE_QUERY_PARAM = 'apps'
/** @internal Exported for tests only. */
export const PROJECT_SCOPE_STORAGE_KEY = 'mushi:project_scope'
export const ALL_APPS_VALUE = 'all'
/** @internal Exported for tests only. */
export const PROJECT_SCOPE_EVENT = 'mushi:project-scope-change'

export type ProjectScope = { mode: 'project'; projectId: string | null } | { mode: 'all' }
type ProjectScopeMode = ProjectScope['mode']

// ── Opt-in registry ─────────────────────────────────────────────────────────

/**
 * Pages that combine every app when "All apps" is chosen. Each one reads
 * `useProjectScope()` and calls an API that aggregates without a project id.
 *
 *   /ci — GET /v1/admin/ci/overview without project_id reads every project
 *         the caller can open (routes/ci.ts, callerProjectIds).
 *   /fixes?view=pipeline — GET /v1/admin/pipeline without projectId reads
 *         every project the caller can open (routes/pipeline.ts). It was
 *         /pipeline until ADR 0075 batch 2 made it a view of Fixes; the rest
 *         of Fixes stays one app.
 *   /reports — the list, severity tiles, quick-filter counts and
 *         /reports/stats?apps=all. The page omits the project pin; rows carry
 *         the app name. Report detail (/reports/:id) stays one report.
 *         Stats aggregate only when that query is sent.
 *
 * On a phone also Home and the Fixes queue: one list of what needs you in every app
 * (lib/allAppsNeedYou.ts). Wide screens keep one app there.
 *
 * Not opted in (their list APIs drop to "all projects" without a project id,
 * but the pages assume one app: rows carry no app name, and actions, filters
 * and counts are per app): /fixes, /releases, /lessons.
 */
const ALL_APPS_ROUTES: readonly string[] = ['/ci', '/pipeline']
/** Fixes (/fixes) views that combine every app: the Pipeline view, the old /pipeline page. */
const FIXES_ALL_APPS_VIEWS: readonly string[] = ['pipeline']
/** Exact paths only — a prefix would also opt in /reports/:id. */
const ALL_APPS_EXACT: readonly string[] = ['/reports']

/**
 * Pages that never show one app's data, so the one-app notice would be wrong
 * on them: the account-wide portfolio, the project list, team settings, and
 * Providers & AI routes (the platform's provider accounts, never one app's;
 * it said "This page shows one app at a time", 2026-11-18). Help & support
 * lists your tickets to the Mushi team across every app, each with its app
 * name (console audit 2026-11-21). Ops is every app's events for the team,
 * filtered by app in its own URL (report 5b386672: it said "one app at a time").
 */
const ACCOUNT_WIDE_ROUTE_PREFIXES: readonly string[] = ['/portfolio', '/projects', '/org/', '/providers', '/revenue', '/users', '/docs-bridge', '/feedback', '/ops']

type AllAppsSupport = 'combined' | 'account' | 'single' | 'mixed'

function matchesRoute(pathname: string, route: string): boolean {
  if (route.endsWith('/')) return pathname.startsWith(route)
  return pathname === route || pathname.startsWith(`${route}/`)
}

/**
 * Team (/team) views that are the whole team, never one app. `/org/:slug/settings/members`
 * lands on `/team?view=members` (via /organization/members), so the '/org/' prefix
 * above never matched by the time the page rendered, and the members list said
 * "This page shows one app at a time" (fresh-eyes 2026-11-18). Billing, AI spend,
 * audit and storage still read the open app, so only these views opt out.
 */
const TEAM_ACCOUNT_WIDE_VIEWS: readonly string[] = ['members']

/**
 * Apps (/portfolio) views that read the open app, never every app: they were
 * Home's views until ADR 0069 and still show one app at a time.
 */
const APPS_ONE_APP_VIEWS: readonly string[] = ['users', 'funnels', 'insights']

/**
 * Pages that mix one app's data with other scopes. The one-app notice would
 * name only the open app. /checks lists that app's tests next to Providers
 * (every app) and Mushi Mushi health (the product, and this app's code).
 * The header chip still names the app those one-app cards use.
 */
const MIXED_SCOPE_EXACT: readonly string[] = ['/checks']

/** Home, and Fixes without another view. */
function phoneCombines(pathname: string, view: string | null): boolean {
  return pathname === '/dashboard' || (pathname === '/fixes' && (view ?? 'queue') === 'queue')
}

/**
 * How a route behaves in all-apps mode. `search` defaults to the current URL's
 * query; it only matters for the Team and Apps pages' views.
 */
export function allAppsSupportFor(pathname: string, search?: string, phone = false): AllAppsSupport {
  // `/projects/:pid/qa-coverage/:storyId` is one app's story (a redirect).
  if (/^\/projects\/[^/]+\//.test(pathname)) return 'single'
  const query = () => search ?? (typeof window !== 'undefined' ? window.location.search : '')
  if (phone && phoneCombines(pathname, new URLSearchParams(query()).get('view'))) return 'combined'
  if (pathname === '/portfolio' && APPS_ONE_APP_VIEWS.includes(new URLSearchParams(query()).get('view') ?? '')) return 'single'
  if (pathname === '/team') {
    // No `view` is the first view, Members (lib/pageHubs.ts drops it from the URL).
    const view = new URLSearchParams(query()).get('view') ?? 'members'
    if (TEAM_ACCOUNT_WIDE_VIEWS.includes(view)) return 'account'
  }
  if (pathname === '/fixes' && FIXES_ALL_APPS_VIEWS.includes(new URLSearchParams(query()).get('view') ?? '')) return 'combined'
  if (ALL_APPS_EXACT.includes(pathname)) return 'combined'
  if (ALL_APPS_ROUTES.some((r) => matchesRoute(pathname, r))) return 'combined'
  if (ACCOUNT_WIDE_ROUTE_PREFIXES.some((r) => matchesRoute(pathname, r))) return 'account'
  if (MIXED_SCOPE_EXACT.includes(pathname)) return 'mixed'
  return 'single'
}

/**
 * Header chip while the switcher is in All apps. Combined and account pages
 * say "All apps". A mixed page keeps the open app's name and does not claim
 * the whole page is that one app. One-app pages name the app they show.
 */
export function scopeChipTitle(support: AllAppsSupport, allApps: boolean, appName: string): { name: string; title: string } {
  if (allApps && (support === 'combined' || support === 'account')) {
    return { name: 'All apps', title: `All apps (pages that show one app use ${appName})` }
  }
  if (allApps && support === 'mixed') {
    return { name: appName, title: `App: ${appName}. All apps stays on elsewhere.` }
  }
  if (allApps) {
    return { name: appName, title: `This page shows one app at a time: ${appName}. All apps stays on elsewhere.` }
  }
  return { name: appName, title: `App: ${appName}` }
}

// ── Store ───────────────────────────────────────────────────────────────────

function readStoredAllApps(): boolean {
  if (typeof window === 'undefined') return false
  try {
    return window.localStorage.getItem(PROJECT_SCOPE_STORAGE_KEY) === ALL_APPS_VALUE
  } catch {
    return false
  }
}

/** Stored choice only (the URL can override it; see resolveProjectScopeMode). */
export function getStoredProjectScopeMode(): ProjectScopeMode {
  return readStoredAllApps() ? 'all' : 'project'
}

/** Persist the choice. Idempotent: an unchanged value fires no event. */
export function setStoredProjectScopeMode(mode: ProjectScopeMode): void {
  if (typeof window === 'undefined') return
  if (getStoredProjectScopeMode() === mode) return
  try {
    if (mode === 'all') window.localStorage.setItem(PROJECT_SCOPE_STORAGE_KEY, ALL_APPS_VALUE)
    else window.localStorage.removeItem(PROJECT_SCOPE_STORAGE_KEY)
  } catch {
    // Storage disabled: the URL param still carries the choice.
  }
  window.dispatchEvent(new CustomEvent(PROJECT_SCOPE_EVENT, { detail: { mode } }))
}

/**
 * A link that names one app opens that app. `?project=<uuid>` without
 * `?apps=all` (a deep link from MCP, an email, Slack, a bookmark) used to land
 * on every app combined when All apps was the stored choice: the switcher wrote
 * `&apps=all` back and Bugs and Pipeline listed every app (console review
 * 2026-11-22). Call it with the query of the first URL the console opens on (a
 * page load, or the `next` path after sign-in), before anything renders.
 *
 * In-app navigation never comes through here: while All apps is on, the
 * switcher keeps `?apps=all` in the address, so a reload or a shared copy of
 * that address stays combined.
 *
 * Returns whether it left All apps.
 */
export function adoptLinkedAppScope(search: string, pathname = ''): boolean {
  // On a phone a link to one bug (a notice) opens that bug alone, with no list round it: the choice stays.
  if (/\/reports\/[^/]+\/?$/.test(pathname) && window.matchMedia?.(PHONE_QUERY).matches) return false
  const params = new URLSearchParams(search)
  if (params.get(PROJECT_SCOPE_QUERY_PARAM) === ALL_APPS_VALUE) return false
  if (!isValidProjectId(params.get(ACTIVE_PROJECT_QUERY_PARAM))) return false
  if (getStoredProjectScopeMode() !== 'all') return false
  setStoredProjectScopeMode('project')
  return true
}

function subscribeProjectScope(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => {}
  const onStorage = (event: StorageEvent) => {
    if (event.key === PROJECT_SCOPE_STORAGE_KEY) listener()
  }
  window.addEventListener(PROJECT_SCOPE_EVENT, listener)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(PROJECT_SCOPE_EVENT, listener)
    window.removeEventListener('storage', onStorage)
  }
}

function useStoredProjectScopeMode(): ProjectScopeMode {
  return useSyncExternalStore(subscribeProjectScope, getStoredProjectScopeMode, () => 'project')
}

/**
 * `?apps=all` wins; any other `?apps=` value is ignored; else the stored choice.
 * @internal Exported for tests only.
 */
export function resolveProjectScopeMode(urlValue: string | null, stored: ProjectScopeMode): ProjectScopeMode {
  if (urlValue === ALL_APPS_VALUE) return 'all'
  return stored
}

// ── Hooks ───────────────────────────────────────────────────────────────────

/** Just the mode, for chrome (switcher, notice) that does not need the id. */
export function useProjectScopeMode(): ProjectScopeMode {
  const [searchParams] = useSearchParams()
  const stored = useStoredProjectScopeMode()
  return resolveProjectScopeMode(searchParams.get(PROJECT_SCOPE_QUERY_PARAM), stored)
}

/**
 * Header scope for a combined page's API calls. `enumeration` omits
 * `X-Mushi-Project-Id`, so list endpoints count every app the caller can
 * open. One-app pages must not use this — they keep the pin on purpose.
 */
export function combinedFetchScope(mode: ProjectScopeMode): 'enumeration' | 'project' {
  return mode === 'all' ? 'enumeration' : 'project'
}

/**
 * The scope an opted-in page should show. Pages that are not in
 * ALL_APPS_ROUTES keep using `useActiveProjectId()`, which in all-apps mode
 * still returns the last concrete app.
 */
export function useProjectScope(): ProjectScope {
  const mode = useProjectScopeMode()
  const [searchParams] = useSearchParams()
  // Re-render when the stored project changes (same reads as useActiveProjectId).
  useActiveProjectSignal()
  if (mode === 'all') return { mode: 'all' }
  const fromUrl = searchParams.get(ACTIVE_PROJECT_QUERY_PARAM)
  return { mode: 'project', projectId: isValidProjectId(fromUrl) ? fromUrl : getActiveProjectIdSnapshot() }
}

/**
 * `useSearchParams`, but its setter keeps the `#hash`. React Router's setter
 * navigates to a bare `?…`, which drops it, so `/settings?tab=ci-cost` lost
 * its section the moment the switcher added `?project=` (console sweep,
 * 2026-10-28). Use it for every write that only adds a scope param.
 */
export function useSearchParamsKeepingHash(): [URLSearchParams, SetURLSearchParams] {
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const { hash } = useLocation()
  const setSearchParams = useCallback<SetURLSearchParams>(
    (nextInit, navigateOpts) => {
      const next = createSearchParams(typeof nextInit === 'function' ? nextInit(searchParams) : nextInit)
      navigate({ search: `?${next}`, hash }, navigateOpts)
    },
    [navigate, searchParams, hash],
  )
  return [searchParams, setSearchParams]
}

/** Switch between one app and all apps, in storage and the URL together. */
export function useSetProjectScopeMode(): (mode: ProjectScopeMode) => void {
  const [, setSearchParams] = useSearchParamsKeepingHash()
  return useCallback(
    (mode: ProjectScopeMode) => {
      setStoredProjectScopeMode(mode)
      setSearchParams((prev) => withProjectScopeParam(prev, mode), { replace: true })
    },
    [setSearchParams],
  )
}

/**
 * A person chose one app from a combined view (AppGroupSection's "Open →"): leave All apps
 * and pin that app, as picking it in the header switcher does. All-apps mode lives in
 * storage, so a plain link to `?project=<id>` would land on the combined page again.
 * Pair it with a link whose URL carries `?project=<id>` and no `?apps=all`.
 */
export function openAppOnly(projectId: string): void {
  if (!isValidProjectId(projectId)) return
  setStoredProjectScopeMode('project')
  pickActiveProject(projectId)
}

/** A copy of `params` with `?apps=` set for `mode` (removed for one app). */
function withProjectScopeParam(params: URLSearchParams, mode: ProjectScopeMode): URLSearchParams {
  const next = new URLSearchParams(params)
  if (mode === 'all') next.set(PROJECT_SCOPE_QUERY_PARAM, ALL_APPS_VALUE)
  else next.delete(PROJECT_SCOPE_QUERY_PARAM)
  return next
}

// ── Open the header switcher from elsewhere ─────────────────────────────────

export const OPEN_PROJECT_SWITCHER_EVENT = 'mushi:open-project-switcher'

/** Ask the header's ProjectSwitcher to open its dropdown (the notice's "Switch app"). */
export function requestOpenProjectSwitcher(): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new Event(OPEN_PROJECT_SWITCHER_EVENT))
}
