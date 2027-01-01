'use client'

/**
 * FILE: apps/docs/components/NavbarAuthChrome.tsx
 *
 * Auth-aware right-side chrome for the Nextra docs Navbar.
 *
 * WHY THIS EXISTS
 * ---------------
 * The docs site is a static Next.js/Nextra export with no Supabase
 * client — holding a refresh token in docs would widen the attack surface
 * unnecessarily (see apps/docs/lib/migrationProgress.ts §SECURITY POSTURE).
 * Instead, auth flows through the existing postMessage bridge
 * (`openAdminAuthBridge`, started from the migration checklist): a minimal
 * popup at `https://mushi.kensaur.us/docs-bridge` (the console's own origin,
 * ADR 0091) posts a one-hour docs sign-in token (`mdt_…`) back. Only the
 * migration-progress API accepts it; the console session never leaves the
 * console. Signed out, the navbar links straight to the console's
 * sign-up and login (BL-173). We store it in
 * tab-scoped `sessionStorage` and listen to `mushi:docs:auth-change` events
 * so every component that needs the session stays in sync.
 *
 * DATA PROVENANCE
 * ---------------
 * • `session.email`  — Supabase `user.email` forwarded verbatim by DocsBridgePage
 *   (apps/admin/src/pages/DocsBridgePage.tsx line 122)
 * • `session.expiresAt` — the docs token's expiry (Unix seconds)
 * • Token lives in sessionStorage key `mushi:docs:auth` (see SESSION_KEY in
 *   migrationProgress.ts); expires with the browser tab.
 * • No `full_name` / `user_metadata` forwarded by bridge — only email is
 *   available here (by design: minimal surface area through the popup).
 *
 * HEURISTICS
 * ----------
 * NN/g #1 Visibility of System Status: show logged-in identity explicitly so
 *   the user knows their session is active without having to navigate away.
 * NN/g #6 Recognition over Recall: surface "Sign up free", "Sign in" and
 *   "Console" directly in the navbar so the user never has to remember the URL.
 * NN/g #4 Consistency: mirrors the identity pill from PublicHomePage.tsx in
 *   apps/admin so returning visitors get the same mental model across surfaces.
 *
 * STYLING
 * -------
 * Uses the `--mushi-*` CSS custom-property vocabulary (same tokens used by
 * MigrationChecklist) so the chrome integrates with Nextra's light/dark
 * theme cascade without fighting it. Classes intentionally match
 * MigrationChecklist.tsx's button and pill patterns.
 */

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import {
  ADMIN_CONSOLE_URL as ADMIN_CONSOLE,
  getDocsAuthSession,
  signOutDocs,
  type DocsAuthSession,
} from '../lib/migrationProgress'
import { useCheckState } from '../lib/check-offer'
import { syncSignedInAttr } from '../lib/site-session-hint'

// ── helpers ──────────────────────────────────────────────────────────────

/** Best one-char avatar initial from the docs session. */
function getInitial(session: DocsAuthSession): string {
  if (session.email) return session.email.charAt(0).toUpperCase()
  return '?'
}

/** Display label: email truncated for narrow viewports. */
function getDisplayLabel(session: DocsAuthSession): string {
  return session.email ?? 'your account'
}

// ── component ─────────────────────────────────────────────────────────────

