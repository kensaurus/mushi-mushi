/**
 * FILE: apps/admin/src/components/compliance/PlaceHoldDialog.tsx
 * PURPOSE: Placing an app on legal hold asks why and when to review it
 *          (legal review L1, rule 7): a reason, and a review date at most
 *          6 months away. The API and the database refuse a hold without both.
 *          With `extend`, only the review date changes and the hold stays on.
 */
import { useState } from 'react'
import { Modal } from '../Modal'
import { HelpNote } from '../ui/HelpNote'
import { Btn, Input, Textarea } from '../ui'

/** YYYY-MM-DD, `months` from today (UTC). */
function isoDateInMonths(months: number, from = new Date()): string {
  const [y, m] = [from.getUTCFullYear(), from.getUTCMonth() + months]
  // The last day of a shorter month, as the database counts it.
  const d = new Date(Date.UTC(y, m, Math.min(from.getUTCDate(), new Date(Date.UTC(y, m + 1, 0)).getUTCDate())))
  return d.toISOString().slice(0, 10)
}

export interface PlaceHoldDialogProps {
  projectName: string
  busy: boolean
  /** The app is on hold already: ask for the new review date only. */
  extend?: boolean
  onConfirm: (hold: { reason: string; reviewAt: string }) => void
  onCancel: () => void
}

export function PlaceHoldDialog({ projectName, busy, extend = false, onConfirm, onCancel }: PlaceHoldDialogProps) {
  const today = isoDateInMonths(0)
  const latest = isoDateInMonths(6)
  const [reason, setReason] = useState('')
  const [reviewAt, setReviewAt] = useState(isoDateInMonths(3))
  const reasonOk = extend || reason.trim().length > 0
  const dateOk = /^\d{4}-\d{2}-\d{2}$/.test(reviewAt) && reviewAt >= today && reviewAt <= latest
  return (
    <Modal
      open
      onClose={onCancel}
      dismissible={!busy}
      title={extend ? `Change the review date for ${projectName}` : `Place ${projectName} on legal hold`}
      footer={
        <div className="flex justify-end gap-2">
          <Btn kind="quiet" variant="ghost" size="sm" onClick={onCancel} disabled={busy}>
            Cancel
          </Btn>
          <Btn kind="save"
            variant={extend ? 'primary' : 'danger'}
            size="sm"
            loading={busy}
            disabled={!reasonOk || !dateOk}
            onClick={() => onConfirm({ reason: reason.trim(), reviewAt })}
            data-primary
          >
            {extend ? 'Save review date' : 'Place on legal hold'}
          </Btn>
        </div>
      }
    >
      <div className="space-y-3 text-sm">
        {/* Text walls round 3 regression: what the action does stays on screen as one line. */}
        <div className="flex items-start gap-1.5 text-xs text-fg-secondary">
          <span>While the hold is on, nothing of this app is deleted.</span>
          <HelpNote label="What a hold does">
            {extend ? 'The hold stays on. Keep it only while you still need this data for the matter it protects. ' : ''}
            No retention sweep, no erasure, and the app itself cannot be deleted. Erasure requests wait and are listed
            under Data requests. AI runs and notifications on its reports continue as usual.
          </HelpNote>
        </div>
        {!extend && (
          <Textarea
            label="Why is this app on hold?"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="For example: a customer dispute that may go to court"
            rows={3}
            maxLength={1000}
          />
        )}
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
