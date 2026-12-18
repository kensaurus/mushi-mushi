/**
 * FILE: apps/admin/src/components/reports/BugSidePanel.tsx
 * PURPOSE: The bug in hand, beside the list on a wide page. It stays in view while the list scrolls, and
 *          it never takes the focus: the keyboard stays in the list. Moving along the list costs no
 *          read; the whole report is read only for a bug somebody opened (`previewId`).
 */

import type { ReactNode } from 'react'
import { Card, Skeleton } from '../ui'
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
  /** "Fix first", under the bug. */
  children?: ReactNode
}

export function BugSidePanel({ loading, previewId, inHand, activeProjectId, showApp, onSeen, children, ...actions }: Props) {
  const preview = useReportPreview(previewId, onSeen)
  const bug = inHand?.row ?? (preview.report as ReportRow | null)
  const group = inHand?.groupKey && !inHand.isVariantOf ? { key: inHand.groupKey, count: inHand.variantCount ?? 1, apps: inHand.appCount ?? 1, expanded: Boolean(inHand.expanded) } : null
  return (
    // mushi-mushi-allowlist: the sticky panel stops 5rem short of the viewport so it never runs under the header; no height token is viewport-relative
    <aside aria-label="The selected bug" className="sticky top-4 flex max-h-[calc(100dvh-5rem)] min-w-0 flex-col gap-4 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" data-mushi-reports-queue data-testid="bug-side-panel">
      <Card className="shrink-0">
        {loading || (!bug && preview.loading) ? (
          <PanelSkeleton />
        ) : bug ? (
          // A new bug starts at its top, with its own closed popovers.
          <BugPanelBody key={bug.id} bug={bug} activeProjectId={activeProjectId} showApp={showApp} group={group} preview={previewId ? preview : undefined} {...actions} />
        ) : (
          <p className="text-sm text-fg-secondary" role="alert">This bug could not be loaded. {preview.error}</p>
        )}
      </Card>
      {children}
    </aside>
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
