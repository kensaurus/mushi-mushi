/**
 * FILE: packages/server/supabase/functions/_shared/fix-availability.ts
 * PURPOSE: One rule for "a fix still runs when someone presses Fix it" (J5, user-walk 2026-12-06).
 *
 * Home's Needs you said "No Cursor key can start fixes, automatic fixes are stopped" while Spend
 * credits said "Can it be fixed now: Yes, Mushi Mushi's fixer, when you ask". Both read the same
 * settings with different rules. This is the one rule both use, and Connections with the header's
 * count too: the app lets people start fixes (not diagnose-only), it has a repo, and its cloud fix
 * agent is one Mushi Mushi starts without a Cursor key (Mushi Mushi's own fixer or GitHub's coding agent). A Cursor-only agent needs a key,
 * so without one nothing runs on request either; with a Cursor key a fix can start on
 * (fix-availability-db.ts) a person's Fix it runs on it (F1, user-walk 2026-12-06:
 * Home said "No Cursor key can start fixes" right after Cursor fixed a report on the app's own key).
 */
import { effectiveAutofixMode } from './autofix-mode.ts'

/** The agent the app chose; Mushi Mushi's own fixer when it chose none. */
export function chosenFixAgent(settings: FixAvailabilitySettings | null | undefined): string {
  return typeof settings?.autofix_agent === 'string' && settings.autofix_agent ? settings.autofix_agent : 'claude_code'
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
 * True when a person's "Fix it" starts a fix for this app now. `hasCursorKey`: a fix can start on a
 * Cursor key now, which a Cursor agent needs (spend-down is only for automatic starts).
 */
export function fixerRunsOnRequest(settings: FixAvailabilitySettings | null | undefined, hasRepo: boolean, hasCursorKey = false): boolean {
  if (!hasRepo) return false
  if (effectiveAutofixMode(settings) === 'diagnose_only') return false
  const agent = chosenFixAgent(settings)
  if (agent === 'cursor_cloud') return hasCursorKey
  return NO_KEY_AGENTS.has(agent)
}

type Read<T> = PromiseLike<{ data: T | null; error: { code?: string; message: string } | null }>
// deno-lint-ignore no-explicit-any
type Db = { from: (t: string) => any }

/**
 * "Who writes the fixes" (`cursor_key` of GET …/fix-agent): an active Cursor key is saved for the app
 * (AI keys, byok_keys), its own, its team's or its owner's. Not "a fix can start": that is
 * cursorKeyStartsFixes (fix-availability-db.ts).
 */
export async function readCursorKeyServes(db: Db, projectId: string): Promise<boolean | undefined> {
  const project = await (db.from('projects').select('organization_id, owner_id').eq('id', projectId).maybeSingle() as Read<{ organization_id: string | null; owner_id: string | null }>)
  if (project.error) return undefined
  const keys = await (db.from('byok_keys').select('project_id, organization_id, owner_user_id, status, exhausted_until').eq('provider_slug', 'cursor').eq('status', 'active').limit(500) as Read<Array<{ project_id: string | null; organization_id: string | null; owner_user_id: string | null; exhausted_until: string | null }>>)
  if (keys.error) return undefined
  const org = project.data?.organization_id ?? null
  const owner = project.data?.owner_id ?? null
  const now = Date.now()
  return (keys.data ?? []).some((k) => {
    if (k.exhausted_until && Date.parse(k.exhausted_until) > now) return false
    if (k.project_id) return k.project_id === projectId
    if (k.organization_id) return k.organization_id === org
    return !!k.owner_user_id && k.owner_user_id === owner
  })
}
