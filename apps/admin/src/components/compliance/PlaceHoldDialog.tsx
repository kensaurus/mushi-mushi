/**
 * FILE: apps/admin/src/components/compliance/PlaceHoldDialog.tsx
 * PURPOSE: Placing an app on legal hold asks why and when to review it
 *          (legal review L1, rule 7): a reason, and a review date at most
 *          6 months away. The API and the database refuse a hold without both.
 */
import { useState } from 'react'
import { Modal } from '../Modal'
import { Btn, Input, Textarea } from '../ui'

/** YYYY-MM-DD, `months` from today (UTC). */
export function isoDateInMonths(months: number, from = new Date()): string {
  const d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + months, from.getUTCDate()))
  return d.toISOString().slice(0, 10)
}

export interface PlaceHoldDialogProps {
  projectName: string
  busy: boolean
  onConfirm: (hold: { reason: string; reviewAt: string }) => void
  onCancel: () => void
}

export function PlaceHoldDialog({ projectName, busy, onConfirm, onCancel }: PlaceHoldDialogProps) {
  const today = isoDateInMonths(0)
  const latest = isoDateInMonths(6)
  const [reason, setReason] = useState('')
  const [reviewAt, setReviewAt] = useState(isoDateInMonths(3))
  const reasonOk = reason.trim().length > 0
  const dateOk = /^\d{4}-\d{2}-\d{2}$/.test(reviewAt) && reviewAt >= today && reviewAt <= latest
  return (
    <Modal
      open
      onClose={onCancel}
      dismissible={!busy}
      title={`Place ${projectName} on legal hold`}
      footer={
        <div className="flex justify-end gap-2">
          <Btn variant="ghost" size="sm" onClick={onCancel} disabled={busy}>
            Cancel
          </Btn>
          <Btn
            variant="danger"
            size="sm"
            loading={busy}
            disabled={!reasonOk || !dateOk}
            onClick={() => onConfirm({ reason: reason.trim(), reviewAt })}
            data-primary
          >
            Place on legal hold
          </Btn>
        </div>
      }
    >
      <div className="space-y-3 text-sm">
        <p className="text-fg-secondary">
          While the hold is on, nothing of this app is deleted: no retention sweep, no erasure, and the app itself
          cannot be deleted. Erasure requests wait and are listed under Data requests. AI runs and notifications on
          its reports continue as usual.
        </p>
        <Textarea
          label="Why is this app on hold?"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="For example: a customer dispute that may go to court"
          rows={3}
          maxLength={1000}
        />
        <Input
          label="Review the hold on"
          type="date"
          value={reviewAt}
          min={today}
          max={latest}
          onChange={(e) => setReviewAt(e.target.value)}
          error={dateOk ? undefined : 'Pick a date between today and 6 months from today.'}
        />
      </div>
    </Modal>
  )
}
