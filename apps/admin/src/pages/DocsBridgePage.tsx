/**
 * FILE: apps/admin/src/pages/DocsBridgePage.tsx
 * PURPOSE: Cross-origin auth bridge for the docs Migration Hub checklist sync.
 *
 * FLOW (matches apps/docs/lib/migrationProgress.ts → openAdminAuthBridge):
 *   1. Docs opens this route in a popup with `?nonce=...&returnOrigin=...`.
 *   2. ProtectedRoute wraps every authenticated route, so unauthenticated
 *      visitors are bounced to /login first; on return Supabase restores
 *      the session and we land back here.
 *   3. We ask the user to confirm ("Sign in to the docs as <email>?").
 *      Only after Allow do we ask the API for a docs sync token
 *      (POST /v1/admin/migrations/docs-token) and post it, with the active
 *      project + org, back to the opener at the EXACT requested origin
 *      (never `*`).
 *   4. The opener verifies origin + nonce + message type before trusting
 *      the token and storing it in sessionStorage.
 *
 * SECURITY GUARDS HERE
 *   - returnOrigin must be in the allowlist (lib/docsBridgeOrigins.ts).
 *     Local docs origins are allowed only when this console runs locally.
 *   - Nothing is posted without an explicit Allow click.
 *   - nonce is required and forwarded back unchanged so the opener can
 *     pin the response to the request it initiated.
 *   - We refuse to post when window.opener is missing or cross-origin
 *     navigation has stripped it.
 *   - The docs live on kensaur.us, an origin shared with other apps, so the
 *     console's own session never goes there (ADR 0091). We forward a docs
 *     sync token instead: it expires within an hour and only the migration
 *     checklist routes accept it (server: _shared/docs-sync-token.ts).
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'

import { useAuth } from '../lib/auth'
import { apiFetch } from '../lib/supabase'
import { RESOLVED_API_URL } from '../lib/env'
import { getActiveProjectIdSnapshot } from '../lib/activeProject'
import { getActiveOrgIdSnapshot } from '../lib/activeOrg'
import { docsBridgeAllowedOrigins, normalizeOrigin } from '../lib/docsBridgeOrigins'
import { SignalChip } from '../components/report-detail/ReportSurface'
import { docsUrl } from '../lib/docsUrl'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { Btn } from '../components/ui'
import { HelpNote } from '../components/ui/HelpNote'

type BridgeStatus =
  | 'pending'
  | 'awaiting_consent'
  | 'sent'
  | 'cancelled'
  | 'invalid_origin'
  | 'missing_opener'
  | 'no_session'
  | 'no_nonce'
  | 'mint_failed'

/* Allowed docs origins: the hosted docs, plus local docs dev servers only
 * when this console is itself running locally (see lib/docsBridgeOrigins).
 * VITE_DOCS_ORIGIN_ALLOWLIST mirrors MUSHI_DOCS_ORIGIN_ALLOWLIST on the API:
 *   VITE_DOCS_ORIGIN_ALLOWLIST="https://docs.example.com,https://staging.example.com"
 * `import.meta.env.VITE_*` is typed `any` here, so coerce to string early. */
const ALLOWED_DOCS_ORIGINS = docsBridgeAllowedOrigins(
  typeof window === 'undefined' ? '' : window.location.hostname,
  String(import.meta.env.VITE_DOCS_ORIGIN_ALLOWLIST ?? '').trim(),
)

