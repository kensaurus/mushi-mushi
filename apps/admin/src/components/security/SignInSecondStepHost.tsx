/**
 * FILE: apps/admin/src/components/security/SignInSecondStepHost.tsx
 * PURPOSE: The second step right after sign-in (R4-2). Asking for it is the behaviour, not a
 *          setting (the owner's decision, 2026-12-10): whenever this session is one-step (aal1)
 *          and Supabase Auth says the account can be two-step (nextLevel aal2, so it has a
 *          verified authenticator app or passkey), the console asks, and `SecondStepGate` mounts no
 *          signed-in page (so nothing is read) until the step is done, so every session is two-step.
 *          The API refuses a one-step session of such a person by itself (403 MFA_REQUIRED, ADR 0093);
 *          this only keeps the console from asking for what it would be refused. Supabase Auth ends a person's one-step sessions on each
 *          check; with every session two-step, "Verify it's you" never signs them out elsewhere.
 *          An account with no factor keeps the plain one-step sign-in.
 *
 *          It asks for the 6-digit code (TwoStepCodePrompt) for an authenticator app. A passkey is
 *          asked only when the account has one and this server offers passkeys
 *          (`status.passkeys`; hosted Supabase does not). The person-proof status is read only
 *          for a passkey, so the common case makes no API call; when that read fails, the app's
 *          code is still asked. Signing out is the only other way on.
 *
 *          Never before sign-in, and never on the password-recovery or email-link pages: a
 *          recovery link signs in one-step, and the reset page must stay reachable.
 *
 *          The check has a time limit (CHECK_LIMIT_MS). If Supabase Auth has not answered by then,
 *          it counts as a failed check: the page mounts and the API decides, so a stalled auth
 *          read never leaves everyone on "Loading…". After SLOW_AFTER_MS the wait says so.
 *          Every verified authenticator app is tried, not only the first.
 */
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { useLocation } from 'react-router-dom'
import { Modal } from '../Modal'
import { Btn } from '../ui'
import { useAuth } from '../../lib/auth'
import { useOnlineStatus } from '../../lib/onlineStatus'
import { supabase } from '../../lib/supabase'
import { readPersonProofStatus, verifyItsYou, type PersonFactor } from '../../lib/personProof'
import { TwoStepCodePrompt } from './TwoStepSetup'

/** How long the check may take before the page mounts anyway, and when the wait shows a line. */
const CHECK_LIMIT_MS = 5_000
const SLOW_AFTER_MS = 1_000

/** Pages that open from an email link, where the second step is never asked. */
const EMAIL_LINK_PATHS: ReadonlySet<string> = new Set(['/reset-password', '/auth/confirm'])

export function onEmailLinkPage(pathname: string): boolean {
  return EMAIL_LINK_PATHS.has(pathname) || pathname.startsWith('/email/')
}

/** The factor to ask for, or null when this session needs no second step (or has nothing to ask with). */
async function signInStepNeeded(): Promise<StepFactor | null> {
  const aal = await supabase.auth.mfa.getAuthenticatorAssuranceLevel()
  if (aal.error || aal.data?.currentLevel !== 'aal1' || aal.data?.nextLevel !== 'aal2') return null
  const { data, error } = await supabase.auth.mfa.listFactors()
  if (error) return null
  // listFactors' totp and webauthn lists hold verified factors only.
  const apps = (data?.totp ?? []).map((f) => f.id)
  const key = data?.webauthn?.[0] ?? null
  if (key) {
    const status = await readPersonProofStatus().catch(() => null)
    if (status?.ok && status.status.passkeys) return { id: key.id, type: 'webauthn' }
  }
  return apps.length > 0 ? { id: apps[0]!, type: 'totp', appIds: apps } : null
}

/** For an authenticator app, `appIds` holds every verified one: a code from any of them is accepted. */
type StepFactor = Pick<PersonFactor, 'id' | 'type'> & { appIds?: readonly string[] }

/** The check, or a rejection once `ms` has passed, whichever comes first. */
function withinLimit<T>(check: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('second-step check took too long')), ms)
  })
  return Promise.race([check, limit]).finally(() => clearTimeout(timer))
}

/** 'checking' until this session's level is known; 'needed' while the step is owed; else 'clear'. */
type StepState = 'checking' | 'needed' | 'clear'
const StepContext = createContext<{ state: StepState; slow: boolean }>({ state: 'clear', slow: false })

