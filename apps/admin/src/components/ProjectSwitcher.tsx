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

import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { useSetupStatus } from '../lib/useSetupStatus'
import {
  ACTIVE_PROJECT_QUERY_PARAM,
  clearActiveProject,
  getActiveProjectIdSnapshot,
  isValidProjectId,
  refetchProjectData,
  pickActiveProject,
  setActiveProjectIdSnapshot,
} from '../lib/activeProject'
import { invalidateApiCache } from '../lib/supabase'
import { PLAN_APP_LIMIT_TITLE, PLANS_HREF, useCreateProject } from '../lib/useCreateProject'
import { ACTIVE_ORG_QUERY_PARAM, getActiveOrgIdSnapshot, setActiveOrgIdSnapshot, useActiveOrgSignal } from '../lib/activeOrg'
import {
  PROJECT_DIRECTORY_PATH,
  TEAM_AUTO_SWITCH_EVENT,
  claimSwitchAnnouncement,
  claimStaleLinkRecovery,
  lastTeamProject,
  listBelongsToTeam,
  pickRecoveryProject,
  readProjectDirectory,
  rememberProjectTeams,
  rememberTeamProject,
  resolveTeamForProject,
  type ProjectDirectory,
  type TeamAutoSwitchDetail,
} from '../lib/crossTeamProject'
import { usePageData } from '../lib/usePageData'
import { readActiveGroup, useProjectGroups, writeActiveGroup } from '../lib/projectGroups'
import { SELECTED_TONE, SELECTED_TONE_IDLE } from '../lib/chipTone'
import { useToast } from '../lib/toast'
import { ProjectFavicon } from './ProjectFavicon'
import { ErrorAlert } from './ui'
import { ProjectHeartbeatStrip } from './ProjectHeartbeatStrip'
import { sdkHealthHref } from '../lib/sdkHealth'
import { ProjectSnapshotMeta } from './ProjectSnapshotMeta'
import { faviconSourceFromProject } from '../lib/resolveProjectDomain'
import { useProjectSnapshots } from '../lib/useProjectSnapshots'
import { buildProjectSetupTooltip } from '../lib/projectMetaTooltips'
import { headerDropdownPanelClass } from '../lib/appChrome'
import { MetricTooltipContent, Tooltip } from './ui'
import { offerProjectCreate } from '../lib/orgPermissions'
import { readRememberedProjectName } from '../lib/projectPresence'
import type { OrganizationSummary } from './OrgSwitcher'
import { HeaderContextChip, HeaderContextChipLink, HeaderContextChipSkeleton } from './ui/chrome'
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

/** Four tiles: "every app". Shared by the header chip and the dropdown row. */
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

