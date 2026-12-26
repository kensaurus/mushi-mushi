/**
 * FILE: apps/admin/src/components/signal/StepLine.tsx
 * PURPOSE: A few steps in their order, drawn as marks on a line: the steps of an agent's run, a voice
 *          report on its way to a draft fix, a tester's report until it is answered. The mark is the console's own state mark (StatusMark), so a
 *          step reads the same here as in a list. The line is solid up to where the work has come and
 *          dotted after it.
 *
 *          Not for a bug (its way has a drawing of its own, BugWay), not for counts per stage (StageTrain),
 *          and not for a fallback order: there the first that works answers, so no later step is reached.
 *
 *   <StepLine label="Fix and ship" steps={steps} />         marks only, for a row
 *   <StepLine label="Fix and ship" steps={steps} names />   every step with its name, and when, where `at` is given
 */

import { consoleDate } from '../../lib/format'
import { RelativeTime } from '../ui'
import { STATUS_WORD, StatusMark, type RunStatus } from './StatusMark'

export interface LineStep {
  id: string
  /** Plain words: "Write the test". */
  label: string
  status: RunStatus
  /** The state in the page's own words ("Waits for you"); the console's word when left out. */
  word?: string
  /** When the step was reached (ISO). A step without a time shows none. */
  at?: string | null
}

const wordOf = (s: LineStep) => s.word ?? STATUS_WORD[s.status]
const titleOf = (s: LineStep) => `${s.label}: ${wordOf(s)}${s.at ? `, ${consoleDate(s.at, { time: true })}` : ''}`

/**
 * The step the line has reached: the first that is neither done nor left out; the last one when all are.
 * @internal Exported for tests.
 */
export function reachedStep(steps: readonly LineStep[]): number {
  const i = steps.findIndex((s) => s.status !== 'passed' && s.status !== 'cancelled')
  return i < 0 ? steps.length - 1 : i
}

/**
 * What the marks say, for who cannot see them.
 * @internal Exported for tests.
 */
export function stepLineInWords(steps: readonly LineStep[]): string {
  if (steps.length === 0) return 'No steps'
  const at = reachedStep(steps)
  const s = steps[at]!
  return `step ${at + 1} of ${steps.length}, ${s.label}: ${wordOf(s)}`
}

export function StepLine({ steps, label, names = false, className = '' }: { steps: readonly LineStep[]; /** What the steps belong to. */ label: string; names?: boolean; className?: string }) {
  if (steps.length === 0) return null
  const at = reachedStep(steps)
  const joint = (i: number) => (i <= at ? 'border-solid border-fg-secondary' : 'border-dotted border-edge')
  if (!names) {
    return (
      <span role="img" aria-label={`${label}: ${stepLineInWords(steps)}`} className={`inline-flex min-w-0 flex-wrap items-center gap-y-1 ${className}`} data-testid="step-line">
        {steps.map((s, i) => (
          <span key={s.id} className="inline-flex items-center" title={titleOf(s)} data-status={s.status}>
            {i > 0 ? <span className={`w-3 border-t-2 ${joint(i)}`} data-joint={i <= at ? 'done' : 'ahead'} /> : null}
            <StatusMark status={s.status} />
          </span>
        ))}
      </span>
    )
  }
  return (
    <ol aria-label={label} className={`flex min-w-0 flex-wrap items-center gap-y-1.5 text-sm ${className}`} data-testid="step-line">
      {steps.map((s, i) => (
        <li key={s.id} className="inline-flex min-w-0 items-center" aria-current={i === at ? 'step' : undefined} data-status={s.status}>
          {i > 0 ? <span aria-hidden="true" className={`mx-1.5 w-4 shrink-0 border-t-2 ${joint(i)}`} data-joint={i <= at ? 'done' : 'ahead'} /> : null}
          <StatusMark status={s.status} label={wordOf(s)} />
          <span className={`ml-1 min-w-0 ${s.status === 'cancelled' ? 'text-fg-muted line-through' : i === at ? 'font-semibold text-fg' : 'text-fg-secondary'}`}>{s.label}</span>
          {s.at ? <span className="ml-1 whitespace-nowrap text-fg-secondary"><RelativeTime value={s.at} /></span> : null}
        </li>
      ))}
    </ol>
  )
}
