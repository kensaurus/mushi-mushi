/**
 * FILE: apps/admin/src/components/security/VerifyItsYouDialog.tsx
 * PURPOSE: "Verify it's you" (review r4 R4-2; the lead's decision, on the owner's delegation,
 *          2026-12-10). Before a decision counts as a person's, this dialog lists every item the
 *          one check covers, then asks for the 6-digit code from an authenticator app (or a
 *          passkey, only where this server offers passkeys: `status.passkeys`; hosted Supabase
 *          does not). An agent driving the owner's signed-in browser cannot pass it. With nothing
 *          to verify with, it leads with "Add an authenticator app" here (TwoStepEnrol); the new
 *          app counts once confirmed from Mushi Mushi's email, or after 24 hours, never at once.
 *
 *          A gate (a held fix's "fine", Merge anyway, a high-risk merge or approval, a pull request
 *          that folds a high-risk fix) has no way past it. Anything else offers "Save without
 *          verifying": saved, but never counted as the person's.
 *
 *          An AI agent's own account (`status.agent`; the owner's decision, 2026-12-10) is told a
 *          person decides this, with no prompt: a gate has no way on, anything else offers "Save
 *          as the agent" (sent without proof, recorded as the agent's).
 *
 *          `useVerifyItsYou()` gives a call site `ask(request)`, a promise of the answer, and the
 *          dialog element to render. lib/personProof.ts `withPersonProof` runs the request after it.
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Modal } from '../Modal'
import { Btn, Input } from '../ui'
import { LINK_ACCENT } from '../../lib/chipTone'
import { Link } from 'react-router-dom'
import { syncAccessToken } from '../../lib/supabase'
import { TwoStepEnrol } from './TwoStepSetup'
import {
  factorCountsFrom,
  passkeysOn,
  pickProofFactor,
  readPersonProofStatus,
  verifyItsYou,
  type AskForProof,
  type PersonProofStatus,
  type ProofAnswer,
  type ProofAsk,
} from '../../lib/personProof'
import { HelpNote } from '../ui/HelpNote'

/** Items listed in the dialog before it scrolls. */
const ITEMS_SHOWN_MAX = 50

const SECURITY_SETTINGS_PATH = '/settings?tab=security'

interface Props {
  request: ProofAsk
  onDone: (answer: ProofAnswer) => void
}

