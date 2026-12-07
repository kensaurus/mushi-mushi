/**
 * FILE: apps/admin/src/components/report-detail/DeleteReportMenu.tsx
 * PURPOSE: "Delete report", the only item of a ⋯ menu at the end of the bug's header, for owners
 *          and admins of the app's team (DELETE /v1/admin/reports/:id, api/routes/report-delete.ts).
 *          A member, a viewer, or a role not known yet sees no menu: the action cannot be undone.
 *          Self-contained, so the r15 rework of the bug page can move it in one piece.
 *          When feat/button-kinds lands, the dialog's confirm takes confirmKind="destructive".
 */
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { useActiveProjectCanManage } from '../../lib/useOrgCanManage'
import { ConfirmDialog } from '../ConfirmDialog'
import { MoreActionsMenu } from '../signal/MoreActionsMenu'

export function DeleteReportMenu({ reportId }: { reportId: string }) {
  const { canManage } = useActiveProjectCanManage()
  const navigate = useNavigate()
  const toast = useToast()
  const [asking, setAsking] = useState(false)
  const [deleting, setDeleting] = useState(false)
  if (canManage !== true) return null

  const remove = async () => {
    setDeleting(true)
    const res = await apiFetch<{ id: string }>(`/v1/admin/reports/${encodeURIComponent(reportId)}`, {
      method: 'DELETE',
      body: JSON.stringify({ confirm: true }),
    })
    setDeleting(false)
    if (!res.ok) {
      toast.error('The report was not deleted', res.error?.message)
      return
    }
    setAsking(false)
    toast.success('Deleted', 'The pull request on GitHub stays.')
    navigate('/reports', { replace: true })
  }

  return (
    <>
      <MoreActionsMenu
        label="This report"
        testId="report-more-actions"
        actions={[{ key: 'delete', label: 'Delete report', danger: true, onSelect: () => setAsking(true), testId: 'report-delete' }]}
      />
      {asking && (
        <ConfirmDialog
          title="Delete this report?"
          body="This cannot be undone. Its screenshot, recordings, comments, fixes and history here are deleted, for your teammates too. The person who reported it is not told. A pull request on GitHub stays."
          confirmLabel="Delete report"
          tone="danger"
          loading={deleting}
          onConfirm={remove}
          onCancel={() => setAsking(false)}
        />
      )}
    </>
  )
}
