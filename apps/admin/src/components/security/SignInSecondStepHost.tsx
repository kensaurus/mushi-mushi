/**
 * FILE: apps/admin/src/components/security/SignInSecondStepHost.tsx
 * PURPOSE: "Ask for my passkey right after I sign in" (R4-2; the person's own setting, default off,
 *          `require_mfa_at_sign_in`). When it is on and this session has not passed its second step
 *          yet, the console asks for the passkey (or the authenticator code) before showing pages, so
 *          every session is two-step. Supabase Auth ends a person's one-step sessions on each check;
 *          with every session two-step, "Verify it's you" never signs them out elsewhere. Signing out
 *          is the only other way on.
 */
import { useEffect, useState } from 'react'
import { Modal } from '../Modal'
import { Btn } from '../ui'
import { useAuth } from '../../lib/auth'
import { supabase } from '../../lib/supabase'
import { readPersonProofStatus, verifyItsYou, type PersonFactor } from '../../lib/personProof'
import { TwoStepCodePrompt } from './TwoStepSetup'

/** What the host needs: the setting, the factor to ask for, and whether this session still needs it. */
export async function signInStepNeeded(): Promise<Pick<PersonFactor, 'id' | 'type'> | null> {
  const [status, aal] = await Promise.all([readPersonProofStatus(), supabase.auth.mfa.getAuthenticatorAssuranceLevel()])
  if (!status.ok || !status.status.requireMfaAtSignIn) return null
  if (aal.error || aal.data?.currentLevel !== 'aal1' || aal.data?.nextLevel !== 'aal2') return null
  // Any verified factor will do at sign-in (counting as proof of a decision is a separate question).
  const f = status.status.factors.find((x) => x.type === 'webauthn') ?? status.status.factors.find((x) => x.type === 'totp')
  return f ? { id: f.id, type: f.type } : null
}

export function SignInSecondStepHost() {
  const { user, signOut } = useAuth()
  const [factor, setFactor] = useState<Pick<PersonFactor, 'id' | 'type'> | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Keyed on the user's id: a new user object for the same person must not ask again.
  const userId = user?.id ?? null
  useEffect(() => {
    if (!userId) {
      setFactor(null)
      return
    }
    let cancelled = false
    // A failed read asks for nothing: the setting only adds a step, it never locks a person out.
    void signInStepNeeded().then((f) => !cancelled && setFactor(f), () => !cancelled && setFactor(null))
    return () => {
      cancelled = true
    }
  }, [userId])

  if (!factor) return null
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
      // mushi-mushi-allowlist: the person asked to be asked for the passkey at sign-in, so this cannot be closed; Sign out is the only other way on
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
        <p className="text-xs text-fg-secondary">You asked Mushi Mushi to check it is you right after you sign in.</p>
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
