/**
 * FILE: apps/admin/src/components/reports/CloseReasonSelect.tsx
 * PURPOSE: The "Why close it?" picker inside the list and bulk close dialogs,
 *          with the exact message the reporter will see underneath, and an
 *          optional "Anything to add?" line kept as a team note with the
 *          close (live walk 2026-12-05: saying why took a second step, a
 *          separate note after closing).
 */

import { CLOSE_NOTE_MAX, QUICK_CLOSE_REASONS, closeReasonNotice } from '../../lib/closeReasons'

interface Props {
  value: string
  onChange: (value: string) => void
  /** Reports being closed, for the "Each reporter sees" wording. */
  count?: number
  /** The optional note in your own words. The field shows only when both are passed. */
  note?: string
  onNoteChange?: (value: string) => void
}

export function CloseReasonSelect({ value, onChange, count = 1, note, onNoteChange }: Props) {
  // "Same as another report" needs the report grouped first: the report page offers it.
  const reasons = QUICK_CLOSE_REASONS
  return (
    <div className="mt-3 space-y-1.5">
      <label className="block text-xs font-medium text-fg-secondary" htmlFor="close-reason">
        Why close {count === 1 ? 'it' : 'them'}?
      </label>
      <select
        id="close-reason"
        value={value}
        onChange={(e) => onChange(e.currentTarget.value)}
        className="w-full rounded-sm border border-edge-subtle bg-surface-raised px-2 py-1.5 text-sm text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
      >
        <option value="">No reason</option>
        {reasons.map((r) => (
          <option key={r.value} value={r.value}>
            {r.label}
          </option>
        ))}
      </select>
      <p className="text-xs text-fg-muted">{closeReasonNotice(value, count)}</p>
      {note !== undefined && onNoteChange && <CloseNoteField value={note} onChange={onNoteChange} count={count} />}
    </div>
  )
}

/** "Anything to add?": optional, kept as a team note on each closed report. */
export function CloseNoteField({ value, onChange, count = 1, disabled = false }: { value: string; onChange: (value: string) => void; count?: number; disabled?: boolean }) {
  return (
    <div className="space-y-1.5 pt-1.5">
      <label className="block text-xs font-medium text-fg-secondary" htmlFor="close-note">
        Anything to add? (optional)
      </label>
      <input
        id="close-note"
        type="text"
        value={value}
        maxLength={CLOSE_NOTE_MAX}
        disabled={disabled}
        onChange={(e) => onChange(e.currentTarget.value)}
        placeholder="Why, in your own words"
        className="w-full rounded-sm border border-edge-subtle bg-surface-raised px-2 py-1.5 text-sm text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
        data-testid="close-note"
      />
      <p className="text-xs text-fg-muted">Kept as a team note on {count === 1 ? 'the report' : 'each report'}. The reporter does not see it.</p>
    </div>
  )
}
