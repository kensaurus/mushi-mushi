/**
 * FILE: apps/admin/src/components/bug/BugFold.tsx
 * PURPOSE: One closed line of a bug: what is behind it, and at its end how much of it there is. `BugLine` is the
 *          same line with nothing to open.
 */

import type { ReactNode, Ref } from 'react'
import { IconChevronRight } from '../icons'

export function BugFold({ title, hint, open, testId, ref, children }: { title: string; hint?: ReactNode; /** Open at first. */ open?: boolean; testId?: string; ref?: Ref<HTMLDetailsElement>; children: ReactNode }) {
  return (
    <details ref={ref} open={open} className="bug-fold" data-testid={testId}>
      <summary>
        <IconChevronRight size={14} />
        <span className="bug-fold-title">{title}</span>
        {hint ? <span className="bug-fold-hint">{hint}</span> : null}
      </summary>
      <div className="bug-fold-body">{children}</div>
    </details>
  )
}

export function BugLine({ title, testId, children }: { title: string; testId?: string; children: ReactNode }) {
  return (
    <div className="bug-fold bug-line" data-testid={testId}>
      <span className="bug-fold-title">{title}</span>
      <span className="bug-fold-hint">{children}</span>
    </div>
  )
}
