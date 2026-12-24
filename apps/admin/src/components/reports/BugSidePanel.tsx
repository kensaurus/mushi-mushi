/**
 * FILE: apps/admin/src/components/reports/BugSidePanel.tsx
 * PURPOSE: The bug in hand, beside the list on a wide page. The keyboard stays in the list (SidePane). Moving along the list costs no
 *          read; the whole report is read only for a bug somebody opened (`previewId`).
 */

import { Skeleton } from '../ui'
import { SidePane } from '../split/SidePane'
import { BugPanelBody, type BugActionsProps } from './BugPanel'
import type { DisplayRow } from './reportDisplayRows'
import type { ReportRow } from './types'
import { useReportPreview } from './useReportPreview'

interface Props extends BugActionsProps {
  loading: boolean
  previewId: string | null
  /** Its row as drawn; null for a `?preview=` link to a bug this page of the list does not hold. */
  inHand: DisplayRow | null
  activeProjectId: string | null
  showApp: boolean
  onSeen: (reportId: string) => void
}

export function BugSidePanel({ loading, previewId, inHand, activeProjectId, showApp, onSeen, ...actions }: Props) {
  const preview = useReportPreview(previewId, onSeen)
  const bug = inHand?.row ?? (preview.report as ReportRow | null)
  const group = inHand?.groupKey && !inHand.isVariantOf ? { key: inHand.groupKey, count: inHand.variantCount ?? 1, apps: inHand.appCount ?? 1, expanded: Boolean(inHand.expanded) } : null
  return (
    <SidePane label="The selected bug" itemId={bug?.id ?? null} data-mushi-reports-queue data-testid="bug-side-panel">
        {loading || (!bug && preview.loading) ? (
          <PanelSkeleton />
        ) : bug ? (
          // Each bug has its own closed popovers.
          <BugPanelBody key={bug.id} bug={bug} activeProjectId={activeProjectId} showApp={showApp} group={group} preview={previewId ? preview : undefined} {...actions} />
        ) : (
          <p className="text-sm text-fg-secondary" role="alert">This bug could not be loaded. {preview.error}</p>
        )}
    </SidePane>
  )
}

/** The panel's shape while the list loads: severity, title, steps, buttons, facts. */
function PanelSkeleton() {
  return (
    <div className="flex flex-col gap-3" aria-hidden="true">
      <Skeleton className="h-5 w-20" />
      <Skeleton className="h-14 w-full" />
      <Skeleton className="h-7 w-full" />
      <Skeleton className="h-9 w-full" />
      <Skeleton className="h-40 w-full" />
    </div>
  )
}
