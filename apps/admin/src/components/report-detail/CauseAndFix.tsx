/**
 * FILE: apps/admin/src/components/report-detail/CauseAndFix.tsx
 * PURPOSE: The heart of an open bug: why it broke, and beside it what fixes it. It stands under the bug's
 *          way, the cause under the low part of the line and the fix under the climb. One of the two alone
 *          has the whole width.
 */

import type { ReactNode } from 'react'
import { inlineMarkdown } from '../../lib/inlineMarkdown'
import type { BugCause } from './bugCause'

export function CauseAndFix({ cause, fix, unsure }: Pick<BugCause, 'cause' | 'fix' | 'unsure'>) {
  if (!cause && !fix) return null
  return (
    <div className={`grid min-w-0 gap-x-8 gap-y-4 text-pretty wrap-break-word ${cause && fix ? '@xl:grid-cols-2' : ''}`} data-testid="bug-cause" data-tour-id="report-diagnosis">
      {cause ? (
        <Part title="Why it broke" note={unsure ? 'low confidence' : null} edge="border-danger" testId="bug-cause-why">{inlineMarkdown(cause)}</Part>
      ) : null}
      {fix ? (
        <Part title="What fixes it" edge="border-fg" testId="bug-cause-fix">
          <span className="whitespace-pre-line">{inlineMarkdown(fix)}</span>
        </Part>
      ) : null}
    </div>
  )
}

function Part({ title, note = null, edge, testId, children }: { title: string; note?: string | null; edge: string; testId: string; children: ReactNode }) {
  return (
    <section className={`min-w-0 border-t-2 pt-2 ${edge}`} data-testid={testId}>
      <h3 className="text-sm font-semibold text-fg">
        {title}
        {note ? <span className="font-normal text-fg-secondary"> · {note}</span> : null}
      </h3>
      <p className="mt-1 text-base text-fg">{children}</p>
    </section>
  )
}
