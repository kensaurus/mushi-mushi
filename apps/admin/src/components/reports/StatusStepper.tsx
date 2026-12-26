/**
 * FILE: apps/admin/src/components/reports/StatusStepper.tsx
 * PURPOSE: Where a bug is on its way to fixed: Received, Sorted, Fixing, Live, Confirmed, drawn as
 *          its way (signal/BugWay). Live is not the end: nobody has shown yet that the fix works for
 *          people (ADR 0139), so only Confirmed is all green. Severity is never drawn here: the panel
 *          says it once (ADR 0147).
 */

import { BugWay } from '../signal/BugWay'
import { StatusMark } from '../signal/StatusMark'
import { wayOfBug, type BugState } from '../../lib/bugState'
import type { WayStep } from '../../lib/bugWay'

export function StatusStepper({ status, state, when, className = '' }: { status: string; state?: BugState | null; when?: Partial<Record<WayStep, string | null>>; className?: string }) {
  const way = wayOfBug(state, status)
  if (!way) {
    return (
      <p className={`flex items-center gap-1.5 text-sm text-fg-secondary ${className}`} data-testid="status-stepper-word">
        <StatusMark status="cancelled" size={12} />
        Dismissed
      </p>
    )
  }
  return <BugWay {...way} when={when} className={className} />
}
