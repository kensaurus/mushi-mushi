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

/** An active Cursor key (AI keys, byok_keys) that serves the app: its own, its team's or its owner's. */
export async function readCursorKeyServes(db: Db, projectId: string): Promise<boolean | undefined> {
  const project = await (db.from('projects').select('organization_id, owner_id').eq('id', projectId).maybeSingle() as Read<{ organization_id: string | null; owner_id: string | null }>)
  if (project.error) return undefined
  const keys = await (db.from('byok_keys').select('project_id, organization_id, owner_user_id, status, exhausted_until').eq('provider_slug', 'cursor').eq('status', 'active').limit(500) as Read<Array<{ project_id: string | null; organization_id: string | null; owner_user_id: string | null; exhausted_until: string | null }>>)
  if (keys.error) return undefined
  const org = project.data?.organization_id ?? null
  const owner = project.data?.owner_id ?? null
  return (keys.data ?? []).some((k) => cursorKeyServes(k, { id: projectId, organization_id: org, owner_id: owner }))
}

/** A Cursor key row from byok_keys (AI keys). */
export interface CursorKeyRow {
  project_id: string | null
  organization_id: string | null
  owner_user_id: string | null
  exhausted_until?: string | null
}

/** True when this active key can start a Cursor fix for the app: its own, its team's or its owner's. */
export function cursorKeyServes(
  key: CursorKeyRow,
  project: { id: string; organization_id: string | null; owner_id: string | null },
  now = Date.now(),
): boolean {
  if (key.exhausted_until && Date.parse(key.exhausted_until) > now) return false
  if (key.project_id) return key.project_id === project.id
  if (key.organization_id) return key.organization_id === project.organization_id
  return !!key.owner_user_id && key.owner_user_id === project.owner_id
}

/** Apps in `projects` that an active Cursor key serves. Home and Connections both use this. */
export function projectsWithCursorKey(
  projects: ReadonlyArray<{ id: string; organization_id: string | null; owner_id: string | null }>,
  keys: ReadonlyArray<CursorKeyRow>,
  now = Date.now(),
): Set<string> {
  const ready = new Set<string>()
  for (const project of projects) {
    if (keys.some((k) => cursorKeyServes(k, project, now))) ready.add(project.id)
  }
  return ready
}
