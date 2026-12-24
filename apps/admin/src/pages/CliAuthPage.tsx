/**
 * FILE: apps/admin/src/pages/CliAuthPage.tsx
 * PURPOSE: RFC 8628 Device Authorization Grant approval page.
 *
 * OVERVIEW:
 *   Route: /cli-auth?code=XXXX-XXXX
 *   Opened by `mushi login` — the CLI prints this URL and opens the browser — and by Lazycow Studio's
 *   "Connect Mushi" button. The request says which (`client`), and the page then names Lazycow and
 *   what it gets: the list of apps and a place for their videos, nothing else.
 *   The page is its three steps: check the code (with an explicit anti-paste
 *   warning), see what the terminal gets and approve, go back to the terminal.
 *
 * FLOW:
 *   1. CLI runs `mushi login`, opens browser to this URL.
 *   2. User is already signed into the console (ProtectedRoute handles
 *      redirect-to-login if not, then comes back here).
 *   3. Page shows the three steps with the code, what the terminal gets, Approve / Deny.
 *   4. On Approve → POST /v1/cli/auth/device/approve with { user_code }.
 *   5. Page polls GET /v1/cli/auth/device/status until the CLI has actually
 *      claimed the token — only then does it declare "CLI connected!". This
 *      closes the old failure mode where the page asserted success purely on
 *      the approve POST while the terminal (polling a different or stale
 *      device_code) never resumed.
 *   6. Connected state says to switch back to the terminal.
 *
 * DEPENDENCIES:
 *   - apiFetch (lib/supabase)
 *   - useAuth (lib/auth)
 *   - UI primitives (components/ui)
 */

import { useEffect, useState } from 'react'
import { afterApproveNotFound, interpretClaimPoll, signInOriginWords, type SignInOrigin } from '../lib/cliAuthPoll'
import { describeActionError } from '../lib/actionError'
import { useSearchParams } from 'react-router-dom'
import { apiFetch } from '../lib/supabase'
import { CliAuthReadout } from '../components/cli-auth/CliAuthReadout'
import { EntryFoot, EntryPage, EntrySteps } from '../components/entry/EntryPage'
import { Btn, Callout, Input } from '../components/ui'
import { useAuth } from '../lib/auth'
import { cliCommand } from '../lib/cliSetupCommands'
import { LIVE_RUN_POLL_MS } from '../lib/useFocusRefresh'

type ApproveState = 'idle' | 'approving' | 'waiting' | 'connected' | 'denied' | 'error'

/** How often the page checks whether the CLI picked the token up. */
const CLAIM_POLL_MS = LIVE_RUN_POLL_MS
/** After this long without a claim, surface stale-tab troubleshooting help. */
const CLAIM_SLOW_AFTER_MS = 45_000

/**
 * What an approved terminal may do: the routes that accept its sign-in (`cliTokenAuth` and
 * `cliOrLazycowAuth` in the server's cli-auth.ts). CliAuthPage.gets.test.tsx fails when a route is
 * added or removed, so this list and the routes change together.
 */
function TerminalGets({ email }: { email: string | undefined }) {
  return (
    <div className="space-y-2 border-y border-rule-subtle py-3 text-fg" data-testid="cli-gets">
      {email ? <p>Signed in as <strong className="wrap-anywhere font-semibold">{email}</strong></p> : null}
      <p>For 10 minutes from the start of this request, this terminal can:</p>
      <ul className="list-disc space-y-1 pl-5">
        <li>see the apps in teams where you are owner or admin</li>
        <li>add an app</li>
        <li>create and remove keys for those apps</li>
      </ul>
      <p className="text-fg-secondary">
        A key can send and read reports, make changes and start fixes, as far as the terminal asks for it.
        It works until you remove it under Manage apps.
      </p>
    </div>
  )
}

