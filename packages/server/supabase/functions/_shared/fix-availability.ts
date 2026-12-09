/**
 * FILE: packages/server/supabase/functions/_shared/fix-availability.ts
 * PURPOSE: Two decisions that used to share one function and disagree with how a fix starts.
 *
 * Starting a Cursor fix (`fixerRunsOnRequest`, `readFixerOnRequest`) needs an eligible Cursor
 * key: the app's own, its team's, or its owner's, active, and not used up, cooling down, or
 * past its expiry. Home's "No Cursor key can start fixes" uses this. An online worker or a
 * healthy probe, including Claude Code, does not stand in for that key. A failed integration
 * health read is not part of this answer, so it cannot hide a key that works. Each read that
 * is part of the answer fails on its own: settings, the repo, or the key. Unknown only when
 * the answer depends on the read that failed.
 *
 * The status line (`workingFixAgent`) is what Connections and the header pill show: a worker
 * that is online, a working Cursor or Claude Code probe, or Cursor chosen with an eligible
 * key. A repository and the fix mode apply only in `fixerRunsOnRequest`.
 *
 * F1 (user-walk 2026-12-06): Home said "No Cursor key can start fixes" right after Cursor
 * fixed a report on the app's own key. J5: Home and Spend credits share the start rule.
 */
import { effectiveAutofixMode } from './autofix-mode.ts'
import { byokKeyHealth, type ByokKeyHealthInput } from './byok-key-health.ts'
import { keyOwnerFilter } from './byok-scope.ts'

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

/** A Cursor key row that can serve an app: its own, its team's, or its owner's. */
export interface CursorKeyRow extends ProjectCursorKey {
  organization_id?: string | null
  owner_user_id?: string | null
}

/** Probe kinds whose last status counts as a fix agent on the status line. */
export const FIX_AGENT_PROBE_KINDS = ['cursor_cloud', 'claude_code_agent'] as const

function parsedTime(iso: string | null | undefined): number | null {
  if (!iso) return null
  const t = Date.parse(iso)
  return Number.isFinite(t) ? t : null
}

/**
 * The key cannot start a fix or clear the fix-agent line: used up, cooling down, or past expiry.
 * The same fields `byokKeyHealth` reads. The serving-key check used to skip cooldown and expiry.
 */
function cursorKeyBlocked(
  key: { exhausted_until?: string | null; cooldown_until?: string | null; expires_at?: string | null },
  now: number,
): boolean {
  const exhausted = parsedTime(key.exhausted_until)
  if (exhausted !== null && exhausted > now) return true
  const cooldown = parsedTime(key.cooldown_until)
  if (cooldown !== null && cooldown > now) return true
  const expires = parsedTime(key.expires_at)
  return expires !== null && expires <= now
}

/**
 * This app's own Cursor key tests Working (Settings, AI keys): active, not blocked, and
 * `byokKeyHealth` says working. A team key or another app's key does not count.
 */
