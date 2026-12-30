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

/** Until when no renewal is sent, after the server answered one with "too many requests". */
let renewalHeldUntil = 0
/** When the answer does not say how long (or the browser may not read it). */
const HOLD_MS = 60_000

/**
 * `fetch` for a sign-in client. The library takes a 429 for a refusal and removes the session, so a 429 of
 * the renewal, and only that, is thrown: like a lost connection, the session stays and is renewed later.
 */
export async function fetchKeepingSession(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(input instanceof Request ? input.url : input)
  if (!url.includes('/auth/v1/token?grant_type=refresh_token')) return fetch(input, init)
  const tryLater = () => new Error('Too many requests to renew the session. Trying again later.')
  if (Date.now() < renewalHeldUntil) throw tryLater()
  const response = await fetch(input, init)
  if (response.status !== 429) return response
  // Seconds or a date.
  const after = response.headers.get('Retry-After') ?? ''
  const until = /^\d+$/.test(after) ? Date.now() + Number(after) * 1000 : Date.parse(after)
  renewalHeldUntil = until > Date.now() ? until : Date.now() + HOLD_MS
  throw tryLater()
}
