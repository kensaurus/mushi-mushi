/**
 * FILE: apps/admin/src/components/home/ActivationChecklist.tsx
 * PURPOSE: Home's "First steps": the account's activation steps (lib/activationChecklist.ts), or,
 *          once the person picked a starting point, that goal's steps (lib/firstStepsCopy.ts,
 *          ADR 0128). One line each with a done mark, and one button for the next open step.
 *          The page decides whether it shows at all; once every required step is done it is gone.
 *          Where the starting point applies, the header carries "Change" (the same question,
 *          inline) or "Pick a starting point".
 */

import { useState } from 'react'
import { Btn, Section } from '../ui'
import { IconCheck } from '../icons'
import type { ActivationChecklistView } from '../../lib/activationChecklist'
import type { FirstStepsView } from '../../lib/firstStepsCopy'
import type { GoalId } from '../../lib/startingPoint'
import { docsUrl } from '../../lib/docsUrl'
import { StartingPointPicker } from '../onboarding/StartingPointPicker'

interface Props {
  view: ActivationChecklistView | FirstStepsView
  /** Something else on Home is already the main button (Needs you), so this one is quiet. */
  quiet?: boolean
  /** The starting point applies to this app: offer to pick or change it (ADR 0128 decision 6). */
  startingPoint?: { goal: GoalId | null; onChoose: (goal: GoalId) => void | Promise<void> }
}

export function ActivationChecklist({ view, quiet = false, startingPoint }: Props) {
  const [changing, setChanging] = useState(false)
  const total = 'total' in view ? view.total : view.rows.length
  const guide = 'guide' in view ? view.guide : null
  return (
    <Section
      title="First steps"
      id="home-first-steps"
      action={
        <span className="flex items-center gap-3 text-2xs text-fg-muted">
          <span>
            {view.doneCount} of {total} done
          </span>
          {startingPoint && !changing ? (
            <Btn kind="open" size="sm" variant="link" onClick={() => setChanging(true)} data-testid="home-first-steps-change">
              {startingPoint.goal ? 'Change' : 'Pick a starting point'}
            </Btn>
          ) : null}
        </span>
      }
    >
      {startingPoint && changing ? (
        <StartingPointPicker
          compact
          initial={startingPoint.goal}
          submitLabel="Save"
          testId="home-starting-point"
          onCancel={() => setChanging(false)}
          onChoose={async (goal) => {
            await startingPoint.onChoose(goal)
            setChanging(false)
          }}
        />
      ) : (
        <div className="flex flex-wrap items-end justify-between gap-3" data-testid="home-first-steps" data-goal={'goal' in view ? view.goal : undefined}>
          <div className="min-w-0 space-y-2">
            <ol className="min-w-0 space-y-1">
              {view.rows.map((row) => (
                <li key={row.id} className="flex flex-wrap items-center gap-x-2 text-sm" data-testid={`home-first-step-${row.id}`} data-done={row.done}>
                  <span
                    aria-hidden
                    className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                      row.done ? 'border-ok bg-ok text-white' : 'border-edge'
                    }`}
                  >
                    {row.done && <IconCheck className="h-3 w-3" />}
                  </span>
                  <span className={row.done ? 'text-fg-muted line-through' : 'text-fg'}>{row.label}</span>
                  <span className="sr-only">{row.done ? '(done)' : '(not done yet)'}</span>
                  {row.why ? (
                    <p className="basis-full pl-6 text-2xs text-fg-muted" data-testid={`home-first-step-${row.id}-why`}>
                      {row.why}
                    </p>
                  ) : null}
                </li>
              ))}
            </ol>
            {guide ? (
              <a className="text-2xs text-fg-secondary underline" href={docsUrl(guide.path)} target="_blank" rel="noreferrer" data-testid="home-first-steps-guide">
                {guide.label}
              </a>
            ) : null}
          </div>
          <Btn kind="open" size="sm" variant={quiet ? 'ghost' : 'primary'} to={view.next.to} data-testid="home-first-steps-next">
            {view.next.label}
          </Btn>
        </div>
      )}
    </Section>
  )
}
