/**
 * FILE: apps/admin/src/components/screens/FindingWhyDrawer.tsx
 * PURPOSE: The short decision "why is this not a problem?". It is a form, so
 *          it opens in a drawer rather than on the Screens status view.
 */

import { Btn } from '../ui'
import { Drawer } from '../Drawer'
import { NOT_A_PROBLEM_REASONS, type NotAProblemReason } from '../../lib/uxScorecard'

export function FindingWhyDrawer({
  open,
  onClose,
  id,
  reason,
  note,
  busy,
  onReason,
  onNote,
  onSave,
  error = null,
}: {
  open: boolean
  onClose: () => void
  id: string
  reason: NotAProblemReason
  note: string
  busy: boolean
  onReason: (reason: NotAProblemReason) => void
  onNote: (note: string) => void
  onSave: () => void
  /** A failed save, shown in this drawer while the form is open. */
  error?: string | null
}) {
  return (
    <Drawer open={open} onClose={onClose} title="Why is it not a problem?" width="sm">
      <div id={`${id}-why`} className="flex max-w-reading flex-col gap-2 px-4 py-3" data-testid="finding-why">
        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1 text-sm font-medium text-fg">Why is it not a problem?</legend>
          {NOT_A_PROBLEM_REASONS.map((r) => (
            <label key={r.id} className="flex min-h-8 items-center gap-2 text-sm text-fg-secondary max-sm:min-h-10">
              <input type="radio" name={`${id}-reason`} value={r.id} checked={reason === r.id} onChange={() => onReason(r.id)} />
              {r.label}
            </label>
          ))}
        </fieldset>
        <label className="flex flex-col gap-1 text-sm font-medium text-fg">
          A note (optional)
          <input
            value={note}
            onChange={(e) => onNote(e.target.value)}
            maxLength={500}
            className="min-h-10 rounded-md border border-edge bg-surface-raised px-3 py-2 text-sm font-normal text-fg"
            data-testid="finding-note"
          />
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <Btn kind="save" size="sm" onClick={onSave} loading={busy} disabled={busy} data-testid="finding-save-not-a-problem">
            Save
          </Btn>
          <Btn kind="quiet" size="sm" variant="ghost" onClick={onClose}>
            Cancel
          </Btn>
          <span className="text-xs text-fg-muted">The same problem on later checks stays marked and is not counted.</span>
        </div>
        {error ? (
          <p className="text-sm text-danger" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Drawer>
  )
}