/** @internal Exported for tests; call sites use useVerifyItsYou. */
export function VerifyItsYouDialog({ request, onDone }: Props) {
  const [status, setStatus] = useState<PersonProofStatus | null>(null)
  const [readError, setReadError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [code, setCode] = useState('')
  const [adding, setAdding] = useState(false)
  const [added, setAdded] = useState(false)
  const finished = useRef(false)

  const load = useCallback(async () => {
    setReadError(null)
    const res = await readPersonProofStatus()
    if (res.ok) setStatus(res.status)
    else setReadError(res.error)
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const done = (answer: ProofAnswer) => {
    if (finished.current) return
    finished.current = true
    onDone(answer)
  }

  const passkeys = passkeysOn(status)
  const agent = status?.agent === true
  const factor = status && !agent ? pickProofFactor(status.factors, passkeys) : null
  // A new factor that will count: a passkey only where passkeys are on offer.
  const pendingFirst = status && !agent && !factor ? status.pending.find((f) => passkeys || f.type === 'totp') ?? null : null
  const countsFrom = pendingFirst ? factorCountsFrom(pendingFirst) : null

  // The app is added: the session holds the new token, and reading the status again sends the
  // email that lets it count. It never counts as a check here.
  const appAdded = async () => {
    setAdding(false)
    setAdded(true)
    await syncAccessToken()
    await load()
  }

  const verify = async () => {
    if (!factor || busy) return
    setBusy(true)
    setError(null)
    const out = await verifyItsYou(factor, factor.type === 'totp' ? code : undefined)
    setBusy(false)
    if (out.ok) done('verified')
    else setError(out.error)
  }

  const footer = (
    <>
      <Btn kind="quiet" variant="ghost" size="sm" disabled={busy} onClick={() => done('cancelled')} data-testid="verify-its-you-cancel">
        Cancel
      </Btn>
      {request.gate ? null : agent ? (
        <Btn kind="save" variant="ghost" size="sm" disabled={busy} onClick={() => done('unverified')} data-testid="verify-its-you-save-as-agent">
          Save as the agent
        </Btn>
      ) : (
        <Btn kind="save" variant="ghost" size="sm" disabled={busy} onClick={() => done('unverified')} data-testid="verify-its-you-skip">
          Save without verifying
        </Btn>
      )}
      {factor ? (
        <Btn
          data-primary
          kind="save"
          glyph="key"
          size="sm"
          loading={busy}
          disabled={busy || (factor.type === 'totp' && code.replace(/\s+/g, '').length !== 6)}
          onClick={() => void verify()}
          data-testid="verify-its-you-go"
        >
          {factor.type === 'webauthn' ? 'Verify with your passkey' : 'Verify'}
        </Btn>
      ) : null}
    </>
  )

  return (
    <Modal open onClose={() => done('cancelled')} title={request.title} size="sm" dismissible={!busy} footer={footer}>
      <div className="flex flex-col gap-2 text-xs" data-testid="verify-its-you">
        <div>
          <p className="text-fg-secondary">
            {request.items.length === 1 ? 'This check covers:' : `This check covers all ${request.items.length}:`}
          </p>
          <ul className="mt-1 max-h-40 list-disc overflow-y-auto pl-4 text-fg" data-testid="verify-its-you-items">
            {request.items.slice(0, ITEMS_SHOWN_MAX).map((item, i) => (
              <li key={`${i}:${item}`}>{item}</li>
            ))}
          </ul>
        </div>
        {request.message ? (
          <p className="font-medium text-fg" role="status" data-testid="verify-its-you-message">
            {request.message}
          </p>
        ) : null}
        {agent ? null : <p className="text-fg-secondary">Mushi Mushi asks so an agent using your browser cannot decide for you.</p>}

        {readError ? (
          <p className="text-danger" role="alert" data-testid="verify-its-you-read-error">
            {readError}{' '}
            <Btn kind="quiet" variant="link" size="sm" onClick={() => void load()}>
              Try again
            </Btn>
          </p>
        ) : !status ? (
          <p className="text-fg-muted" role="status">
            Checking your account…
          </p>
        ) : agent ? (
          <p className="font-medium text-fg" data-testid="verify-its-you-agent">
            This account is an agent's. A person decides this.
          </p>
        ) : factor ? (
          factor.type === 'totp' ? (
            <Input
              label="Use the 6-digit code from your authenticator app"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={7}
              value={code}
              onChange={(e) => setCode(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void verify()
              }}
              data-autofocus
              data-testid="verify-its-you-code"
            />
          ) : null
        ) : pendingFirst ? (
          // Text walls round 3 regression: the step (confirm from the email) stays on screen as one line.
          <div className="flex items-start gap-1.5 text-sm text-fg-secondary" data-testid="verify-its-you-pending">
            <span>
              {added ? 'Added. ' : ''}Confirm it from the email Mushi Mushi sent you, or wait 24 hours.
            </span>
            <HelpNote label="When it counts">
              Your {pendingFirst.type === 'webauthn' ? 'passkey' : 'authenticator app'} is new. It counts 24 hours after Mushi Mushi emailed you about it, or as soon as you confirm it from that email.
              {countsFrom ? ` It counts from ${countsFrom.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}.` : ''}
            </HelpNote>
          </div>
        ) : adding ? (
          <div className="space-y-2" data-testid="verify-its-you-enrol">
            <TwoStepEnrol onDone={() => void appAdded()} />
            <Btn kind="quiet" variant="link" size="sm" onClick={() => setAdding(false)}>
              Not now
            </Btn>
          </div>
        ) : (
          <div className="space-y-1.5" data-testid="verify-its-you-no-factor">
            {/* Text walls round 3 regression: a required step, back on screen as one line. */}
            <div className="flex items-start gap-1.5 text-sm text-fg-secondary">
              <span>Add an authenticator app to {request.action}. Then confirm it from the email.</span>
              <HelpNote label="When it counts">It counts once you confirm it from the email Mushi Mushi sends, or after 24 hours.</HelpNote>
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <Btn data-primary kind="save" glyph="key" size="sm" onClick={() => setAdding(true)} data-testid="verify-its-you-add-app">
                Add an authenticator app
              </Btn>
              <Link to={SECURITY_SETTINGS_PATH} className={LINK_ACCENT} onClick={() => done('cancelled')} data-testid="verify-its-you-settings">
                {passkeys ? 'Add a passkey in Settings › Security' : 'Open Settings › Security'}
              </Link>
            </div>
          </div>
        )}

        {error ? (
          <p className="text-danger" role="alert" data-testid="verify-its-you-error">
            {error}
          </p>
        ) : null}
        {request.gate ? null : agent ? (
          <p className="text-fg-muted">Save as the agent: it is saved as the agent's decision, not a person's.</p>
        ) : (
          <p className="text-fg-muted">Save without verifying: it is saved, but not counted as yours.</p>
        )}
      </div>
    </Modal>
  )
}

/**
 * The dialog as a promise: `ask(request)` opens it and resolves with the person's answer.
 * Render `dialog` once, outside anything that closes while the dialog is open.
 */
export function useVerifyItsYou(): { ask: AskForProof; dialog: ReactNode } {
  const [pending, setPending] = useState<{ request: ProofAsk; resolve: (a: ProofAnswer) => void; key: number } | null>(null)
  const counter = useRef(0)
  const ask = useCallback<AskForProof>(
    (request) =>
      new Promise<ProofAnswer>((resolve) => {
        counter.current += 1
        setPending((prev) => {
          // A second ask while one is open: the first is cancelled, never left hanging.
          prev?.resolve('cancelled')
          return { request, resolve, key: counter.current }
        })
      }),
    [],
  )
  const dialog = pending ? (
    <VerifyItsYouDialog
      key={pending.key}
      request={pending.request}
      onDone={(answer) => {
        pending.resolve(answer)
        setPending(null)
      }}
    />
  ) : null
  return { ask, dialog }
}

/** True when a click landed inside a modal dialog (so a popover underneath does not close). */
export function inModalDialog(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('[aria-modal="true"]') !== null
}