export function NavbarAuthChrome() {
  // Always start anonymous on the server / SSR pass so we never flash a
  // stale identity before the bridge session is read from sessionStorage.
  const [session, setSession] = useState<DocsAuthSession | null>(null)
  const [hydrated, setHydrated] = useState(false)
  const [signingOut, setSigningOut] = useState(false)
  const checkOn = useCheckState() === 'on'

  // Hydrate once on mount
  useEffect(() => {
    setSession(getDocsAuthSession())
    setHydrated(true)
  }, [])

  // Keep in sync when bridge resolves or another tab signs out
  useEffect(() => {
    const handleChange = () => setSession(getDocsAuthSession())
    window.addEventListener('mushi:docs:auth-change', handleChange)
    return () => window.removeEventListener('mushi:docs:auth-change', handleChange)
  }, [])

  // The <head> script read the console's hint cookie before paint. Re-read it
  // when the tab comes back or the page is restored from the back-forward
  // cache: the visitor may have signed in or out of the console meanwhile.
  useEffect(() => {
    const resync = () => {
      if (document.visibilityState === 'visible') syncSignedInAttr()
    }
    document.addEventListener('visibilitychange', resync)
    window.addEventListener('pageshow', resync)
    return () => {
      document.removeEventListener('visibilitychange', resync)
      window.removeEventListener('pageshow', resync)
    }
  }, [])

  const handleSignOut = useCallback(() => {
    setSigningOut(true)
    try {
      signOutDocs()
      // signOutDocs fires mushi:docs:auth-change → listener clears session
    } finally {
      setSigningOut(false)
    }
  }, [])

  // The static export (and every visitor before hydration) renders the
  // signed-out chrome below. It used to render a bare "Console" link to the
  // auth-gated console root, so a first-time visitor landed on /admin/login
  // with nothing to try (MUSHI-f2ccc05f).
  if (hydrated && session) {
    const initial = getInitial(session)
    const label = getDisplayLabel(session)

    return (
      <div className="flex items-center gap-1">
        {/* Identity pill: avatar + email (email hidden below sm to prevent
            navbar wrap). Mirrors the admin SPA's SignedInChrome pattern. */}
        <a
          href={`${ADMIN_CONSOLE}/dashboard`}
          title={`Signed in as ${label}`}
          aria-label={`Signed in as ${label} — open console`}
          className="group inline-flex items-center gap-1.5 rounded-full border border-[var(--mushi-rule)] bg-[var(--mushi-paper)] py-1 pl-1 pr-2.5 transition hover:border-[var(--mushi-ink-muted)] hover:bg-[var(--mushi-paper-wash)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--mushi-vermillion)]"
        >
          {/* Avatar circle — text-3xs is the absolute floor for visible text */}
          <span
            aria-hidden
            className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-[var(--mushi-vermillion)] font-mono text-3xs font-semibold text-[var(--mushi-paper)] shadow-[inset_0_-1px_0_rgba(0,0,0,0.2)]"
          >
            {initial}
          </span>
          {/* Email — hidden on mobile to prevent navbar wrapping */}
          <span className="hidden max-w-36 truncate text-sm text-[var(--mushi-ink)] sm:inline">
            {label}
          </span>
        </a>

        {/* Open console CTA */}
        <a
          href={`${ADMIN_CONSOLE}/dashboard`}
          className="rounded-full bg-[var(--mushi-ink)] px-3.5 py-1.5 text-sm font-semibold text-[var(--mushi-paper)] shadow-[inset_0_-1px_0_rgba(255,255,255,0.15)] transition hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--mushi-vermillion)]"
        >
          <span className="sm:hidden">Console</span>
          <span className="hidden sm:inline">Open console</span>
        </a>

        {/* Sign out — ghost, recedes behind the CTA */}
        <button
          type="button"
          onClick={handleSignOut}
          disabled={signingOut}
          aria-label="Sign out of Mushi Mushi docs sync"
          className="rounded-full px-2 py-1 text-sm text-[var(--mushi-ink-muted)] transition hover:bg-[var(--mushi-paper-wash)] hover:text-[var(--mushi-ink)] disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--mushi-vermillion)]"
        >
          {signingOut ? '…' : 'Sign out'}
        </button>
      </div>
    )
  }

  // No docs bridge session: the static export renders both groups below and
  // globals.css shows one, from `data-mushi-signed-in` on <html>. The <head>
  // script sets it before paint when the console's hint cookie says this
  // browser has a console session (lib/site-session-hint.ts), so a signed-in
  // visitor sees "Open console" and never the sign-in buttons, with no flash
  // and no hydration mismatch. The hint carries no identity, so this group
  // has no avatar. A stale hint costs one click: the console asks for sign-in.
  // Below sm the button reads "Console": "Open console" pushed the logo 22px
  // off the left edge at 360px (2026-12-02).
  //
  // Signed-out group. A first-time visitor needs something to try before an
  // account: the black button is "Setup guide" (/quickstart), or "Free
  // check", the no-account Production Check (/check), while the server says
  // that check is on. Both words fit one width, so the row does not move.
  // "Sign up free" opens the console's sign-up form and "Sign in" its login
  // (BL-173). Checklist sync keeps its own sign-in on the checklist
  // (MigrationChecklist). Below sm only the black button shows, so the row fits
  // at 390px. "Sign up free" waits for xl: from 640 to 1279px the row also holds
  // the logo, search and GitHub, and with it the logo ran off the left edge
  // (2026-11-14). Sign-up stays one click away on the landing and /check.
  return (
    <>
      <div className="mushi-auth-signed-in flex items-center gap-1">
        <a
          href={`${ADMIN_CONSOLE}/dashboard`}
          className="whitespace-nowrap rounded-full border border-[var(--mushi-ink)] bg-[var(--mushi-ink)] px-3.5 py-1.5 text-sm font-semibold text-[var(--mushi-paper)] transition hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--mushi-vermillion)]"
        >
          <span className="sm:hidden">Console</span>
          <span className="hidden sm:inline">Open console</span>
        </a>
      </div>
      <div className="mushi-auth-signed-out flex items-center gap-1">
        <a
          href={`${ADMIN_CONSOLE}/login`}
          className="hidden whitespace-nowrap rounded-full px-2.5 py-1 text-sm sm:inline-block text-[var(--mushi-ink-muted)] transition hover:bg-[var(--mushi-paper-wash)] hover:text-[var(--mushi-ink)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--mushi-vermillion)]"
        >
          Sign in
        </a>
        <a
          href={`${ADMIN_CONSOLE}/signup?src=docs-nav`}
          className="hidden whitespace-nowrap rounded-full px-2.5 py-1 text-sm xl:inline-block text-[var(--mushi-ink-muted)] transition hover:bg-[var(--mushi-paper-wash)] hover:text-[var(--mushi-ink)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--mushi-vermillion)]"
        >
          Sign up free
        </a>
        <Link
          href={checkOn ? '/check' : '/quickstart'}
          className="min-w-[6.25rem] whitespace-nowrap text-center rounded-full border border-[var(--mushi-ink)] bg-[var(--mushi-ink)] px-3.5 py-1.5 text-sm font-semibold text-[var(--mushi-paper)] transition hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--mushi-vermillion)]"
        >
          {checkOn ? 'Free check' : 'Setup guide'}
        </Link>
      </div>
    </>
  )
}
