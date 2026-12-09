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
 * integration probe. An app whose fixes are written by Cursor, with a Cursor key that serves it,
 * still read as "no fix agent is set up". `workingFixAgent` is the one availability check. Home
 * readiness (`readFixerOnRequest`) and Connections both call it with the same facts for the app:
 * a worker that is online, a working Cursor or Claude Code probe, this app's own Cursor key that
 * tests Working, and an active Cursor key that serves the app (its own, its team's or its owner's).
 * A repository and the fix mode apply only in `fixerRunsOnRequest`, which is the decision that a
 * person can start a fix. The pill is the count of apps whose fix-agent row is a problem.
 */
import { effectiveAutofixMode } from './autofix-mode.ts'
import { byokKeyHealth, type ByokKeyHealthInput } from './byok-key-health.ts'
import { healthSeverity, loadIntegrationHealth } from './integration-health-rollup.ts'
import { hostOnline } from './work-lanes.ts'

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

/** Probe kinds whose last status counts as a fix agent. The same list Connections reads. */
export const FIX_AGENT_PROBE_KINDS = ['cursor_cloud', 'claude_code_agent'] as const
const FIX_AGENT_HEALTH_WINDOW_MS = 7 * 24 * 3600_000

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
  /**
   * An active Cursor key serves the app (its own, its team's or its owner's) and is not exhausted.
   * Home used to count this on its own. Connections now passes the same fact into this check.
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
 * Whether a fix agent is set up. Home readiness and Connections both call this with the same facts:
 * a local worker, a working Cursor or Claude Code probe, Cursor chosen with this app's own key that
 * tests Working, or Cursor chosen with an active key that serves the app. A repository and the fix
 * mode are not part of this check.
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

/** The availability facts `workingFixAgent` reads. A boolean third argument is `cursorKeyServes`. */
export interface FixerOnRequestFacts {
  workerOnline?: boolean
  workingProbeKinds?: readonly string[]
  projectCursorKeyWorking?: boolean
  cursorKeyServes?: boolean
}

/**
 * True when a person's "Fix it" starts a fix for this app now. The repository and the fix mode
 * apply here only. Whether a fix agent is available is `workingFixAgent`, with the same facts
 * Home readiness and Connections pass. A boolean third argument is an active serving Cursor key
 * (who-fixes). The fourth is this app's own key testing Working, for callers that pass booleans.
 */
export function fixerRunsOnRequest(
  settings: FixAvailabilitySettings | null | undefined,
  hasRepo: boolean,
  hasCursorKeyOrFacts: boolean | FixerOnRequestFacts = false,
  projectCursorKeyWorking = false,
): boolean {
  if (!hasRepo) return false
  if (effectiveAutofixMode(settings) === 'diagnose_only') return false
  const agent = typeof settings?.autofix_agent === 'string' && settings.autofix_agent ? settings.autofix_agent : 'claude_code'
  if (agent !== 'cursor_cloud') return NO_KEY_AGENTS.has(agent)
  const facts: FixerOnRequestFacts = typeof hasCursorKeyOrFacts === 'object' && hasCursorKeyOrFacts
    ? hasCursorKeyOrFacts
    : { cursorKeyServes: hasCursorKeyOrFacts === true, projectCursorKeyWorking }
  return workingFixAgent({
    workerOnline: facts.workerOnline ?? false,
    workingProbeKinds: facts.workingProbeKinds ?? [],
    autofixAgent: agent,
    projectCursorKeyWorking: facts.projectCursorKeyWorking ?? false,
    cursorKeyServes: facts.cursorKeyServes ?? false,
  }).ready
}

type Read<T> = PromiseLike<{ data: T | null; error: { code?: string; message: string } | null }>
// deno-lint-ignore no-explicit-any
type Db = { from: (t: string) => any }

