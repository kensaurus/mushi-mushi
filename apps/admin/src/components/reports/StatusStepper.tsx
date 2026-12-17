/**
 * FILE: apps/admin/src/components/reports/StatusStepper.tsx
 * PURPOSE: Where a bug is on its way to fixed, as four steps with their names: Received → Classified →
 *          Fixing → Live (Confirmed once proved, ADR 0139). Done steps are green, the current one is
 *          the accent, the rest grey. Severity is never drawn here: the panel says it once (ADR 0147).
 *
 *          The bars are one image named with the step ("Status: Fixing, step 3 of 4"); the names under
 *          them repeat it for sighted readers, so they are hidden from a screen reader. Tooltip wraps
 *          its child in a span that is the flex item, so that span needs `flex-1` (2026-10-04: every
 *          bar rendered 0 px wide).
 */

import { Tooltip } from '../ui'
import { StatusMark } from '../signal/StatusMark'
import { CONFIRMED_WORD, DONE_STATUS_WORDS } from '../../lib/doneWords'

const STATUS_STEPS = ['new', 'classified', 'fixing', 'fixed'] as const
type StatusStep = (typeof STATUS_STEPS)[number]

const STEP_LABELS: Record<StatusStep, string> = {
  new: 'Received',
  classified: 'Classified',
  fixing: 'Fixing',
  // ADR 0139: never "Fixed" below E4.
  fixed: DONE_STATUS_WORDS.fixed,
}

/** Every stored status on the four steps; an unknown one reads as just received. */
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
  verified: 3,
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
  const label = (step: StatusStep) => (step === 'fixed' && status === 'verified' ? CONFIRMED_WORD : STEP_LABELS[step])
  // Live and Confirmed are the end: nothing is still under way there.
  const done = at === STATUS_STEPS.length - 1

  return (
    <div className={`flex w-full min-w-0 flex-col gap-1.5 ${className}`}>
      <div className="flex w-full min-w-0 gap-1" role="img" aria-label={`Status: ${label(STATUS_STEPS[at]!)}, step ${at + 1} of 4`}>
        {STATUS_STEPS.map((step, i) => (
          <Tooltip key={step} portal content={label(step)} className="min-w-0 flex-1">
            <span aria-hidden="true" className={`h-1 w-full rounded-xs ${i < at || done ? 'bg-ok' : i === at ? 'bg-accent' : 'bg-edge-subtle'}`} />
          </Tooltip>
        ))}
      </div>
      <div aria-hidden="true" className="flex gap-1 text-2xs text-fg-muted">
        {STATUS_STEPS.map((step, i) => (
          <span key={step} className={`min-w-0 flex-1 ${i === at ? 'font-semibold text-fg' : ''}`} data-current={i === at || undefined}>
            {label(step)}
          </span>
        ))}
      </div>
    </div>
  )
}
