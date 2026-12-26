/**
 * FILE: apps/admin/src/components/onboarding/SetupCount.tsx
 * PURPOSE: Where a first run stands, over its one question: "1 of 4 done" and the four steps on a line,
 *          the same four the sidebar and Home count.
 */

import { StepLine, type LineStep } from '../signal/StepLine'
import { setupProgressLabel, type SetupRail } from '../../lib/setupRail'

export interface SetupProgress {
  done: number
  total: number
  steps?: readonly LineStep[]
}

export function setupProgressOf(rail: SetupRail): SetupProgress {
  return {
    done: rail.doneCount,
    total: rail.steps.length,
    steps: rail.steps.map((s) => ({ id: s.id, label: s.label, status: s.state === 'done' ? 'passed' : s.state === 'current' ? 'waiting' : 'idle', word: s.state === 'done' ? 'Done' : s.state === 'current' ? 'Next' : 'Later' })),
  }
}

export function SetupCount({ progress, 'data-testid': testId }: { progress: SetupProgress; 'data-testid'?: string }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-sm">
      <p className="font-semibold tabular-nums text-fg" data-testid={testId}>{setupProgressLabel(progress)}</p>
      {progress.steps ? <StepLine label="Set up" steps={progress.steps} names /> : null}
    </div>
  )
}
