/**
 * FILE: apps/admin/src/components/reports/BugSidePanel.tsx
 * PURPOSE: The bug in hand, beside the list on a wide page. The keyboard stays in the list (SidePane). Moving
 *          along the list costs no read: the whole report is read when somebody opens the bug (`previewId`) or
 *          stays on it, because its story and its evidence are not in the list. The read says `seen=0`.
 */

import { Skeleton } from '../ui'
import { SidePane } from '../split/SidePane'
import { BugPanelBody, type BugActionsProps } from './BugPanel'
import type { DisplayRow } from './reportDisplayRows'
import type { ReportRow } from './types'
import { useReportPreview, useStayedOn } from './useReportPreview'

interface Props extends BugActionsProps {
  loading: boolean
  previewId: string | null
  /** Its row as drawn; null for a `?preview=` link to a bug this page of the list does not hold. */
  inHand: DisplayRow | null
  activeProjectId: string | null
  showApp: boolean
  /** How many changes this page has made: the open bug is read again after each. */
  changed: number
}

export function BugSidePanel({ loading, previewId, inHand, activeProjectId, showApp, changed, ...actions }: Props) {
  const rowId = inHand?.row.id ?? null
  const stayed = useStayedOn(previewId ? null : rowId)
  const readId = previewId ?? stayed
  const read = useReportPreview(readId, { inList: loading ? null : inHand !== null, changed })
  // Until the read starts it is on its way all the same: nothing in the pane may flip when it does.
  const preview = readId ? read : { ...read, loading: true }
  const bug = inHand?.row ?? (preview.report as ReportRow | null)
  const group = inHand?.groupKey && !inHand.isVariantOf ? { key: inHand.groupKey, count: inHand.variantCount ?? 1, apps: inHand.appCount ?? 1, expanded: Boolean(inHand.expanded) } : null
  return (
    <SidePane label="The selected bug" itemId={bug?.id ?? null} bare data-mushi-reports-queue data-testid="bug-side-panel">
        {loading || (!bug && preview.loading) ? (
          <PanelSkeleton />
        ) : bug ? (
          // Each bug has its own closed popovers.
          <BugPanelBody key={bug.id} bug={bug} activeProjectId={activeProjectId} showApp={showApp} group={group} preview={preview} {...actions} />
        ) : (
          <p className="p-4 text-sm text-fg-secondary" role="alert">This bug could not be loaded. {preview.error}</p>
        )}
    </SidePane>
  )
}

/** The panel's shape while the list loads: the picture, the story, the two questions. */
function PanelSkeleton() {
  return (
    <div aria-hidden="true">
      <div className="h-80 bg-ground-sky p-4 xl:px-6"><Skeleton className="h-7 w-24" /><Skeleton className="mt-3 h-16 w-3/4" /></div>
      <div className="flex flex-col gap-3 p-4 xl:px-6"><Skeleton className="h-24 w-full" /><Skeleton className="h-24 w-full" /></div>
    </div>
  )
}
