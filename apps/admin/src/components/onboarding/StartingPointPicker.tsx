/**
 * FILE: apps/admin/src/components/onboarding/StartingPointPicker.tsx
 * PURPOSE: "What do you want Mushi to do first?" (ADR 0128 decision 1). A native fieldset of six
 *          radios and one button: arrow keys move the choice (and check it, WAI-ARIA APG), nothing
 *          advances until the button or Enter. A suggestion from the sign-up is pre-selected,
 *          never submitted for the person.
 */

import { useId, useState, type FormEvent } from 'react'
import { Btn } from '../ui'
import { GOAL_OPTIONS, type GoalId } from '../../lib/startingPoint'

interface Props {
  /** The answer to pre-select: the saved goal, or a suggestion from the sign-up. */
  initial: GoalId | null
  onChoose: (goal: GoalId) => void | Promise<void>
  /** First run: "Continue"; Home and Settings: "Save". */
  submitLabel?: string
  /** A smaller heading where the picker sits inside a section (Home, Settings). */
  compact?: boolean
  onCancel?: () => void
  testId?: string
}

export function StartingPointPicker({ initial, onChoose, submitLabel = 'Continue', compact = false, onCancel, testId = 'starting-point-picker' }: Props) {
  const [choice, setChoice] = useState<GoalId | null>(initial)
  const [busy, setBusy] = useState(false)
  const name = useId()
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!choice || busy) return
    setBusy(true)
    try {
      await onChoose(choice)
    } finally {
      setBusy(false)
    }
  }
  return (
    <form onSubmit={(e) => void submit(e)} data-testid={testId} className="space-y-3">
      <fieldset className="space-y-1.5">
        <legend className={compact ? 'mb-1 text-sm font-medium text-fg' : 'mb-2 text-base font-semibold text-fg'}>
          What do you want Mushi Mushi to do first?
        </legend>
        {GOAL_OPTIONS.map((o) => (
          <label key={o.id} className="flex min-h-10 cursor-pointer items-center gap-2 text-sm text-fg sm:min-h-0">
            <input
              type="radio"
              name={name}
              value={o.id}
              checked={choice === o.id}
              onChange={() => setChoice(o.id)}
              className="h-4 w-4 shrink-0"
              data-testid={`starting-point-${o.id}`}
            />
            <span>
              {o.label}
              {o.hint ? <span className="text-fg-muted">: {o.hint}</span> : null}
            </span>
          </label>
        ))}
      </fieldset>
      <div className="flex flex-wrap items-center gap-3">
        <Btn kind="save" type="submit" size="sm" disabled={!choice} loading={busy} data-testid={`${testId}-submit`}>
          {submitLabel}
        </Btn>
        {onCancel ? (
          <Btn kind="quiet" type="button" size="sm" variant="ghost" onClick={onCancel}>
            Cancel
          </Btn>
        ) : (
          <span className="text-2xs text-fg-muted">You can change this later on Home or in Settings.</span>
        )}
      </div>
    </form>
  )
}
