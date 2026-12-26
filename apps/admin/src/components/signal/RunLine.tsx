/**
 * FILE: apps/admin/src/components/signal/RunLine.tsx
 * PURPOSE: One line in place for a job a button started: it is running, how it ended, or that no
 *          answer came (lib/useFollowRun.ts). It stays until the next press, so nobody has to catch a toast.
 */

import type { ReactNode } from 'react'
import type { FollowState } from '../../lib/useFollowRun'
import { StatusMark, type RunStatus } from './StatusMark'

interface RunEnd {
  /** Only what the server reported; `idle` when it says nothing about good or bad. */
  status: RunStatus
  text: ReactNode
}

export function RunLine({ state, running, runningMark = 'running', ended, late, className = '', testId = 'run-line' }: {
  state: FollowState
  running: ReactNode
  /** `waiting` when the server only queued it: running is not known yet. */
  runningMark?: 'running' | 'waiting'
  /** Null when the page already shows the result in this place. */
  ended: RunEnd | null
  /** What to do when no answer came: where to look. */
  late: ReactNode
  className?: string
  testId?: string
}) {
  const now: RunEnd | null = state === 'running' ? { status: runningMark, text: running } : state === 'late' ? { status: 'slow', text: late } : state === 'ended' ? ended : null
  // The region stays mounted, so a screen reader hears each change.
  return (
    <div role="status" className={now ? className : undefined} data-testid={testId} data-state={state}>
      {now ? (
        <p className="flex items-start gap-1.5 text-sm text-fg-secondary">
          <StatusMark status={now.status} className="mt-1 shrink-0" />
          <span className="min-w-0 wrap-anywhere">{now.text}</span>
        </p>
      ) : null}
    </div>
  )
}
