/**
 * FILE: packages/server/supabase/functions/_shared/fix-availability.ts
 * PURPOSE: Two decisions that used to share one function and disagree with how a fix starts.
 *
 * A Cursor key serves the app only when its latest check is OK and it is not expired,
 * cooling down, or used up. An expired, cooling, or untested key does not. Home's
 * "No Cursor key can start fixes" and the Connections status use this same fact
 * (`cursorFactsForApp`). An online worker or a healthy probe, including Claude Code,
 * does not stand in for that key. A failed integration health read is not part of this
 * answer, so it cannot hide a key that works. Each read that is part of the answer fails
 * on its own: settings, the repo, or the key. Unknown only when the answer depends on the
 * read that failed. A key read that stops early is unknown for an app whose serving key
 * was not in the rows, so a full page cannot hide a key that serves it.
 *
 * The status line (`workingFixAgent`) is what Connections shows for an app that is not
 * set to Cursor: a worker that is online, or a working Cursor or Claude Code probe.
 * When Cursor is the selected agent, only a serving key makes the line ready. A
 * repository and the fix mode apply only in `fixerRunsOnRequest`.
 *
 * F1 (user-walk 2026-12-06): Home said "No Cursor key can start fixes" right after Cursor
 * fixed a report on the app's own key. J5: Home and Spend credits share the start rule.
 */
import { effectiveAutofixMode } from './autofix-mode.ts'
import { byokKeyHealth, type ByokKeyHealthInput } from './byok-key-health.ts'
import { keyOwnerFilter } from './byok-scope.ts'
import { readAllPages } from './paged-read.ts'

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

/** A key Cursor has marked used up does not serve the app. */
function cursorKeyUsedUp(key: { exhausted_until?: string | null }, now: number): boolean {
  const exhausted = parsedTime(key.exhausted_until)
  return exhausted !== null && exhausted > now
}

