/**
 * FILE: apps/admin/src/components/reports/BugFacts.tsx
 * PURPOSE: The facts of one bug as "label, value" rows, the same in the panel beside the list and on the
 *          open bug. Under the button in a narrow pane; a column of their own on the right in a wide one,
 *          with the words on the left (`BugFactsBeside`). The pane's width decides, so an ancestor needs
 *          `@container`.
 */

import type { ReactNode } from 'react'

/** Facts first, then the words: side by side once there is room. */
export function BugFactsBeside({ facts, children }: { facts: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-3 @xl:grid @xl:grid-cols-[minmax(0,1fr)_13rem] @xl:grid-rows-[auto_1fr] @xl:gap-x-6">
      {/* mushi-mushi-allowlist: fact labels share one 5.5rem column so values line up */}
      <dl className="grid grid-cols-[5.5rem_minmax(0,1fr)] items-baseline gap-x-3 gap-y-2 text-sm text-fg @xl:col-start-2 @xl:row-span-2 @xl:row-start-1 @xl:grid-cols-1 @xl:content-start @xl:gap-y-0 @xl:border-l @xl:border-rule-subtle @xl:pl-5 @xl:[&>dd]:mb-2.5 @xl:[&>dt]:text-xs" data-testid="bug-facts">
        {facts}
      </dl>
      <div className="flex min-w-0 flex-col gap-3 @xl:col-start-1 @xl:row-start-1">{children}</div>
    </div>
  )
}

/** One fact; a bug that has none of it shows no row. */
export function Fact({ label, children }: { label: string; children: ReactNode }) {
  if (children == null || children === false || children === '') return null
  return (
    <>
      <dt className="text-fg-muted">{label}</dt>
      <dd className="min-w-0 wrap-break-word">{children}</dd>
    </>
  )
}
