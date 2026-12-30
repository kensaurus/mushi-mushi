/**
 * FILE: apps/admin/src/components/ux-runs/UxScreenState.tsx
 * PURPOSE: How a run left one screen, as a sign and its word: the same sign in the run's marks, in the list
 *          of screens and on the screen itself. The same for the run as a whole.
 */

import { UX_RUN_STATUS_LABEL, UX_STATUS_META, type UxShownRun, type UxSurfaceStatus } from '../../lib/uxRuns'
import type { StateMark } from '../signal/StateMarks'
import { StatusGlyph } from '../signal/StatusGlyph'
import { StatusMark, StatusPill, type RunStatus } from '../signal/StatusMark'

/** "Moved by another fix" is a warning, not a state of its own run. */
const SIGN: Record<UxSurfaceStatus, { status: RunStatus } | { tone: 'warn' }> = {
  accepted: { status: 'passed' },
  reverted: { status: 'failed' },
  regressed: { tone: 'warn' },
  blocked: { status: 'idle' },
  skipped: { status: 'cancelled' },
  iterating: { status: 'running' },
  baseline: { status: 'running' },
  // Not reached yet: nothing is wrong, so no amber.
  pending: { status: 'idle' },
  unfinished: { status: 'idle' },
}

const RUN: Record<UxShownRun, RunStatus> = { running: 'running', quiet: 'waiting', done: 'passed', failed: 'failed', stopped: 'cancelled' }

export function UxRunState({ status, label }: { status: UxShownRun; /** Its phase, while it runs. */ label?: string }) {
  return <StatusPill status={RUN[status]} label={label ?? UX_RUN_STATUS_LABEL[status]} strike={false} />
}

export function UxScreenState({ status }: { status: UxSurfaceStatus }) {
  const sign = SIGN[status]
  const { label, hint } = UX_STATUS_META[status]
  return (
    <span title={hint} className="inline-flex shrink-0 items-center gap-1.5 text-sm whitespace-nowrap text-fg">
      {'status' in sign ? <StatusMark status={sign.status} /> : <StatusGlyph tone={sign.tone} />}
      {label}
    </span>
  )
}

/** One screen as a mark; `label` is its name, or its number where only the counts are known. */
export function screenMark(id: string, label: string, status: UxSurfaceStatus, onOpen?: () => void): StateMark {
  return { id, label, word: UX_STATUS_META[status].label, onOpen, ...SIGN[status] }
}
