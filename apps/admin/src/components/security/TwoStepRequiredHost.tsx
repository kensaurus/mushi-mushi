/**
 * FILE: apps/admin/src/components/security/TwoStepRequiredHost.tsx
 * PURPOSE: Root-mounted. When the API refuses a one-step session because the
 *          team requires two-step sign-in (403 MFA_REQUIRED, ADR 0093), this
 *          asks for the code, or sets up the app first, then reloads the
 *          page so every read runs again with the two-step session. Signing
 *          out is the only other way on.
 */
import { useEffect, useState } from 'react'
import { Modal } from '../Modal'
import { Btn } from '../ui'
import { MFA_REQUIRED_EVENT, readTwoStepStatus, TWO_STEP_READ_FAILED, type TwoStepStatus } from '../../lib/mfa'
import { useAuth } from '../../lib/auth'
import { TwoStepCodePrompt, TwoStepEnrol } from './TwoStepSetup'

export function TwoStepRequiredHost() {
  const [status, setStatus] = useState<TwoStepStatus | null>(null)
  const [open, setOpen] = useState(false)
  const [readFailed, setReadFailed] = useState(false)
  const { signOut } = useAuth()

  useEffect(() => {
    function handler() {
      setOpen(true)
      setReadFailed(false)
      void readTwoStepStatus().then(setStatus, () => setReadFailed(true))
    }
    window.addEventListener(MFA_REQUIRED_EVENT, handler)
    return () => window.removeEventListener(MFA_REQUIRED_EVENT, handler)
  }, [])

  if (!open) return null

  const done = () => {
    setOpen(false)
    window.location.reload()
  }

  return (
    <Modal
      open
      // mushi-mushi-allowlist: the team requires two-step sign-in, so this cannot be closed; Sign out is the only other way on
      onClose={() => {}}
      dismissible={false}
      hideCloseButton
      size="sm"
      title="Your team requires two-step sign-in"
      footer={
        <Btn kind="destructive" glyph="stop" variant="ghost" size="sm" onClick={() => {
            setOpen(false)
            void signOut()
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
          <TwoStepCodePrompt factorId={status.factorId} onDone={done} />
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
