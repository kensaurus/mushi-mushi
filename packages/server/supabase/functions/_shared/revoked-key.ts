/**
 * FILE: packages/server/supabase/functions/_shared/revoked-key.ts
 * PURPOSE: A revoked SDK key that an app still sends (UW-KEY, 2026-12-06). After an owner
 *          replaced an app's key, the live page kept the old one: every report got 401
 *          INVALID_API_KEY, and the console read "API key has never been used, add the report
 *          button" because the new key had not checked in yet. The rejected call now stamps
 *          `project_api_keys.revoked_seen_at` on the revoked row (migration 20261208120000),
 *          and Home and the setup checklist say "A revoked key is still in use".
 *
 *          Cost: at most one UPDATE per key hash per 5 minutes per isolate; a hash with no
 *          revoked row costs the same single write (0 rows) and is then quiet too.
 */

/** How long a revoked key's last use stays news: older than this, Home goes back to its usual line. */
export const REVOKED_KEY_NEWS_MS = 24 * 60 * 60 * 1000

/**
 * When a revoked key was last used, if that is news: within REVOKED_KEY_NEWS_MS and later than
 * the app's last check-in with an active key. Null otherwise (also for an unreadable time).
 */
export function revokedKeyInUse(input: { revokedSeenAt: string | null | undefined; lastSeenAt: string | null | undefined; now: number }): string | null {
  const { revokedSeenAt, lastSeenAt, now } = input
  if (!revokedSeenAt) return null
  const at = Date.parse(revokedSeenAt)
  if (!Number.isFinite(at) || now - at > REVOKED_KEY_NEWS_MS) return null
  const seen = lastSeenAt ? Date.parse(lastSeenAt) : NaN
  if (Number.isFinite(seen) && seen >= at) return null
  return revokedSeenAt
}

/** The latest revoked-key use across rows (any order), or null. */
export function latestRevokedSeen(rows: ReadonlyArray<{ revoked_seen_at?: string | null }>): string | null {
  return rows.map((r) => r.revoked_seen_at).filter((x): x is string => !!x).sort().at(-1) ?? null
}

const STAMP_QUIET_MS = 5 * 60 * 1000
const STAMP_MAX_KEYS = 2_000
const stamped = new Map<string, number>()

interface RevokedKeyDb {
  from(table: 'project_api_keys'): {
    update(values: { revoked_seen_at: string }): {
      eq(column: 'key_hash', value: string): { eq(column: 'is_active', value: false): PromiseLike<unknown> }
    }
  }
}

/**
 * Stamp the revoked row behind a rejected SDK key, at most once per hash per 5 minutes per
 * isolate. Returns the write, or null when throttled. Never throws; a failed write is dropped.
 */
export function noteRevokedKeyUse(db: RevokedKeyDb, keyHash: string, now = Date.now()): Promise<void> | null {
  const last = stamped.get(keyHash)
  if (last !== undefined && now - last < STAMP_QUIET_MS) return null
  if (stamped.size >= STAMP_MAX_KEYS) stamped.clear()
  stamped.set(keyHash, now)
  try {
    return Promise.resolve(
      db.from('project_api_keys').update({ revoked_seen_at: new Date(now).toISOString() }).eq('key_hash', keyHash).eq('is_active', false),
    ).then(() => undefined, () => undefined)
  } catch {
    // A client that cannot build the write (a test double, a broken client) never breaks the 401.
    return null
  }
}

/** @internal Tests only: forget the per-isolate throttle. */
export function resetRevokedKeyStampsForTests(): void {
  stamped.clear()
}
