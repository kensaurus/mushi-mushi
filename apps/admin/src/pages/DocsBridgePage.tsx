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

import { useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'

import { useAuth } from '../lib/auth'
import { apiFetch } from '../lib/supabase'
import { RESOLVED_API_URL } from '../lib/env'
import { getActiveProjectIdSnapshot } from '../lib/activeProject'
import { getActiveOrgIdSnapshot } from '../lib/activeOrg'
import { docsBridgeAllowedOrigins, normalizeOrigin } from '../lib/docsBridgeOrigins'
import { docsUrl } from '../lib/docsUrl'
import { EntryFacts, EntryFoot, EntryPage, EntryWaiting } from '../components/entry/EntryPage'
import { Btn } from '../components/ui'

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

/** The states nobody can finish here: what happened, and the way back to the docs. */
const DEAD_END: Partial<Record<BridgeStatus, string>> = {
  no_session: 'Sign in to your Mushi Mushi account in this browser, then open this again from the docs.',
  no_nonce: 'This sign-in link has expired. Open it again from the docs.',
  invalid_origin: "This sign-in came from a site Mushi Mushi doesn't recognise, so it was blocked.",
  mint_failed: 'The docs sign-in could not be made right now. Try again from the docs in a minute.',
  missing_opener: 'The docs window that asked for this sign-in is gone. Open it again from the docs.',
}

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

  // Inside the console: its sidebar carries the name.
  const frame = { framed: true, brand: false } as const

  if (status === 'pending') return <EntryWaiting {...frame} text="Connecting your Mushi Mushi account to the docs…" />
  if (status === 'cancelled') {
    return <EntryPage {...frame} announce="status" title="Cancelled" lead="The docs did not get your sign-in. You can close this window." />
  }
  if (status === 'sent') {
    return (
      <EntryPage
        {...frame}
        mark="ok"
        announce="status"
        title="Docs sync connected"
        lead="You can close this window. Your migration checklist progress will sync automatically."
      />
    )
  }
  if (status !== 'awaiting_consent') {
    return (
      <EntryPage {...frame} announce="alert" title="Not signed in to the docs" lead={DEAD_END[status]} data-testid="docs-bridge-dead-end">
        <EntryFoot fill={false}>
          <Btn kind="open" href={backToDocsHref} variant="primary" className="whitespace-nowrap">
            Back to docs
          </Btn>
        </EntryFoot>
      </EntryPage>
    )
  }

  return (
    <EntryPage
      {...frame}
      title={<>Sign in to the docs as {session?.user?.email ?? 'your Mushi Mushi account'}?</>}
      lead="The docs then get a short pass that only syncs your migration checklist."
    >
      <EntryFacts items={[{ label: 'Asked by', value: returnOrigin }]} />
      <p className="text-sm font-semibold text-fg">Only allow this if you opened it from the Mushi Mushi docs.</p>
      <EntryFoot afterText fill={false}>
        <Btn kind="save" variant="primary" onClick={() => void allow()}>
          Allow
        </Btn>
        <Btn kind="quiet" variant="ghost" onClick={cancel}>
          Cancel
        </Btn>
      </EntryFoot>
    </EntryPage>
  )
}
