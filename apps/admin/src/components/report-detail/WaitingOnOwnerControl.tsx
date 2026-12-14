/**
 * FILE: apps/admin/src/components/report-detail/WaitingOnOwnerControl.tsx
 * PURPOSE: Mark one bug as waiting on the owner, so Mushi stops retrying it on its own
 *          (lost-bugs gap 12, 2026-12-06; server: _shared/waiting-on-owner.ts). A person can
 *          still start a fix. Set with an optional reason, cleared with one press.
 *
 *          It is an action and a flag, never a status (ADR 0075 §4, ADR 0131 live walk
 *          2026-12-08 finding 2: a "Waiting on the owner" toggle read as a third status beside
 *          "Fix failed"). The words say what it does to Mushi's retries. `show` lets the page put
 *          the action under More actions and keep only the flag, when set, under the status bar.
 */
import { useState } from 'react'
import { Btn } from '../ui'
import { Textarea } from '../ui/forms'
import { ConfirmDialog } from '../ConfirmDialog'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { humanizeApiError } from '../../lib/humanizeApiError'

interface Props {
  reportId: string
  customMetadata: Record<string, unknown> | null | undefined
  onChanged: () => void
  /** `flag`: only the line when retries are off. `action`: only the button that turns them off. */
  show?: 'flag' | 'action' | 'both'
}

/** @internal Exported for tests only. The hold on this report: since when, and why. Null when not set. */
export function waitingOnOwnerOf(meta: Record<string, unknown> | null | undefined): { since: string; reason: string | null } | null {
  const w = (meta ?? {})['waiting_on_owner'] as { since?: unknown; reason?: unknown } | null | undefined
  if (!w || typeof w.since !== 'string') return null
  return { since: w.since, reason: typeof w.reason === 'string' ? w.reason : null }
}

export function WaitingOnOwnerControl({ reportId, customMetadata, onChanged, show = 'both' }: Props) {
  const toast = useToast()
  const hold = waitingOnOwnerOf(customMetadata)
  const [asking, setAsking] = useState(false)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)

  const save = async (value: { reason: string | null } | null) => {
    setBusy(true)
    const res = await apiFetch(`/v1/admin/reports/${reportId}`, { method: 'PATCH', body: JSON.stringify({ waiting_on_owner: value }) })
    setBusy(false)
    if (!res.ok) {
      toast.error('Not saved', humanizeApiError(res.error?.message ?? 'Request failed', res.error?.code)?.title ?? 'Try again in a moment.')
      return
    }
    onChanged()
  }

  if (hold) {
    if (show === 'action') return null
    return (
      <p className="mb-3 flex flex-wrap items-center gap-2 text-xs text-fg-secondary" data-testid="waiting-on-owner">
        <span>
          Automatic retries are off{hold.reason ? ` (${hold.reason})` : ''}. You can still start a fix.
        </span>
        <Btn kind="save" size="sm" variant="ghost" disabled={busy} onClick={() => void save(null)} data-testid="waiting-on-owner-clear">
          Turn automatic retries back on
        </Btn>
      </p>
    )
  }
  if (show === 'flag') return null
  return (
    <>
      <Btn kind="save" size="sm" variant="ghost" disabled={busy} onClick={() => setAsking(true)} data-testid="waiting-on-owner-set">
        Stop automatic retries
      </Btn>
      {asking ? (
        <ConfirmDialog confirmKind="save"
          title="Stop automatic retries?"
          body="Mushi Mushi stops retrying this bug on its own, for example while it waits on the app's owner. You can still start a fix yourself, and turn retries back on any time."
          confirmLabel="Stop automatic retries"
          onCancel={() => setAsking(false)}
          onConfirm={() => {
            setAsking(false)
            void save({ reason: reason.trim() || null })
            setReason('')
          }}
        >
          <Textarea
            label="Why (optional)"
            value={reason}
            onChange={(e) => setReason(e.currentTarget.value)}
            maxLength={1000}
            rows={2}
            data-testid="waiting-on-owner-reason"
          />
        </ConfirmDialog>
      ) : null}
    </>
  )
}
