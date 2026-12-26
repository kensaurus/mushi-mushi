/**
 * FILE: apps/admin/src/lib/storedSession.ts
 * PURPOSE: The session as the sign-in library left it in this browser, read without asking the server.
 *          The library answers "no session" when it cannot renew an expired one because there is no
 *          connection, but leaves it stored; it removes one that the server refused. So a session that
 *          is still stored then only waits for a connection.
 */
import type { Session } from '@supabase/supabase-js'

export function storedSession(key: string): Partial<Session> | null {
  try {
    return JSON.parse(window.localStorage.getItem(key) ?? 'null') as Partial<Session> | null
  } catch {
    return null
  }
}

/** The stored session when it is whole, else null. */
export function wholeStoredSession(key: string): Session | null {
  const s = storedSession(key)
  return s?.access_token && s.refresh_token && s.user?.id ? (s as Session) : null
}

/** The sign-in server was not reached at all (an answer of any kind has its own status). */
export function isUnreached(error: unknown): boolean {
  const e = error as { name?: unknown; status?: unknown } | null | undefined
  return e?.name === 'AuthRetryableFetchError' && e.status === 0
}