export function projectCursorKeyWorking(keys: readonly ProjectCursorKey[], projectId: string, now = Date.now()): boolean {
  const mine: ByokKeyHealthInput[] = []
  for (const k of keys) {
    if (k.project_id !== projectId || k.status !== 'active') continue
    if (k.provider_slug && k.provider_slug !== 'cursor') continue
    if (cursorKeyBlocked(k, now)) continue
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
  /**
   * An eligible Cursor key serves the app (its own, its team's or its owner's).
   * Expiry and cooldown are already applied by `cursorFactsForApp`.
   */
  cursorKeyServes?: boolean
}

export interface WorkingFixAgent {
  ready: boolean
  /** Why it is ready. `named` carries `names` for the Connections line. */
  via: 'worker' | 'named' | null
  names: string[]
}

/**
 * Whether the status line shows a fix agent. Connections and the header pill call this.
 * It is not the decision that a person's Fix it starts a Cursor fix (`fixerRunsOnRequest`).
 */
export function workingFixAgent(input: WorkingFixAgentInput): WorkingFixAgent {
  if (input.workerOnline) return { ready: true, via: 'worker', names: [] }
  const names: string[] = []
  if (input.workingProbeKinds.includes('cursor_cloud')) names.push('Cursor')
  if (input.workingProbeKinds.includes('claude_code_agent')) names.push('Claude Code')
  const byKey = input.autofixAgent === 'cursor_cloud' && (input.projectCursorKeyWorking || input.cursorKeyServes === true)
  if (byKey && !names.includes('Cursor')) names.push('Cursor')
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
 * Facts a caller may already have. For a Cursor agent only the key flags count.
 * `workerOnline` and `workingProbeKinds` are ignored here so a status fact cannot
 * start a fix. A boolean third argument to `fixerRunsOnRequest` is `cursorKeyServes`.
 */
export interface FixerOnRequestFacts {
  workerOnline?: boolean
  workingProbeKinds?: readonly string[]
  projectCursorKeyWorking?: boolean
  cursorKeyServes?: boolean
}

/**
 * True when a person's "Fix it" starts a fix for this app now. The repository and the fix mode
 * apply here. A Cursor agent needs an eligible key. A worker or a probe does not replace it.
 * A boolean third argument is that key (who-fixes). The fourth is this app's own key testing
 * Working, for callers that pass booleans.
 */
export function fixerRunsOnRequest(
  settings: FixAvailabilitySettings | null | undefined,
  hasRepo: boolean,
  hasCursorKeyOrFacts: boolean | FixerOnRequestFacts = false,
  projectCursorKeyWorkingFlag = false,
): boolean {
  if (!hasRepo) return false
  if (effectiveAutofixMode(settings) === 'diagnose_only') return false
  const agent = typeof settings?.autofix_agent === 'string' && settings.autofix_agent ? settings.autofix_agent : 'claude_code'
  if (agent !== 'cursor_cloud') return NO_KEY_AGENTS.has(agent)
  if (typeof hasCursorKeyOrFacts === 'object' && hasCursorKeyOrFacts) {
    return hasCursorKeyOrFacts.cursorKeyServes === true || hasCursorKeyOrFacts.projectCursorKeyWorking === true
  }
  return hasCursorKeyOrFacts === true || projectCursorKeyWorkingFlag
}

type Read<T> = PromiseLike<{ data: T | null; error: { code?: string; message: string } | null }>
// deno-lint-ignore no-explicit-any
type Db = { from: (t: string) => any }

/**
 * Reads the app's settings, repo, and (for Cursor) its eligible keys, each on its own.
 * undefined when a read the answer depends on failed, so the caller keeps its old wording.
 * Does not read integration health or workers: those are the status line, and a failed
 * health read must not stop the key check.
 */
export async function readFixerOnRequest(db: Db, projectId: string, now = new Date()): Promise<boolean | undefined> {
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
  if (settings.data?.autofix_agent !== 'cursor_cloud') return fixerRunsOnRequest(settings.data, hasRepo)
  const keyFacts = await readCursorKeyFacts(db, projectId, now.getTime())
  if (keyFacts === undefined) return undefined
  return fixerRunsOnRequest(settings.data, hasRepo, {
    projectCursorKeyWorking: keyFacts.projectKeyWorking,
    cursorKeyServes: keyFacts.serves,
  })
}

const CURSOR_KEY_COLUMNS = 'project_id, organization_id, owner_user_id, status, exhausted_until, test_status, cooldown_until, expires_at'

/** An app whose own, team, and owner keys `keyOwnerFilter` can name. */
export interface CursorKeyApp {
  id: string
  organization_id: string | null
  owner_id: string | null
}

/**
 * Active Cursor keys eligible for these apps: each app's own, its team's, or its owner's.
 * One query, no row cap: a shared limit can hide the key that serves an app behind other
 * apps' keys. `keyOwnerFilter` is the shared byok_keys filter. undefined when the read failed.
 * An empty list does not query.
 */
export async function readEligibleCursorKeysForApps(db: Db, apps: readonly CursorKeyApp[]): Promise<CursorKeyRow[] | undefined> {
  if (apps.length === 0) return []
  try {
    // keyOwnerFilter stays in this byok_keys chain (byok-org-scope: the nearest .from is byok_keys).
    const keys = await (db.from('byok_keys').select(CURSOR_KEY_COLUMNS).eq('provider_slug', 'cursor').eq('status', 'active').or(apps.map((app) => keyOwnerFilter({
      projectId: app.id,
      organizationId: app.organization_id,
      universalUserIds: app.owner_id ? [app.owner_id] : [],
    })).join(',')) as Read<CursorKeyRow[]>)
    if (keys.error) return undefined
    return keys.data ?? []
  } catch {
    return undefined
  }
}

/** Active Cursor keys eligible for one app. undefined when the read failed. */
export async function readEligibleCursorKeys(db: Db, app: CursorKeyApp): Promise<CursorKeyRow[] | undefined> {
  return readEligibleCursorKeysForApps(db, [app])
}

/** Whether those keys serve the app, and whether this app's own key tests Working. */
export function cursorFactsForApp(
  rows: readonly CursorKeyRow[],
  app: { projectId: string; organizationId?: string | null; ownerId?: string | null },
  now = Date.now(),
): { serves: boolean; projectKeyWorking: boolean } {
  const serves = rows.some((k) => {
    if (k.status !== 'active') return false
    if (k.provider_slug && k.provider_slug !== 'cursor') return false
    if (cursorKeyBlocked(k, now)) return false
    if (k.project_id) return k.project_id === app.projectId
    if (k.organization_id) return !!app.organizationId && k.organization_id === app.organizationId
    return !!k.owner_user_id && !!app.ownerId && k.owner_user_id === app.ownerId
  })
  return { serves, projectKeyWorking: projectCursorKeyWorking(rows, app.projectId, now) }
}

/** An eligible Cursor key that serves the app, and whether this app's own key tests Working. */
export async function readCursorKeyFacts(db: Db, projectId: string, now = Date.now()): Promise<{ serves: boolean; projectKeyWorking: boolean } | undefined> {
  const project = await (db.from('projects').select('organization_id, owner_id').eq('id', projectId).maybeSingle() as Read<{ organization_id: string | null; owner_id: string | null }>)
  if (project.error) return undefined
  const app = { id: projectId, organization_id: project.data?.organization_id ?? null, owner_id: project.data?.owner_id ?? null }
  const rows = await readEligibleCursorKeys(db, app)
  if (rows === undefined) return undefined
  return cursorFactsForApp(rows, { projectId, organizationId: app.organization_id, ownerId: app.owner_id }, now)
}

/** An eligible Cursor key (AI keys, byok_keys) that serves the app: its own, its team's or its owner's. */
export async function readCursorKeyServes(db: Db, projectId: string): Promise<boolean | undefined> {
  const facts = await readCursorKeyFacts(db, projectId)
  return facts === undefined ? undefined : facts.serves
}
