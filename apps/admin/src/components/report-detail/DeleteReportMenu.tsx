/**
 * FILE: apps/admin/src/components/report-detail/DeleteReportMenu.tsx
 * PURPOSE: The ⋯ menu at the end of the bug's header, for owners and admins of the app's team:
 *          the ways to close an open report (ReportCloseDialog), then "Delete report"
 *          (DELETE /v1/admin/reports/:id, api/routes/report-delete.ts).
 *          F27 (owner's live walk 2026-12-09): on an app with no fix destination the page offered
 *          no close at all and this menu held only Delete. Closing never needs a fix destination.
 *          A member, a viewer, or a role not known yet sees no menu: the action cannot be undone.
 *          Self-contained, so the r15 rework of the bug page can move it in one piece. A refusal
 *          (409 FIX_IN_PROGRESS, a file that could not be deleted) is shown inside the dialog, which
 *          stays open so the person can read it and try again.
 *          When feat/button-kinds lands, the dialog's confirm takes confirmKind="destructive".
 */
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { useActiveProjectCanManage } from '../../lib/useOrgCanManage'
import { ConfirmDialog } from '../ConfirmDialog'
import { MoreActionsMenu, type MoreAction } from '../signal/MoreActionsMenu'
import { usePhoneMore } from '../phone/PhoneBar'
import { REPORT_CLOSE_LABEL, ReportCloseDialog, reportCloseKinds, type ReportCloseKind } from './ReportCloseDialog'

interface CloseFrom {
  status: string | null | undefined
  source?: string | null
  /** A person sent it: a close without a fix asks what they read (ReportCloseDialog). */
  hasReporter?: boolean
  /** The report was closed: read it again (as ReportCloseDialog's onClosed). */
  onClosed: (line: string) => boolean | void
  /** It is deleted. True: the phone went on to the next bug that needs you. */
  onDeleted?: () => boolean
}

export function DeleteReportMenu({ reportId, close }: { reportId: string; close?: CloseFrom }) {
  const { canManage } = useActiveProjectCanManage()
  const navigate = useNavigate()
  const toast = useToast()
  const inPhoneMore = usePhoneMore()
  const [asking, setAsking] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [refusal, setRefusal] = useState<string | null>(null)
  const [closing, setClosing] = useState<ReportCloseKind | null>(null)
  if (canManage !== true) return null
  const closeKinds = close ? reportCloseKinds(close) : []

  const remove = async () => {
    setDeleting(true)
    setRefusal(null)
    const res = await apiFetch<{ id: string; message?: string }>(`/v1/admin/reports/${encodeURIComponent(reportId)}`, {
      method: 'DELETE',
      body: JSON.stringify({ confirm: true }),
    })
    setDeleting(false)
    if (!res.ok) {
      setRefusal(res.error?.message ?? 'The report was not deleted. Try again in a minute.')
      return
    }
    setAsking(false)
    if (res.data?.message) toast.warn(res.data.message, 'Mushi Mushi tries again every day until it is gone. The report and its files are deleted.')
    else toast.success('Deleted', 'The pull request on GitHub stays.')
    if (!close?.onDeleted?.()) navigate('/reports', { replace: true })
  }

  const actions: MoreAction[] = [
    ...closeKinds.map((k) => ({ key: `close-${k}`, label: REPORT_CLOSE_LABEL[k], onSelect: () => setClosing(k), testId: `report-close-${k}` })),
    { key: 'delete', label: 'Delete report', danger: true, onSelect: () => { setRefusal(null); setAsking(true) }, testId: 'report-delete' },
  ]

  return (
    <>
      {inPhoneMore ? inPhoneMore(actions.map((a) => (
        <button key={a.key} type="button" onClick={a.onSelect} className={`rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 ${a.danger ? 'order-last text-danger-foreground' : 'text-fg'}`} data-testid={a.testId}>{a.label}</button>
      ))) : <MoreActionsMenu label="This report" testId="report-more-actions" actions={actions} />}
      {closing && close && (
        <ReportCloseDialog
          reportId={reportId}
          kind={closing}
          hasReporter={close.hasReporter}
          onCancel={() => setClosing(null)}
          onClosed={(line) => {
            setClosing(null)
            return close.onClosed(line)
          }}
        />
      )}
      {asking && (
        <ConfirmDialog
          title="Delete this report?"
          body="This cannot be undone. Its screenshot, recordings, comments, fixes and history here are deleted, for your teammates too. The person who reported it is not told. A pull request on GitHub stays."
          confirmLabel="Delete report"
          tone="danger"
          confirmKind="destructive"
          loading={deleting}
          onConfirm={remove}
          onCancel={() => setAsking(false)}
        >
          {refusal && (
            <p role="alert" className="text-xs text-danger" data-testid="report-delete-refusal">
              Not deleted: {refusal}
            </p>
          )}
        </ConfirmDialog>
      )}
    </>
  )
}
