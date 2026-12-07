/**
 * FILE: apps/admin/src/components/security/TwoStepSignInCard.tsx
 * PURPOSE: Your own two-step sign-in (TOTP authenticator app, ADR 0093):
 *          one status line, one action. Turn it on, or turn it off (which
 *          Supabase allows only from a two-step session).
 */
import { useCallback, useEffect, useState } from 'react'
import { Btn, Card } from '../ui'
import { readTwoStepStatus, removeFactor, TWO_STEP_READ_FAILED, type TwoStepStatus } from '../../lib/mfa'
import { useToast } from '../../lib/toast'
import { TwoStepCodePrompt, TwoStepEnrol } from './TwoStepSetup'

export function TwoStepSignInCard({ id }: { id?: string }) {
  const [status, setStatus] = useState<TwoStepStatus | null>(null)
  const [mode, setMode] = useState<'idle' | 'enrol' | 'confirm-off' | 'upgrade'>('idle')
  const [busy, setBusy] = useState(false)
  const [readFailed, setReadFailed] = useState(false)
  const toast = useToast()

  const refresh = useCallback(() => {
    void readTwoStepStatus().then(
      (s) => {
        setReadFailed(false)
        setStatus(s)
      },
      () => setReadFailed(true),
    )
  }, [])
  useEffect(refresh, [refresh])

  const turnOff = async () => {
    if (!status?.factorId) return
    setBusy(true)
    const res = await removeFactor(status.factorId)
    setBusy(false)
    if (!res.ok) toast.error('Could not turn off two-step sign-in', res.error)
    setMode('idle')
    refresh()
  }

  const line = readFailed
    ? TWO_STEP_READ_FAILED
    : !status
    ? 'Checking…'
    : status.enrolled
      ? status.sessionIsTwoStep
        ? 'On. You enter a code from your authenticator app when you sign in.'
        : 'On, but this session has not used it yet. Enter a code to finish signing in.'
      : 'Off. Add an authenticator app so a password alone is not enough.'

  return (
    <Card id={id} className="p-3 space-y-2" data-testid="two-step-card">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-xs font-semibold text-fg">Two-step sign-in</h3>
          <p className="text-2xs text-fg-muted">{line}</p>
        </div>
        {status && mode === 'idle' && (
          status.enrolled ? (
            status.sessionIsTwoStep ? (
              <Btn kind="destructive" glyph="stop" size="sm" variant="ghost" onClick={() => setMode('confirm-off')}>
                Turn off
              </Btn>
            ) : (
              <Btn kind="save" glyph="key" size="sm" onClick={() => setMode('upgrade')}>
                Enter code
              </Btn>
            )
          ) : (
            <Btn kind="save" size="sm" onClick={() => setMode('enrol')}>
              Turn on
            </Btn>
          )
        )}
      </div>
      {mode === 'enrol' && (
        <TwoStepEnrol
          onDone={() => {
            setMode('idle')
            toast.success('Two-step sign-in is on')
            refresh()
          }}
        />
      )}
      {mode === 'upgrade' && status?.factorId && (
        <TwoStepCodePrompt
          factorId={status.factorId}
          onDone={() => {
            setMode('idle')
            refresh()
          }}
        />
      )}
      {mode === 'confirm-off' && status?.factorId && (
        status.sessionIsTwoStep ? (
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-2xs text-fg-secondary">Turn off two-step sign-in? A team that requires it will ask you to set it up again.</p>
            <Btn kind="destructive" glyph="stop" size="sm" variant="danger" loading={busy} onClick={() => void turnOff()}>
              Turn off
            </Btn>
            <Btn kind="quiet" size="sm" variant="ghost" onClick={() => setMode('idle')}>
              Keep it on
            </Btn>
          </div>
        ) : (
          <TwoStepCodePrompt factorId={status.factorId} onDone={() => refresh()} />
        )
      )}
    </Card>
  )
}
