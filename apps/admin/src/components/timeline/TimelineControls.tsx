/**
 * FILE: apps/admin/src/components/timeline/TimelineControls.tsx
 * PURPOSE: The Timeline's role-aware controls (ADR 0072):
 *          - a viewer reads which shots are kept and gets no button to pin or keep one;
 *          - a run links to /ux-runs only for an operator (that page is
 *            operator-only); a builder gets the run's screens on this page.
 */

import { Link } from 'react-router-dom'
import { formatCost, type TimelinePoint } from '../../lib/timeline'

export function KeepForeverButton({ pinned, canEdit, onToggle }: { pinned: boolean; canEdit: boolean; onToggle: () => void }) {
  if (!canEdit) return pinned ? <span className="self-start text-xs text-fg-secondary">Kept forever</span> : null
  return (
    <button
      type="button"
      aria-pressed={pinned}
      onClick={onToggle}
      className="self-start text-2xs text-fg-secondary underline underline-offset-2 hover:text-fg"
      title={pinned ? 'Kept forever. Click to let the retention setting remove it.' : 'Keep this shot beyond the retention setting.'}
    >
      {pinned ? 'Kept forever' : 'Keep forever'}
    </button>
  )
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "20261127-091500-ab3d" → "27 Nov": the day a run's id starts with. */
function runDay(localRunId: string): string {
  const m = /^(\d{4})(\d{2})(\d{2})/.exec(localRunId)
  const month = m ? MONTHS[Number(m[2]) - 1] : undefined
  return m && month ? `${Number(m[3])} ${month}` : localRunId.slice(0, 8)
}

/** The runs behind a stop: links for an operator, the run's screens on this page for a builder. */
export function RunLinks({ runs, isOperator, onShowScreens }: { runs: TimelinePoint['runs']; isOperator: boolean; onShowScreens: () => void }) {
  if (!runs.length) return <span className="text-xs text-fg-secondary">No screen repair in this window</span>
  return (
    <ul className="flex flex-col gap-0.5">
      {runs.slice(0, 4).map((r) => {
        // Plain words (owner's re-check 2026-12-01, U4): "Check of 27 Nov", never "Scorecard 20261127".
        const label = `${r.kind === 'scorecard' ? 'Check' : 'Screen repair'} of ${runDay(r.local_run_id)}`
        return (
          <li key={r.id} className="text-xs">
            {isOperator ? (
              <Link
                className="text-link underline underline-offset-2"
                to={r.kind === 'scorecard' ? `/ux-runs?view=scorecard&run=${encodeURIComponent(r.local_run_id)}` : `/ux-runs?run=${encodeURIComponent(r.local_run_id)}`}
              >
                {label}
              </Link>
            ) : (
              <span className="text-fg">{label}</span>
            )}
            <span className="text-fg-muted"> · {formatCost(r.cost_usd)}</span>
          </li>
        )
      })}
      {runs.length > 4 && <li className="text-2xs text-fg-muted">and {runs.length - 4} more</li>}
      {!isOperator && (
        <li>
          <button type="button" onClick={onShowScreens} className="text-2xs text-brand underline underline-offset-2">
            See their screens below
          </button>
        </li>
      )}
    </ul>
  )
}
