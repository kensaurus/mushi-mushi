/**
 * FILE: apps/admin/src/components/report-detail/WorkflowStepOverride.tsx
 * PURPOSE: The report's raw workflow step (`reports.status`), set by hand. ADR 0075 §4: a bug has
 *          one status, the server's bug_state at the top of its page. The workflow step is how
 *          Mushi files the bug internally; showing it as a "Status" select beside Severity put
 *          three statuses on one page ("Fix failed", "Classified", "Waiting on the owner"; ADR
 *          0131, live walk 2026-12-08, finding 2). So it lives under "More actions", named for
 *          what it is: a manual correction. The real moves have their own buttons: close ("Not a
 *          code bug"), reopen and close as fixed (the status bar), and a fix.
 *
 *          The step list is shared with ReportTriageBar, which still shows a Status select on a
 *          server too old to send bug_state.
 */

import { SelectField } from '../ui'
import { STATUS_LABELS } from '../../lib/tokens'

/**
 * One option per label: 'resolved' is the legacy spelling of 'fixed' (both read "Fixed"), so
 * listing both showed "Fixed" twice. A legacy row selects the option that shares its label.
 */
export const WORKFLOW_STEPS = ['new', 'classified', 'fixing', 'fixed', 'verified', 'reopened', 'dismissed'] as const

export function selectableStatus(status: string): string {
  if ((WORKFLOW_STEPS as readonly string[]).includes(status)) return status
  const label = STATUS_LABELS[status]
  return WORKFLOW_STEPS.find((s) => STATUS_LABELS[s] === label) ?? status
}

/** By hand, closing is not a step: it asks why first, through "Not a code bug". */
const OVERRIDE_STEPS = WORKFLOW_STEPS.filter((s) => s !== 'dismissed')

interface Props {
  status: string
  onTriage: (updates: Record<string, string>) => Promise<unknown>
  saving: boolean
}

export function WorkflowStepOverride({ status, onTriage, saving }: Props) {
  const current = selectableStatus(status)
  const listed = (OVERRIDE_STEPS as readonly string[]).includes(current)
  return (
    <div className="flex flex-wrap items-end gap-2" data-testid="workflow-step-override">
      <SelectField
        label="Set the workflow step by hand"
        value={current}
        onChange={(e) => void onTriage({ status: e.currentTarget.value })}
        disabled={saving}
        className="!w-auto"
      >
        {/* A closed bug shows where it is; it reopens from the status bar. */}
        {!listed && (
          <option value={current} disabled>
            {STATUS_LABELS[current] ?? current}
          </option>
        )}
        {OVERRIDE_STEPS.map((s) => (
          <option key={s} value={s}>
            {STATUS_LABELS[s] ?? s}
          </option>
        ))}
      </SelectField>
      <p className="pb-1.5 text-xs text-fg-muted">Mushi Mushi moves this itself. The bug&apos;s status is the line at the top.</p>
    </div>
  )
}
