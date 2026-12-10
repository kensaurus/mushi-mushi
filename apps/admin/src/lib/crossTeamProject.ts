/**
 * FILE: apps/admin/src/lib/crossTeamProject.ts
 * PURPOSE: Keep the active team and the active project in the same team.
 *
 * The API scopes every project request to the active team (X-Mushi-Org-Id).
 * A `?project=` from another team therefore 404s on every panel
 * (PROJECT_NOT_FOUND on notifications, inbox/stats, judge/stats) while the
 * header still shows the old team. Two entry points caused it:
 *
 *   - a deep link (Slack, email) to a project in another team the user
 *     belongs to — the first requests went out with the old team's header;
 *   - switching team while the URL still pinned the old team's project.
 *
 * One read, GET /v1/admin/workspace/projects, lists every project the user
 * can reach in every team. From it:
 *
 *   - `resolveTeamForProject` switches to the team that owns a deep-linked
 *     project. apiFetch runs it BEFORE the first team-scoped request whenever
 *     the URL names a project not known to be in the active team, so no
 *     request leaves with the wrong team (see `waitForTenant` in supabase.ts);
 *   - the project switcher lists all projects grouped by team;
 *   - a small project→team map in localStorage lets an ordinary reload skip
 *     the extra read.
 *
 * The per-team memory lets a team switch land on the project last used in
 * that team instead of the old team's project.
 */

import { apiFetch } from './supabase'
import { getActiveOrgIdSnapshot, setActiveOrgIdSnapshot } from './activeOrg'
import { setActiveProjectIdSnapshot } from './activeProject'
import { GUEST_ROLE } from './orgPermissions'

interface TeamRef {
  id: string
  name: string
}

export interface DirectoryTeam {
  id: string
  name: string
  role: string | null
  isPersonal: boolean
}

export interface DirectoryProject {
  id: string
  name: string
  organizationId: string | null
}

export interface ProjectDirectory {
  teams: DirectoryTeam[]
  projects: DirectoryProject[]
}

export const PROJECT_DIRECTORY_PATH = '/v1/admin/workspace/projects'

type DirectoryRead =
  | { status: 'ok'; directory: ProjectDirectory }
  /** Signed out or the session expired: try again after sign-in. */
  | { status: 'unauthenticated' }
  /** Any other failure (including an API build without the route). */
  | { status: 'error' }

/** Read the cross-team directory and remember which team owns each project. */
export async function readProjectDirectory(): Promise<DirectoryRead> {
  // scope 'none': this read decides the team, so it must not carry one.
  const res = await apiFetch<ProjectDirectory>(PROJECT_DIRECTORY_PATH, { scope: 'none' })
  if (!res.ok || !res.data || !Array.isArray(res.data.projects) || !Array.isArray(res.data.teams)) {
    const code = res.error?.code ?? ''
    if (code === 'INVALID_TOKEN' || code === 'MISSING_AUTH' || code === 'UNAUTHORIZED') {
      return { status: 'unauthenticated' }
    }
    return { status: 'error' }
  }
  // The directory is the server's answer for every project the user can
  // reach: it overwrites the memory and drops projects it no longer lists
  // (deleted, or a team the user left), so a wrong entry heals on the next read.
  rememberProjectTeams(res.data.projects, { authoritative: true })
  rememberTeamNames(res.data.teams)
  return { status: 'ok', directory: res.data }
}

/**
 * The team a browser with no team picked yet opens on: the first team, as before, unless none
 * of the user's own teams has an app and a guest team does (review r5). The viewer account of a
 * signed-in Screens check has an empty Personal team and one app shared from another team; it
 * used to open on Personal and see nothing. `projects` is the directory's list; null (not read)
 * keeps the first team.
 */
export function landingTeamId(
  orgs: ReadonlyArray<{ id: string; role: string }>,
  projects: ReadonlyArray<{ organizationId: string | null }> | null,
): string | null {
  const first = orgs[0]?.id ?? null
  if (!first || !projects) return first
  const withApps = new Set(projects.map((p) => p.organizationId).filter((id): id is string => Boolean(id)))
  if (orgs.some((o) => o.role !== GUEST_ROLE && withApps.has(o.id))) return first
  return orgs.find((o) => o.role === GUEST_ROLE && withApps.has(o.id))?.id ?? first
}