/**
 * Signed-in pages go inside: nothing mounts, and so nothing is read, until the second step is done or
 * known not to be needed. Must be inside SignInSecondStepHost.
 */
export function SecondStepGate({ children, fallback = null }: { children: ReactNode; fallback?: ReactNode }) {
  const { state, slow } = useContext(StepContext)
  if (state === 'clear') return <>{children}</>
  if (state === 'needed') return null
  return (
    <>
      {fallback}
      {slow ? (
        <p className="py-2 text-center text-xs text-fg-secondary" role="status" data-testid="second-step-slow">
          Checking how you signed in…
        </p>
      ) : null}
    </>
  )
}

export function SignInSecondStepHost({ children }: { children?: ReactNode }) {
  const { user, signOut, isPasswordRecovery } = useAuth()
  const { pathname } = useLocation()
  const { online } = useOnlineStatus()
  // The answer and the person it is about, so a new sign-in is 'checking' in its very first render.
  const [answer, setAnswer] = useState<{ userId: string; factor: StepFactor | null } | null>(null)
  const [slowFor, setSlowFor] = useState<string | null>(null)

  // Keyed on the user's id: a new user object for the same person must not ask again.
  const userId = user?.id ?? null
  const skip = !userId || isPasswordRecovery || onEmailLinkPage(pathname)
  useEffect(() => {
    if (skip || !userId) {
      setAnswer(null)
      return
    }
    // Without a network nobody can be asked, and the page can only show what this session read before.
    if (!online) {
      setAnswer((a) => (a?.userId === userId ? a : { userId, factor: null }))
      return
    }
    let cancelled = false
    const slowTimer = setTimeout(() => !cancelled && setSlowFor(userId), SLOW_AFTER_MS)
    // A failed or stalled read asks for nothing here: the API still refuses the session, and
    // TwoStepRequiredHost then asks, so a person is never stuck on an empty page.
    void withinLimit(signInStepNeeded(), CHECK_LIMIT_MS).then(
      (factor) => !cancelled && setAnswer({ userId, factor }),
      () => !cancelled && setAnswer({ userId, factor: null }),
    )
    return () => {
      cancelled = true
      clearTimeout(slowTimer)
    }
  }, [userId, skip, online])

  const current = !skip && answer?.userId === userId ? answer : null
  const factor = current?.factor ?? null
  const state: StepState = skip ? 'clear' : !current ? 'checking' : factor ? 'needed' : 'clear'
  return (
    <StepContext.Provider value={{ state, slow: state === 'checking' && slowFor === userId }}>
      {children}
      {factor ? <StepDialog factor={factor} signOut={signOut} /> : null}
    </StepContext.Provider>
  )
}

function StepDialog({ factor, signOut }: { factor: StepFactor; signOut: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // The whole page again, so every read runs with the two-step session.
  const done = () => window.location.reload()
  const passkey = async () => {
    setBusy(true)
    setError(null)
    const out = await verifyItsYou(factor)
    setBusy(false)
    if (out.ok) done()
    else setError(out.error)
  }

  return (
    <Modal
      open
      // mushi-mushi-allowlist: an account with a second step finishes signing in with it, so this cannot be closed; Sign out is the only other way on
      onClose={() => {}}
      dismissible={false}
      hideCloseButton
      size="sm"
      title="Verify it's you to continue"
      footer={
        <Btn kind="destructive" glyph="stop" variant="ghost" size="sm" onClick={() => void signOut()}>
          Sign out
        </Btn>
      }
    >
      <div className="space-y-2" data-testid="sign-in-second-step">
        <p className="text-xs text-fg-secondary">
          Your account has {factor.type === 'webauthn' ? 'a passkey' : 'an authenticator app'}, so Mushi Mushi asks for it after you sign in.
        </p>
        {factor.type === 'webauthn' ? (
          <Btn data-primary kind="save" glyph="key" size="sm" loading={busy} onClick={() => void passkey()} data-testid="sign-in-second-step-passkey">
            Verify with your passkey
          </Btn>
        ) : (
          <TwoStepCodePrompt factorId={factor.appIds ?? factor.id} onDone={done} />
        )}
        {error ? (
          <p className="text-xs text-danger" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  )
}
