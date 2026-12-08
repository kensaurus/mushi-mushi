/**
 * FILE: apps/admin/src/components/reports/BreakdownFilterChips.tsx
 * PURPOSE: The Bugs list's "How it broke" chips (ADR 0131): one per breakdown family, in
 *          plain words ("Time", "Reality", …), each a toggle on the `breakdown` URL param.
 *          A code set from Home ("breakdown=ack") shows as its own active chip with its label,
 *          so a deep link is never hidden. No counts: the list's own total says how many.
 */

import { FilterChip } from '../ui'
import { EB_FAMILY_LABEL } from '../../lib/experienceBreakdown'
import { BREAKDOWN_FAMILIES, breakdownFilterLabel, familyHint } from '../../lib/experienceView'

interface Props {
  /** The current `breakdown` value: '' (none), a family letter, or a code. */
  value: string
  onSetFilter: (key: string, value: string) => void
}

export function BreakdownFilterChips({ value, onSetFilter }: Props) {
  const isFamily = (BREAKDOWN_FAMILIES as readonly string[]).includes(value)
  const codeLabel = value && !isFamily ? breakdownFilterLabel(value) : null
  return (
    <div className="flex flex-wrap items-center gap-1.5 sm:shrink-0" role="group" aria-label="How it broke" data-testid="breakdown-filter">
      <span aria-hidden className="mx-1 hidden h-4 w-px shrink-0 bg-edge/60 sm:inline-block" />
      <span className="text-2xs font-medium text-fg-muted">How it broke:</span>
      {codeLabel && (
        <FilterChip label={codeLabel} active onClick={() => onSetFilter('breakdown', '')} hint="Clear this filter" />
      )}
      {BREAKDOWN_FAMILIES.map((f) => (
        <FilterChip
          key={f}
          label={EB_FAMILY_LABEL[f]}
          active={value === f}
          onClick={() => onSetFilter('breakdown', value === f ? '' : f)}
          hint={familyHint(f)}
        />
      ))}
    </div>
  )
}
