/**
 * FILE: apps/admin/src/components/reports/CloseReasonSelect.tsx
 * PURPOSE: The "Why close it?" picker inside the list and bulk close dialogs,
 *          with the exact message the reporter will see underneath, and an
 *          optional "Anything to add?" line kept as a team note with the
 *          close (live walk 2026-12-05: saying why took a second step, a
 *          separate note after closing).
 */

import {
  CLOSE_NOTE_MAX,
  CLOSE_REASONS,
  QUICK_CLOSE_REASONS,
  closeReasonNotice,
  closeTakesReporterLine,
  defaultReporterLine,
  duplicateOfId,
  type ReporterNoticeChoice,
} from '../../lib/closeReasons'
import { ReporterLineField } from './ReporterLineField'

interface Props {
  value: string
  onChange: (value: string) => void
  /** Reports being closed, for the "Each reporter sees" wording. */
  count?: number
  /** The optional note in your own words. The field shows only when both are passed. */
  note?: string
  onNoteChange?: (value: string) => void
  /**
   * One report (the row's close dialog): also offer "Same as another report", with the other
   * report's link or id, as the report page does (G6, 2026-12-06). A bulk close leaves it out:
   * the bulk endpoint takes no other report.
   */
  sameAs?: { selfId: string; value: string; onChange: (value: string) => void }
  /**
   * What the reporter reads, or why they are not told (P1-E, 2026-12-09): prefilled per reason and
   * editable. The quoted message below the picker gives way to it.
   */
  reporterNotice?: { value: ReporterNoticeChoice; onChange: (value: ReporterNoticeChoice) => void }
}

export function CloseReasonSelect({ value, onChange, count = 1, note, onNoteChange, sameAs, reporterNotice }: Props) {
  const reasons = sameAs ? CLOSE_REASONS : QUICK_CLOSE_REASONS
  const sameAsId = sameAs ? duplicateOfId(sameAs.value, sameAs.selfId) : null
  const pick = (next: string) => {
    // A line nobody edited follows the reason; an edited one stays.
    if (reporterNotice && reporterNotice.value.line.trim() === defaultReporterLine(value)) {
      reporterNotice.onChange({ ...reporterNotice.value, line: defaultReporterLine(next) })
    }
    onChange(next)
  }
  return (
    <div className="mt-3 space-y-1.5">
      <label className="block text-xs font-medium text-fg-secondary" htmlFor="close-reason">
        Why close {count === 1 ? 'it' : 'them'}?
      </label>
      <select
        id="close-reason"
        value={value}
        onChange={(e) => pick(e.currentTarget.value)}
        className="w-full rounded-sm border border-edge-subtle bg-surface-raised px-2 py-1.5 text-sm text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
      >
        <option value="">No reason</option>
        {reasons.map((r) => (
          <option key={r.value} value={r.value}>
            {r.label}
          </option>
        ))}
      </select>
      {reporterNotice && closeTakesReporterLine(value) ? (
        <ReporterLineField reason={value} value={reporterNotice.value} onChange={reporterNotice.onChange} count={count} />
      ) : (
        <p className="text-xs text-fg-muted">{closeReasonNotice(value, count)}</p>
      )}
      {sameAs && value === 'duplicate' && (
        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-fg-secondary" htmlFor="close-same-as-row">
            Same as which report?
          </label>
          <input
            id="close-same-as-row"
            type="text"
            value={sameAs.value}
            onChange={(e) => sameAs.onChange(e.currentTarget.value)}
            placeholder="Paste its link or id"
            className="w-full rounded-sm border border-edge-subtle bg-surface-raised px-2 py-1.5 text-sm text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
            data-testid="close-same-as-row"
          />
          <p className="text-xs text-fg-muted">
            {sameAs.value.trim() && !sameAsId ? 'That is not a report link or id.' : 'Its reporter follows the other report.'}
          </p>
        </div>
      )}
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
