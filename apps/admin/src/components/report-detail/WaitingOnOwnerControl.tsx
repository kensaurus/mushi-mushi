/**
 * FILE: apps/admin/src/components/report-detail/WaitingOnOwnerControl.tsx
 * PURPOSE: Mark one bug as waiting on the owner, so Mushi stops retrying it on its own
 *          (lost-bugs gap 12, 2026-12-06; server: _shared/waiting-on-owner.ts). A person can
 *          still start a fix. Set with an optional reason, cleared with one press.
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
}

/** @internal Exported for tests only. The hold on this report: since when, and why. Null when not set. */
export function waitingOnOwnerOf(meta: Record<string, unknown> | null | undefined): { since: string; reason: string | null } | null {
  const w = (meta ?? {})['waiting_on_owner'] as { since?: unknown; reason?: unknown } | null | undefined
  if (!w || typeof w.since !== 'string') return null
  return { since: w.since, reason: typeof w.reason === 'string' ? w.reason : null }
}

export function WaitingOnOwnerControl({ reportId, customMetadata, onChanged }: Props) {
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
    return (
      <p className="flex flex-wrap items-center gap-2 text-xs text-fg-secondary" data-testid="waiting-on-owner">
        <span>
          Waiting on the owner: Mushi does not retry this bug on its own{hold.reason ? ` (${hold.reason})` : ''}.
        </span>
        <Btn kind="save" size="sm" variant="ghost" disabled={busy} onClick={() => void save(null)} data-testid="waiting-on-owner-clear">
          Let Mushi retry it
        </Btn>
      </p>
    )
  }
  return (
    <>
      <Btn kind="save" size="sm" variant="ghost" disabled={busy} onClick={() => setAsking(true)} data-testid="waiting-on-owner-set">
        Waiting on the owner
      </Btn>
      {asking ? (
        <ConfirmDialog confirmKind="save"
          title="Wait for the owner?"
          body="Mushi stops retrying this bug on its own. You can still start a fix yourself, and clear this any time."
          confirmLabel="Wait for the owner"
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
