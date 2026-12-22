/**
 * FILE: packages/server/supabase/functions/_shared/connections-health.ts
 * PURPOSE: "Connections" for every app at once (owner, 2026-12-01: "make it
 *          easy to configure from the mushi console please? stop making it a
 *          hassle please"): each app's GitHub, Sentry, fix agent and Screens
 *          captures, one plain line each, and the one button that fixes a
 *          problem. Home shows "1 app needs attention" from the same answer.
 *          The route is api/routes/connections.ts (database reads only: Home
 *          calls it, so it never waits on GitHub).
 *
 * States: `ok`, `problem` (set up and broken: it counts), `off` (never set
 * up: neutral, it never counts), `unknown` (not checked yet: its own state,
 * never "fine" and never a problem).
 *
 * Also the source order for "Use the same GitHub access as <app>"
 * (api/routes/github-share.ts).
 *
 * Pure: no Deno globals, no npm: imports, so vitest imports it directly.
 */

import { chosenFixAgent, fixerRunsOnRequest } from './fix-availability.ts'
import { healthSeverity, type HealthRollupRow } from './integration-health-rollup.ts'

/** The same parse as github.ts parseGithubRepoUrl (that module needs Deno; this one stays pure). */
const GITHUB_URL_RE = /^https?:\/\/(?:www\.)?github\.com\/([^\/\s]+)\/([^\/\s#?]+?)(?:\.git)?\/?$/i
function parseGithubRepoUrl(url: string | null | undefined): { owner: string; repo: string } | null {
  const m = url ? GITHUB_URL_RE.exec(url.trim()) : null
  return m ? { owner: m[1]!, repo: m[2]! } : null
}

export type ConnectionState = 'ok' | 'problem' | 'off' | 'unknown'

export type ConnectionFix =
  | { kind: 'share_github'; fromProjectId: string; fromName: string; label: string }
  | { kind: 'screens_setup'; label: string }
  | { kind: 'open'; href: string; label: string }

export interface Connection {
  state: ConnectionState
  /** One plain line: what is true now. */
  reason: string
  fix: ConnectionFix | null
  /** The check itself failed just now (`unknown`): checking again can answer it. */
  readFailed?: true
}

export interface AppConnections {
  projectId: string
  name: string
  /** Owner or admin: may press the fix buttons that change settings. */
  canManage: boolean
  repo: string | null
  github: Connection
  sentry: Connection
  fixAgent: Connection
  screens: Connection
  needsAttention: boolean
}

// ── "Use the same GitHub access" sources ───────────────────────────────────

export interface ShareSource {
  projectId: string
  name: string
  via: 'app' | 'token'
  installationId?: number
  /** The vault:// ref of the other app's token (never the token). */
  tokenRef?: string
  /** GitHub owners of that app's repos, lower case: the same owner is tried first. */
  repoOwners: string[]
}

/** Pure: each managed app's stored GitHub access, App installations before tokens. */
export function shareSourceOrder(input: {
  projects: Array<{ id: string; name: string | null }>
  settings: Array<{ project_id: string; github_installation_token_ref: string | null }>
  repos: Array<{ project_id: string; repo_url: string | null; github_app_installation_id: number | null }>
}): ShareSource[] {
  const apps: ShareSource[] = []
  const tokens: ShareSource[] = []
  for (const p of input.projects) {
    const name = p.name?.trim() || 'another app'
    const repos = input.repos.filter((r) => r.project_id === p.id)
    const repoOwners = [...new Set(repos.map((r) => parseGithubRepoUrl(r.repo_url)?.owner.toLowerCase()).filter((o): o is string => !!o))]
    for (const id of new Set(repos.map((r) => Number(r.github_app_installation_id)).filter((n) => Number.isInteger(n) && n > 0))) {
      apps.push({ projectId: p.id, name, via: 'app', installationId: id, repoOwners })
    }
    const ref = input.settings.find((s) => s.project_id === p.id)?.github_installation_token_ref
    if (typeof ref === 'string' && ref.trim()) tokens.push({ projectId: p.id, name, via: 'token', tokenRef: ref, repoOwners })
  }
  return [...apps, ...tokens]
}

// ── Connections ────────────────────────────────────────────────────────────

export interface ConnectionsInput {
  now: Date
  projects: Array<{ id: string; name: string | null; canManage: boolean }>
  settings: Array<{
    project_id: string
    github_repo_url?: string | null
    github_installation_token_ref?: string | null
    sentry_org_slug?: string | null
    sentry_auth_token_ref?: string | null
    autofix_enabled?: boolean | null
    autofix_mode?: string | null
    autofix_agent?: string | null
  }>
  repos: Array<{ project_id: string; repo_url: string | null; is_primary?: boolean | null; github_app_installation_id: number | null }>
  /** Latest probe per (project, kind). */
  health: HealthRollupRow[]
  /** Apps with a local worker lane on a host that is online now. */
  workersOnline: ReadonlySet<string>
  /** The apps cursorKeyApps names: whether a fix can start on a Cursor key now; undefined when that could not be read. */
  cursorKeyStarts?: ReadonlyMap<string, boolean | undefined>
  /** Capture keys "Set it up for me" minted (active or not). */
  screensKeys: Array<{ project_id: string; is_active: boolean }>
  /** Apps with a Screens setup pull request on record. */
  screensPrs: ReadonlySet<string>
  /** The newest capture the workflow sent, per app. */
  lastCaptures: ReadonlyMap<string, string>
}

/** A capture this recent says the setup works, whatever else is known. */
const CAPTURE_FRESH_MS = 30 * 24 * 3600_000

const day = (iso: string) => iso.slice(0, 10)

function repoOf(input: ConnectionsInput, projectId: string): string | null {
  const rows = input.repos.filter((r) => r.project_id === projectId && r.repo_url)
  const row = rows.find((r) => r.is_primary) ?? rows[0]
  const url = row?.repo_url ?? input.settings.find((s) => s.project_id === projectId)?.github_repo_url ?? null
  const ref = parseGithubRepoUrl(url)
  return ref ? `${ref.owner}/${ref.repo}` : null
}

function latest(input: Pick<ConnectionsInput, 'health'>, projectId: string, kind: string): HealthRollupRow | null {
  return input.health.find((h) => h.project_id === projectId && h.kind === kind) ?? null
}

const appHref = (path: string, projectId: string, hash = '') => `${path}?project=${encodeURIComponent(projectId)}${hash}`

function githubConnection(input: ConnectionsInput, projectId: string, repo: string | null): Connection {
  const reconnect: ConnectionFix = { kind: 'open', href: appHref('/integrations', projectId, '#platform-card-github'), label: 'Reconnect GitHub' }
  if (!repo) return { state: 'off', reason: 'No GitHub repo linked yet.', fix: { kind: 'open', href: appHref('/integrations', projectId, '#platform-card-github'), label: 'Connect GitHub' } }
  const probe = latest(input, projectId, 'github')
  const settings = input.settings.find((s) => s.project_id === projectId)
  const hasApp = input.repos.some((r) => r.project_id === projectId && Number(r.github_app_installation_id) > 0)
  const hasToken = !!settings?.github_installation_token_ref
  if (probe) {
    const sev = healthSeverity(probe.last_status)
    if (sev === 'ok') return { state: 'ok', reason: `Mushi Mushi can open ${repo}.`, fix: null }
    if (sev === 'red') return { state: 'problem', reason: `GitHub refused Mushi Mushi's access to ${repo} (checked ${day(probe.last_at ?? '')}).`, fix: reconnect }
    return { state: 'problem', reason: `GitHub answers for ${repo}, but with an error (checked ${day(probe.last_at ?? '')}).`, fix: reconnect }
  }
  if (hasApp) return { state: 'ok', reason: `Connected to ${repo} through the GitHub App.`, fix: null }
  if (hasToken) return { state: 'unknown', reason: `A GitHub token is saved for ${repo}. Not checked yet.`, fix: null }
  return { state: 'problem', reason: `Mushi Mushi has no access to ${repo}.`, fix: reconnect }
}

function sentryConnection(input: ConnectionsInput, projectId: string): Connection {
  const s = input.settings.find((x) => x.project_id === projectId)
  const fix: ConnectionFix = { kind: 'open', href: appHref('/integrations', projectId, '#platform-card-sentry'), label: 'Reconnect Sentry' }
  if (!s?.sentry_org_slug || !s.sentry_auth_token_ref) return { state: 'off', reason: 'Not connected.', fix: null }
  const probe = latest(input, projectId, 'sentry')
  if (!probe) return { state: 'unknown', reason: 'Connected. Not checked yet.', fix: null }
  const sev = healthSeverity(probe.last_status)
  if (sev === 'ok') return { state: 'ok', reason: `Connected to ${s.sentry_org_slug}.`, fix: null }
  if (sev === 'red') return { state: 'problem', reason: `Sentry refused the saved token (checked ${day(probe.last_at ?? '')}).`, fix }
  return { state: 'problem', reason: `Sentry answered with an error (checked ${day(probe.last_at ?? '')}).`, fix }
}

const AGENT_NAMES: Record<string, string> = { cursor_cloud: 'Cursor', claude_code_agent: 'Claude Code' }
/** Who writes the fixes when the app chose it, as Settings names them. */
const CHOSEN_NAMES: Record<string, string> = { cursor_cloud: 'Cursor', github_cloud_agent: "GitHub's coding agent" }

const workingAgents = (input: Pick<ConnectionsInput, 'health'>, projectId: string) =>
  Object.keys(AGENT_NAMES).filter((k) => input.health.some((h) => h.project_id === projectId && h.kind === k) && healthSeverity(latest(input, projectId, k)?.last_status) === 'ok')

/** The app has a repo a fix can go to, wherever it is hosted (Home's rule asks the same). */
function repoUrlOf(input: Pick<ConnectionsInput, 'repos' | 'settings'>, projectId: string): string | null {
  const rows = input.repos.filter((r) => r.project_id === projectId && r.repo_url)
  return (rows.find((r) => r.is_primary) ?? rows[0])?.repo_url ?? (input.settings.find((s) => s.project_id === projectId)?.github_repo_url?.trim() || null)
}

/** Pure: the apps whose fix agent line needs the Cursor key read, with the repo a fix goes to. The rest are answered already. */
export function cursorKeyApps(input: Pick<ConnectionsInput, 'projects' | 'settings' | 'repos' | 'health' | 'workersOnline'>): Array<{ projectId: string; repoUrl: string }> {
  return input.projects.flatMap((p) => {
    const s = input.settings.find((x) => x.project_id === p.id)
    const repoUrl = repoUrlOf(input, p.id)
    if (!repoUrl || s?.autofix_enabled !== true || chosenFixAgent(s) !== 'cursor_cloud') return []
    // A check of Cursor itself, good or bad, says more than the saved key.
    if (input.workersOnline.has(p.id) || workingAgents(input, p.id).length || latest(input, p.id, 'cursor_cloud')) return []
    return [{ projectId: p.id, repoUrl }]
  })
}

function fixAgentConnection(input: ConnectionsInput, projectId: string): Connection {
  if (input.workersOnline.has(projectId)) return { state: 'ok', reason: 'Your own worker is online.', fix: null }
  const working = workingAgents(input, projectId)
  if (working.length) return { state: 'ok', reason: `${working.map((k) => AGENT_NAMES[k]).join(' and ')} can fix bugs.`, fix: null }
  const settings = input.settings.find((s) => s.project_id === projectId)
  if (settings?.autofix_enabled !== true) return { state: 'off', reason: 'Auto-fix is off.', fix: null }
  // The rule Home and Spend credits use (fix-availability.ts). For Cursor, a failed check of the agent itself wins.
  const agent = chosenFixAgent(settings)
  const refused = agent === 'cursor_cloud' && !!latest(input, projectId, agent)
  const starts = input.cursorKeyStarts?.get(projectId)
  if (input.cursorKeyStarts?.has(projectId) && starts === undefined) return { state: 'unknown', reason: 'Its Cursor key could not be read just now.', fix: null, readFailed: true }
  if (!refused && fixerRunsOnRequest(settings, !!repoUrlOf(input, projectId), starts === true)) {
    return { state: 'ok', reason: `${CHOSEN_NAMES[agent] ?? "Mushi Mushi's fixer"} can fix bugs.`, fix: null }
  }
  const checked = Object.keys(AGENT_NAMES).some((k) => latest(input, projectId, k))
  return {
    state: 'problem',
    reason: checked ? 'Auto-fix is on, but no fix agent works.' : 'Auto-fix is on, but no fix agent is set up.',
    fix: { kind: 'open', href: appHref('/credits', projectId, '#cursor-fix-bugs'), label: 'Set up a fix agent' },
  }
}

function screensConnection(input: ConnectionsInput, projectId: string, repo: string | null): Connection {
  const keys = input.screensKeys.filter((k) => k.project_id === projectId)
  const last = input.lastCaptures.get(projectId) ?? null
  const fresh = last ? input.now.getTime() - Date.parse(last) <= CAPTURE_FRESH_MS : false
  const setup: ConnectionFix = { kind: 'screens_setup', label: 'Set it up for me' }
  if (fresh) return { state: 'ok', reason: `Last capture ${day(last!)}.`, fix: null }
  if (keys.some((k) => k.is_active)) return { state: 'ok', reason: last ? `Ready. Last capture ${day(last)}.` : 'Ready. No capture yet.', fix: null }
  const started = keys.length > 0 || input.screensPrs.has(projectId) || !!last
  if (!started) return { state: 'off', reason: 'Automatic captures are not set up.', fix: repo ? setup : null }
  if (!repo) return { state: 'problem', reason: 'Captures were set up, but no GitHub repo is linked now.', fix: { kind: 'open', href: appHref('/integrations', projectId, '#platform-card-github'), label: 'Connect GitHub' } }
  return { state: 'problem', reason: 'The capture workflow has no key, so captures cannot upload.', fix: setup }
}

/** Pure: every app's connections, worst first, and how many apps need attention. */
export function buildConnections(input: ConnectionsInput): { apps: AppConnections[]; needsAttention: number } {
  const rows = input.projects.map((p): AppConnections => {
    const repo = repoOf(input, p.id)
    const row = {
      projectId: p.id,
      name: p.name?.trim() || 'Untitled app',
      canManage: p.canManage,
      repo,
      github: githubConnection(input, p.id, repo),
      sentry: sentryConnection(input, p.id),
      fixAgent: fixAgentConnection(input, p.id),
      screens: screensConnection(input, p.id, repo),
      needsAttention: false,
    }
    row.needsAttention = [row.github, row.sentry, row.fixAgent, row.screens].some((c) => c.state === 'problem')
    return row
  })

  // "Use the same GitHub access as <app>": another app this person manages, on the same GitHub owner, that works.
  for (const row of rows) {
    if (row.github.state !== 'problem' || !row.repo || !row.canManage) continue
    const owner = row.repo.split('/')[0]!.toLowerCase()
    const donor = rows.find((o) => o.projectId !== row.projectId && o.canManage && o.github.state === 'ok' && o.repo?.split('/')[0]!.toLowerCase() === owner)
    if (donor) row.github = { ...row.github, fix: { kind: 'share_github', fromProjectId: donor.projectId, fromName: donor.name, label: `Use the same GitHub access as ${donor.name}` } }
  }
  for (const row of rows) {
    // Only someone who may change settings gets a button that changes them; everyone else sees the reason.
    if (!row.canManage) for (const k of ['github', 'sentry', 'fixAgent', 'screens'] as const) if (row[k].fix?.kind !== 'open') row[k] = { ...row[k], fix: null }
  }

  rows.sort((a, b) => Number(b.needsAttention) - Number(a.needsAttention) || a.name.localeCompare(b.name))
  return { apps: rows, needsAttention: rows.filter((r) => r.needsAttention).length }
}
