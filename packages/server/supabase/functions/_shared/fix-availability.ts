/**
 * FILE: packages/server/supabase/functions/_shared/fix-availability.ts
 * PURPOSE: One rule for "a fix still runs when someone presses Fix it" (J5, user-walk 2026-12-06),
 *          and the one rule for "this app has a working fix agent" (Home, the header pill, Connections).
 *
 * Home's Needs you said "No Cursor key can start fixes, automatic fixes are stopped" while Spend
 * credits said "Can it be fixed now: Yes, Mushi Mushi's fixer, when you ask". Both read the same
 * settings with different rules. This is the one rule both use: the app lets people start fixes
 * (not diagnose-only), it has a repo, and its cloud fix agent is one Mushi Mushi starts without a
 * Cursor key (Mushi Mushi's own fixer or GitHub's coding agent). A Cursor-only agent needs a key,
 * so without one nothing runs on request either; with an active Cursor key that serves the app (its
 * own, its team's or its owner's, in AI keys) a person's Fix it runs on it (F1, user-walk 2026-12-06:
 * Home said "No Cursor key can start fixes" right after Cursor fixed a report on the app's own key).
 *
 * Connections and the Home header pill ("1 app needs attention") used a second rule: a worker or an
 * integration probe. An app whose fixes are written by Cursor, with its own Cursor key that tests
 * Working, still read as "no fix agent is set up". `workingFixAgent` is that check. Home calls it
 * from `fixerRunsOnRequest`. Connections calls it for the fix-agent row, and the pill is the count
 * of apps that row marks as a problem.
 */
import { effectiveAutofixMode } from './autofix-mode.ts'
import { byokKeyHealth, type ByokKeyHealthInput } from './byok-key-health.ts'

/** A project Cursor key row, enough for the Settings "Working" verdict. */
export interface ProjectCursorKey {
  project_id: string | null
  status: string
  test_status: string | null
  exhausted_until?: string | null
  cooldown_until?: string | null
  expires_at?: string | null
  provider_slug?: string
}

/**
 * This app's own Cursor key tests Working (Settings, AI keys): active, and
 * `byokKeyHealth` says working. A team key or another app's key does not count.
 */
export function projectCursorKeyWorking(keys: readonly ProjectCursorKey[], projectId: string, now = Date.now()): boolean {
  const mine: ByokKeyHealthInput[] = []
  for (const k of keys) {
    if (k.project_id !== projectId || k.status !== 'active') continue
    if (k.provider_slug && k.provider_slug !== 'cursor') continue
    mine.push({
      provider_slug: 'cursor',
      status: k.status,
      test_status: k.test_status,
      exhausted_until: k.exhausted_until ?? null,
      cooldown_until: k.cooldown_until ?? null,
      expires_at: k.expires_at ?? null,
    })
  }
  return mine.some((k) => byokKeyHealth(k, mine, now) === 'working')
}

export interface WorkingFixAgentInput {
  workerOnline: boolean
  /** Integration probe kinds whose last status is ok (`cursor_cloud`, `claude_code_agent`). */
  workingProbeKinds: readonly string[]
  /** project_settings.autofix_agent. */
  autofixAgent: unknown
  projectCursorKeyWorking: boolean
}

export interface WorkingFixAgent {
  ready: boolean
  /** Why it is ready. `named` carries `names` for the Connections line. */
  via: 'worker' | 'named' | null
  names: string[]
}

/**
 * Whether a fix agent is set up. A local worker, a working Cursor or Claude Code probe, or Cursor
 * chosen with this app's own Cursor key that tests Working. Home, the header pill and Connections
 * all call this.
 */
export function workingFixAgent(input: WorkingFixAgentInput): WorkingFixAgent {
  if (input.workerOnline) return { ready: true, via: 'worker', names: [] }
  const names: string[] = []
  if (input.workingProbeKinds.includes('cursor_cloud')) names.push('Cursor')
  if (input.workingProbeKinds.includes('claude_code_agent')) names.push('Claude Code')
  if (input.autofixAgent === 'cursor_cloud' && input.projectCursorKeyWorking && !names.includes('Cursor')) names.push('Cursor')
  if (names.length === 0) return { ready: false, via: null, names: [] }
  return { ready: true, via: 'named', names }
}

/** Agents a person's "Fix it" starts with no Cursor key (who-fixes.ts maps the legacy names). */
const NO_KEY_AGENTS: ReadonlySet<string> = new Set(['claude_code', 'rest_fix_worker', 'llm', 'github_cloud_agent'])

export interface FixAvailabilitySettings {
  autofix_mode?: unknown
  autofix_enabled?: unknown
  autofix_agent?: unknown
  github_repo_url?: unknown
}

