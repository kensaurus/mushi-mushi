/**
 * FILE: apps/admin/src/components/split/SidePane.tsx
 * PURPOSE: The pane beside a list, showing the row in hand (ListDetailSplit's `detail`). It has its own
 *          scroll and never takes the focus: the keyboard stays in the list. Another row starts at the top.
 */

import type { ReactNode } from 'react'
import { PANE_PAD } from '../../lib/pageLayout'

export function SidePane({ label, itemId, bare = false, children, 'data-testid': testId, ...data }: {
  label: string
  /** The row it shows; a new one starts at the top of the pane. */
  itemId: string | null
  /** The content goes to the pane's edges and pads itself. */
  bare?: boolean
  children: ReactNode
  'data-testid'?: string
  'data-mushi-reports-queue'?: boolean
}) {
  return (
    <aside key={itemId ?? 'none'} aria-label={label} className="layout-nested @container relative h-full min-w-0 overflow-y-auto overscroll-y-contain [scrollbar-width:thin] bg-surface-raised" data-testid={testId} {...data}>
      {/* The pane's own edge is the first section's line. */}
      <div className={bare ? 'flex min-h-full flex-col' : `${PANE_PAD} [&>.layout-section:first-child]:border-t-0 [&>.layout-section:first-child]:pt-0`}>{children}</div>
    </aside>
  )
}
