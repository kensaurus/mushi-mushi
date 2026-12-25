/**
 * FILE: apps/admin/src/components/reports/StatusStepper.tsx
 * PURPOSE: Where a bug is on its way to fixed, as steps with their names: Received → Classified →
 *          Fixing → Live → Confirmed. Live is not the end: nobody has shown yet that the fix works for
 *          people (ADR 0139), so only Confirmed is all green. Done steps are green, the current one is
 *          the accent, the rest grey. Severity is never drawn here: the panel says it once (ADR 0147).
 *
 *          The bars are one image named with the step ("Status: Fixing, step 3 of 5"); the names under
 *          them repeat it for sighted readers, so they are hidden from a screen reader. Tooltip wraps
 *          its child in a span that is the flex item, so that span needs `flex-1` (2026-10-04: every
 *          bar rendered 0 px wide).
 */

import { Tooltip } from '../ui'
import { StatusMark } from '../signal/StatusMark'
import { DONE_STATUS_WORDS } from '../../lib/doneWords'

const STATUS_STEPS = ['new', 'classified', 'fixing', 'fixed', 'verified'] as const
type StatusStep = (typeof STATUS_STEPS)[number]

const STEP_LABELS: Record<StatusStep, string> = {
  new: 'Received',
  classified: 'Classified',
  fixing: 'Fixing',
  // ADR 0139: never "Fixed" below E4.
  fixed: DONE_STATUS_WORDS.fixed,
  verified: DONE_STATUS_WORDS.verified,
}

/** Every stored status on the steps; an unknown one reads as just received. */
const STATUS_TO_INDEX: Record<string, number> = {
  classified: 1,
  triaged: 1,
  grouped: 1,
  dispatched: 1,
  // It came back: classified, and waiting for a new fix.
  reopened: 1,
  fixing: 2,
  fixed: 3,
  resolved: 3,
  completed: 3,
  verified: 4,
}

export function StatusStepper({ status, className = '' }: { status: string; className?: string }) {
  if (status === 'dismissed') {
    return (
      <p className={`flex items-center gap-1.5 text-sm text-fg-secondary ${className}`} data-testid="status-stepper-word">
        <StatusMark status="cancelled" size={12} />
        Dismissed
      </p>
    )
  }

  const at = STATUS_TO_INDEX[status] ?? 0
  const done = at === STATUS_STEPS.length - 1

  return (
    <div className={`flex w-full min-w-0 flex-col gap-1.5 ${className}`}>
      <div className="flex w-full min-w-0 gap-1" role="img" aria-label={`Status: ${STEP_LABELS[STATUS_STEPS[at]!]}, step ${at + 1} of ${STATUS_STEPS.length}`}>
        {STATUS_STEPS.map((step, i) => (
          <Tooltip key={step} portal content={STEP_LABELS[step]} className="min-w-0 flex-1">
            <span aria-hidden="true" className={`h-1 w-full rounded-xs ${i < at || done ? 'bg-ok forced-colors:bg-[CanvasText]' : i === at ? 'bg-accent forced-colors:bg-[Highlight]' : 'bg-edge-subtle forced-colors:bg-[GrayText]'}`} />
          </Tooltip>
        ))}
      </div>
      <div aria-hidden="true" className="flex justify-between gap-1 text-2xs text-fg-muted">
        {STATUS_STEPS.map((step, i) => (
          <span key={step} className={i === at ? 'font-semibold text-fg' : undefined} data-current={i === at || undefined}>
            {STEP_LABELS[step]}
          </span>
        ))}
      </div>
    </div>
  )
}
