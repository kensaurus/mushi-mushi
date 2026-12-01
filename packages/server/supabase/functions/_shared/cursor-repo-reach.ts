/**
 * FILE: packages/server/supabase/functions/_shared/cursor-repo-reach.ts
 * PURPOSE: Which GitHub repos a Cursor key's account can reach (owner,
 *          2026-12-01). Cursor's key test (`/v1/me`) passes for an account
 *          whose GitHub cannot see the app's repo, and every cloud fix through
 *          it then fails: the "suzu.haruka" key reached three other owners'
 *          repos and no kensaurus/* one, which is why it was paused on 10-24.
 *
 *   - The key test records the account's repos (`byok_keys.repo_reach`,
 *     migration 20261201170000) from Cursor's GET /v0/repositories. Cursor
 *     allows about 1 call a minute and 30 an hour, so a result is kept 6
 *     hours; "Check again" may ask once a minute.
 *   - New cloud fixes and spend-down pick only a key that reaches the fix's
 *     repo (agent-adapters.ts cursorKeyForNewWork, spend-down-db.ts
 *     keyProjects). A key never checked, or whose check failed, is not held
 *     back: only a recorded "cannot reach" skips it.
 *
 * Pure apart from the injected fetch and db, so vitest imports it directly.
 */

export const CURSOR_REPOSITORIES_URL = 'https://api.cursor.com/v0/repositories'
/** Cursor's rate limit (about 1 a minute, 30 an hour): a check is reused this long. */
export const CURSOR_REACH_TTL_MS = 6 * 3_600_000
/** "Check again" never calls Cursor more often than this per key. */
export const CURSOR_REACH_MIN_RECHECK_MS = 60_000

/** `byok_keys.repo_reach`: the account's repos (lower case owner/name), or why they could not be read. */
export type CursorRepoReach =
  | { checkedAt: string; repos: string[] }
  | { checkedAt: string; error: 'rate_limited' | 'refused' | 'unavailable' }