/** Used up, cooling down, or past its expiry. Any one of these keeps the warning. */
function cursorKeyNotWorking(
  key: { exhausted_until?: string | null; cooldown_until?: string | null; expires_at?: string | null },
  now: number,
): boolean {
  if (cursorKeyUsedUp(key, now)) return true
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
    if (cursorKeyNotWorking(k, now)) continue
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
   * A Cursor key in scope whose latest check is OK, and that is not expired,
   * cooling down, or used up. An untested key is not this.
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
 * Whether the status line shows a fix agent. When Cursor is selected, only
 * `cursorKeyServes` does: a worker or another probe does not. For any other
 * agent, an online worker or a working probe does.
 */
export function workingFixAgent(input: WorkingFixAgentInput): WorkingFixAgent {
  if (input.autofixAgent === 'cursor_cloud') {
    return input.cursorKeyServes === true
      ? { ready: true, via: 'named', names: ['Cursor'] }
      : { ready: false, via: null, names: [] }
  }
  if (input.workerOnline) return { ready: true, via: 'worker', names: [] }
  const names: string[] = []
  if (input.workingProbeKinds.includes('cursor_cloud')) names.push('Cursor')
  if (input.workingProbeKinds.includes('claude_code_agent')) names.push('Claude Code')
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
 * Facts a caller may already have. For a Cursor agent only `cursorKeyServes` counts.
 * `workerOnline`, `workingProbeKinds` and `projectCursorKeyWorking` do not start a
 * fix: the Settings "Working" verdict is not this promise. A boolean third argument
 * to `fixerRunsOnRequest` is `cursorKeyServes`.
 */
export interface FixerOnRequestFacts {
  workerOnline?: boolean
  workingProbeKinds?: readonly string[]
  projectCursorKeyWorking?: boolean
  cursorKeyServes?: boolean
}

/**
 * True when a person's "Fix it" starts a fix for this app now. The repository and the fix mode
 * apply here. A Cursor agent needs a serving key: latest check OK, not expired, not cooling,
 * not used up. A worker or a probe does not replace it. A boolean third argument is that key
 * (who-fixes). The fourth is this app's own key testing Working, for callers that pass booleans.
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
    return hasCursorKeyOrFacts.cursorKeyServes === true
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

const CURSOR_KEY_COLUMNS = 'id, project_id, organization_id, owner_user_id, status, exhausted_until, test_status, cooldown_until, expires_at'

/**
 * PostgREST answers at most this many rows. A page that comes back full is not the end:
 * the next page is read, and the first page's count says when to stop.
 */
export const CURSOR_KEY_PAGE_ROWS = 1000
/** Past this, the read is cut short and an unseen key stays unknown rather than "no key". */
const CURSOR_KEY_MAX_ROWS = 20_000

/** An app whose own, team, and owner keys `keyOwnerFilter` can name. */
export interface CursorKeyApp {
  id: string
  organization_id: string | null
  owner_id: string | null
}

export interface EligibleCursorKeys {
  rows: CursorKeyRow[]
  /** True when matching keys remain unread. An app with no row here is unknown, not keyless. */
  truncated: boolean
}

export interface CursorKeyReadOptions {
  /** Defaults to `CURSOR_KEY_PAGE_ROWS` (the PostgREST cap). */
  pageSize?: number
  /** Defaults to 20,000. A test uses a small cap to prove a cut-short read does not hide a key. */
  maxRows?: number
}

/**
 * Active Cursor keys eligible for these apps: each app's own, its team's, or its owner's.
 * Pages until the count is reached. A full page is never treated as the whole result, and a
 * result that fills the page exactly still includes its last row. `keyOwnerFilter` is the
 * shared byok_keys filter. undefined when the read failed. An empty list does not query.
 */
export async function readEligibleCursorKeysForApps(db: Db, apps: readonly CursorKeyApp[], opts?: CursorKeyReadOptions): Promise<EligibleCursorKeys | undefined> {
  if (apps.length === 0) return { rows: [], truncated: false }
  try {
    // keyOwnerFilter stays in this byok_keys chain (byok-org-scope: the nearest .from is byok_keys).
    const read = await readAllPages<CursorKeyRow>(
      (from, to, count) => db.from('byok_keys').select(CURSOR_KEY_COLUMNS, count ? { count } : undefined).eq('provider_slug', 'cursor').eq('status', 'active').or(apps.map((app) => keyOwnerFilter({
        projectId: app.id,
        organizationId: app.organization_id,
        universalUserIds: app.owner_id ? [app.owner_id] : [],
      })).join(',')).order('id', { ascending: true }).range(from, to),
      { what: 'Cursor keys', maxRows: opts?.maxRows ?? CURSOR_KEY_MAX_ROWS, pageSize: opts?.pageSize ?? CURSOR_KEY_PAGE_ROWS },
    )
    return { rows: read.rows, truncated: read.truncated }
  } catch {
    return undefined
  }
}

/** Active Cursor keys eligible for one app. undefined when the read failed. */
export async function readEligibleCursorKeys(db: Db, app: CursorKeyApp, opts?: CursorKeyReadOptions): Promise<EligibleCursorKeys | undefined> {
  return readEligibleCursorKeysForApps(db, [app], opts)
}

/** This row is one of the app's own keys, its team's, or its owner's. */
function cursorKeyInScope(
  key: CursorKeyRow,
  app: { projectId: string; organizationId?: string | null; ownerId?: string | null },
): boolean {
  if (key.provider_slug && key.provider_slug !== 'cursor') return false
  if (key.project_id) return key.project_id === app.projectId
  if (key.organization_id) return !!app.organizationId && key.organization_id === app.organizationId
  return !!key.owner_user_id && !!app.ownerId && key.owner_user_id === app.ownerId
}

/**
 * Latest check OK, and not used up, cooling, or expired. An untested key
 * (`test_status` null or anything other than `ok`) does not serve.
 */
function cursorKeyServesNow(key: CursorKeyRow, now: number): boolean {
  if (key.status !== 'active') return false
  if (key.test_status !== 'ok') return false
  return !cursorKeyNotWorking(key, now)
}

/**
 * Whether a key in these rows serves the app, whether any active key is configured
 * for it, and whether this app's own key tests Working in Settings.
 * `serves` is the status promise. `configured` is a key that is saved and active
 * even when it does not serve. `projectKeyWorking` is the Settings verdict.
 */
export function cursorFactsForApp(
  rows: readonly CursorKeyRow[],
  app: { projectId: string; organizationId?: string | null; ownerId?: string | null },
  now = Date.now(),
): { serves: boolean; configured: boolean; projectKeyWorking: boolean } {
  let serves = false
  let configured = false
  for (const key of rows) {
    if (key.status !== 'active' || !cursorKeyInScope(key, app)) continue
    configured = true
    if (cursorKeyServesNow(key, now)) serves = true
  }
  return { serves, configured, projectKeyWorking: projectCursorKeyWorking(rows, app.projectId, now) }
}

/**
 * Apps a cut-short read does not already prove have a serving key. Empty when the read
 * finished. A caller must not treat these as "no key". A key that does not serve
 * does not prove the unread rows have none either.
 */
export function cursorAppsHiddenByTruncation(apps: readonly CursorKeyApp[], rows: readonly CursorKeyRow[], truncated: boolean, now = Date.now()): string[] {
  if (!truncated) return []
  const hidden: string[] = []
  for (const app of apps) {
    const facts = cursorFactsForApp(rows, { projectId: app.id, organizationId: app.organization_id, ownerId: app.owner_id }, now)
    if (!facts.serves) hidden.push(app.id)
  }
  return hidden
}

/** An eligible Cursor key that serves the app, and whether this app's own key tests Working. */
export async function readCursorKeyFacts(db: Db, projectId: string, now = Date.now(), opts?: CursorKeyReadOptions): Promise<{ serves: boolean; projectKeyWorking: boolean } | undefined> {
  const project = await (db.from('projects').select('organization_id, owner_id').eq('id', projectId).maybeSingle() as Read<{ organization_id: string | null; owner_id: string | null }>)
  if (project.error) return undefined
  const app = { id: projectId, organization_id: project.data?.organization_id ?? null, owner_id: project.data?.owner_id ?? null }
  const read = await readEligibleCursorKeys(db, app, opts)
  if (read === undefined) return undefined
  if (cursorAppsHiddenByTruncation([app], read.rows, read.truncated, now).length > 0) return undefined
  return cursorFactsForApp(read.rows, { projectId, organizationId: app.organization_id, ownerId: app.owner_id }, now)
}

/** An eligible Cursor key (AI keys, byok_keys) that serves the app: its own, its team's or its owner's. */
export async function readCursorKeyServes(db: Db, projectId: string): Promise<boolean | undefined> {
  const facts = await readCursorKeyFacts(db, projectId)
  return facts === undefined ? undefined : facts.serves
}