/** Which of my teams owns `projectId`? One request, whatever the team count. */
export async function findProjectTeam(projectId: string, activeOrgId: string | null): Promise<TeamRef | null> {
  const read = await readProjectDirectory()
  if (read.status !== 'ok') return null
  const project = read.directory.projects.find((p) => p.id === projectId)
  if (!project?.organizationId || project.organizationId === activeOrgId) return null
  const team = read.directory.teams.find((t) => t.id === project.organizationId)
  return team ? { id: team.id, name: team.name } : null
}

/**
 * Whether to show the "Switched to team ..." toast for this switch: once per team and app
 * within ANNOUNCE_WINDOW_MS. Two console tabs on two teams used to hand the shared team back
 * and forth, and each hand-back stacked another identical toast (UW-3: five on /pipeline).
 */
const ANNOUNCE_WINDOW_MS = 30_000
const announcedSwitches = new Map<string, number>()

export function claimSwitchAnnouncement(detail: Pick<TeamAutoSwitchDetail, 'teamId' | 'projectId'>, now = Date.now()): boolean {
  const key = `${detail.teamId}:${detail.projectId}`
  const last = announcedSwitches.get(key)
  if (last !== undefined && now - last < ANNOUNCE_WINDOW_MS) return false
  announcedSwitches.set(key, now)
  return true
}

/** Fired after the console moved to another team on the user's behalf. */
export const TEAM_AUTO_SWITCH_EVENT = 'mushi:team-auto-switch'

export interface TeamAutoSwitchDetail {
  teamId: string
  teamName: string
  projectId: string
}

/**
 * Make the active team the one that owns `projectId`. Writes the team first,
 * then the project, so no request can pair the new project with the old
 * team. `retry` means the user is signed out and the check should run again
 * after sign-in. `unreachable` means the directory was read and no team of
 * the user has this project (deleted, or a stale bookmark): the caller picks
 * another project instead of leaving every panel on PROJECT_NOT_FOUND.
 * `unknown` means the read failed, so nothing can be concluded.
 */
export async function resolveTeamForProject(
  projectId: string,
): Promise<'switched' | 'same' | 'unknown' | 'retry' | 'unreachable'> {
  const read = await readProjectDirectory()
  if (read.status === 'unauthenticated') return 'retry'
  if (read.status !== 'ok') return 'unknown'
  const project = read.directory.projects.find((p) => p.id === projectId)
  if (!project) return 'unreachable'
  if (!project.organizationId) return 'unknown'
  if (project.organizationId === getActiveOrgIdSnapshot()) return 'same'
  const team = read.directory.teams.find((t) => t.id === project.organizationId)
  switchTeam(project.organizationId, team?.name ?? null, projectId)
  return 'switched'
}

/**
 * Switch at once to the team this browser last saw `projectId` in, without
 * reading the directory. The read waits up to 3 s and then lets requests go
 * out anyway; on 2026-10-23 a slow API made a deep link's first requests
 * leave with the old team and 404. False when the project's team is unknown
 * or already active (the caller then reads the directory).
 */
export function switchToKnownTeam(projectId: string): boolean {
  const teamId = knownProjectTeam(projectId)
  if (!teamId || teamId === getActiveOrgIdSnapshot()) return false
  switchTeam(teamId, readMap(TEAM_NAME_KEY)[teamId] ?? null, projectId)
  return true
}

/** Team first, then project, so no request pairs the new project with the old team. */
function switchTeam(teamId: string, teamName: string | null, projectId: string): void {
  setActiveOrgIdSnapshot(teamId)
  rememberTeamProject(teamId, projectId)
  setActiveProjectIdSnapshot(projectId)
  if (typeof window !== 'undefined') {
    const detail: TeamAutoSwitchDetail = { teamId, teamName: teamName ?? 'another team', projectId }
    window.dispatchEvent(new CustomEvent(TEAM_AUTO_SWITCH_EVENT, { detail }))
  }
}

/**
 * True when the URL's project is not known to belong to the active team, so
 * team-scoped requests must wait for {@link resolveTeamForProject}. A fresh
 * browser (no active team yet) checks too: otherwise the team switcher falls
 * back to the user's FIRST team and the link's project 404s under it.
 */
export function urlProjectNeedsTeamCheck(projectId: string, activeOrgId: string | null): boolean {
  if (!activeOrgId) return true
  return knownProjectTeam(projectId) !== activeOrgId
}

// ── localStorage memory ────────────────────────────────────────────────────

const LAST_PROJECT_KEY = 'mushi:last_project_by_org'
const PROJECT_TEAM_KEY = 'mushi:project_team_by_id'
const PROJECT_TEAM_MAX = 200
const TEAM_NAME_KEY = 'mushi:team_name_by_id'