const GITHUB_REPO_RE = /github\.com[/:]([^/\s]+)\/([^/\s#?]+?)(?:\.git)?\/?$/i

/** Pure: lower-case "owner/name" of a GitHub URL or "owner/name"; null for anything else. */
export function repoKey(value: string | null | undefined): string | null {
  if (!value) return null
  const v = value.trim()
  const url = GITHUB_REPO_RE.exec(v)
  if (url) return `${url[1]}/${url[2]}`.toLowerCase()
  return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(v) ? v.toLowerCase() : null
}

/**
 * Pure: Cursor's repository list (`{ repositories: [{ owner, name, repository }] }`) as repo keys;
 * null when the body is not that shape (never read as "reaches nothing", which would block every fix).
 */
export function parseCursorRepositories(body: unknown): string[] | null {
  const list = (body as { repositories?: unknown } | null)?.repositories
  if (!Array.isArray(list)) return null
  const out = new Set<string>()
  for (const item of list) {
    const r = item as { owner?: unknown; name?: unknown; repository?: unknown; url?: unknown } | null
    const key =
      repoKey(typeof r?.repository === 'string' ? r.repository : typeof r?.url === 'string' ? r.url : null) ??
      (typeof r?.owner === 'string' && typeof r?.name === 'string' ? repoKey(`${r.owner}/${r.name}`) : null)
    if (key) out.add(key)
  }
  return [...out].sort()
}

/** Ask Cursor which repos the key's account reaches. Never throws; the key is never logged. */
export async function fetchCursorRepoReach(apiKey: string, now: Date, fetcher: typeof fetch = fetch): Promise<CursorRepoReach> {
  const checkedAt = now.toISOString()
  try {
    const res = await fetcher(CURSOR_REPOSITORIES_URL, {
      headers: { Authorization: `Bearer ${apiKey}`, 'User-Agent': 'mushi-mushi-byok-probe/1.0' },
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    })
    if (res.status === 429) return { checkedAt, error: 'rate_limited' }
    if (res.status === 401 || res.status === 403) return { checkedAt, error: 'refused' }
    if (!res.ok) return { checkedAt, error: 'unavailable' }
    const repos = parseCursorRepositories(await res.json().catch(() => null))
    return repos ? { checkedAt, repos } : { checkedAt, error: 'unavailable' }
  } catch {
    return { checkedAt, error: 'unavailable' }
  }
}

/** Pure: a stored value as a reach, or null. */
export function readReach(value: unknown): CursorRepoReach | null {
  const v = value as { checkedAt?: unknown; repos?: unknown; error?: unknown } | null
  if (!v || typeof v.checkedAt !== 'string') return null
  if (Array.isArray(v.repos)) return { checkedAt: v.checkedAt, repos: v.repos.filter((r): r is string => typeof r === 'string') }
  if (v.error === 'rate_limited' || v.error === 'refused' || v.error === 'unavailable') return { checkedAt: v.checkedAt, error: v.error }
  return null
}

/** Pure: whether to call Cursor now. A list is kept 6 hours; "Check again" (force) waits at least a minute. */
export function reachNeedsCheck(reach: CursorRepoReach | null, now: Date, force: boolean): boolean {
  if (!reach) return true
  const age = now.getTime() - Date.parse(reach.checkedAt)
  if (!Number.isFinite(age)) return true
  if (age < CURSOR_REACH_MIN_RECHECK_MS) return false
  if (force) return true
  // A failed read is retried sooner than a list, but still inside the rate limit.
  return 'error' in reach ? age >= 10 * CURSOR_REACH_MIN_RECHECK_MS : age >= CURSOR_REACH_TTL_MS
}

/** Pure: true / false when the key's last list says, null when it never listed (unknown never holds a key back). */
export function canReach(reach: CursorRepoReach | null, repo: string | null): boolean | null {
  const key = repoKey(repo)
  if (!reach || !('repos' in reach) || !key) return null
  return reach.repos.includes(key)
}

export interface ReachSummary {
  checkedAt: string
  /** The app's repos the account reaches / does not reach (owner/name as linked). */
  reachable: string[]
  unreachable: string[]
  /** Set when Cursor did not list the repos at the last check. */
  error: 'rate_limited' | 'refused' | 'unavailable' | null
}

/** Pure: the apps' repos against the key's last list. */
export function reachSummary(reach: CursorRepoReach | null, appRepos: readonly string[]): ReachSummary | null {
  if (!reach) return null
  const repos = [...new Set(appRepos.map((r) => repoKey(r)).filter((r): r is string => !!r))].sort()
  if (!('repos' in reach)) return { checkedAt: reach.checkedAt, reachable: [], unreachable: [], error: reach.error }
  return {
    checkedAt: reach.checkedAt,
    reachable: repos.filter((r) => reach.repos.includes(r)),
    unreachable: repos.filter((r) => !reach.repos.includes(r)),
    error: null,
  }
}

/** The fix's message when no Cursor key reaches its repo: said before any agent is started. */
export function noReachMessage(repo: string): string {
  return `No Cursor key can reach ${repo}. Connect GitHub in Cursor (${CURSOR_GITHUB_CONNECT_URL}) for the account behind your key, then press Check again in Settings, AI keys.`
}

/** Where a Cursor account connects its GitHub (owner, 2026-12-01). */
export const CURSOR_GITHUB_CONNECT_URL = 'https://cursor.com/dashboard?tab=integrations'

// deno-lint-ignore no-explicit-any
type Db = { from: (table: string) => any }

/**
 * The stored reach of each Cursor key (id → reach). Empty before the column
 * exists (migration 20261201170000), so nothing is held back until it does.
 */
export async function loadCursorReach(db: Db, keyIds?: readonly string[]): Promise<Map<string, CursorRepoReach>> {
  let q = db.from('byok_keys').select('id, repo_reach').eq('provider_slug', 'cursor')
  if (keyIds) {
    if (keyIds.length === 0) return new Map()
    q = q.in('id', [...keyIds])
  }
  const { data, error } = await q
  if (error) return new Map()
  const out = new Map<string, CursorRepoReach>()
  for (const row of (data ?? []) as Array<{ id: string; repo_reach?: unknown }>) {
    const reach = readReach(row.repo_reach)
    if (reach) out.set(row.id, reach)
  }
  return out
}

/**
 * The key test's step for a Cursor key: list the account's repos when the
 * stored list is old (or "Check again" asked and a minute passed), and save
 * it. Returns what is stored now; null when the column does not exist yet.
 */
export async function refreshCursorReach(
  db: Db,
  keyId: string,
  apiKey: string,
  opts: { force?: boolean; now?: Date; fetcher?: typeof fetch } = {},
): Promise<CursorRepoReach | null> {
  const now = opts.now ?? new Date()
  const { data, error } = await db.from('byok_keys').select('repo_reach').eq('id', keyId).maybeSingle()
  if (error) return null
  const stored = readReach((data as { repo_reach?: unknown } | null)?.repo_reach)
  if (!reachNeedsCheck(stored, now, opts.force === true)) return stored
  const fresh = await fetchCursorRepoReach(apiKey, now, opts.fetcher)
  // A rate-limited answer never replaces a list we already have.
  const next = 'error' in fresh && stored && 'repos' in stored ? stored : fresh
  if (next !== stored) {
    const { error: writeErr } = await db.from('byok_keys').update({ repo_reach: next }).eq('id', keyId)
    if (writeErr) return stored
  }
  return next
}