export function CliAuthPage() {
  const [params] = useSearchParams()
  const { session } = useAuth()
  const codeParam = params.get('code') ?? ''
  const [manualCode, setManualCode] = useState('')
  const [approveState, setApproveState] = useState<ApproveState>('idle')
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [waitingSlow, setWaitingSlow] = useState(false)
  // Approval succeeded but the terminal never confirmed (expired / denied /
  // gone). Approving again cannot help, so the page says so instead of
  // offering "Retry approve" (QA bug 268).
  const [confirmEnded, setConfirmEnded] = useState(false)
  // Last confirm poll failed for a transient reason; still waiting.
  const [pollTrouble, setPollTrouble] = useState(false)

  // Use code from URL (CLI opens the page with ?code=XXXX-XXXX) or
  // fall back to the manual input (user typed it themselves).
  const userCode = (codeParam || manualCode).trim().toUpperCase()
  // RFC 8628 §5.4: when and from where this sign-in started, read before anyone approves it.
  const [origin, setOrigin] = useState<SignInOrigin | null>(null)
  const lazycow = origin?.client === 'lazycow'
  useEffect(() => {
    setOrigin(null)
    if (!/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(userCode)) return
    let cancelled = false
    void apiFetch<SignInOrigin & { status: string }>(`/v1/cli/auth/device/status?user_code=${encodeURIComponent(userCode)}`, { cache: 'no-store', scope: 'none' })
      .then((res) => {
        if (!cancelled && res.ok && res.data) setOrigin(res.data)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [userCode])

  // After approval, verify the terminal actually claimed the token before
  // declaring success. Approval alone proves nothing to the user — the CLI
  // may be polling a different (stale) device_code, in which case the honest
  // state is "still waiting", with troubleshooting help after a while.
  useEffect(() => {
    if (approveState !== 'waiting' || !userCode) return

    let cancelled = false
    const startedAt = Date.now()

    const check = async () => {
      const res = await apiFetch<{ status: string; claimed: boolean }>(
        `/v1/cli/auth/device/status?user_code=${encodeURIComponent(userCode)}`,
        { cache: 'no-store', scope: 'none' },
      ).catch(() => null)
      if (cancelled) return
      const outcome = interpretClaimPoll(res, lazycow ? 'lazycow' : 'cli')
      if (outcome.kind === 'connected') {
        setApproveState('connected')
        return
      }
      if (outcome.kind === 'ended') {
        setConfirmEnded(true)
        setApproveState('error')
        setErrorMessage(outcome.message)
        return
      }
      setPollTrouble(outcome.transient)
      if (Date.now() - startedAt >= CLAIM_SLOW_AFTER_MS) {
        setWaitingSlow(true)
      }
    }

    void check()
    const timer = setInterval(() => void check(), CLAIM_POLL_MS)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [approveState, userCode, lazycow])

  async function handleApprove() {
    if (!userCode) return
    setApproveState('approving')
    setErrorMessage(null)
    setWaitingSlow(false)
    setPollTrouble(false)

    // Device approve is account-scoped — no active project required. Avoid
    // sending a stale/missing project header that can confuse gate middleware.
    const res = await apiFetch<{ message: string }>('/v1/cli/auth/device/approve', {
      method: 'POST',
      body: JSON.stringify({ user_code: userCode }),
      scope: 'none',
      cache: 'no-store',
    })

    if (res.ok) {
      setApproveState('waiting')
      return
    }
    if (res.error?.code === 'NOT_FOUND') {
      const status = await apiFetch<{ status: string; claimed: boolean }>(
        `/v1/cli/auth/device/status?user_code=${encodeURIComponent(userCode)}`,
        { cache: 'no-store', scope: 'none' },
      ).catch(() => null)
      const next = afterApproveNotFound(status)
      if (next !== 'error') {
        setApproveState(next)
        return
      }
    }
    {
      setApproveState('error')
      // humanizeApiError's catch-all reads "Could not load this page", wrong
      // for a button; this keeps the server's sentence when it is readable.
      setErrorMessage(describeActionError(res.error, 'Something went wrong — please try again.'))
    }
  }

  async function handleDeny() {
    // Tell the backend so the CLI's next poll returns access_denied immediately
    // instead of hanging until the code expires. Best-effort: the UI flips to
    // the denied state regardless (a network blip shouldn't trap the user).
    if (userCode) {
      await apiFetch('/v1/cli/auth/device/reject', {
        method: 'POST',
        body: JSON.stringify({ user_code: userCode }),
        scope: 'none',
        cache: 'no-store',
      }).catch(() => {})
    }
    setApproveState('denied')
  }

  // ── Waiting state: approved, verifying the terminal picked the token up ──────
  if (approveState === 'waiting') {
    return (
      <EntryPage
        framed
        mark="busy"
        announce="status"
        title={lazycow ? 'Approved. Waiting for Lazycow…' : 'Approved. Waiting for your terminal…'}
        lead={<>Keep this tab open for a moment. It confirms as soon as {lazycow ? 'Lazycow' : 'your terminal'} picks up the connection, usually within a few seconds.</>}
      >
        {pollTrouble && (
          <p className="text-sm text-fg-secondary" role="status">
            Can&apos;t reach Mushi Mushi to confirm right now. Your approval stands; still checking.
          </p>
        )}
        {waitingSlow && lazycow && (
          <Callout tone="warn">
            <p className="text-sm text-fg">Nothing yet? Look at Lazycow: if it shows another code, close this tab and approve the newest one.</p>
          </Callout>
        )}
        {waitingSlow && !lazycow && (
          <Callout tone="warn">
            <p className="text-sm font-semibold text-fg">Terminal not continuing?</p>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-fg-secondary">
              <li>This tab may belong to an <strong className="text-fg">older run</strong> of the wizard.</li>
              <li>
                Close it, re-run <code className="font-mono wrap-anywhere">{cliCommand('npx mushi-mushi')}</code>, and approve in the newest tab (check the code matches).
              </li>
              <li>Make sure the wizard is still running in your terminal. It waits up to 10 minutes.</li>
            </ul>
          </Callout>
        )}
      </EntryPage>
    )
  }

  // ── Connected state: the CLI has claimed the token ───────────────────────────
  if (approveState === 'connected') {
    return (
      <EntryPage
        framed
        mark="ok"
        announce="status"
        title={lazycow ? 'Lazycow connected!' : 'CLI connected!'}
        lead={lazycow ? 'Lazycow can now put videos in your apps.' : 'Your terminal picked up the connection. Setup is continuing there.'}
      >
        <p className="text-sm font-semibold text-fg">{lazycow ? 'Go back to Lazycow and choose the apps' : 'Switch back to your terminal now'}</p>
        <p className="text-sm text-fg-secondary">
          {lazycow ? (
            'You can close this tab.'
          ) : (
            <>
              You can close this tab. The wizard will finish installing the SDK and writing your{' '}
              <code className="font-mono">.env.local</code> file.
            </>
          )}
        </p>
      </EntryPage>
    )
  }

  // ── Denied state ─────────────────────────────────────────────────────────────
  if (approveState === 'denied') {
    return (
      <EntryPage
        framed
        mark="no"
        announce="status"
        title="Access denied"
        lead={
          lazycow ? (
            'Lazycow got nothing. Connect again from there if you want to.'
          ) : (
            <>
              The CLI request was denied. Run <code className="font-mono wrap-anywhere">{cliCommand('mushi login')}</code> again in your terminal if you
              want to try again.
            </>
          )
        }
      />
    )
  }

  // ── Approved, but it can no longer connect: the message says how to start again ──
  if (approveState === 'error' && confirmEnded) {
    return (
      <EntryPage
        framed
        mark="no"
        announce="alert"
        title={lazycow ? 'Lazycow did not finish connecting' : 'Your terminal did not finish connecting'}
        lead={errorMessage}
      />
    )
  }

  // ── Main approval page ────────────────────────────────────────────────────────
  const checkCode = {
    title: lazycow ? 'Check that Lazycow shows this code' : 'Check that this code matches what your terminal printed',
    body: (
      <>
        <code className="block select-all font-mono text-3xl font-bold tracking-[0.15em] text-fg">{userCode}</code>
        <p className="text-fg-secondary">
          {lazycow ? (
            "Expires in 10 minutes. If it doesn't match, deny it."
          ) : (
            <>
              Expires in 10 minutes. If it doesn't match, close this tab and run{' '}
              <code className="font-mono wrap-anywhere">{cliCommand('mushi login')}</code> again.
            </>
          )}
        </p>
        {lazycow ? null : (
          <Callout tone="warn">
            <p className="text-sm text-fg-secondary">
              <strong className="text-fg">Do not paste or type this code into your terminal.</strong>{' '}
              It belongs here in the browser. The terminal waits automatically.
            </p>
          </Callout>
        )}
      </>
    ),
  }
  const typeCode = {
    title: <label htmlFor="cli-code">Type the code your terminal shows</label>,
    body: (
      <Input
        id="cli-code"
        type="text"
        value={manualCode}
        onChange={(e) => setManualCode(e.target.value.toUpperCase())}
        placeholder="XXXX-XXXX"
        maxLength={9}
        className="font-mono uppercase tracking-widest"
        autoComplete="off"
        autoFocus
      />
    ),
  }
  const approve = {
    title: lazycow ? 'Click "Approve Lazycow"' : 'Read what it gets, then click "Approve CLI connection"',
    body: (
      <>
        {/* With a typed code this waits for the whole code: only then the request, and who asks, is known. */}
        {codeParam || origin ? <p className="font-medium text-fg" data-testid="cli-auth-origin">{signInOriginWords(origin)}</p> : null}
        {lazycow ? (
          <div className="space-y-2 border-y border-rule-subtle py-3">
            {session?.user?.email ? <p className="text-fg">Signed in as <strong className="wrap-anywhere font-semibold">{session.user.email}</strong></p> : null}
            <ul className="list-disc space-y-1 pl-5 text-fg" data-testid="lazycow-gets">
              <li>Sees the names of the apps you own or manage</li>
              <li>Can add, play and delete videos in the apps you then choose</li>
              <li>Cannot read reports or change settings</li>
            </ul>
          </div>
        ) : (
          <TerminalGets email={session?.user?.email} />
        )}
        {approveState === 'error' && errorMessage ? (
          <Callout tone="danger" role="alert">
            <p className="text-sm font-medium text-fg">{lazycow ? "Couldn't approve Lazycow" : "Couldn't approve CLI connection"}</p>
            <p className="mt-1 text-sm text-fg-secondary">{errorMessage}</p>
          </Callout>
        ) : null}
        <EntryFoot afterText fill={false} row className="phone:-ml-7">
          <Btn kind="save"
            onClick={handleApprove}
            disabled={!userCode || approveState === 'approving'}
            loading={approveState === 'approving'}
          >
            {approveState === 'approving'
              ? 'Connecting…'
              : approveState === 'error'
                ? 'Retry approve'
                : lazycow
                  ? 'Approve Lazycow'
                  : 'Approve CLI connection'}
          </Btn>
          <Btn kind="destructive" glyph="stop"
            variant="ghost"
            onClick={handleDeny}
            disabled={approveState === 'approving'}
          >
            Deny
          </Btn>
        </EntryFoot>
        <p className="text-fg-secondary">
          {lazycow ? (
            'Only approve if you just started this in your own Lazycow.'
          ) : (
            <>
              Only approve if you just ran{' '}
              <code className="font-mono">mushi login</code> or{' '}
              <code className="font-mono">npx mushi-mushi</code> in your terminal.
              Never approve a request you didn't initiate.
            </>
          )}
        </p>
      </>
    ),
  }
  const goBack = { title: lazycow ? 'Go back to Lazycow and choose the apps' : 'Switch back to your terminal. Setup continues automatically' }

  return (
    <EntryPage
      framed
      width="wide"
      title={lazycow ? 'Connect Lazycow Studio' : 'Connect your CLI'}
      lead={
        lazycow
          ? 'It wants to put app videos in your apps here.'
          : codeParam
            ? 'Your terminal is waiting. Check the code and approve. No typing needed.'
            : 'Your terminal is waiting. Type the code it shows, then approve.'
      }
      // Renders as the "Developer details" bar at the page foot (ReadoutPanel portals there).
      foot={lazycow ? null : <CliAuthReadout userCode={userCode || null} />}
    >
      <EntrySteps steps={[codeParam ? checkCode : typeCode, approve, goBack]} />
    </EntryPage>
  )
}
