/**
 * FILE: apps/admin/src/components/security/TwoStepRequiredHost.tsx
 * PURPOSE: Root-mounted. When the API refuses a one-step session (403
 *          MFA_REQUIRED, ADR 0093: the person has a second step, or their team
 *          requires one), this asks for the code, or sets up the app first when
 *          they have none, then reloads the
 *          page so every read runs again with the two-step session. Signing
 *          out is the only other way on. A person whose only second step is a
 *          passkey (R4-2) verifies with it: they could not add an app first.
 *          Never on an email-link page: the reset page asks for the code itself.
 */
import { useEffect, useState } from 'react'
import { verifyItsYou } from '../../lib/personProof'
import { Modal } from '../Modal'
import { Btn } from '../ui'
import { MFA_REQUIRED_EVENT, readTwoStepStatus, TWO_STEP_READ_FAILED, type TwoStepStatus } from '../../lib/mfa'
import { useAuth } from '../../lib/auth'
import { useLocation } from 'react-router-dom'
import { onEmailLinkPage } from './SignInSecondStepHost'
import { TwoStepCodePrompt, TwoStepEnrol } from './TwoStepSetup'

export function TwoStepRequiredHost() {
  const [status, setStatus] = useState<TwoStepStatus | null>(null)
  const [open, setOpen] = useState(false)
  const [readFailed, setReadFailed] = useState(false)
  const { signOut } = useAuth()
  const { pathname } = useLocation()

  useEffect(() => {
    function handler() {
      setOpen(true)
      setReadFailed(false)
      void readTwoStepStatus().then(setStatus, () => setReadFailed(true))
    }
    window.addEventListener(MFA_REQUIRED_EVENT, handler)
    return () => window.removeEventListener(MFA_REQUIRED_EVENT, handler)
  }, [])

  if (!open || onEmailLinkPage(pathname)) return null

  const done = () => {
    setOpen(false)
    window.location.reload()
  }

  return (
    <Modal
      open
      // mushi-mushi-allowlist: this session needs its second step, so this cannot be closed; Sign out is the only other way on
      onClose={() => {}}
      dismissible={false}
      hideCloseButton
      size="sm"
      title={!status || status.enrolled || status.passkeyFactorId ? "Verify it's you to continue" : 'Your team requires two-step sign-in'}
      footer={
        <Btn kind="destructive" glyph="stop" variant="ghost" size="sm" onClick={() => {
            setOpen(false)
            // Still signed in: the step is still owed.
            void signOut().then((out) => out || setOpen(true))
          }}>
          Sign out
        </Btn>
      }
    >
      <div data-testid="two-step-required">
        {readFailed ? (
          <p className="text-xs text-fg-muted">{TWO_STEP_READ_FAILED}</p>
        ) : !status ? (
          <p className="text-xs text-fg-muted">Checking your account…</p>
        ) : status.enrolled && status.factorId ? (
          <TwoStepCodePrompt factorId={status.factorIds} onDone={done} />
        ) : status.passkeyFactorId ? (
          <PasskeyStep factorId={status.passkeyFactorId} onDone={done} />
        ) : (
          <div className="space-y-2">
            <p className="text-xs text-fg-secondary">Set up an authenticator app to keep using this team.</p>
            <TwoStepEnrol onDone={done} />
          </div>
        )}
      </div>
    </Modal>
  )
}

/** The second step with a passkey: the check lifts the session to two-step. */
function PasskeyStep({ factorId, onDone }: { factorId: string; onDone: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const verify = async () => {
    setBusy(true)
    setError(null)
    const out = await verifyItsYou({ id: factorId, type: 'webauthn' })
    setBusy(false)
    if (out.ok) onDone()
    else setError(out.error)
  }
  return (
    <div className="space-y-2" data-testid="two-step-passkey">
      <p className="text-xs text-fg-secondary">Verify with your passkey to continue.</p>
      <Btn data-primary kind="save" glyph="key" size="sm" loading={busy} onClick={() => void verify()}>
        Verify with your passkey
      </Btn>
      {error ? (
        <p className="text-xs text-danger" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  )
}
