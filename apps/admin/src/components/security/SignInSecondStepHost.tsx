/**
 * FILE: apps/admin/src/components/security/SignInSecondStepHost.tsx
 * PURPOSE: The second step right after sign-in (R4-2). Asking for it is the behaviour, not a
 *          setting (the owner's decision, 2026-12-10): whenever this session is one-step (aal1)
 *          and Supabase Auth says the account can be two-step (nextLevel aal2, so it has a
 *          verified authenticator app or passkey), the console asks before showing pages, so
 *          every session is two-step. Supabase Auth ends a person's one-step sessions on each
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
 */
import { useEffect, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { Modal } from '../Modal'
import { Btn } from '../ui'
import { useAuth } from '../../lib/auth'
import { supabase } from '../../lib/supabase'
import { readPersonProofStatus, verifyItsYou, type PersonFactor } from '../../lib/personProof'
import { TwoStepCodePrompt } from './TwoStepSetup'

/** Pages that open from an email link, where the second step is never asked. */
const EMAIL_LINK_PATHS: ReadonlySet<string> = new Set(['/reset-password', '/auth/confirm'])

function onEmailLinkPage(pathname: string): boolean {
  return EMAIL_LINK_PATHS.has(pathname) || pathname.startsWith('/email/')
}

/** The factor to ask for, or null when this session needs no second step (or has nothing to ask with). */
async function signInStepNeeded(): Promise<Pick<PersonFactor, 'id' | 'type'> | null> {
  const aal = await supabase.auth.mfa.getAuthenticatorAssuranceLevel()
  if (aal.error || aal.data?.currentLevel !== 'aal1' || aal.data?.nextLevel !== 'aal2') return null
  const { data, error } = await supabase.auth.mfa.listFactors()
  if (error) return null
  // listFactors' totp and webauthn lists hold verified factors only.
  const app = data?.totp?.[0] ?? null
  const key = data?.webauthn?.[0] ?? null
  if (key) {
    const status = await readPersonProofStatus().catch(() => null)
    if (status?.ok && status.status.passkeys) return { id: key.id, type: 'webauthn' }
  }
  return app ? { id: app.id, type: 'totp' } : null
}

export function SignInSecondStepHost() {
  const { user, signOut, isPasswordRecovery } = useAuth()
  const { pathname } = useLocation()
  const [factor, setFactor] = useState<Pick<PersonFactor, 'id' | 'type'> | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Keyed on the user's id: a new user object for the same person must not ask again.
  const userId = user?.id ?? null
  const skip = !userId || isPasswordRecovery || onEmailLinkPage(pathname)
  useEffect(() => {
    if (skip) {
      setFactor(null)
      return
    }
    let cancelled = false
    // A failed read asks for nothing: the step never locks a person out.
    void signInStepNeeded().then((f) => !cancelled && setFactor(f), () => !cancelled && setFactor(null))
    return () => {
      cancelled = true
    }
  }, [userId, skip])

  if (!factor || skip) return null
  const done = () => {
    setFactor(null)
    window.location.reload()
  }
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
        <Btn kind="destructive" glyph="stop" variant="ghost" size="sm" onClick={() => {
            setFactor(null)
            void signOut()
          }}>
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
          <TwoStepCodePrompt factorId={factor.id} onDone={done} />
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
