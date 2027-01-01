/**
 * FILE: apps/admin/src/components/reports/DismissReportDialog.tsx
 * PURPOSE: Confirm before the /reports row "Dismiss" closes a report. The ×
 *          sits next to "Copy link" and "Open in new tab", and dismissing
 *          tells the reporter their report was closed, a message that cannot
 *          be taken back (2026-10-04 console audit, group B #18).
 *          It names a fix running on the report before the click, and its
 *          button says that dismissing stops it, as the report page does
 *          (ADR 0104).
 */

import { useEffect, useState } from 'react'
import { ConfirmDialog } from '../ConfirmDialog'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { describeApiError } from '../../lib/humanizeApiError'
import { CloseReasonSelect } from './CloseReasonSelect'
import { closeNoteField, duplicateOfId, reporterNoticeChoice, reporterNoticeFields, reporterNoticeReady } from '../../lib/closeReasons'
import { closeLabel, closeResultLine, runningFixLine, type CloseAnswer } from '../../lib/closeResult'

interface Props {
  report: { id: string; source?: string | null }
  onClose: () => void
  /** Called after the server accepted the dismiss, to read again. True: whoever asked says `line` itself, so no toast here. */
  onDismissed: (line: string) => boolean | void
}

export function DismissReportDialog({ report, onClose, onDismissed }: Props) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const [reason, setReason] = useState('')
  const [note, setNote] = useState('')
  const [sameAs, setSameAs] = useState('')
  // What the reporter reads, or why not (P1-E): never a silent close.
  const [notice, setNotice] = useState(() => reporterNoticeChoice(''))
  const sameAsId = duplicateOfId(sameAs, report.id)
  // "Same as another report" closes only with the other report named (the server groups it there).
  const duplicateBlocked = reason === 'duplicate' && !sameAsId
  const [run, setRun] = useState<{ lane: string | null } | null>(null)

  // A read only: whether a fix is running on it. If it fails, the result line after the close still says.
  useEffect(() => {
    let live = true
    void apiFetch<{ active_run?: { lane: string | null } | null }>(`/v1/admin/reports/${report.id}?seen=0`).then((res) => {
      if (live && res.ok) setRun(res.data?.active_run ?? null)
    })
    return () => {
      live = false
    }
  }, [report.id])

  const dismiss = async () => {
    setBusy(true)
    const res = await apiFetch<CloseAnswer>(`/v1/admin/reports/${report.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        status: 'dismissed',
        ...(reason ? { closed_reason: reason } : {}),
        ...(reason === 'duplicate' && sameAsId ? { duplicate_of: sameAsId } : {}),
        ...closeNoteField(note),
        ...reporterNoticeFields(notice, reason),
      }),
    })
    setBusy(false)
    if (res.ok) {
      onClose()
      // The server says what closing stopped, e.g. a fix running on a worker (ADR 0104).
      if (onDismissed(closeResultLine('Dismissed.', res.data)) !== true) {
        toast.success('Report dismissed', closeResultLine('To undo it, open the report and change its status.', res.data))
      }
    } else {
      // The dialog stays open, so the reason and the note are still there to send again.
      const e = describeApiError(res.error, 'Could not dismiss the report')
      toast.error(e.title, e.hint)
    }
  }

  return (
    <ConfirmDialog confirmKind="send"
      title="Dismiss this report?"
      body="The reporter gets the message below, and it cannot be taken back."
      confirmLabel={closeLabel('Dismiss', run)}
      tone="danger"
      loading={busy}
      confirmDisabled={duplicateBlocked || !reporterNoticeReady(notice, reason)}
      onCancel={() => {
        if (!busy) onClose()
      }}
      onConfirm={dismiss}
    >
      {run && (
        <p className="text-xs text-warn-foreground" data-testid="dismiss-running-fix">
          {runningFixLine(run)}
        </p>
      )}
      <CloseReasonSelect
        value={reason}
        onChange={setReason}
        note={note}
        onNoteChange={setNote}
        sameAs={{ selfId: report.id, value: sameAs, onChange: setSameAs }}
        reporterNotice={{ value: notice, onChange: setNotice }}
      />
    </ConfirmDialog>
  )
}
