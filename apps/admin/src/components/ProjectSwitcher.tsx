/**
 * FILE: apps/admin/src/components/ProjectSwitcher.tsx
 * PURPOSE: Compact dropdown in the layout header that lets the user pick
 *          which project the admin console is currently focused on. Persists
 *          choice in URL `?project=…` (so links shared between teammates carry
 *          context) AND `localStorage` (so the choice survives reloads).
 *
 *          Reads from `useSetupStatus()` so the switcher is always in sync with
 *          the dashboard banner — no second source of truth. The chip's words
 *          come from `scopeChipTitle`: a mixed page such as /checks keeps the
 *          open app and does not say the whole page is that one app.
 */

import { ADD_FIRST_APP_TO } from '../lib/noAppCopy'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { useSetupStatus, type SetupProject } from '../lib/useSetupStatus'
import { knownNeeds, subscribeNeeds } from '../lib/needsYouStore'
import {
  ACTIVE_PROJECT_QUERY_PARAM,
  clearActiveProject,
  getActiveProjectIdSnapshot,
  isValidProjectId,
  pickActiveProject,
  refetchProjectData,
  setActiveProjectIdSnapshot,
} from '../lib/activeProject'
import { PLAN_APP_LIMIT_TITLE, PLANS_HREF, useCreateProject, type CreatedProject } from '../lib/useCreateProject'
import { Modal } from './Modal'
import { ProjectCreatedSuccessPanel } from './ProjectCreatedSuccessPanel'
import { ACTIVE_ORG_QUERY_PARAM, getActiveOrgIdSnapshot, setActiveOrgIdSnapshot, useActiveOrgSignal } from '../lib/activeOrg'
import {
  PROJECT_DIRECTORY_PATH,
  TEAM_AUTO_SWITCH_EVENT,
  claimSwitchAnnouncement,
  lastTeamProject,
  listBelongsToTeam,
  readProjectDirectory,
  rememberProjectTeams,
  rememberTeamProject,
  resolveTeamForProject,
  type ProjectDirectory,
  type TeamAutoSwitchDetail,
} from '../lib/crossTeamProject'
import { usePageData } from '../lib/usePageData'
import { readActiveGroup, useProjectGroups, writeActiveGroup } from '../lib/projectGroups'
import { useToast } from '../lib/toast'
import { ProjectFavicon } from './ProjectFavicon'
import { faviconSourceFromProject, summarizeProjectHeartbeat } from '../lib/resolveProjectDomain'
import { useProjectSnapshots } from '../lib/useProjectSnapshots'
import { usePhone } from '../lib/phone'
import { headerDropdownPanelClass, menuDropdownPanelClass, phonePanelClass } from '../lib/appChrome'
import { offerProjectCreate } from '../lib/orgPermissions'
import { readRememberedProjectName } from '../lib/projectPresence'
import type { OrganizationSummary } from './OrgSwitcher'
import { HeaderContextChip, HeaderContextChipLink, HeaderContextChipSkeleton, headerChipName } from './ui/chrome'
import { asUserRetry } from '../lib/userRetry'
import {
  ALL_APPS_VALUE,
  OPEN_PROJECT_SWITCHER_EVENT,
  PROJECT_SCOPE_QUERY_PARAM,
  allAppsSupportFor,
  getStoredProjectScopeMode,
  scopeChipTitle,
  setStoredProjectScopeMode,
  useProjectScopeMode,
  useSearchParamsKeepingHash,
} from '../lib/projectScope'
import { Sign } from './signal/Sign'
import { invalidateApiCache } from '../lib/supabase'
import { isPublicDemo } from '../lib/publicDemo'
import { markOpenable, markUnopenable } from '../lib/unopenableApp'

/** Four tiles: "every app". Shared by the header chip and the dropdown row. */
/** The switcher offers a search once there are more apps than this. */
const SEARCH_FROM = 6

/**
 * A row's one exception, or nothing (lead 2026-12-06, the owner's sieve rule: quiet by default,
 * "Working" on every healthy row was noise). By priority: "N need you" (caution) from the
 * counts Layout already loaded, which exist for the open app only; else the SDK is not
 * connected or needs attention (warning); else no status at all. A quiet app (no check-in this
 * hour) is normal and says nothing.
 */
function rowException(
  p: SetupProject,
  needsYou: number | null,
  adminEndpointHost?: string | null,
): { word: string; dot: string; text: string; title: string } | null {
  if (needsYou != null && needsYou > 0) {
    return { word: `${needsYou} need${needsYou === 1 ? 's' : ''} you`, dot: 'bg-warn', text: 'text-warn-foreground font-medium', title: 'Listed under "Needs you" in the menu' }
  }
  const hb = summarizeProjectHeartbeat(p, adminEndpointHost)
  if (hb.tone === 'none') return { word: 'SDK not connected', dot: 'bg-warn', text: 'text-fg-muted', title: hb.tooltip }
  if (hb.tone === 'cold' || hb.tone === 'mismatch') return { word: 'Needs attention', dot: 'bg-warn', text: 'text-fg-muted', title: hb.tooltip }
  return null
}

