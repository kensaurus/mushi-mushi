/**
 * FILE: apps/admin/src/components/fixes/MergeGateRefusal.tsx
 * PURPOSE: Show why a merge was refused (ADR 0088) and, for a project owner
 *          or admin, the "Merge anyway" choice with the reason the audit log
 *          keeps. Used by every console merge button (fix, Pull requests
 *          page, UX run).
 */

import { Checkbox, Input } from '../ui'
import { CHIP_TONE } from '../../lib/chipTone'
import { mergeGateTitle, refusalNeedsOwner, type MergeRefusal } from '../../lib/mergeGates'

interface Props {
  refusal: MergeRefusal
  override: boolean
  reason: string
  onOverrideChange: (next: boolean) => void
  onReasonChange: (next: string) => void
}

export function MergeGateRefusal({ refusal, override, reason, onOverrideChange, onReasonChange }: Props) {
  const gates = refusal.gates
  return (
    <div className={`rounded-sm px-2 py-1.5 text-2xs ${CHIP_TONE.danger}`} data-testid="merge-gate-refusal">
      {gates.length === 0 ? (
        <p>{refusal.message}</p>
      ) : (
        <>
          <p className="mb-1 font-medium">Mushi Mushi did not merge this pull request:</p>
          <ul className="mb-1 list-disc space-y-0.5 pl-4">
            {gates.map((g) => {
              const title = mergeGateTitle(g.code)
              return (
                <li key={g.code}>
                  {title ? <span className="font-medium">{title}. </span> : null}
                  {g.message}
                </li>
              )
            })}
          </ul>
        </>
      )}
      {refusal.overridable && (
        <div className="mt-1">
          <Checkbox label="Merge anyway" checked={override} onChange={onOverrideChange} />
          {override && (
            <div className="mt-1.5">
              <Input
                label="Why (kept in the audit log)"
                value={reason}
                maxLength={500}
                onChange={(e) => onReasonChange(e.target.value)}
                placeholder="Checked it by hand"
              />
            </div>
          )}
        </div>
      )}
      {refusalNeedsOwner(refusal) && <p className="mt-1">Only a project owner or admin can merge past this, with a reason.</p>}
    </div>
  )
}