/**
 * True when a person's "Fix it" starts a fix for this app now. `hasCursorKey`: an active Cursor key
 * serves the app, which a Cursor agent needs (spend-down is only for automatic starts).
 * `projectCursorKeyWorking`: this app's own Cursor key tests Working (`workingFixAgent`).
 */
export function fixerRunsOnRequest(
  settings: FixAvailabilitySettings | null | undefined,
  hasRepo: boolean,
  hasCursorKey = false,
  projectCursorKeyWorking = false,
): boolean {
  if (!hasRepo) return false
  if (effectiveAutofixMode(settings) === 'diagnose_only') return false
  const agent = typeof settings?.autofix_agent === 'string' && settings.autofix_agent ? settings.autofix_agent : 'claude_code'
  if (agent === 'cursor_cloud') {
    if (workingFixAgent({ workerOnline: false, workingProbeKinds: [], autofixAgent: agent, projectCursorKeyWorking }).ready) return true
    return hasCursorKey
  }
  return NO_KEY_AGENTS.has(agent)
}

type Read<T> = PromiseLike<{ data: T | null; error: { code?: string; message: string } | null }>
// deno-lint-ignore no-explicit-any
type Db = { from: (t: string) => any }

/**
 * Reads the app's settings and repo and applies the rule. undefined when a read failed, so the
 * caller keeps its old wording rather than guessing.
 */
export async function readFixerOnRequest(db: Db, projectId: string): Promise<boolean | undefined> {
  const base = 'autofix_enabled, autofix_agent, github_repo_url'
  let settings = await (db.from('project_settings').select(`${base}, autofix_mode`).eq('project_id', projectId).maybeSingle() as Read<FixAvailabilitySettings>)
  // Before migration 20261130181500 the dial falls back to autofix_enabled.
  if (settings.error && (settings.error.code === '42703' || settings.error.code === 'PGRST204' || /autofix_mode/.test(settings.error.message))) {
    settings = await (db.from('project_settings').select(base).eq('project_id', projectId).maybeSingle() as Read<FixAvailabilitySettings>)
  }
  if (settings.error) return undefined
  const repos = await (db.from('project_repos').select('repo_url').eq('project_id', projectId).limit(1) as Read<Array<{ repo_url: string | null }>>)
  if (repos.error) return undefined
  const url = settings.data?.github_repo_url
  const hasRepo = (repos.data ?? []).some((r) => !!r.repo_url) || (typeof url === 'string' && url.trim() !== '')
  let hasCursorKey = false
  let projectKeyWorking = false
  if (settings.data?.autofix_agent === 'cursor_cloud') {
    const facts = await readCursorKeyFacts(db, projectId)
    if (facts === undefined) return undefined
    hasCursorKey = facts.serves
    projectKeyWorking = facts.projectKeyWorking
  }
  return fixerRunsOnRequest(settings.data, hasRepo, hasCursorKey, projectKeyWorking)
}

type CursorKeyFactRow = ProjectCursorKey & { organization_id: string | null; owner_user_id: string | null; exhausted_until: string | null }

/** An active Cursor key that serves the app, and whether this app's own key tests Working. */
export async function readCursorKeyFacts(db: Db, projectId: string): Promise<{ serves: boolean; projectKeyWorking: boolean } | undefined> {
  const project = await (db.from('projects').select('organization_id, owner_id').eq('id', projectId).maybeSingle() as Read<{ organization_id: string | null; owner_id: string | null }>)
  if (project.error) return undefined
  const keys = await (db.from('byok_keys').select('project_id, organization_id, owner_user_id, status, exhausted_until, test_status, cooldown_until, expires_at').eq('provider_slug', 'cursor').eq('status', 'active').limit(500) as Read<CursorKeyFactRow[]>)
  if (keys.error) return undefined
  const org = project.data?.organization_id ?? null
  const owner = project.data?.owner_id ?? null
  const now = Date.now()
  const rows = keys.data ?? []
  const serves = rows.some((k) => {
    if (k.exhausted_until && Date.parse(k.exhausted_until) > now) return false
    if (k.project_id) return k.project_id === projectId
    if (k.organization_id) return k.organization_id === org
    return !!k.owner_user_id && k.owner_user_id === owner
  })
  return { serves, projectKeyWorking: projectCursorKeyWorking(rows, projectId, now) }
}

/** An active Cursor key (AI keys, byok_keys) that serves the app: its own, its team's or its owner's. */
export async function readCursorKeyServes(db: Db, projectId: string): Promise<boolean | undefined> {
  const facts = await readCursorKeyFacts(db, projectId)
  return facts === undefined ? undefined : facts.serves
}