export function ProjectSwitcher() {
  const setup = useSetupStatus()
  const snapshots = useProjectSnapshots()
  // Adding ?project= or ?apps= must keep a link's #section (lib/projectScope.ts).
  const [searchParams, setSearchParams] = useSearchParamsKeepingHash()
  const [open, setOpen] = useState(false)
  // "All apps" (lib/projectScope.ts) rides on top of the active project:
  // `?project=` keeps the last concrete app for pages that show one.
  const scopeMode = useProjectScopeMode()
  // …which is why the chip names the app the page is *actually* showing: on a
  // route that can't combine apps, "All apps" in the header contradicted the
  // one app below it (report ee6547f5). The dropdown keeps the chosen mode.
  const { pathname, search } = useLocation()
  const navigate = useNavigate()
  const pageSupport = allAppsSupportFor(pathname, search)
  // Inline "create new project" affordance — exposed in the dropdown
  // footer so users don't have to navigate away to /projects to spin up
  // a fresh workspace. `creating` toggles the row from a chip to an input.
  const [creating, setCreating] = useState(false)
  const [newName, setNewName] = useState('')
  const newNameInputRef = useRef<HTMLInputElement | null>(null)
  const { create: createProject, creating: submitting, error: createError } = useCreateProject({
    onCreated: () => {
      setNewName('')
      setCreating(false)
      setOpen(false)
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
    const projects = setup.data.projects
    const fromUrl = searchParams.get(ACTIVE_PROJECT_QUERY_PARAM)
    const fromStorage = getActiveProjectIdSnapshot()
    if (projects.length === 0) {
      // A brand-new account has no app yet, but this browser can still hold another
      // account's app id (a shared browser, a deleted account): every panel asked for it
      // and got 404 / 403 (fresh-account walk, 2026-11-24). Drop the stored one; a URL
      // deep link is left for the team lookup below to resolve once apps exist.
      if (fromStorage && !fromUrl) clearActiveProject()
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
      if (probedRef.current === fromUrl) return
      probedRef.current = fromUrl
      // Switches team (org first, then project) and fires the auto-switch
      // event handled above. When no team of the user owns it (deleted, or a
      // stale bookmark), every panel would sit on PROJECT_NOT_FOUND with a
      // bare Retry, so show a project they can open and say what happened.
      void resolveTeamForProject(fromUrl).then((outcome) => {
        if (outcome !== 'unreachable' || !claimStaleLinkRecovery(fromUrl)) return
        const recovery = pickRecoveryProject(projects, orgId ? lastTeamProject(orgId) : null)
        if (!recovery) return
        if (orgId) rememberTeamProject(orgId, recovery.project_id)
        setActiveProjectIdSnapshot(recovery.project_id)
        setSearchParams(
          (prev) => {
            // Only replace the stale id: the user may have moved on meanwhile.
            if (prev.get(ACTIVE_PROJECT_QUERY_PARAM) !== fromUrl) return prev
            const next = new URLSearchParams(prev)
            next.set(ACTIVE_PROJECT_QUERY_PARAM, recovery.project_id)
            return next
          },
          { replace: true },
        )
        // The stored project may already be the recovery one, in which case
        // no project event fires: make the panels refetch with the new URL.
        invalidateApiCache()
        refetchProjectData()
        toast.info(
          'That link pointed to an app you can’t open',
          `It may have been deleted, or you may not be a member. Showing ${recovery.project_name} instead.`,
          { label: 'Pick another', onClick: () => setOpen(true) },
        )
      })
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
  useEffect(() => {
    const fromUrl = searchParams.get(PROJECT_SCOPE_QUERY_PARAM)
    if (fromUrl === ALL_APPS_VALUE) {
      setStoredProjectScopeMode('all')
      return
    }
    if (fromUrl === null && getStoredProjectScopeMode() !== 'all') return
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        if (getStoredProjectScopeMode() === 'all') next.set(PROJECT_SCOPE_QUERY_PARAM, ALL_APPS_VALUE)
        else next.delete(PROJECT_SCOPE_QUERY_PARAM)
        return next
      },
      { replace: true },
    )
  }, [searchParams, setSearchParams])

  // The one-app notice's "Switch app" opens this dropdown.
  useEffect(() => {
    const onOpen = () => setOpen(true)
    window.addEventListener(OPEN_PROJECT_SWITCHER_EVENT, onOpen)
    return () => window.removeEventListener(OPEN_PROJECT_SWITCHER_EVENT, onOpen)
  }, [])

  // Close on outside click so the dropdown doesn't stay pinned open behind nav.
  useEffect(() => {
    if (!open) return
    function onClick(e: MouseEvent) {
      if (!containerRef.current) return
      if (!containerRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onClick)
    return () => document.removeEventListener('mousedown', onClick)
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
          label="Loading apps"
          trailing={<span className="text-fg-faint">Retrying…</span>}
          onClick={() => setup.reload()}
          title="Your apps are taking long to load. Mushi is trying again; click to try now."
        />
      )
    }
    if (setup.error) {
      return (
        <HeaderContextChip
          label="Apps unavailable"
          trailing={<span className="text-fg-faint">Retry</span>}
          onClick={() => setup.reload()}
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
          data-testid="project-switcher-chip"
          aria-label="App: All apps — switch app"
          title="All apps. The app list is still loading. Click to try again."
          onClick={() => setup.reload()}
          label={
            <span className="inline-flex items-center gap-1.5 min-w-0">
              <AllAppsGlyph size={14} />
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
          data-testid="project-switcher-chip"
          aria-label={`App: ${pendingName} — switch app`}
          title={
            scopeMode === 'all'
              ? `This page shows one app at a time: ${pendingName}. All apps stays on elsewhere. The app list is still loading.`
              : `App: ${pendingName}. The app list is still loading.`
          }
          onClick={() => setup.reload()}
          label={
            <span className="inline-flex items-center gap-1.5 min-w-0">
              <span className="truncate">{pendingName}</span>
            </span>
          }
        />
      )
    }
    return <HeaderContextChipSkeleton label="Loading app" />
  }
  if (setup.data.projects.length === 0) {
    return (
      <HeaderContextChipLink to="/projects?tab=create" title="No apps in this team yet">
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
  const shownProjects = activeGroup ? projects.filter((p) => activeGroup.project_ids.includes(p.project_id)) : projects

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
  const otherTeams = (directory.data?.teams ?? [])
    .filter((t) => t.id !== activeOrgId)
    .map((team) => ({
      team,
      projects: (directory.data?.projects ?? []).filter((p) => p.organizationId === team.id),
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
  const { name: chipName, title: chipTitle } = scopeChipTitle(pageSupport, allApps, active.project_name)
  // Every app the caller can open, across teams once the directory is read
  // (the combined pages read all of them), else this team's.
  const appCount = Math.max(projects.length, directory.data?.projects.length ?? 0)

  const snapshot = snapshots.byId.get(active.project_id)

  return (
    <div ref={containerRef} className="relative inline-flex min-w-0 max-w-full items-center gap-1">
      <HeaderContextChip
        // The favicon already says "project" — the uppercase PROJECT kicker
        // spent header width that long slugs needed, so it lives in the
        // tooltip now instead of truncating the name.
        title={chipTitle}
        aria-label={`App: ${chipName} — switch app`}
        data-testid="project-switcher-chip"
        label={
          <span className="inline-flex items-center gap-1.5 min-w-0">
            {showingAllApps ? (
              <AllAppsGlyph size={14} />
            ) : (
              <ProjectFavicon
                {...faviconSourceFromProject(active, snapshot)}
                size={14}
              />
            )}
            <span className="truncate">{chipName}</span>
          </span>
        }
        trailing={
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
        }
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
      />
      {open && (
        <div
          // mushi-mushi-allowlist: intentional arbitrary layout (calc/fr/%/canvas)
          className={`${headerDropdownPanelClass} w-80 max-w-[calc(100vw-2rem)]`}
        >
          <div className="max-h-96 overflow-y-auto">
          {otherTeams.length > 0 && (
            <p className="px-2.5 pt-2 pb-1 text-3xs font-semibold text-fg-secondary">
              {currentTeamName ? `${currentTeamName} (this team)` : 'This team'}
            </p>
          )}
          {groupList.length > 0 && (
            <div role="group" aria-label="Filter by app group" className="flex flex-wrap gap-1 px-2.5 pt-2 pb-1">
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
                    className={`rounded-sm px-2 py-px text-2xs ${selected ? SELECTED_TONE : SELECTED_TONE_IDLE}`}
                  >
                    {g ? g.name : 'All'}
                  </button>
                )
              })}
            </div>
          )}
          <ul role="listbox" aria-label="Apps in this team" className="divide-y divide-edge-subtle/60">
            <li>
              <button
                type="button"
                role="option"
                aria-selected={allApps}
                onClick={pickAll}
                data-testid="project-switcher-all-apps"
                title="Pages that can combine apps (like CI runners) show every app. Other pages keep showing one."
                className={`flex w-full min-h-9 items-center gap-2 px-2.5 py-2 text-left text-xs hover:bg-surface-overlay focus-visible:outline-none focus-visible:bg-surface-overlay motion-safe:transition-opacity ${
                  allApps ? 'bg-surface-overlay/60 text-fg' : 'text-fg-secondary'
                }`}
              >
                <AllAppsGlyph size={16} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">All apps</span>
                  <span className="block truncate text-3xs text-fg-faint">
                    {appCount} {appCount === 1 ? 'app' : 'apps'} combined, where a page supports it
                  </span>
                </span>
                {allApps && <span className="shrink-0 text-2xs text-brand">✓</span>}
              </button>
            </li>
            {shownProjects.length === 0 && (
              <li className="px-2.5 py-2 text-xs text-fg-faint">No apps in this group. Add some from Apps → Manage groups.</li>
            )}
            {shownProjects.map((p) => {
              const isActive = !allApps && p.project_id === active.project_id
              return (
                <li key={p.project_id} className="relative">
                  <button
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    onClick={() => pick(p.project_id)}
                    className={`flex w-full flex-col gap-1 px-2.5 py-2 text-left text-xs hover:bg-surface-overlay motion-safe:transition-opacity ${
                      isActive ? 'bg-surface-overlay/60 text-fg' : 'text-fg-secondary'
                    }`}
                  >
                    <div className="flex w-full items-start justify-between gap-2">
                      <ProjectFavicon
                        {...faviconSourceFromProject(p, snapshots.byId.get(p.project_id))}
                        size={16}
                        className="mt-0.5"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium">{p.project_name}</div>
                        <Tooltip
                          content={<MetricTooltipContent data={buildProjectSetupTooltip(p)} />}
                          side="left"
                          nowrap={false}
                          portal
                        >
                          <div className="mt-0.5 cursor-help truncate text-3xs text-fg-faint">
                            {p.report_count} reports · {p.required_complete}/{p.required_total} setup
                          </div>
                        </Tooltip>
                        <ProjectSnapshotMeta
                          snapshot={snapshots.byId.get(p.project_id)}
                          compact
                          linkless
                        />
                      </div>
                      {isActive && <span className="shrink-0 text-2xs text-brand">✓</span>}
                    </div>
                    {/* Room for the SDK readout, a link that cannot sit inside this button. */}
                    <div aria-hidden className="h-3" />
                  </button>
                  <div className="absolute bottom-2 right-2.5">
                    <ProjectHeartbeatStrip
                      project={p}
                      adminEndpointHost={setup.data?.admin_endpoint_host}
                      placement="corner"
                      to={sdkHealthHref(p.project_id)}
                      onNavigate={() => setOpen(false)}
                    />
                  </div>
                </li>
              )
            })}
          </ul>
          {otherTeams.map(({ team, projects: teamProjects }) => (
            <div key={team.id} className="border-t border-edge-subtle">
              <p className="px-2.5 pt-2 pb-1 text-3xs font-semibold text-fg-secondary">
                {team.name}
              </p>
              <ul role="listbox" aria-label={`Apps in ${team.name}`} className="pb-1">
                {teamProjects.map((p) => (
                  <li key={p.id}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={false}
                      onClick={() => pickInTeam(p.id, team.id)}
                      title={`Switches to the ${team.name} team`}
                      className="flex w-full min-h-9 items-center gap-2 px-2.5 py-1.5 text-left text-xs text-fg-secondary hover:bg-surface-overlay focus-visible:outline-none focus-visible:bg-surface-overlay motion-safe:transition-opacity"
                    >
                      <ProjectFavicon project_id={p.id} project_name={p.name} project_slug="" size={16} />
                      <span className="min-w-0 flex-1 truncate font-medium">{p.name}</span>
                      <span className="shrink-0 text-3xs text-fg-faint">switch team</span>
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
          </div>
          <div className="border-t border-edge-subtle bg-surface-raised/60">
            {/* "View project page" — shortcut into the project list/settings
                surface so users can manage the project they just selected
                without round-tripping through the sidebar. Closes the
                dropdown on click so the navigation feels intentional. */}
            <Link
              to="/projects"
              onClick={() => setOpen(false)}
              className="flex w-full items-center justify-between gap-1.5 border-b border-edge-subtle px-2.5 py-1.5 text-left text-xs text-fg-secondary hover:bg-surface-overlay hover:text-fg motion-safe:transition-opacity focus-visible:outline-none focus-visible:bg-surface-overlay"
            >
              <span>Manage apps</span>
              <span aria-hidden className="text-fg-faint">→</span>
            </Link>
            {!mayCreateProject ? (
              <p className="px-2.5 py-1.5 text-2xs text-fg-muted">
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
                className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left text-xs text-brand hover:bg-surface-overlay motion-safe:transition-opacity focus-visible:outline-none focus-visible:bg-surface-overlay"
              >
                <span aria-hidden className="text-sm leading-none">+</span>
                <span>New app</span>
              </button>
            )}
            {createError ? (
              <div className="border-t border-edge-subtle p-2">
                <ErrorAlert
                  title={createError.code === 'PLAN_APP_LIMIT' ? PLAN_APP_LIMIT_TITLE : "Couldn't create the app"}
                  message={createError.message}
                  code={createError.code}
                  actions={createError.code === 'PLAN_APP_LIMIT' ? [{ label: 'See plans', onClick: () => navigate(PLANS_HREF) }] : undefined}
                />
              </div>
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
