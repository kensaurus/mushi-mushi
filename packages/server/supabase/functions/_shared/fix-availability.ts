/**
 * FILE: packages/server/supabase/functions/_shared/fix-availability.ts
 * PURPOSE: One rule for "a fix still runs when someone presses Fix it" (J5, user-walk 2026-12-06).
 *
 * Home's Needs you said "No Cursor key can start fixes, automatic fixes are stopped" while Spend
 * credits said "Can it be fixed now: Yes, Mushi Mushi's fixer, when you ask". Both read the same
 * settings with different rules. This is the one rule both use: the app lets people start fixes
 * (not diagnose-only), it has a repo, and its cloud fix agent is one Mushi Mushi starts without a
 * Cursor key (Mushi Mushi's own fixer or GitHub's coding agent). A Cursor-only agent needs a key,
 * so without one nothing runs on request either.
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

/** True when a person's "Fix it" starts a fix for this app now, whatever its Cursor keys. */
export function fixerRunsOnRequest(settings: FixAvailabilitySettings | null | undefined, hasRepo: boolean): boolean {
  if (!hasRepo) return false
  if (effectiveAutofixMode(settings) === 'diagnose_only') return false
  const agent = typeof settings?.autofix_agent === 'string' && settings.autofix_agent ? settings.autofix_agent : 'claude_code'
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
  return fixerRunsOnRequest(settings.data, hasRepo)
}
