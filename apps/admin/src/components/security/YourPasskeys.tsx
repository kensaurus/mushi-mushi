/**
 * FILE: apps/admin/src/components/security/YourPasskeys.tsx
 * PURPOSE: Settings › Security, "Your passkeys" (review r4 R4-2; the lead's decision, on the
 *          owner's delegation, 2026-12-10). Account-level, so it shows with or without an app.
 *          The passkeys and authenticator apps that prove a decision is the person's, whether each
 *          counts yet, "Add a passkey", and a notice for a new one: "If it was not you, remove it".
 *          A new one counts 24 hours after Mushi Mushi emailed about it, or once confirmed from
 *          that email: the link lands here with `?confirm-factor=<token>`, which is sent once and
 *          then taken out of the address.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Btn, Checkbox } from '../ui'
import { useVerifyItsYou } from './VerifyItsYouDialog'
import {
  addPasskey,
  confirmFactor,
  factorAddedWords,
  factorLabel,
  factorStateWords,
  isFactorConfirmToken,
  readPersonProofStatus,
  removeFactor,
  setRequireMfaAtSignIn,
  withPersonProof,
  type PersonProofStatus,
} from '../../lib/personProof'

export function YourPasskeys() {
  const [params, setParams] = useSearchParams()
  const [status, setStatus] = useState<PersonProofStatus | null>(null)
  const [readError, setReadError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [message, setMessage] = useState<{ text: string; tone: 'ok' | 'danger' } | null>(null)
  const confirmSent = useRef(false)
  const proof = useVerifyItsYou()

  const load = useCallback(async () => {
    setReadError(null)
    const res = await readPersonProofStatus()
    if (res.ok) setStatus(res.status)
    else setReadError(res.error)
  }, [])

  // The emailed link: confirm once (React runs effects twice in development), then drop the token
  // from the address so a reload or a shared link does not send it again.
  const confirmToken = params.get('confirm-factor')
  useEffect(() => {
    if (confirmToken === null || confirmSent.current) return
    confirmSent.current = true
    const next = new URLSearchParams(params)
    next.delete('confirm-factor')
    next.set('tab', 'security')
    setParams(next, { replace: true })
    if (!isFactorConfirmToken(confirmToken)) {
      setMessage({ text: 'That link is not complete. Open it again from the email.', tone: 'danger' })
      void load()
      return
    }
    void confirmFactor(confirmToken).then((res) => {
      setMessage(res.ok ? { text: 'Confirmed. Your new passkey counts as you now.', tone: 'ok' } : { text: res.error, tone: 'danger' })
      void load()
    })
  }, [confirmToken, params, setParams, load])

  useEffect(() => {
    if (confirmToken === null) void load()
  }, [confirmToken, load])

  const add = async () => {
    setBusy('add')
    setMessage(null)
    const res = await addPasskey()
    setBusy(null)
    setMessage(
      res.ok
        ? { text: 'Passkey added. It counts 24 hours after Mushi Mushi emails you about it, or as soon as you confirm it from that email.', tone: 'ok' }
        : { text: res.error, tone: 'danger' },
    )
    void load()
  }

  // "Ask for my passkey right after I sign in": on needs a factor; off needs a fresh check (the server
  // answers PERSON_PROOF_REQUIRED and the dialog asks then).
  const setAtSignIn = async (on: boolean) => {
    setBusy('sign-in')
    setMessage(null)
    const res = await withPersonProof(
      proof.ask,
      { title: "Verify it's you: stop asking at sign-in", action: 'turn this off', items: ['Stop asking for your passkey right after sign-in'], gate: true },
      (p) => setRequireMfaAtSignIn(on, p),
      { upfront: false },
    )
    setBusy(null)
    if (res && !res.ok) setMessage({ text: res.error?.message ?? 'It was not saved. Try again.', tone: 'danger' })
    else if (res) setMessage({ text: on ? 'Saved. Mushi Mushi asks for your passkey right after you sign in.' : 'Saved. Mushi Mushi no longer asks at sign-in.', tone: 'ok' })
    void load()
  }

  const remove = async (factorId: string) => {
    setBusy(factorId)
    setMessage(null)
    const res = await removeFactor(factorId)
    setBusy(null)
    setMessage(res.ok ? { text: 'Removed.', tone: 'ok' } : { text: res.error, tone: 'danger' })
    void load()
  }

  return (
    <section aria-label="Your passkeys" className="layout-section" data-testid="your-passkeys">
      <div className="mb-1 flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 className="text-sm font-semibold text-fg">Your passkeys</h2>
        <span className="min-w-0 flex-1 text-xs text-fg-secondary">
          A decision counts as yours only after a passkey check in this browser, so an agent using your browser cannot decide for you.
        </span>
        <Btn kind="save" glyph="key" size="sm" variant="ghost" loading={busy === 'add'} disabled={busy !== null} onClick={() => void add()} data-testid="your-passkeys-add">
          Add a passkey
        </Btn>
      </div>
      {message ? (
        <p className={`text-xs ${message.tone === 'danger' ? 'text-danger' : 'text-fg'}`} role={message.tone === 'danger' ? 'alert' : 'status'} data-testid="your-passkeys-message">
          {message.text}
        </p>
      ) : null}
      {status?.pending.map((f) => (
        <p key={`notice:${f.id}`} className="text-xs font-medium text-danger" data-testid="your-passkeys-notice">
          A new {f.type === 'webauthn' ? 'passkey' : 'authenticator app'} was added on {factorAddedWords(f.createdAt)}. If it was not you, remove it.
        </p>
      ))}
      {readError ? (
        <p className="text-xs text-danger" role="alert">
          {readError}{' '}
          <Btn kind="quiet" variant="link" size="sm" onClick={() => void load()}>
            Try again
          </Btn>
        </p>
      ) : !status ? (
        <p className="text-xs text-fg-muted" role="status">
          Loading your passkeys…
        </p>
      ) : status.factors.length === 0 ? (
        <p className="text-xs text-fg-secondary" data-testid="your-passkeys-empty">
          {'No passkey yet. Without one, "I read it: fine" on a held fix and Merge anyway are turned off for you.'}
        </p>
      ) : (
        <ul className="divide-y divide-rule-subtle" data-testid="your-passkeys-list">
          {status.factors.map((f) => (
            <li key={f.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1 text-xs" data-testid="your-passkeys-row" data-counts={f.counts ? 'yes' : 'no'}>
              <span className="min-w-0 flex-1 font-medium text-fg">{factorLabel(f)}</span>
              <span className="text-fg-secondary">Added {factorAddedWords(f.createdAt)}</span>
              <span className={f.counts ? 'font-medium text-ok' : 'font-medium text-warn'}>{factorStateWords(f)}</span>
              <Btn kind="destructive" glyph="bin" size="sm" variant="ghost" loading={busy === f.id} disabled={busy !== null} onClick={() => void remove(f.id)}>
                Remove
              </Btn>
            </li>
          ))}
        </ul>
      )}
      {status && status.factors.length > 0 ? (
        <div className="mt-1 text-xs" data-testid="your-passkeys-at-sign-in">
          <Checkbox
            label="Ask for my passkey right after I sign in"
            checked={status.requireMfaAtSignIn}
            disabled={busy !== null}
            onChange={(on) => void setAtSignIn(on)}
          />
          <p className="text-fg-secondary">
            Every session then starts verified, so a check here never signs you out on your other devices.
          </p>
        </div>
      ) : null}
      {proof.dialog}
    </section>
  )
}
