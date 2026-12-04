/**
 * FILE: apps/admin/src/components/reports/FixedHowField.tsx
 * PURPOSE: "How was it fixed?" in every close-as-fixed dialog (ADR 0104).
 *          Optional: a commit, a PR link or a short note. The server keeps it
 *          as a team note with the close, so closing carries its evidence in
 *          one step (live walk 2026-12-04: the note was a separate step after
 *          closing, easy to forget).
 */

interface Props {
  value: string
  onChange: (value: string) => void
  /** Reports being closed: "How were they fixed?" for more than one. */
  count?: number
}

export function FixedHowField({ value, onChange, count = 1 }: Props) {
  return (
    <div className="mt-3 space-y-1.5">
      <label className="block text-xs font-medium text-fg-secondary" htmlFor="fixed-how">
        How {count === 1 ? 'was it' : 'were they'} fixed? (optional)
      </label>
      <input
        id="fixed-how"
        type="text"
        value={value}
        maxLength={1000}
        onChange={(e) => onChange(e.currentTarget.value)}
        placeholder="A commit, a PR link or a short note"
        className="w-full rounded-sm border border-edge-subtle bg-surface-raised px-2 py-1.5 text-sm text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
        data-testid="fixed-how"
      />
      <p className="text-xs text-fg-muted">Kept as a team note on {count === 1 ? 'the report' : 'each report'}. The reporter does not see it.</p>
    </div>
  )
}