/**
 * Reads the app's settings and repo and applies the rule. undefined when a read failed, so the
 * caller keeps its old wording rather than guessing. For a Cursor agent the facts are the same
 * ones Connections passes to `workingFixAgent` (worker, probes, keys). The repository and the
 * fix mode are applied only by `fixerRunsOnRequest`.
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
  const probes = await readWorkingProbeKinds(db, projectId, now)
  if (probes === undefined) return undefined
  const workerOnline = await readWorkerOnline(db, projectId, now)
  const keyFacts = await readCursorKeyFacts(db, projectId, now.getTime())
  // A worker or a probe already answers. A failed key read stays unknown only when the answer depends on it.
  const readyWithoutKeys = workingFixAgent({
    workerOnline,
    workingProbeKinds: probes,
    autofixAgent: 'cursor_cloud',
    projectCursorKeyWorking: false,
    cursorKeyServes: false,
  }).ready
  if (keyFacts === undefined && !readyWithoutKeys) return undefined
  return fixerRunsOnRequest(settings.data, hasRepo, {
    workerOnline,
    workingProbeKinds: probes,
    projectCursorKeyWorking: keyFacts?.projectKeyWorking ?? false,
    cursorKeyServes: keyFacts?.serves ?? false,
  })
}

/** Active Cursor keys that can serve this one app. Not every key in the table. */
function eligibleCursorKeyOr(app: { id: string; organization_id: string | null; owner_id: string | null }): string {
  const parts = [`project_id.eq.${app.id}`]
  if (app.organization_id) parts.push(`and(project_id.is.null,organization_id.eq.${app.organization_id})`)
  if (app.owner_id) parts.push(`and(project_id.is.null,organization_id.is.null,owner_user_id.eq.${app.owner_id})`)
  return parts.join(',')
}

const CURSOR_KEY_COLUMNS = 'project_id, organization_id, owner_user_id, status, exhausted_until, test_status, cooldown_until, expires_at'

/**
 * Active Cursor keys eligible for this app: its own, its team's, or its owner's.
 * undefined when the read failed.
 */
export async function readEligibleCursorKeys(
  db: Db,
  app: { id: string; organization_id: string | null; owner_id: string | null },
): Promise<CursorKeyRow[] | undefined> {
  const keys = await (db.from('byok_keys').select(CURSOR_KEY_COLUMNS).eq('provider_slug', 'cursor').eq('status', 'active').or(eligibleCursorKeyOr(app)) as Read<CursorKeyRow[]>)
  if (keys.error) return undefined
  return keys.data ?? []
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
    if (k.exhausted_until && Date.parse(k.exhausted_until) > now) return false
    if (k.project_id) return k.project_id === app.projectId
    if (k.organization_id) return !!app.organizationId && k.organization_id === app.organizationId
    return !!k.owner_user_id && !!app.ownerId && k.owner_user_id === app.ownerId
  })
  return { serves, projectKeyWorking: projectCursorKeyWorking(rows, app.projectId, now) }
}

/** An active Cursor key that serves the app, and whether this app's own key tests Working. */
export async function readCursorKeyFacts(db: Db, projectId: string, now = Date.now()): Promise<{ serves: boolean; projectKeyWorking: boolean } | undefined> {
  const project = await (db.from('projects').select('organization_id, owner_id').eq('id', projectId).maybeSingle() as Read<{ organization_id: string | null; owner_id: string | null }>)
  if (project.error) return undefined
  const app = { id: projectId, organization_id: project.data?.organization_id ?? null, owner_id: project.data?.owner_id ?? null }
  const rows = await readEligibleCursorKeys(db, app)
  if (rows === undefined) return undefined
  return cursorFactsForApp(rows, { projectId, organizationId: app.organization_id, ownerId: app.owner_id }, now)
}

async function readWorkerOnline(db: Db, projectId: string, now: Date): Promise<boolean> {
  const lanes = await (db.from('work_lanes').select('host_id').eq('project_id', projectId) as Read<Array<{ host_id: string | null }>>)
  const hostIds = [...new Set((lanes.data ?? []).map((l) => l.host_id).filter((id): id is string => !!id))]
  if (lanes.error || hostIds.length === 0) return false
  const hosts = await (db.from('work_hosts').select('id, last_heartbeat_at, revoked_at').in('id', hostIds) as Read<Array<{ last_heartbeat_at: string | null; revoked_at: string | null }>>)
  if (hosts.error) return false
  return (hosts.data ?? []).some((h) => !h.revoked_at && hostOnline(h.last_heartbeat_at, now))
}

/** undefined when the probe read failed, so the caller does not guess "no probe". */
async function readWorkingProbeKinds(db: Db, projectId: string, now: Date): Promise<readonly string[] | undefined> {
  try {
    const since = new Date(now.getTime() - FIX_AGENT_HEALTH_WINDOW_MS).toISOString()
    const health = await loadIntegrationHealth(db as never, [projectId], since)
    return health.rows
      .filter((r) => r.project_id === projectId && (FIX_AGENT_PROBE_KINDS as readonly string[]).includes(r.kind) && healthSeverity(r.last_status) === 'ok')
      .map((r) => r.kind)
  } catch {
    return undefined
  }
}

/** An active Cursor key (AI keys, byok_keys) that serves the app: its own, its team's or its owner's. */
export async function readCursorKeyServes(db: Db, projectId: string): Promise<boolean | undefined> {
  const facts = await readCursorKeyFacts(db, projectId)
  return facts === undefined ? undefined : facts.serves
}