function AllAppsGlyph({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden className="shrink-0 text-fg-muted">
      <rect x="2" y="2" width="5" height="5" rx="1" />
      <rect x="9" y="2" width="5" height="5" rx="1" />
      <rect x="2" y="9" width="5" height="5" rx="1" />
      <rect x="9" y="9" width="5" height="5" rx="1" />
    </svg>
  )
}

interface ProjectSwitcherProps {
  /** On a phone (PhoneBar): the app's picture alone, its list across the whole width. */
  pictureOnly?: boolean
  /** The team's chip, on top of the phone's list. */
  teamSlot?: (el: HTMLElement | null) => void
  /** Over the console's menu: the whole width of it, or in the icon rail the app's picture with its name under it. */
  menu?: 'wide' | 'rail'
}

export function ProjectSwitcher({ pictureOnly = false, teamSlot, menu }: ProjectSwitcherProps = {}) {
  const chipLook = menu ? `on-pine menu-app ${menu === 'rail' ? 'menu-app-rail' : ''}` : pictureOnly ? 'min-h-[44px] min-w-[44px] max-[18rem]:min-w-[min(44px,2.25rem)] max-[18rem]:px-0 justify-center' : undefined
  const pictureSize = pictureOnly || menu ? 24 : 14
  const setup = useSetupStatus()
  const snapshots = useProjectSnapshots()
  // Adding ?project= or ?apps= must keep a link's #section (lib/projectScope.ts).
  const [searchParams, setSearchParams] = useSearchParamsKeepingHash()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const activeIdForNeeds = useActiveProjectId()
  const needs = useSyncExternalStore(subscribeNeeds, () => knownNeeds(activeIdForNeeds))
  // "All apps" (lib/projectScope.ts) rides on top of the active project:
  // `?project=` keeps the last concrete app for pages that show one.
  const scopeMode = useProjectScopeMode()
  // …which is why the chip names the app the page is *actually* showing: on a
  // route that can't combine apps, "All apps" in the header contradicted the
  // one app below it (report ee6547f5). The dropdown keeps the chosen mode.
  const { pathname, search } = useLocation()
  const navigate = useNavigate()
  const pageSupport = allAppsSupportFor(pathname, search, usePhone())
  // Inline "create new project" affordance — exposed in the dropdown
  // footer so users don't have to navigate away to /projects to spin up
  // a fresh workspace. `creating` toggles the row from a chip to an input.
  const [creating, setCreating] = useState(false)
  const [newName, setNewName] = useState('')
  const newNameInputRef = useRef<HTMLInputElement | null>(null)
  // UW-6 / J8c (2026-12-06): the key minted with a new app is shown once, in full, right here.
  // "New app" in this menu used to drop it, so the app's only key read "Never used" for good and
  // the install card asked for a second one.
  const [created, setCreated] = useState<CreatedProject | null>(null)
  const { create: createProject, creating: submitting, error: createError } = useCreateProject({
    onCreated: (project) => {
      setNewName('')
      setCreating(false)
      setOpen(false)
      setCreated(project)
      void setup.reload()
    },
  })
  const containerRef = useRef<HTMLDivElement | null>(null)
  const toast = useToast()

  // Which team the loaded project list belongs to. On a team switch the list
  // stays the old team's until the refetch lands (stale-while-revalidate);
  // resolving against it put the OLD team's first project back in the URL,
  // and every panel then 404'd until a reload.
  const activeOrg = useActiveOrgSignal()
  const [listOrg, setListOrg] = useState<string | null>(null)
  useEffect(() => {
    if (setup.data) setListOrg(activeOrg)
    // Stamp only when a new list arrives; an org change alone must not
    // re-label the old list as the new team's, so activeOrg stays out of deps.
  }, [setup.data])
  // The stamp alone is not enough: the list object is rebuilt when the active
  // project changes (the switch clears it), which re-stamped the old team's
  // list as the new one's. Its projects must not be known to another team.
  //
  // A server that names each project's team (`organization_id`, 2026-11-11)
  // answers this directly; the browser's project→team memory is only the
  // fallback for an older server.
  const listProjects = setup.data?.projects ?? []
  const listHasTeams = listProjects.length > 0 && listProjects.every((p) => typeof p.organization_id === 'string')
  const listIsCurrent =
    listOrg === activeOrg &&
    (listHasTeams && activeOrg
      ? listProjects.every((p) => p.organization_id === activeOrg)
      : listBelongsToTeam(listProjects.map((p) => p.project_id), activeOrg))

  // The server's own team ids are true whatever team is active, also for a
  // list that is not this team's (stale, or a cross-team list): remember them,
  // which also corrects a wrong entry (audit 2026-11-11).
  useEffect(() => {
    const listed = setup.data?.projects ?? []
    const named = listed.filter((p) => typeof p.organization_id === 'string')
    if (named.length) rememberProjectTeams(named.map((p) => ({ id: p.project_id, organizationId: p.organization_id ?? null })))
  }, [setup.data])

  // Self-heal (audit 2026-11-11): a fresh list for the active team that the
  // memory says belongs to another team means the memory is wrong. It used to
  // stay wrong until someone cleared localStorage by hand, and every team
  // switch reverted. Re-read the directory (the server's answer) once per team.
  const healedForRef = useRef<string | null>(null)
  const [, setHealTick] = useState(0)
  useEffect(() => {
    if (!setup.data || !activeOrg || listOrg !== activeOrg || listIsCurrent || listHasTeams) return
    if (healedForRef.current === activeOrg) return
    healedForRef.current = activeOrg
    void readProjectDirectory().then((read) => {
      if (read.status === 'ok') setHealTick((n) => n + 1)
    })
  }, [setup.data, activeOrg, listOrg, listIsCurrent, listHasTeams])

  // A deep link to a project in another of the user's teams: find that team
  // and switch to it, once per project id. apiFetch usually did this before
  // the first request (see waitForTenant); this is the safety net for a
  // link opened inside the running app.
  const refusedRef = useRef(false)
  const probedRef = useRef<string | null>(null)

  // Every switch to another team made on the user's behalf (by apiFetch's
  // deep-link gate or by the effect below) says so, and puts the team in
  // the URL so the team switcher, which honours `?org=`, agrees.
  useEffect(() => {
    function onAutoSwitch(event: Event) {
      const detail = (event as CustomEvent<TeamAutoSwitchDetail>).detail
      if (!detail) return
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev)
          next.set(ACTIVE_ORG_QUERY_PARAM, detail.teamId)
          next.set(ACTIVE_PROJECT_QUERY_PARAM, detail.projectId)
          return next
        },
        { replace: true },
      )
      // One toast per switch: a repeat of the same switch (another tab handing the team back) is not news.
      if (claimSwitchAnnouncement(detail)) {
        toast.info(`Switched to team ${detail.teamName}`, 'The app in this link belongs to that team.')
      }
    }
    window.addEventListener(TEAM_AUTO_SWITCH_EVENT, onAutoSwitch)
    return () => window.removeEventListener(TEAM_AUTO_SWITCH_EVENT, onAutoSwitch)
  }, [setSearchParams, toast])

  // B23: the dropdown lists every project the user can reach, grouped by
  // team. Read only while it is open, so closed pages pay nothing.
  const directory = usePageData<ProjectDirectory>(open ? PROJECT_DIRECTORY_PATH : null, {
    scope: 'none',
  })
  // The open dropdown has the server's full directory: correct the
  // project→team memory before the user picks another team from it.
  useEffect(() => {
    if (directory.data?.projects) rememberProjectTeams(directory.data.projects, { authoritative: true })
  }, [directory.data])

  // Only team owners and admins may create projects (the server 403s anyone
  // else), so members and viewers get an explanation instead of a form that
  // fails after they type a name. Unknown role (still loading) keeps the
  // button; the server stays the authority.
  const teams = usePageData<{ organizations: OrganizationSummary[] }>(open ? '/v1/org' : null, {
    scope: 'none',
  })
  const activeTeamRole = teams.data?.organizations?.find((o) => o.id === activeOrg)?.role ?? null
  // Project groups (Plan 021): narrow this team's list to one group.
  const groups = useProjectGroups(activeOrg, open)
  const [groupFilter, setGroupFilter] = useState<string | null>(() => readActiveGroup())
  const mayCreateProject = offerProjectCreate(activeTeamRole)

  // Hydrate the active project from URL > localStorage > first project. Once
  // we've picked one, mirror it into both stores so the rest of the app can
  // read either without thinking about precedence.
  useEffect(() => {
    if (setup.loading || !setup.data || !listIsCurrent) return
    // Switches team (org first, then project) and fires the auto-switch event handled above. When
    // no team of the user has the app, the address stays and Layout says it can't be opened: it
    // used to show another app instead, where the next click wrote to the wrong one (2026-12-23).
    const probe = (id: string) => {
      if (probedRef.current === id) return
      probedRef.current = id
      void resolveTeamForProject(id).then((outcome) => {
        if (outcome !== 'unreachable') return
        refusedRef.current = true
        markUnopenable(id)
      })
    }
    const projects = setup.data.projects
    const fromUrl = searchParams.get(ACTIVE_PROJECT_QUERY_PARAM)
    const fromStorage = getActiveProjectIdSnapshot()
    if (projects.length === 0) {
      // A brand-new account has no app yet, but this browser can still hold another
      // account's app id (a shared browser, a deleted account): every panel asked for it
      // and got 404 / 403 (fresh-account walk, 2026-11-24). Drop the stored one; a URL
      // deep link is looked up in the account's other teams.
      if (isValidProjectId(fromUrl)) probe(fromUrl)
      else if (fromStorage) clearActiveProject()
      return
    }
    if (fromUrl && !isValidProjectId(fromUrl)) {
      const next = new URLSearchParams(searchParams)
      next.delete(ACTIVE_PROJECT_QUERY_PARAM)
      setSearchParams(next, { replace: true })
      clearActiveProject()
      // Stop here: the effect re-runs with the cleaned URL. Falling through
      // would issue a second, conflicting setSearchParams against the stale
      // `fromUrl` in the same tick, silently losing this cleanup write.
      return
    }
    const candidate =
      (fromUrl && isValidProjectId(fromUrl) ? fromUrl : null) ?? fromStorage
    const known = projects.find((p) => p.project_id === candidate)
    const orgId = getActiveOrgIdSnapshot()
    // Remember which team owns each project so a reload of a link to any of
    // them skips apiFetch's team check. Only from the server's own team ids:
    // tagging the list with the ACTIVE team (2026-11-11, "All apps" then an
    // empty team) filed another team's apps under it, and every switch back
    // reverted. An older server sends no team: then only fill in projects the
    // browser does not know yet, never overwrite.
    if (projects.every((p) => typeof p.organization_id === 'string')) {
      rememberProjectTeams(projects.map((p) => ({ id: p.project_id, organizationId: p.organization_id ?? null })))
    } else if (orgId) {
      rememberProjectTeams(projects.map((p) => ({ id: p.project_id, organizationId: orgId })), { onlyUnknown: true })
    }
    if (known) {
      markOpenable(known.project_id)
      // Back from an app that can't be opened. The stored app may be this one all along: then no
      // project event fires, and the sidebar would keep the numbers it could not read.
      if (refusedRef.current) {
        refusedRef.current = false
        invalidateApiCache()
        refetchProjectData()
      }
      if (orgId) rememberTeamProject(orgId, known.project_id)
      if (fromStorage !== known.project_id) {
        setActiveProjectIdSnapshot(known.project_id)
      }
      if (fromUrl !== known.project_id) {
        const next = new URLSearchParams(searchParams)
        next.set(ACTIVE_PROJECT_QUERY_PARAM, known.project_id)
        setSearchParams(next, { replace: true })
      }
      return
    }
    // A valid project id in the URL that this list doesn't contain is a deep
    // link (another team's project, or a stale pin). Don't override it to the
    // first project here: pages that resolve their own project (report
    // detail) rewrite the param themselves, and fighting that rewrite
    // flickers the address bar in a loop. Instead, look for the team that
    // owns it and switch there.
    if (fromUrl && isValidProjectId(fromUrl)) {
      probe(fromUrl)
      return
    }
    // No valid candidate: the team's last-used project, else its first.
    const remembered = orgId ? lastTeamProject(orgId) : null
    const fallbackId =
      projects.find((p) => p.project_id === remembered)?.project_id ?? projects[0].project_id
    if (orgId) rememberTeamProject(orgId, fallbackId)
    setActiveProjectIdSnapshot(fallbackId)
    const next = new URLSearchParams(searchParams)
    next.set(ACTIVE_PROJECT_QUERY_PARAM, fallbackId)
    setSearchParams(next, { replace: true })
  }, [setup.loading, setup.data, searchParams, listIsCurrent, setSearchParams])

  // Keep `?apps=all` and the stored choice in step, like `?project=`: a
  // shared link's `?apps=all` is remembered, and in-app links (which drop the
  // query string) get it back from storage. Any other value is removed.
  // A page that shows one app never carries it (owner 2026-12-06): the choice
  // is remembered, the URL says what the page shows, and no banner has to
  // explain the difference. The header chip names the app.
  useEffect(() => {
    const fromUrl = searchParams.get(PROJECT_SCOPE_QUERY_PARAM)
    const oneAppPage = pageSupport === 'single'
    if (fromUrl === ALL_APPS_VALUE) {
      setStoredProjectScopeMode('all')
      if (!oneAppPage) return
    }
    if (fromUrl === null && (oneAppPage || getStoredProjectScopeMode() !== 'all')) return
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        if (!oneAppPage && getStoredProjectScopeMode() === 'all') next.set(PROJECT_SCOPE_QUERY_PARAM, ALL_APPS_VALUE)
        else next.delete(PROJECT_SCOPE_QUERY_PARAM)
        return next
      },
      { replace: true },
    )
  }, [searchParams, setSearchParams, pageSupport])

  // Other surfaces (Timeline's "Switch app") open this dropdown.
  useEffect(() => {
    const onOpen = () => setOpen(true)
    window.addEventListener(OPEN_PROJECT_SWITCHER_EVENT, onOpen)
    return () => window.removeEventListener(OPEN_PROJECT_SWITCHER_EVENT, onOpen)
  }, [])

  // Close on outside click so the dropdown doesn't stay pinned open behind nav; Esc closes it and
  // gives focus back to the chip, as in every header overlay (owner 2026-12-06).
  useEffect(() => {
    if (!open) {
      setQuery('')
      return
    }
    function onClick(e: MouseEvent) {
      if (!containerRef.current) return
      if (!containerRef.current.contains(e.target as Node)) setOpen(false)
    }
    function onKey(e: KeyboardEvent) {
      if (e.key !== 'Escape') return
      setOpen(false)
      containerRef.current?.querySelector<HTMLButtonElement>('[data-testid="project-switcher-chip"]')?.focus()
    }
    document.addEventListener('mousedown', onClick)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onClick)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  // Auto-focus the inline rename input the moment "+ New project" is clicked
  // so the user can start typing without an extra click. Defer to next tick
  // because the input only renders after `creating` flips true.
  useEffect(() => {
    if (creating) {
      requestAnimationFrame(() => newNameInputRef.current?.focus())
    } else {
      setNewName('')
    }
  }, [creating])

  if (!setup.data) {
    // The fetch failed and nothing is cached: say so and offer a retry
    // instead of a skeleton that never resolves (B1, 2026-10-20).
    // Retrying on its own after a slow or failed read: a quiet state, not a dead end (2026-12-04).
    if (setup.error && setup.retrying) {
      return (
        <HeaderContextChip
          className={chipLook}
          label="Loading apps"
          trailing={<span className="text-fg-faint">Retrying…</span>}
          onClick={() => asUserRetry(setup.reload)}
          title="Your apps are taking long to load. Mushi Mushi is trying again; click to try now."
        />
      )
    }
    if (setup.error) {
      return (
        <HeaderContextChip
          className={chipLook}
          label="Apps unavailable"
          trailing={<span className="text-fg-faint">Retry</span>}
          onClick={() => asUserRetry(setup.reload)}
          title={`Could not load your apps: ${setup.error}. Click to retry.`}
        />
      )
    }
    // All apps is already known from the URL or storage. Waiting on
    // /v1/admin/setup to label the chip left it greyed on "Loading project"
    // for as long as that list took (and for good, if the fetch never settled).
    // Only pages that actually combine apps: Scheduled tests shows one app,
    // and "All apps" here left its name blank until the list arrived.
    if (scopeMode === 'all' && (pageSupport === 'combined' || pageSupport === 'account')) {
      // Clickable while the list is in flight: a fetch that never settles
      // (the reported grey pill) must still offer a retry. aria-busy is left
      // off so the control is not skipped as unavailable.
      return (
        <HeaderContextChip
          className={chipLook}
          data-testid="project-switcher-chip"
          aria-label={headerChipName(['All apps'], 'switch app')}
          title="All apps. The app list is still loading. Click to try again."
          onClick={() => asUserRetry(setup.reload)}
          label={
            <span className="inline-flex items-center gap-1.5 min-w-0">
              <AllAppsGlyph size={pictureSize} />
              <span className="truncate">All apps</span>
            </span>
          }
        />
      )
    }
    const pendingId =
      (isValidProjectId(searchParams.get(ACTIVE_PROJECT_QUERY_PARAM))
        ? searchParams.get(ACTIVE_PROJECT_QUERY_PARAM)
        : null) ?? getActiveProjectIdSnapshot()
    const pendingName = readRememberedProjectName(pendingId)
    if (pendingName) {
      return (
        <HeaderContextChip
          className={chipLook}
          data-testid="project-switcher-chip"
          aria-label={headerChipName([pendingName], 'switch app')}
          title={
            scopeMode === 'all'
              ? `This page shows one app at a time: ${pendingName}. All apps stays on elsewhere. The app list is still loading.`
              : `App: ${pendingName}. The app list is still loading.`
          }
          onClick={() => asUserRetry(setup.reload)}
          label={
            <span className="inline-flex items-center gap-1.5 min-w-0">
              <span className="truncate">{pendingName}</span>
            </span>
          }
        />
      )
    }
    return <HeaderContextChipSkeleton label="Loading app" className={chipLook} />
  }
  if (setup.data.projects.length === 0) {
    return (
      // No app yet: the guided setup, as every "Add your first app" (lib/noAppCopy.ts, review r4).
      <HeaderContextChipLink className={chipLook} to={ADD_FIRST_APP_TO} title="No apps in this team yet">
        <span className="truncate max-w-48">No apps yet</span>
        <span aria-hidden className="text-fg-faint">→</span>
      </HeaderContextChipLink>
    )
  }

  const projects = setup.data.projects
  const fromUrl = searchParams.get(ACTIVE_PROJECT_QUERY_PARAM)
  const activeId =
    (fromUrl && isValidProjectId(fromUrl) ? fromUrl : null) ??
    getActiveProjectIdSnapshot() ??
    projects[0].project_id
  const active = projects.find((p) => p.project_id === activeId) ?? projects[0]
  const groupList = groups.data?.groups ?? []
  const activeGroup = groupList.find((g) => g.slug === groupFilter) ?? null
  // The public demo is not an app of yours: it is listed only while it is the one you look at (Manage apps has it).
  const listed = (p: { id: string; name: string; slug: string | null }) => p.id === activeId || !isPublicDemo(p)
  const ownProjects = projects.filter((p) => listed({ id: p.project_id, name: p.project_name, slug: p.project_slug }))
  const shownProjects = activeGroup ? ownProjects.filter((p) => activeGroup.project_ids.includes(p.project_id)) : ownProjects

  /** Pick a project in another team: switch team first, then project. */
  function pickInTeam(projectId: string, orgId: string) {
    setActiveOrgIdSnapshot(orgId)
    rememberTeamProject(orgId, projectId)
    pickActiveProject(projectId)
    setStoredProjectScopeMode('project')
    const next = new URLSearchParams(searchParams)
    next.set(ACTIVE_ORG_QUERY_PARAM, orgId)
    next.set(ACTIVE_PROJECT_QUERY_PARAM, projectId)
    next.delete(PROJECT_SCOPE_QUERY_PARAM)
    setSearchParams(next, { replace: true })
    setOpen(false)
  }

  const activeOrgId = getActiveOrgIdSnapshot()
  const currentTeamName =
    directory.data?.teams.find((t) => t.id === activeOrgId)?.name ?? null
  const directoryProjects = (directory.data?.projects ?? []).filter((p) => listed({ ...p, slug: null }))
  const otherTeams = (directory.data?.teams ?? [])
    .filter((t) => t.id !== activeOrgId)
    .map((team) => ({
      team,
      projects: directoryProjects.filter((p) => p.organizationId === team.id),
    }))
    .filter((g) => g.projects.length > 0)

  function pick(id: string) {
    const orgId = getActiveOrgIdSnapshot()
    if (orgId) rememberTeamProject(orgId, id)
    pickActiveProject(id)
    setStoredProjectScopeMode('project')
    const next = new URLSearchParams(searchParams)
    next.set(ACTIVE_PROJECT_QUERY_PARAM, id)
    next.delete(PROJECT_SCOPE_QUERY_PARAM)
    setSearchParams(next, { replace: true })
    setOpen(false)
  }

  /** Every app, combined on pages that support it (lib/projectScope.ts). */
  function pickAll() {
    setStoredProjectScopeMode('all')
    const next = new URLSearchParams(searchParams)
    next.set(PROJECT_SCOPE_QUERY_PARAM, ALL_APPS_VALUE)
    setSearchParams(next, { replace: true })
    setOpen(false)
  }
  const allApps = scopeMode === 'all'
  // What this page is showing, which is what the chip must say.
  // The glyph follows the page's support, not the name: an app can be called "All apps".
  const showingAllApps = allApps && (pageSupport === 'combined' || pageSupport === 'account')
  // The address names an app that isn't on this list (being looked up in the other teams, or not one
  // this account can open): no app of the list is the one in view.
  const named = searchParams.get(ACTIVE_PROJECT_QUERY_PARAM)
  const notListed = isValidProjectId(named) && !projects.some((p) => p.project_id === named)
  const { name: chipName, title: chipTitle } = notListed ? { name: 'Choose an app', title: 'Choose one of your apps' } : scopeChipTitle(pageSupport, allApps, active.project_name)
  // Every app the caller can open, across teams once the directory is read
  // (the combined pages read all of them), else this team's.
  const appCount = Math.max(ownProjects.length, directoryProjects.length)

  const snapshot = snapshots.byId.get(active.project_id)
  // Search once the list is longer than SEARCH_FROM apps (this team and the others).
  const totalApps = shownProjects.length + otherTeams.reduce((n, g) => n + g.projects.length, 0)
  const needle = query.trim().toLowerCase()
  const matchingProjects = needle ? shownProjects.filter((p) => p.project_name.toLowerCase().includes(needle)) : shownProjects
  const matchingOtherTeams = needle
    ? otherTeams
        .map((g) => ({ ...g, projects: g.projects.filter((p) => p.name.toLowerCase().includes(needle)) }))
        .filter((g) => g.projects.length > 0)
    : otherTeams

  return (
    <div ref={containerRef} className={pictureOnly ? 'contents' : menu ? 'relative shrink-0' : 'relative inline-flex min-w-0 max-w-full items-center gap-1'}>
      {created ? (
        <Modal open onClose={() => setCreated(null)} title="Your new app" size="lg">
          <ProjectCreatedSuccessPanel project={created} onDismiss={() => setCreated(null)} />
        </Modal>
      ) : null}
      <HeaderContextChip
        // The favicon already says "project" — the uppercase PROJECT kicker
        // spent header width that long slugs needed, so it lives in the
        // tooltip now instead of truncating the name.
        title={chipTitle}
        aria-label={headerChipName([chipName], 'switch app')}
        data-testid="project-switcher-chip"
        label={
          <span className="inline-flex items-center gap-1.5 min-w-0">
            {notListed ? null : showingAllApps ? (
              <AllAppsGlyph size={pictureSize} />
            ) : (
              <ProjectFavicon
                {...faviconSourceFromProject(active, snapshot)}
                size={pictureSize}
              />
            )}
            {pictureOnly && !notListed ? null : <span className="truncate">{chipName}</span>}
          </span>
        }
        className={chipLook}
        trailing={pictureOnly || menu === 'rail' ? null : (
          <svg
            width="9"
            height="9"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden
            className="shrink-0"
          >
            <path d="M4 6l4 4 4-4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
      />
      {open && (
        // One plain surface (owner 2026-12-06, overlays): All apps on top, one row per app with one
        // status, a search once there are more than SEARCH_FROM apps. The panel is the one scroller;
        // Manage apps and New app stay pinned at its foot.
        <div
          // mushi-mushi-allowlist: intentional arbitrary layout (calc/fr/%/canvas)
          className={pictureOnly ? phonePanelClass : `${menu ? menuDropdownPanelClass : headerDropdownPanelClass} w-80 max-w-[calc(100vw-2rem)] max-h-[min(36rem,calc(100dvh-5rem))] overflow-y-auto`}
          data-testid="project-switcher-panel"
        >
          {teamSlot ? <div ref={teamSlot} className="border-b border-edge-subtle p-1" /> : null}
          <ul role="listbox" aria-label="Every app">
            <li>
              <button
                type="button"
                role="option"
                aria-selected={allApps}
                onClick={pickAll}
                data-testid="project-switcher-all-apps"
                title="Combined on pages that can (like CI runners). Other pages keep showing one app."
                className={`flex w-full min-h-9 max-sm:min-h-10 items-center gap-2 px-2.5 py-2 text-left text-xs hover:bg-surface-overlay focus-visible:outline-none focus-visible:bg-surface-overlay motion-safe:transition-opacity ${
                  allApps ? 'text-fg' : 'text-fg-secondary'
                }`}
              >
                <AllAppsGlyph size={16} />
                <span className="min-w-0 flex-1 truncate font-medium">All apps</span>
                <span className="shrink-0 text-3xs text-fg-muted">{appCount} {appCount === 1 ? 'app' : 'apps'}</span>
                {allApps && <Sign char="✓" className="text-brand" />}
              </button>
            </li>
          </ul>
          {totalApps > SEARCH_FROM && (
            <div className="px-2.5 pb-1.5">
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Find an app"
                aria-label="Find an app"
                data-testid="project-switcher-search"
                className="max-sm:min-h-10 w-full rounded-sm border border-edge-subtle bg-surface-root px-2 py-1 text-xs text-fg placeholder:text-fg-faint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50"
              />
            </div>
          )}
          {groupList.length > 0 && (
            <div role="group" aria-label="Filter by app group" className="flex flex-wrap gap-x-3 gap-y-1 px-2.5 pb-1.5 text-2xs">
              {[null, ...groupList].map((g) => {
                const slug = g?.slug ?? null
                const selected = (activeGroup?.slug ?? null) === slug
                return (
                  <button
                    key={slug ?? 'all'}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => {
                      setGroupFilter(slug)
                      writeActiveGroup(slug)
                    }}
                    className={selected ? 'font-semibold text-fg underline underline-offset-4' : 'text-fg-secondary hover:text-fg'}
                  >
                    {g ? g.name : 'Every group'}
                  </button>
                )
              })}
            </div>
          )}
          {otherTeams.length > 0 && (
            <p className="px-2.5 pt-1 pb-0.5 text-3xs font-semibold text-fg-secondary">
              {currentTeamName ? `${currentTeamName} (this team)` : 'This team'}
            </p>
          )}
          <ul role="listbox" aria-label="Apps in this team">
            {matchingProjects.length === 0 && (
              <li className="px-2.5 py-2 text-xs text-fg-faint">
                {needle ? 'No app matches.' : 'No apps in this group. Add some from Apps → Manage groups.'}
              </li>
            )}
            {matchingProjects.map((p) => {
              const isActive = !allApps && !notListed && p.project_id === active.project_id
              const exception = rowException(
                p,
                p.project_id === active.project_id ? (needs?.needs.length ?? null) : null,
                setup.data?.admin_endpoint_host,
              )
              return (
                <li key={p.project_id}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    onClick={() => pick(p.project_id)}
                    data-testid="project-switcher-row"
                    className={`flex w-full min-h-9 max-sm:min-h-10 items-center gap-2 px-2.5 py-1.5 text-left text-xs hover:bg-surface-overlay focus-visible:outline-none focus-visible:bg-surface-overlay motion-safe:transition-opacity ${
                      isActive ? 'text-fg' : 'text-fg-secondary'
                    }`}
                  >
                    <ProjectFavicon {...faviconSourceFromProject(p, snapshots.byId.get(p.project_id))} size={16} />
                    <span className="min-w-0 flex-1 truncate font-medium">{p.project_name}</span>
                    {exception ? (
                      <span className={`inline-flex shrink-0 items-center gap-1 text-3xs ${exception.text}`} title={exception.title} data-testid="project-switcher-status">
                        <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${exception.dot}`} />
                        {exception.word}
                      </span>
                    ) : null}
                    {isActive && <Sign char="✓" className="text-brand" />}
                  </button>
                </li>
              )
            })}
          </ul>
          {matchingOtherTeams.map(({ team, projects: teamProjects }) => (
            <div key={team.id} className="border-t border-edge-subtle">
              <p className="px-2.5 pt-2 pb-0.5 text-3xs font-semibold text-fg-secondary">{team.name}</p>
              <ul role="listbox" aria-label={`Apps in ${team.name}`} className="pb-1">
                {teamProjects.map((p) => (
                  <li key={p.id}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={false}
                      onClick={() => pickInTeam(p.id, team.id)}
                      title={`Switches to the ${team.name} team`}
                      data-testid="project-switcher-row"
                      className="flex w-full min-h-9 max-sm:min-h-10 items-center gap-2 px-2.5 py-1.5 text-left text-xs text-fg-secondary hover:bg-surface-overlay focus-visible:outline-none focus-visible:bg-surface-overlay motion-safe:transition-opacity"
                    >
                      <ProjectFavicon project_id={p.id} project_name={p.name} project_slug="" size={16} />
                      <span className="min-w-0 flex-1 truncate font-medium">{p.name}</span>
                      <span className="shrink-0 text-3xs text-fg-muted">Other team</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
          {directory.loading && !directory.data && (
            <p className="border-t border-edge-subtle px-2.5 py-1.5 text-3xs text-fg-faint">
              Checking your other teams…
            </p>
          )}
          <div className="sticky bottom-0 border-t border-edge-subtle bg-surface-raised">
            <Link
              to="/projects"
              onClick={() => setOpen(false)}
              className="flex w-full max-sm:min-h-10 items-center justify-between gap-1.5 px-2.5 py-1.5 text-left text-xs text-fg-secondary hover:bg-surface-overlay hover:text-fg motion-safe:transition-opacity focus-visible:outline-none focus-visible:bg-surface-overlay"
            >
              <span>Manage apps</span>
              <span aria-hidden className="text-fg-faint">→</span>
            </Link>
            {!mayCreateProject ? (
              <p className="px-2.5 py-1.5 text-xs text-fg-muted">
                Only team owners and admins can create projects. Ask one of them, or switch team.
              </p>
            ) : creating ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  if (!newName.trim() || submitting) return
                  void createProject(newName)
                }}
                className="flex items-center gap-1.5 p-1.5"
              >
                <input
                  ref={newNameInputRef}
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.stopPropagation()
                      setCreating(false)
                    }
                  }}
                  placeholder="New app name"
                  maxLength={120}
                  className="flex-1 min-w-0 rounded-sm border border-edge bg-surface-root px-2 py-1 text-xs text-fg placeholder:text-fg-faint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50"
                  aria-label="New app name"
                />
                <button
                  type="submit"
                  disabled={!newName.trim() || submitting}
                  className="rounded-sm bg-brand px-2 py-1 text-2xs font-semibold text-brand-fg hover:bg-brand-hover disabled:opacity-50 disabled:cursor-not-allowed motion-safe:transition-opacity"
                >
                  {submitting ? '…' : 'Create'}
                </button>
              </form>
            ) : (
              <button
                type="button"
                onClick={() => setCreating(true)}
                className="flex w-full max-sm:min-h-10 items-center gap-1.5 px-2.5 py-1.5 text-left text-xs text-brand hover:bg-surface-overlay motion-safe:transition-opacity focus-visible:outline-none focus-visible:bg-surface-overlay"
              >
                <span aria-hidden className="text-sm leading-none">+</span>
                <span>New app</span>
              </button>
            )}
            {createError ? (
              // A plain line, not a boxed alert inside the panel.
              <p role="alert" className="px-2.5 pb-1.5 text-xs text-danger">
                {createError.code === 'PLAN_APP_LIMIT' ? PLAN_APP_LIMIT_TITLE : "Couldn't create the app"}: {createError.message}
                {createError.code === 'PLAN_APP_LIMIT' && (
                  <>
                    {' '}
                    <button type="button" onClick={() => navigate(PLANS_HREF)} className="font-medium underline underline-offset-2">
                      See plans
                    </button>
                  </>
                )}
              </p>
            ) : null}
          </div>
        </div>
      )}
    </div>
  )
}

/** Companion hook so pages can consistently read the same active id. */
export function useActiveProjectId(): string | null {
  const [searchParams] = useSearchParams()
  const fromUrl = searchParams.get(ACTIVE_PROJECT_QUERY_PARAM)
  if (isValidProjectId(fromUrl)) return fromUrl
  return getActiveProjectIdSnapshot()
}
