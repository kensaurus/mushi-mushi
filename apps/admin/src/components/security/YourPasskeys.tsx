/**
 * FILE: apps/admin/src/components/security/YourPasskeys.tsx
 * PURPOSE: Settings › Security, "Your authenticator app" (review r4 R4-2; the lead's decision, on
 *          the owner's delegation, 2026-12-10). Account-level, so it shows with or without an app.
 *          The authenticator apps (and passkeys, where this server offers them: `status.passkeys`;
 *          hosted Supabase does not) that prove a decision is the person's, whether each counts
 *          yet, "Add an authenticator app" (TwoStepEnrol: QR code and secret, then the first
 *          code), "Add a passkey" only where passkeys are on offer, and a notice for a new one:
 *          "If it was not you, remove it". A new one counts 24 hours after Mushi Mushi emailed
 *          about it, or once confirmed from that email: the link lands here with
 *          `?confirm-factor=<token>`, which is sent once and then taken out of the address.
 *          Asking for the second step right after sign-in is the behaviour, not a setting (the
 *          owner's decision, 2026-12-10; SignInSecondStepHost).
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Btn } from '../ui'
import { syncAccessToken } from '../../lib/supabase'
import { TwoStepEnrol } from './TwoStepSetup'
import {
  addPasskey,
  checkWords,
  confirmFactor,
  factorAddedWords,
  factorLabel,
  factorStateWords,
  isFactorConfirmToken,
  passkeysOn,
  readPersonProofStatus,
  removeFactor,
  type PersonProofStatus,
} from '../../lib/personProof'
import { SettingsList } from '../settings/SettingsRow'

export function YourPasskeys() {
  const [params, setParams] = useSearchParams()
  const [status, setStatus] = useState<PersonProofStatus | null>(null)
  const [readError, setReadError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  // Supabase Auth refused a passkey here: hidden for the session (lib/personProof.ts keeps it across pages).
  const [passkeysRefused, setPasskeysRefused] = useState(false)
  const [message, setMessage] = useState<{ text: string; tone: 'ok' | 'danger' } | null>(null)
  const confirmSent = useRef(false)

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
      setMessage(res.ok ? { text: 'Confirmed. It counts as you now.', tone: 'ok' } : { text: res.error, tone: 'danger' })
      void load()
    })
  }, [confirmToken, params, setParams, load])

  useEffect(() => {
    if (confirmToken === null) void load()
  }, [confirmToken, load])

  const passkeys = passkeysOn(status) && !passkeysRefused
  const words = checkWords(passkeys)

  // The app is added: the session holds the new token, and reading the status again sends the
  // email that lets it count.
  const appAdded = async () => {
    setAdding(false)
    setMessage({ text: 'Authenticator app added. It counts once you confirm it from the email Mushi Mushi sends you, or in 24 hours.', tone: 'ok' })
    await syncAccessToken()
    await load()
  }

  const add = async () => {
    setBusy('add')
    setMessage(null)
    const res = await addPasskey()
    setBusy(null)
    if (!res.ok && res.unavailable) setPasskeysRefused(true)
    setMessage(
      res.ok
        ? { text: 'Passkey added. It counts 24 hours after Mushi Mushi emails you about it, or as soon as you confirm it from that email.', tone: 'ok' }
        : { text: res.error, tone: 'danger' },
    )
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

  const heading = passkeys ? 'Your passkeys and authenticator apps' : 'Your authenticator app'

  // The first one is this view's next step; with one in the list, another is an extra.
  const none = status !== null && status.factors.length === 0
  const addButtons = (
    <div className="flex flex-wrap items-center gap-2">
      <Btn kind="save" glyph="key" size="sm" variant={none ? 'primary' : 'ghost'} disabled={busy !== null || adding} onClick={() => { setMessage(null); setAdding(true) }} data-testid="your-passkeys-add-app">
        Add an authenticator app
      </Btn>
      {passkeys ? (
        <Btn kind="save" glyph="key" size="sm" variant="ghost" loading={busy === 'add'} disabled={busy !== null} onClick={() => void add()} data-testid="your-passkeys-add">
          Add a passkey
        </Btn>
      ) : null}
    </div>
  )

  return (
    <section aria-label={heading} data-testid="your-passkeys">
      <SettingsList
        title={heading}
        description="A decision counts as yours only after this check in this browser, so an agent using your browser cannot decide for you."
      >
        {adding ? (
          <div className="space-y-2 py-3" data-testid="your-passkeys-enrol">
            <TwoStepEnrol onDone={() => void appAdded()} />
            <Btn kind="quiet" variant="link" size="sm" onClick={() => setAdding(false)}>
              Cancel
            </Btn>
          </div>
        ) : null}
        {message ? (
          <div className={`max-w-reading py-3 text-sm ${message.tone === 'danger' ? 'text-danger' : 'text-fg'}`} role={message.tone === 'danger' ? 'alert' : 'status'} data-testid="your-passkeys-message">
            {message.text}
          </div>
        ) : null}
        {status?.pending.map((f) => (
          <p key={`notice:${f.id}`} className="max-w-reading py-3 text-sm font-medium text-danger" data-testid="your-passkeys-notice">
            A new {f.type === 'webauthn' ? 'passkey' : 'authenticator app'} was added on {factorAddedWords(f.createdAt)}. If it was not you, remove it.
          </p>
        ))}
        {readError ? (
          <div className="py-3 text-sm text-danger" role="alert">
            {readError}{' '}
            <Btn kind="quiet" variant="link" size="sm" onClick={() => void load()}>
              Try again
            </Btn>
          </div>
        ) : !status ? (
          <div className="py-3 text-sm text-fg-muted" role="status">
            Loading…
          </div>
        ) : status.factors.length === 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-3" data-settings-row="" data-testid="your-passkeys-empty">
            <div className="min-w-0">
              <p className="text-sm font-medium text-fg">No {words} yet.</p>
              <div className="max-w-md text-xs text-fg-faint">Without one you cannot clear a held fix or use Merge anyway.</div>
            </div>
            {addButtons}
          </div>
        ) : (
          <ul className="divide-y divide-rule-subtle" data-testid="your-passkeys-list">
            {status.factors.map((f) => (
              <li key={f.id} className="flex flex-wrap items-center gap-x-6 gap-y-1 py-3 text-sm" data-testid="your-passkeys-row" data-counts={f.counts ? 'yes' : 'no'}>
                <span className="min-w-0 flex-1">
                  <span className="block font-medium text-fg">{factorLabel(f)}</span>
                  <span className="block text-xs text-fg-faint">Added {factorAddedWords(f.createdAt)}</span>
                </span>
                <span className={`max-w-xs text-xs ${f.counts ? 'font-medium text-ok' : 'font-medium text-warn'}`}>{factorStateWords(f)}</span>
                <Btn kind="destructive" glyph="bin" size="sm" variant="ghost" loading={busy === f.id} disabled={busy !== null} onClick={() => void remove(f.id)}>
                  Remove
                </Btn>
              </li>
            ))}
          </ul>
        )}
        {/* Also when the list could not be read: adding one does not need it. */}
        {none ? null : <div className="py-3">{addButtons}</div>}
      </SettingsList>
    </section>
  )
}
