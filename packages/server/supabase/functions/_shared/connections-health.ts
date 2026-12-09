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
 * The fix-agent row uses `workingFixAgent` (fix-availability.ts). When the app
 * is set to Cursor, only a serving key (latest check OK, not expired, not
 * cooling) makes the row ok. An expired, cooling, or untested key keeps the
 * warning. A worker or a Claude Code probe stays in the sentence and cannot
 * clear that warning. For any other agent, a worker or a working probe still
 * counts. A key does not replace "Auto-fix is off." A failed key read marks
 * only that row unknown. A failed worker or probe read is unknown for that
 * source and does not count as "nothing is online", except that a confirmed
 * missing Cursor key stays a warning. A failed check reads "Not checked",
 * never as fine. A serving key still does.
 *
 * Also the source order for "Use the same GitHub access as <app>"
 * (api/routes/github-share.ts).
 *
 * Pure: no Deno globals, no npm: imports, so vitest imports it directly.
 */

import { healthSeverity, type HealthRollupRow } from './integration-health-rollup.ts'
import { cursorFactsForApp, FIX_AGENT_PROBE_KINDS, workingFixAgent, type CursorKeyRow } from './fix-availability.ts'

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
  projects: Array<{ id: string; name: string | null; canManage: boolean; organizationId?: string | null; ownerId?: string | null }>
  settings: Array<{
    project_id: string
    github_repo_url?: string | null
    github_installation_token_ref?: string | null
    sentry_org_slug?: string | null
    sentry_auth_token_ref?: string | null
    autofix_enabled?: boolean | null
    /** Who writes the fixes (`cursor_cloud` is Cursor). */
    autofix_agent?: string | null
  }>
  repos: Array<{ project_id: string; repo_url: string | null; is_primary?: boolean | null; github_app_installation_id: number | null }>
  /** Latest probe per (project, kind). */
  health: HealthRollupRow[]
  /** Apps with a local worker lane on a host that is online now. */
  workersOnline: ReadonlySet<string>
  /** Capture keys "Set it up for me" minted (active or not). */
  screensKeys: Array<{ project_id: string; is_active: boolean }>
  /** Apps with a Screens setup pull request on record. */
  screensPrs: ReadonlySet<string>
  /** The newest capture the workflow sent, per app. */
  lastCaptures: ReadonlyMap<string, string>
  /**
   * Cursor keys eligible for these apps (each app's own, its team's, its owner's).
   * Absent on callers that have not loaded them yet.
   */
  cursorKeys?: readonly CursorKeyRow[]
  /** Apps whose Cursor key read failed. Only a key-dependent fix-agent row becomes unknown. */
  cursorKeysUnknown?: ReadonlySet<string>
  /**
   * The worker read failed. `true` means every app (the lane list failed).
   * A set means only those apps (the host lookup failed for their lanes).
   * An empty `workersOnline` is then not "no worker" for those apps.
   */
  workersUnknown?: boolean | ReadonlySet<string>
  /** The integration-health read failed. Probe rows are then not "no probe". */
  healthUnknown?: boolean
}

/** True when this app's worker status was not read. A set does not cover the other apps. */
function workerUnread(input: ConnectionsInput, projectId: string): boolean {
  const flag = input.workersUnknown
  if (flag === true) return true
  return flag instanceof Set && flag.has(projectId)
}

/**
 * Healthy fix-agent probes for one app. Callers pass an empty list when the
 * health read failed, and say so with `healthUnknown` rather than treating
 * the empty list as "no probe".
 */
export function workingFixAgentProbes(health: readonly HealthRollupRow[], projectId: string): string[] {
  return FIX_AGENT_PROBE_KINDS.filter((k) => {
    const row = health.find((h) => h.project_id === projectId && h.kind === k)
    return !!row && healthSeverity(row.last_status) === 'ok'
  })
}

/**
 * The fix-agent line still depends on a Cursor key. Auto-fix off does not,
 * and neither does any agent other than Cursor. A worker or a healthy probe
 * does not skip the read: those signals cannot clear a missing Cursor key.
 */
export function fixAgentStatusNeedsCursorKey(input: {
  autofixEnabled: boolean | null | undefined
  autofixAgent: unknown
}): boolean {
  if (input.autofixEnabled !== true) return false
  return input.autofixAgent === 'cursor_cloud'
}

/**
 * A worker or Claude Code, named so the sentence keeps them. A Cursor probe
 * is the selected agent and is not named here. Null when neither is healthy.
 */