function readMap(key: string): Record<string, string> {
  if (typeof window === 'undefined') return {}
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(key) ?? '{}')
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, string>)
      : {}
  } catch {
    return {}
  }
}

function writeMap(key: string, map: Record<string, string>): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(map))
  } catch {
    // storage-disabled: the next load re-reads the directory instead
  }
}

/** Remember the project last used in a team. Callers pass a validated pair. */
export function rememberTeamProject(orgId: string, projectId: string): void {
  if (typeof window === 'undefined') return
  rememberProjectTeams([{ id: projectId, organizationId: orgId }])
  const map = readMap(LAST_PROJECT_KEY)
  if (map[orgId] === projectId) return
  map[orgId] = projectId
  writeMap(LAST_PROJECT_KEY, map)
}

/** The project last used in `orgId`, if any. Callers must check it still exists. */
export function lastTeamProject(orgId: string): string | null {
  if (typeof window === 'undefined') return null
  return readMap(LAST_PROJECT_KEY)[orgId] ?? null
}

/**
 * Record which team owns each project. Only pass server-returned team ids
 * (the directory, or the setup list's `organization_id`): on 2026-11-11 the
 * project switcher tagged a list with the ACTIVE team, filed another team's
 * apps under an empty team, and every switch back reverted.
 *
 * `authoritative` (the directory: every project the user can reach) also
 * forgets projects it does not list. `onlyUnknown` never overwrites what the
 * browser already knows (a weaker source than the directory).
 */
export function rememberProjectTeams(
  projects: ReadonlyArray<{ id: string; organizationId: string | null }>,
  opts: { authoritative?: boolean; onlyUnknown?: boolean } = {},
): void {
  if (typeof window === 'undefined') return
  const map = readMap(PROJECT_TEAM_KEY)
  let changed = false
  if (opts.authoritative) {
    const listed = new Set(projects.map((p) => p.id))
    for (const id of Object.keys(map)) {
      if (listed.has(id)) continue
      delete map[id]
      changed = true
    }
  }
  for (const p of projects) {
    if (!p.organizationId || map[p.id] === p.organizationId) continue
    if (opts.onlyUnknown && map[p.id]) continue
    delete map[p.id]
    map[p.id] = p.organizationId
    changed = true
  }
  if (!changed) return
  const keys = Object.keys(map)
  for (const k of keys.slice(0, Math.max(0, keys.length - PROJECT_TEAM_MAX))) delete map[k]
  writeMap(PROJECT_TEAM_KEY, map)
}

/** Team names from the directory, so a switch from memory can still say which team. */
function rememberTeamNames(teams: ReadonlyArray<{ id: string; name: string }>): void {
  if (typeof window === 'undefined') return
  const map = readMap(TEAM_NAME_KEY)
  let changed = false
  for (const t of teams) {
    if (!t.id || !t.name || map[t.id] === t.name) continue
    map[t.id] = t.name
    changed = true
  }
  if (changed) writeMap(TEAM_NAME_KEY, map)
}

/** The team `projectId` was last seen in, if this browser has seen it. */
export function knownProjectTeam(projectId: string): string | null {
  return readMap(PROJECT_TEAM_KEY)[projectId] ?? null
}

/**
 * False when the list holds a project this browser knows belongs to another
 * team: on a team switch the old team's list can come back re-wrapped before
 * the refetch lands, and resolving against it put the old team's project in
 * the URL, which then pulled the team back (2026-10-30). Unknown projects
 * count as this team's.
 */
export function listBelongsToTeam(projectIds: readonly string[], teamId: string | null): boolean {
  if (!teamId) return true
  const map = readMap(PROJECT_TEAM_KEY)
  return projectIds.every((id) => !map[id] || map[id] === teamId)
}

/**
 * The project to show when a link names one the user cannot open: the one
 * last used in this team if it is still listed, else the team's first.
 * null when the team has no projects.
 */
export function pickRecoveryProject<T extends { project_id: string }>(
  projects: readonly T[],
  rememberedId: string | null,
): T | null {
  return projects.find((p) => p.project_id === rememberedId) ?? projects[0] ?? null
}

// The header renders a project switcher for desktop and one for mobile; both
// see the same stale link. Only the first recovers and speaks.
const recoveredStaleLinks = new Set<string>()

/** True the first time `projectId` is claimed for recovery in this tab. */
export function claimStaleLinkRecovery(projectId: string): boolean {
  if (recoveredStaleLinks.has(projectId)) return false
  recoveredStaleLinks.add(projectId)
  return true
}
