/**
 * FILE: packages/server/supabase/functions/_shared/fix-availability.ts
 * PURPOSE: One rule for "a fix still runs when someone presses Fix it" (J5, user-walk 2026-12-06).
 *
 * Home's Needs you said "No Cursor key can start fixes, automatic fixes are stopped" while Spend
 * credits said "Can it be fixed now: Yes, Mushi Mushi's fixer, when you ask". Both read the same
 * settings with different rules. This is the one rule both use: the app lets people start fixes
 * (not diagnose-only), it has a repo, and its cloud fix agent is one Mushi Mushi starts without a
 * Cursor key (Mushi Mushi's own fixer or GitHub's coding agent). A Cursor-only agent needs a key,
 * so without one nothing runs on request either; with an active Cursor key that serves the app (its
 * own, its team's or its owner's, in AI keys) a person's Fix it runs on it (F1, user-walk 2026-12-06:
 * Home said "No Cursor key can start fixes" right after Cursor fixed a report on the app's own key).
 */
import { effectiveAutofixMode } from './autofix-mode.ts'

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
 */
export function fixerRunsOnRequest(settings: FixAvailabilitySettings | null | undefined, hasRepo: boolean, hasCursorKey = false): boolean {
  if (!hasRepo) return false
  if (effectiveAutofixMode(settings) === 'diagnose_only') return false
  const agent = typeof settings?.autofix_agent === 'string' && settings.autofix_agent ? settings.autofix_agent : 'claude_code'
  if (agent === 'cursor_cloud') return hasCursorKey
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
  if (settings.data?.autofix_agent === 'cursor_cloud') {
    const key = await readCursorKeyServes(db, projectId)
    if (key === undefined) return undefined
    hasCursorKey = key
  }
  return fixerRunsOnRequest(settings.data, hasRepo, hasCursorKey)
}

export interface CursorKeyScope {
  project_id: string | null
  organization_id: string | null
  owner_user_id: string | null
  exhausted_until: string | null
}

export interface AppKeyScope {
  id: string
  organization_id: string | null
  owner_id: string | null
}

/**
 * Pure: does one of these active Cursor keys serve the app? Its own key, else its team's, else its owner's,
 * and never a key that is out of usage right now. Home and Connections both read the answer through this.
 */
export function cursorKeyServesApp(keys: readonly CursorKeyScope[], app: AppKeyScope, nowMs: number): boolean {
  return keys.some((k) => {
    if (k.exhausted_until && Date.parse(k.exhausted_until) > nowMs) return false
    if (k.project_id) return k.project_id === app.id
    if (k.organization_id) return k.organization_id === app.organization_id
    return !!k.owner_user_id && k.owner_user_id === app.owner_id
  })
}

/**
 * Active Cursor keys that could serve one of these apps: the app's own, its organization's or its owner's.
 * Empty input reads nothing. undefined: the read failed, so the caller must not guess.
 * Home and Connections both use this, then cursorKeyServesApp.
 */
export async function loadCursorKeysForApps(db: Db, apps: readonly AppKeyScope[]): Promise<CursorKeyScope[] | undefined> {
  if (apps.length === 0) return []
  const orgs = [...new Set(apps.map((a) => a.organization_id).filter((x): x is string => !!x))]
  const owners = [...new Set(apps.map((a) => a.owner_id).filter((x): x is string => !!x))]
  const scope = [
    `project_id.in.(${apps.map((a) => a.id).join(',')})`,
    orgs.length ? `organization_id.in.(${orgs.join(',')})` : '',
    owners.length ? `owner_user_id.in.(${owners.join(',')})` : '',
  ].filter(Boolean).join(',')
  const keys = await (db.from('byok_keys').select('project_id, organization_id, owner_user_id, exhausted_until').eq('provider_slug', 'cursor').eq('status', 'active').or(scope).limit(1000) as Read<CursorKeyScope[]>)
  if (keys.error) return undefined
  return keys.data ?? []
}

export interface CursorAppScope extends AppKeyScope {
  autofix_agent?: string | null
}

/**
 * Which of these apps an active Cursor key serves. Apps that are not on Cursor are not looked up.
 * `unknown`: the key read failed, so nobody should be told the key is missing or present.
 */
export async function cursorKeyAppsFor(
  db: Db,
  apps: readonly CursorAppScope[],
  nowMs: number,
): Promise<{ served: ReadonlySet<string>; unknown: boolean }> {
  const cursorApps = apps.filter((a) => a.autofix_agent === 'cursor_cloud')
  if (cursorApps.length === 0) return { served: new Set(), unknown: false }
  const keys = await loadCursorKeysForApps(db, cursorApps)
  if (!keys) return { served: new Set(), unknown: true }
  return { served: new Set(cursorApps.filter((a) => cursorKeyServesApp(keys, a, nowMs)).map((a) => a.id)), unknown: false }
}

/** An active Cursor key (AI keys, byok_keys) that serves the app: its own, its team's or its owner's. */
export async function readCursorKeyServes(db: Db, projectId: string): Promise<boolean | undefined> {
  const project = await (db.from('projects').select('organization_id, owner_id').eq('id', projectId).maybeSingle() as Read<{ organization_id: string | null; owner_id: string | null }>)
  if (project.error) return undefined
  const app: AppKeyScope = { id: projectId, organization_id: project.data?.organization_id ?? null, owner_id: project.data?.owner_id ?? null }
  const keys = await loadCursorKeysForApps(db, [app])
  if (!keys) return undefined
  return cursorKeyServesApp(keys, app, Date.now())
}