export function DocsBridgePage() {
  const { session, loading } = useAuth()
  const [params] = useSearchParams()
  const nonce = params.get('nonce') ?? ''
  const returnOrigin = useMemo(() => normalizeOrigin(params.get('returnOrigin')), [params])
  const [status, setStatus] = useState<BridgeStatus>('pending')
  const sentRef = useRef(false)

  // Validate the request, then wait for the user. Nothing is posted until
  // they press Allow: an allowed origin is not consent to hand it a token.
  useEffect(() => {
    if (sentRef.current) return
    if (loading) return

    if (!nonce) {
      setStatus('no_nonce')
      return
    }
    if (!returnOrigin || !ALLOWED_DOCS_ORIGINS.has(returnOrigin)) {
      setStatus('invalid_origin')
      return
    }
    if (!session?.access_token) {
      setStatus('no_session')
      return
    }
    if (typeof window === 'undefined' || !window.opener) {
      setStatus('missing_opener')
      return
    }
    setStatus((prev) => (prev === 'cancelled' ? prev : 'awaiting_consent'))
  }, [loading, nonce, returnOrigin, session])

  async function allow() {
    if (sentRef.current || !returnOrigin || !ALLOWED_DOCS_ORIGINS.has(returnOrigin)) return
    if (typeof window === 'undefined' || !window.opener) {
      setStatus('missing_opener')
      return
    }
    sentRef.current = true
    // A docs-only token, never this console's session (see the header).
    const minted = await apiFetch<{ token: string; expiresAt: number }>('/v1/admin/migrations/docs-token', {
      method: 'POST',
      cache: 'no-store',
      scope: 'none',
    })
    if (!minted.ok || !minted.data?.token) {
      sentRef.current = false
      setStatus(minted.ok ? 'no_session' : 'mint_failed')
      return
    }
    const payload = {
      type: 'mushi:docs-bridge:token' as const,
      nonce,
      // Field name kept for docs builds that predate the docs sync token.
      accessToken: minted.data.token,
      // Unix seconds; the docs ask again after this.
      expiresAt: minted.data.expiresAt,
      email: session?.user?.email ?? null,
      projectId: getActiveProjectIdSnapshot(),
      organizationId: getActiveOrgIdSnapshot(),
      apiUrl: RESOLVED_API_URL,
    }

    try {
      window.opener.postMessage(payload, returnOrigin)
      setStatus('sent')
      // Auto-close after a short delay so the user sees the success state.
      window.setTimeout(() => {
        try {
          window.close()
        } catch {
          /* user agent may refuse to close non-script-opened windows */
        }
      }, 500)
    } catch {
      sentRef.current = false
      setStatus('missing_opener')
    }
  }

  function cancel() {
    setStatus('cancelled')
    try {
      window.close()
    } catch {
      /* user agent may refuse to close non-script-opened windows */
    }
  }

  // Back to the docs that opened this window when that site is allowed;
  // otherwise the hosted docs home (never an unvetted origin).
  const backToDocsHref = returnOrigin && ALLOWED_DOCS_ORIGINS.has(returnOrigin) ? returnOrigin : docsUrl()

  return (
    <div className="space-y-4">
      <PageHeaderBar
        title="Docs bridge"

        helpTitle="About the docs bridge"
        helpWhatIsIt="Sign-in bridge opened by the docs Migration Hub. After you press Allow, the docs site that asked gets a short pass that only syncs your migration checklist."
        helpUseCases={[
          'Sync migration checklist progress from docs to admin',
          'Authenticate the docs site without re-entering credentials',
        ]}
        helpHowToUse="Opened from the docs. Sign in if prompted, check the docs address shown, then press Allow. The window closes once the docs are signed in."
        showCopyLink={false}
      />
    <main className="grid place-items-center">
      {/* One level of box (2026-11-18 sweep): the card holds plain text, not
          tinted boxes, and every dead end offers the way back to the docs. */}
      <div className="max-w-md rounded-xl border border-edge bg-surface p-6 text-center shadow-sm space-y-3">
        {status === 'pending' && (
          <>
            <SignalChip tone="brand">Docs bridge</SignalChip>
            <p className="text-sm text-fg-muted">Connecting your Mushi Mushi account to the docs…</p>
          </>
        )}
        {status === 'awaiting_consent' && (
          <>
            <SignalChip tone="brand">Docs sign-in</SignalChip>
            <p className="text-base font-medium text-fg">
              Sign in to the docs as {session?.user?.email ?? 'your Mushi Mushi account'}?
            </p>
            <HelpNote>
              <span className="font-mono text-fg">{returnOrigin}</span> is asking to use your Mushi Mushi
              sign-in so it can sync your migration checklist. Only allow this if you opened it from
              the Mushi Mushi docs.
            </HelpNote>
            <div className="flex justify-center gap-2">
              <Btn kind="quiet" variant="ghost" size="sm" onClick={cancel}>
                Cancel
              </Btn>
              <Btn kind="save" variant="primary" size="sm" onClick={() => void allow()}>
                Allow
              </Btn>
            </div>
          </>
        )}
        {status === 'cancelled' && (
          <p className="text-sm text-fg">
            Cancelled. The docs did not get your sign-in. You can close this window.
          </p>
        )}
        {status === 'sent' && (
          <>
            <SignalChip tone="ok">Connected</SignalChip>
            <p className="text-base font-medium text-fg">Docs sync connected</p>
            <p className="text-sm text-fg-muted">
              You can close this window. Your migration checklist progress will sync automatically.
            </p>
          </>
        )}
        {status === 'no_session' && (
          <BridgeDeadEnd backHref={backToDocsHref}>
            Sign in to your Mushi Mushi account in this browser, then open this again from the docs.
          </BridgeDeadEnd>
        )}
        {status === 'no_nonce' && (
          <BridgeDeadEnd backHref={backToDocsHref}>
            This sign-in link has expired. Open it again from the docs.
          </BridgeDeadEnd>
        )}
        {status === 'invalid_origin' && (
          <BridgeDeadEnd backHref={backToDocsHref}>
            This sign-in came from a site Mushi Mushi doesn't recognise, so it was blocked.
          </BridgeDeadEnd>
        )}
        {status === 'mint_failed' && (
          <BridgeDeadEnd backHref={backToDocsHref}>
            The docs sign-in could not be made right now. Try again from the docs in a minute.
          </BridgeDeadEnd>
        )}
        {status === 'missing_opener' && (
          <BridgeDeadEnd backHref={backToDocsHref}>
            The docs window that asked for this sign-in is gone. Open it again from the docs.
          </BridgeDeadEnd>
        )}
      </div>
    </main>
    </div>
  )
}

/** A state the user can't finish here: one plain line and the way back. */
function BridgeDeadEnd({ children, backHref }: { children: ReactNode; backHref: string }) {
  return (
    <div className="space-y-3" data-testid="docs-bridge-dead-end">
      <p className="text-sm text-fg">{children}</p>
      <Btn kind="open" href={backHref} variant="primary" size="sm" className="whitespace-nowrap">
        Back to docs
      </Btn>
    </div>
  )
}
