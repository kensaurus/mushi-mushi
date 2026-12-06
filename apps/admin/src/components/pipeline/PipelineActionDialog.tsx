/**
 * FILE: apps/admin/src/components/pipeline/PipelineActionDialog.tsx
 * PURPOSE: The confirm step of a pipeline action: what it changes, on how
 *          many PRs, and (for Close and Remove) the reason, which is kept as
 *          a team note on each report. "Not a code bug" closes the reports
 *          with a close reason the reporter is told.
 */

import { useState } from 'react'
import { ConfirmDialog } from '../ConfirmDialog'
import { Checkbox, Textarea } from '../ui'
import { CloseReasonSelect } from '../reports/CloseReasonSelect'
import { FixedHowField } from '../reports/FixedHowField'
import { ACTION_META, type PipelineAction } from '../../lib/pipeline'

export interface PendingAction {
  action: PipelineAction
  fixIds: string[]
  /** Lined up with fixIds: the report each item belongs to ("Not a code bug" closes it). */
  reportIds?: Array<string | null>
  /** "12 PRs: their own CI is red", or the one PR's title. */
  target: string
}

interface Props {
  pending: PendingAction
  busy: boolean
  /**
   * `note`: the close picker's "Anything to add?" (Close only). `opts.commentOnPr`: Close PR only,
   * off unless ticked: also post the reason on the pull request.
   */
  onConfirm: (reason: string | undefined, note?: string, opts?: { commentOnPr: boolean }) => void
  onCancel: () => void
}

export function PipelineActionDialog({ pending, busy, onConfirm, onCancel }: Props) {
  const meta = ACTION_META[pending.action]
  const isDismiss = pending.action === 'dismiss'
  // "It is fixed: close" asks how it was fixed, kept as a team note on each report (ADR 0104).
  const isFixed = pending.action === 'mark_fixed'
  const [reason, setReason] = useState(isDismiss ? 'wont_fix' : '')
  const [note, setNote] = useState('')
  const isClosePr = pending.action === 'close'
  const [commentOnPr, setCommentOnPr] = useState(false)
  const n = pending.fixIds.length
  const tooShort = meta.needsReason && reason.trim().length < 3
  return (
    <ConfirmDialog
      title={`${meta.label}${n > 1 ? ` · ${n} ${isDismiss || pending.action === 'mark_fixed' || pending.action === 'requeue' ? 'reports' : 'PRs'}` : ''}`}
      body={meta.confirm}
      details={<span className="font-medium text-fg">{pending.target}</span>}
      confirmLabel={meta.label}
      tone={meta.variant === 'danger' ? 'danger' : 'default'}
      loading={busy}
      confirmDisabled={tooShort}
      onConfirm={() => onConfirm(meta.needsReason || isDismiss || isFixed ? reason.trim() || undefined : undefined, isDismiss ? note.trim() || undefined : undefined, ...(isClosePr ? [{ commentOnPr }] : []))}
      onCancel={onCancel}
    >
      {isDismiss && <CloseReasonSelect value={reason} onChange={setReason} count={n} note={note} onNoteChange={setNote} />}
      {isFixed && <FixedHowField value={reason} onChange={setReason} count={n} />}
      {meta.needsReason && (
        <Textarea
          label="Why? Kept as a team note on each report."
          id="pipeline-action-reason"
          rows={2}
          maxLength={1000}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="For example: fixed by hand in #44"
          data-testid="pipeline-action-reason"
        />
      )}
      {isClosePr && (
        <Checkbox
          label={n > 1 ? 'Also post the reason on each pull request (anyone who can see the repo reads it)' : 'Also post the reason on the pull request (anyone who can see the repo reads it)'}
          checked={commentOnPr}
          onChange={setCommentOnPr}
        />
      )}
    </ConfirmDialog>
  )
}
