/**
 * The steps of one open run, one under the other on a line: what is done, which one it is on, what is
 * left. The same marks as the run's row (signal/StepLine), with room for each step's name, its state
 * in words and the links to the agent and the pull request.
 */

import type { ReactNode } from 'react'
import { StatusMark, STATUS_INK, STATUS_WORD } from '../signal/StatusMark'
import { reachedStep, type LineStep } from '../signal/StepLine'

// mushi-mushi-allowlist: the mark's column, the step, its links
const STEP = 'grid grid-cols-[1rem_minmax(0,1fr)_auto] gap-x-2'

export function RunSteps({ steps, label, extra }: { steps: readonly LineStep[]; label: string; /** Links beside a step (its agent, its pull request). */ extra?: (index: number) => ReactNode }) {
  if (steps.length === 0) return <p className="text-sm text-fg-secondary">The steps are not here yet.</p>
  const at = reachedStep(steps)
  return (
    <ol aria-label={label} className="flex flex-col" data-testid="run-steps">
      {steps.map((s, i) => (
        <li key={s.id} aria-current={i === at ? 'step' : undefined} data-status={s.status} className={STEP}>
          <span className="flex flex-col items-center" aria-hidden="true">
            <span className="flex h-5 items-center"><StatusMark status={s.status} /></span>
            {i < steps.length - 1 ? <span className={`min-h-3 flex-1 border-l-2 ${i < at ? 'border-solid border-fg-secondary' : 'border-dotted border-edge'}`} /> : null}
          </span>
          <span className="min-w-0 pb-3 text-sm">
            <span className={s.status === 'cancelled' ? 'text-fg-muted line-through' : i === at ? 'font-semibold text-fg' : 'text-fg'}>{s.label}</span>
            <span className={`ml-2 ${s.status === 'idle' || s.status === 'cancelled' ? 'text-fg-secondary' : STATUS_INK[s.status]}`}>{s.word ?? STATUS_WORD[s.status]}</span>
          </span>
          <span className="flex gap-2 text-sm">{extra?.(i)}</span>
        </li>
      ))}
    </ol>
  )
}
