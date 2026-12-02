/**
 * FILE: apps/admin/src/lib/signedInHint.ts
 * PURPOSE: Tell the public site (kensaur.us/mushi-mushi) that this browser has
 *          a console session, so its header shows "Open console" in place of
 *          "Sign in" and "Start free".
 *
 * The console lives on its own origin (mushi.kensaur.us, ADR 0091), so the
 * landing cannot read the console's Supabase session, and must not: the
 * session holds tokens. The console writes a cookie on the parent domain
 * instead:
 *
 *   mushi_signed_in=1; Domain=kensaur.us; Path=/mushi-mushi; Max-Age=2592000; SameSite=Lax; Secure
 *
 * Path=/mushi-mushi keeps it off every other app on kensaur.us: only the Mushi
 * landing, docs and hosted-MCP paths receive it. A page may set a cookie for a
 * path it is not on, so the console at mushi.kensaur.us/ can still write and
 * clear it (ADR 0091, item 4).
 *
 * The value is always "1". It carries no token, email or user id, and grants
 * nothing: the console still enforces real auth. A stale hint is harmless.
 * The visitor clicks "Open console" and the console asks them to sign in, and
 * that console visit clears the hint (INITIAL_SESSION with no session).
 *
 * Lifetime: a sliding 30 days, renewed on every sign-in, restore and token
 * refresh. A console session survives a closed tab (the refresh token stays in
 * localStorage), so tying the hint to the one-hour access token would show
 * "Sign in" to someone who is still signed in.
 *
 * Any kensaur.us app can set or clear this cookie, so it is display only:
 * readers accept only the exact value "1" and read nothing else from it.
 *
 * Off kensaur.us (127.0.0.1, preview hosts) the cookie is host-only. Secure is
 * set only on https, so local http checks still get it.
 */

import type { AuthChangeEvent, Session } from '@supabase/supabase-js'

/** @public The cookie name; the tests read it back. */
export const SIGNED_IN_HINT_COOKIE = 'mushi_signed_in'
/** Sliding lifetime of the hint, in seconds (30 days). */
const SIGNED_IN_HINT_MAX_AGE_S = 30 * 24 * 60 * 60
/** Where the landing and docs live; the only path that receives the hint. */
const HINT_PATH = '/mushi-mushi'
const PARENT_DOMAIN = 'kensaur.us'

interface HintLocation {
  hostname: string
  protocol: string
}

function attributes(loc: HintLocation, maxAge: number): string {
  const parts = [`Path=${HINT_PATH}`, `Max-Age=${maxAge}`, 'SameSite=Lax']
  const host = loc.hostname.toLowerCase()
  if (host === PARENT_DOMAIN || host.endsWith(`.${PARENT_DOMAIN}`)) {
    parts.push(`Domain=${PARENT_DOMAIN}`)
  }
  if (loc.protocol === 'https:') parts.push('Secure')
  return parts.join('; ')
}

/** @public The Set-Cookie string that marks this browser signed in. Tested directly. */
export function signedInHintCookie(loc: HintLocation): string {
  return `${SIGNED_IN_HINT_COOKIE}=1; ${attributes(loc, SIGNED_IN_HINT_MAX_AGE_S)}`
}

/** @public The Set-Cookie string that removes the hint (same Domain/Path, or it would not match). Tested directly. */
export function clearedHintCookie(loc: HintLocation): string {
  return `${SIGNED_IN_HINT_COOKIE}=; ${attributes(loc, 0)}`
}

/**
 * @public What an auth event means for the hint: write it, clear it, or leave it. Tested directly.
 * PASSWORD_RECOVERY and USER_UPDATED change nothing about being signed in.
 */
export function hintActionFor(
  event: AuthChangeEvent,
  session: Session | null,
): 'set' | 'clear' | 'keep' {
  if (event === 'SIGNED_OUT') return 'clear'
  if (event === 'INITIAL_SESSION') return session ? 'set' : 'clear'
  if ((event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED') && session) return 'set'
  return 'keep'
}

/** Apply an auth event to the hint cookie. Never throws. */
export function syncSignedInHint(event: AuthChangeEvent, session: Session | null): void {
  if (typeof document === 'undefined' || typeof location === 'undefined') return
  const action = hintActionFor(event, session)
  if (action === 'keep') return
  try {
    document.cookie = action === 'set' ? signedInHintCookie(location) : clearedHintCookie(location)
  } catch {
    // Cookies disabled: the landing shows the signed-out header, which still works.
  }
}
