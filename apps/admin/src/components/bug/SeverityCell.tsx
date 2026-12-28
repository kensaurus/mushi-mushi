/**
 * FILE: apps/admin/src/components/bug/SeverityCell.tsx
 * PURPOSE: The left end of a bug's row: its severity as a filled block, and the box to tick in the shape's place
 *          while the row is pointed at, holds the keyboard or is being picked (on touch both stand there). A
 *          setup task or a test is not a bug, so it says what it is and has no fill.
 */

import { reportSourceKind, showsSeverity } from '../../lib/reportSourceKind'
import { ReportSourceTag } from '../reports/ReportSourceTag'
import type { ReportRow } from '../reports/types'
import { SeverityMark } from '../signal/SeverityMark'
import { SeverityBlock } from './SeverityBlock'

export function SeverityCell({ row, checked, onToggle, className = '' }: { row: ReportRow; checked: boolean; /** Absent for a viewer. */ onToggle?: () => void; className?: string }) {
  const bug = showsSeverity(reportSourceKind(row))
  const mark = (
    <span className="sev-tick" data-tick={onToggle ? '' : undefined}>
      {bug ? <SeverityMark severity={row.severity} flat className="size-3.25" /> : null}
      {onToggle ? (
        // The hand gets more than the box: 26 px in a row, 44 on a phone (bug-look.css).
        <label>
          <input type="checkbox" checked={checked} onChange={onToggle} aria-label={checked ? 'Deselect report' : 'Select report'} />
        </label>
      ) : null}
    </span>
  )
  if (bug) return <SeverityBlock row={row} mark={mark} className={className} />
  return (
    <span className={`sev-block bg-surface-overlay text-fg ${className}`} data-testid="severity-block">
      {mark}
      <span data-word=""><ReportSourceTag report={row} className="border-0! px-0!" /></span>
    </span>
  )
}
