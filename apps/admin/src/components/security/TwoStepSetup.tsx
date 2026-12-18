/**
 * FILE: apps/admin/src/components/security/TwoStepSetup.tsx
 * PURPOSE: The two flows of two-step sign-in (ADR 0093), shared by Settings
 *          and the "your team requires it" dialog:
 *            - TwoStepEnrol: scan a QR code, type the first code.
 *            - TwoStepCodePrompt: type the code from the app already set up.
 *          Both end with the session at aal2 and call onDone.
 */
import { useEffect, useState } from 'react'
import { SecretArea } from '../ui/SecretArea'
import { Btn, Input } from '../ui'
import { startEnrolment, verifyCode, type Enrolment } from '../../lib/mfa'

function CodeForm({
  factorId,
  submitLabel,
  onDone,
}: {
  factorId: string | readonly string[]
  submitLabel: string
  onDone: () => void
}) {
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={async (e) => {
        e.preventDefault()
        setBusy(true)
        const res = await verifyCode(factorId, code)
        setBusy(false)
        if (!res.ok) {
          setError(res.error)
          return
        }
        setError(null)
        onDone()
      }}
    >
      <Input
        label="6-digit code"
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={7}
        value={code}
        onChange={(e) => setCode(e.target.value)}
      />
      <Btn kind="save" type="submit" loading={busy} disabled={busy || code.replace(/\s+/g, '').length !== 6}>
        {submitLabel}
      </Btn>
      {error && (
        <p role="alert" className="basis-full text-2xs text-danger">
          {error}
        </p>
      )}
    </form>
  )
}

export function TwoStepEnrol({ onDone }: { onDone: () => void }) {
  const [enrolment, setEnrolment] = useState<Enrolment | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    void startEnrolment().then((res) => {
      if (!live) return
      if (res.ok) setEnrolment(res.enrolment)
      else setError(res.error)
    })
    return () => {
      live = false
    }
  }, [])
  if (error) return <p role="alert" className="text-xs text-danger">{error}</p>
  if (!enrolment) return <p className="text-xs text-fg-muted">Getting your code ready…</p>
  return (
    <div className="space-y-3" data-testid="two-step-enrol">
      <ol className="list-decimal space-y-1 pl-4 text-xs text-fg-secondary">
        <li>Open an authenticator app on your phone (1Password, Google Authenticator, Authy and others work).</li>
        <li>Scan this code, or type the key by hand.</li>
        <li>Enter the 6-digit code the app shows.</li>
      </ol>
      <SecretArea className="flex flex-wrap items-center gap-3">
        <img src={enrolment.qrCode} alt="QR code for your authenticator app" className="h-40 w-40 rounded bg-white p-2" />
        <code className="break-all font-mono text-2xs text-fg-secondary">{enrolment.secret}</code>
      </SecretArea>
      <CodeForm factorId={enrolment.factorId} submitLabel="Turn on" onDone={onDone} />
    </div>
  )
}

/** `factorId` may list every verified app: a code from any of them is accepted. */
export function TwoStepCodePrompt({ factorId, onDone }: { factorId: string | readonly string[]; onDone: () => void }) {
  return (
    <div className="space-y-2" data-testid="two-step-code">
      <p className="text-xs text-fg-secondary">Enter the code from your authenticator app.</p>
      <CodeForm factorId={factorId} submitLabel="Continue" onDone={onDone} />
    </div>
  )
}