function otherAgentHealth(workerOnline: boolean, probeKinds: readonly string[]): string | null {
  const parts: string[] = []
  if (workerOnline) parts.push('Your own worker is online.')
  if (probeKinds.includes('claude_code_agent')) parts.push('Claude Code can fix bugs.')
  return parts.length ? parts.join(' ') : null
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

function latest(input: ConnectionsInput, projectId: string, kind: string): HealthRollupRow | null {
  return input.health.find((h) => h.project_id === projectId && h.kind === kind) ?? null
}

const appHref = (path: string, projectId: string, hash = '') => `${path}?project=${encodeURIComponent(projectId)}${hash}`

function githubConnection(input: ConnectionsInput, projectId: string, repo: string | null): Connection {
  const reconnect: ConnectionFix = { kind: 'open', href: appHref('/integrations', projectId, '#platform-card-github'), label: 'Reconnect GitHub' }
  if (!repo) return { state: 'off', reason: 'No GitHub repo linked yet.', fix: { kind: 'open', href: appHref('/integrations', projectId, '#platform-card-github'), label: 'Connect GitHub' } }
  if (input.healthUnknown) return { state: 'unknown', reason: `Not checked: Mushi could not check GitHub for ${repo}.`, fix: null }
  const probe = latest(input, projectId, 'github')
  const settings = input.settings.find((s) => s.project_id === projectId)
  const hasApp = input.repos.some((r) => r.project_id === projectId && Number(r.github_app_installation_id) > 0)
  const hasToken = !!settings?.github_installation_token_ref
  if (probe) {
    const sev = healthSeverity(probe.last_status)
    if (sev === 'ok') return { state: 'ok', reason: `Mushi can open ${repo}.`, fix: null }
    if (sev === 'red') return { state: 'problem', reason: `GitHub refused Mushi's access to ${repo} (checked ${day(probe.last_at ?? '')}).`, fix: reconnect }
    return { state: 'problem', reason: `GitHub answers for ${repo}, but with an error (checked ${day(probe.last_at ?? '')}).`, fix: reconnect }
  }
  if (hasApp) return { state: 'ok', reason: `Connected to ${repo} through the GitHub App.`, fix: null }
  if (hasToken) return { state: 'unknown', reason: `A GitHub token is saved for ${repo}. Not checked yet.`, fix: null }
  return { state: 'problem', reason: `Mushi has no access to ${repo}.`, fix: reconnect }
}

function sentryConnection(input: ConnectionsInput, projectId: string): Connection {
  const s = input.settings.find((x) => x.project_id === projectId)
  const fix: ConnectionFix = { kind: 'open', href: appHref('/integrations', projectId, '#platform-card-sentry'), label: 'Reconnect Sentry' }
  if (!s?.sentry_org_slug || !s.sentry_auth_token_ref) return { state: 'off', reason: 'Not connected.', fix: null }
  if (input.healthUnknown) return { state: 'unknown', reason: 'Not checked: Mushi could not check Sentry.', fix: null }
  const probe = latest(input, projectId, 'sentry')
  if (!probe) return { state: 'unknown', reason: 'Connected. Not checked yet.', fix: null }
  const sev = healthSeverity(probe.last_status)
  if (sev === 'ok') return { state: 'ok', reason: `Connected to ${s.sentry_org_slug}.`, fix: null }
  if (sev === 'red') return { state: 'problem', reason: `Sentry refused the saved token (checked ${day(probe.last_at ?? '')}).`, fix }
  return { state: 'problem', reason: `Sentry answered with an error (checked ${day(probe.last_at ?? '')}).`, fix }
}

function fixAgentConnection(input: ConnectionsInput, projectId: string): Connection {
  const settings = input.settings.find((s) => s.project_id === projectId)
  const workingProbes = input.healthUnknown ? [] : workingFixAgentProbes(input.health, projectId)
  const unknown = input.cursorKeysUnknown?.has(projectId) ?? false
  const project = input.projects.find((p) => p.id === projectId)
  const facts = cursorFactsForApp(unknown ? [] : (input.cursorKeys ?? []), {
    projectId,
    organizationId: project?.organizationId ?? null,
    ownerId: project?.ownerId ?? null,
  }, input.now.getTime())
  const unreadWorker = workerUnread(input, projectId)
  const workerOnline = unreadWorker ? false : input.workersOnline.has(projectId)
  const fix: ConnectionFix = { kind: 'open', href: appHref('/credits', projectId, '#cursor-fix-bugs'), label: 'Set up a fix agent' }

  // Cursor is selected. The key is its own check. A worker or Claude Code
  // stays in the sentence and does not clear a key that does not serve.
  if (settings?.autofix_enabled === true && settings.autofix_agent === 'cursor_cloud') {
    if (unknown) {
      const other = otherAgentHealth(workerOnline, workingProbes)
      const reason = other ? `${other} Not checked: Mushi could not read the Cursor key.` : 'Not checked: Mushi could not read the Cursor key.'
      return { state: 'unknown', reason, fix: null }
    }
    if (facts.serves) return { state: 'ok', reason: 'Cursor can fix bugs.', fix: null }
    const other = otherAgentHealth(workerOnline, workingProbes)
    const checked = !input.healthUnknown && FIX_AGENT_PROBE_KINDS.some((k) => latest(input, projectId, k))
    const reason = other
      ? `${other} No Cursor key can start fixes.`
      : (facts.configured || checked ? 'Auto-fix is on, but no fix agent works.' : 'Auto-fix is on, but no fix agent is set up.')
    return { state: 'problem', reason, fix }
  }

  if (workerOnline) return { state: 'ok', reason: 'Your own worker is online.', fix: null }
  // A healthy probe is a fix agent on its own when Cursor is not the selected agent.
  // A failed health read is not "no probe".
  const probes = workingFixAgent({
    workerOnline: false,
    workingProbeKinds: workingProbes,
    autofixAgent: null,
    projectCursorKeyWorking: false,
    cursorKeyServes: false,
  })
  if (!input.healthUnknown && probes.ready) return { state: 'ok', reason: `${probes.names.join(' and ')} can fix bugs.`, fix: null }
  if (settings?.autofix_enabled !== true) {
    if (unreadWorker) return { state: 'unknown', reason: 'Not checked: Mushi could not check whether a worker is online.', fix: null }
    return { state: 'off', reason: 'Auto-fix is off.', fix: null }
  }
  if (unreadWorker || input.healthUnknown) {
    return { state: 'unknown', reason: 'Not checked: Mushi could not check the fix agent.', fix: null }
  }
  const checked = FIX_AGENT_PROBE_KINDS.some((k) => latest(input, projectId, k))
  return {
    state: 'problem',
    reason: checked ? 'Auto-fix is on, but no fix agent works.' : 'Auto-fix is on, but no fix agent is set up.',
    fix,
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
