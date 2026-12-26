/**
 * FILE: apps/admin/src/components/split/PanePart.tsx
 * PURPOSE: One titled part of the thing in a pane, under a hairline.
 */

import type { ReactNode } from 'react'

export function PanePart({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-2 border-t border-rule-subtle pt-3">
      <h4 className="text-sm font-semibold text-fg">{title}</h4>
      {children}
    </section>
  )
}
