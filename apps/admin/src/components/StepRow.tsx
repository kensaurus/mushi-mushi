/**
 * FILE: apps/admin/src/components/StepRow.tsx
 * PURPOSE: One numbered setup step, as Connect and Set up both show it: a mark, the step's name and
 *          how it stands on one line; the step's own controls under it once it opens. The page
 *          decides which step is open, so only one is. The body mounts only while open.
 */

import type { KeyboardEventHandler, MouseEventHandler, ReactNode } from 'react'
import { StatusMark, type RunStatus } from './signal/StatusMark'

/** The list the rows sit in: edge to edge in its panel, a hairline between steps. */
export const STEP_LIST_CLASS = 'panel-bleed divide-y divide-rule-subtle'

export function StepRow({ id, step, number, label, summary, mark, verb, open, done, current = false, onToggle, onUse, before, children }: {
  /** The row's anchor; its body is `<id>-body`. */
  id: string
  step: string
  number: number
  label: string
  /** How the step stands, in a few words. */
  summary: ReactNode
  mark: RunStatus
  /** What a press does ("Start", "Hide"); null while the step's state is still being read. */
  verb: string | null
  open: boolean
  done: boolean
  /** The next step to do. */
  current?: boolean
  onToggle: () => void
  /** Called when the person uses the open body, by pointer or keyboard. */
  onUse?: () => void
  before?: ReactNode
  children: ReactNode
}) {
  const use: { onClickCapture?: MouseEventHandler; onKeyDownCapture?: KeyboardEventHandler } = onUse ? { onClickCapture: onUse, onKeyDownCapture: onUse } : {}
  return (
    <li id={id} className="scroll-mt-chrome" data-step={step} data-done={done || undefined}>
      {before}
      <button
        type="button"
        aria-expanded={open}
        aria-controls={`${id}-body`}
        aria-current={current ? 'step' : undefined}
        onClick={onToggle}
        className="flex min-h-11 w-full min-w-0 items-center gap-x-2 px-4 py-2 text-left max-sm:flex-wrap hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand"
      >
        <StatusMark status={mark} />
        <span className="shrink-0 text-sm font-semibold text-fg">{`${number}. ${label}`}</span>
        <span className="min-w-0 flex-1 truncate text-xs text-fg-muted max-sm:order-last max-sm:basis-full max-sm:whitespace-normal max-sm:pl-6">
          {summary}
        </span>
        {/* The verb names its step: three bare "Change" links read the same (scorecard 2026-12-02). */}
        {verb ? <span className="ml-auto shrink-0 text-xs font-medium text-link">{verb}</span> : null}
      </button>
      {open ? (
        <div id={`${id}-body`} className="border-t border-rule-subtle px-4 py-3" {...use}>
          {children}
        </div>
      ) : null}
    </li>
  )
}
