/**
 * FILE: apps/docs/lib/site-session-hint.ts
 * PURPOSE: Read the console's non-secret "signed in" hint so the header shows
 *          "Open console" in place of "Sign in" and "Start free".
 *
 * The console (mushi.kensaur.us, or the old kensaur.us/mushi-mushi/admin path)
 * writes `mushi_signed_in=1` on Domain=kensaur.us when it has a session and
 * clears it on sign-out (apps/admin/src/lib/signedInHint.ts). The value is
 * always "1": no token, no identity. This site only reads it, and only to
 * pick which header buttons to show. A stale hint is harmless: "Open console"
 * lands on the console, which asks for sign-in and clears the hint.
 *
 * No flash: SIGNED_IN_HINT_SCRIPT runs in <head> before the first paint and
 * sets `data-mushi-signed-in` on <html>; globals.css shows one of the two
 * header groups from that attribute. The static HTML carries both groups, so
 * hydration matches. The docs CSP build step (scripts/docs-csp-hashes.mjs)
 * hashes this inline script like every other one.
 */

/** @public Set on <html> when the hint is present; also read by the tests. */
export const SIGNED_IN_ATTR = 'data-mushi-signed-in'

// The cookie is `mushi_signed_in` (apps/admin/src/lib/signedInHint.ts).
const HINT_RE = /(?:^|;\s*)mushi_signed_in=1(?:;|$)/

/** @public True when a `document.cookie` string carries the hint. Tested directly. */
export function hasSignedInHint(cookie: string): boolean {
  return HINT_RE.test(cookie)
}

/** Inline <head> script: mark <html> before paint. Keep it tiny and dependency-free. */
export const SIGNED_IN_HINT_SCRIPT = `try{if(${HINT_RE.toString()}.test(document.cookie))document.documentElement.setAttribute('${SIGNED_IN_ATTR}','')}catch(e){}`

/** Re-read the cookie (tab shown again, page restored from bfcache) and update <html>. */
export function syncSignedInAttr(doc: Document = document): boolean {
  let signedIn = false
  try {
    signedIn = hasSignedInHint(doc.cookie)
  } catch {
    signedIn = false
  }
  doc.documentElement.toggleAttribute(SIGNED_IN_ATTR, signedIn)
  return signedIn
}
