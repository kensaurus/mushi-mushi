/**
 * FILE: apps/admin/src/components/reports/ReportPreviewDrawer.tsx
 * PURPOSE: The bug panel as a drawer, where the page is too narrow for it beside the list, or for a
 *          `?preview=` link to a bug that is not on this page of the list.
 */

import { Drawer } from '../Drawer'
import { Loading } from '../ui'
import { EmptySectionMessage } from '../report-detail/ReportClassification'
import { BugPanelBody, type BugActionsProps } from './BugPanel'
import { useReportPreview } from './useReportPreview'
import type { ReportRow } from './types'

interface Props extends BugActionsProps {
  previewId: string | null
  /** The bug as the list has it; null when the list does not hold it. */
  row?: ReportRow | null
  activeProjectId: string | null
  showApp?: boolean
  /** The list is on its way: a missing row says nothing yet. */
  loading?: boolean
  /** How many changes this page has made: the open bug is read again after each. */
  changed?: number
  onClose: () => void
}

export function ReportPreviewDrawer({ previewId, row = null, activeProjectId, showApp, loading = false, changed, onClose, ...actions }: Props) {
  const preview = useReportPreview(previewId, { inList: loading ? null : row !== null, changed })
  const bug = row ?? (preview.report as ReportRow | null)
  return (
    <Drawer open={Boolean(previewId)} onClose={onClose} dimmed={false} width="lg" title="Preview">
      {bug ? (
        <div className="@container flex min-h-full flex-col">
          <BugPanelBody bug={bug} activeProjectId={activeProjectId} showApp={showApp} preview={preview} {...actions} />
        </div>
      ) : (
        <div className="px-4 py-3">
          {preview.error ? <EmptySectionMessage text="Could not load preview." hint={preview.error} /> : <Loading text="Loading report…" />}
        </div>
      )}
    </Drawer>
  )
}
