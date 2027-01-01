/**
 * FILE: packages/server/supabase/functions/_shared/fix-availability-db.ts
 * PURPOSE: What fix-availability.ts's rule needs from the database, read once
 *          for Home, the setup gaps and Connections.
 *
 * For a Cursor app the question is "would a fix start on a key now?", so this
 * asks the code that picks the key a fix starts on (cursor-keys.ts), the one
 * Spend credits asks too. A second copy of its rules said yes for a key that
 * was never tested, and no for the app's Integrations key.
 */
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { resolveLlmKeySources } from './byok.ts'
import { cursorKeyForNewWork } from './cursor-keys.ts'
import { fixerRunsOnRequest, type FixAvailabilitySettings } from './fix-availability.ts'
import { log } from './logger.ts'
import { errorForLog } from './log-error.ts'

const alog = log.child('fix-availability')

/** Said once per failed read, with what was read and Postgres' code. The caller answers "not known". */
function unread(what: string, projectId: string, err: unknown): undefined {
  const e = err as { code?: string; message?: string } | null
  alog.error('Fix availability could not be read', { what, projectId, code: e?.code ?? null, err: errorForLog(err) })
  return undefined
}

/**
 * True when a fix for this app would start on a Cursor key now: the key the
 * dispatch picks, unless that key is used up (the dispatch then still tries
 * it, and Cursor refuses). undefined when a read failed.
 */
export async function cursorKeyStartsFixes(db: SupabaseClient, projectId: string, repoUrl: string | null): Promise<boolean | undefined> {
  try {
    // The pick reads a failed key read as "no key"; this read throws instead.
    await resolveLlmKeySources(db, projectId, ['cursor'])
    const pick = await cursorKeyForNewWork(db, projectId, { repoUrl, purpose: 'probe' })
    if (!pick?.keyId) return !!pick
    const { data, error } = await db.from('byok_keys').select('exhausted_until').eq('id', pick.keyId).maybeSingle()
    if (error) return unread('cursor key', projectId, error)
    const until = (data as { exhausted_until?: string | null } | null)?.exhausted_until
    return !(until && Date.parse(until) > Date.now())
  } catch (err) {
    return unread('cursor key', projectId, err)
  }
}

/**
 * Reads the app's settings, repo and Cursor key and applies the rule.
 * undefined when a read failed, so the caller keeps its old wording rather
 * than guessing.
 */
export async function readFixerOnRequest(db: SupabaseClient, projectId: string): Promise<boolean | undefined> {
  const read = (cols: string) => db.from('project_settings').select(cols).eq('project_id', projectId).maybeSingle()
  const base = 'autofix_enabled, autofix_agent, github_repo_url'
  let res = await read(`${base}, autofix_mode`)
  // Before migration 20261130181500 the dial falls back to autofix_enabled.
  if (res.error && (res.error.code === '42703' || res.error.code === 'PGRST204' || /autofix_mode/.test(res.error.message))) res = await read(base)
  if (res.error) return unread('settings', projectId, res.error)
  const settings = res.data as FixAvailabilitySettings | null
  const repos = await db.from('project_repos').select('repo_url, is_primary').eq('project_id', projectId)
  if (repos.error) return unread('repos', projectId, repos.error)
  const rows = ((repos.data ?? []) as Array<{ repo_url: string | null; is_primary?: boolean | null }>).filter((r) => !!r.repo_url)
  const legacy = typeof settings?.github_repo_url === 'string' ? settings.github_repo_url.trim() : ''
  const repoUrl = (rows.find((r) => r.is_primary) ?? rows[0])?.repo_url ?? (legacy || null)
  let hasCursorKey = false
  // No key can change the answer of an app with no repo, or one that only diagnoses.
  if (settings?.autofix_agent === 'cursor_cloud' && fixerRunsOnRequest(settings, !!repoUrl, true)) {
    const starts = await cursorKeyStartsFixes(db, projectId, repoUrl)
    if (starts === undefined) return undefined
    hasCursorKey = starts
  }
  return fixerRunsOnRequest(settings, !!repoUrl, hasCursorKey)
}
