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
  onClose: () => void
  /** The whole report loaded, which stamps `admin_seen_at`: the list clears its reply mark. */
  onSeen?: (reportId: string) => void
}

export function ReportPreviewDrawer({ previewId, row = null, activeProjectId, showApp, onClose, onSeen, ...actions }: Props) {
  const preview = useReportPreview(previewId, onSeen)
  const bug = row ?? (preview.report as ReportRow | null)
  return (
    <Drawer open={Boolean(previewId)} onClose={onClose} dimmed={false} width="lg" title="Preview">
      <div className="px-4 py-3">
        {bug ? (
          <BugPanelBody bug={bug} activeProjectId={activeProjectId} showApp={showApp} preview={preview} {...actions} />
        ) : preview.error ? (
          <EmptySectionMessage text="Could not load preview." hint={preview.error} />
        ) : (
          <Loading text="Loading report…" />
        )}
      </div>
    </Drawer>
  )
}
