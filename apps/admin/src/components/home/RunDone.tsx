/**
 * FILE: apps/admin/src/components/home/RunDone.tsx
 * PURPOSE: On Home of a phone: how many bugs the person just decided one after the other (lib/needsYouRun).
 */

import { useState } from 'react'
import { finishedRun } from '../../lib/needsYouRun'
import { StatusMark } from '../signal/StatusMark'

/** @internal Exported for tests. */
export function runDoneWords({ decided, minutes }: { decided: number; minutes: number }): string {
  const bugs = decided === 1 ? '1 bug' : `${decided} bugs`
  // A run left open over lunch says nothing about how long it took.
  const time = minutes > 60 ? '' : minutes < 1 ? ' in under a minute' : minutes === 1 ? ' in 1 minute' : ` in ${minutes} minutes`
  return `You decided ${bugs}${time}.`
}

export function RunDone() {
  const [run] = useState(finishedRun)
  return run ? (
    <p role="status" className="flex items-center gap-2 text-sm font-medium text-fg" data-testid="home-run-done">
      <StatusMark status="passed" size={12} />
      {runDoneWords(run)}
    </p>
  ) : null
}
