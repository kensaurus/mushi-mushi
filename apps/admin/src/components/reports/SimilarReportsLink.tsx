/**
 * FILE: apps/admin/src/components/reports/SimilarReportsLink.tsx
 * PURPOSE: The "+N similar" chip on a grouped Bugs row, as a link that opens
 *          the group in the same list (URL `expand=`), so the reports it
 *          counts are one click away. It was plain text (live walk
 *          2026-12-05); only the small chevron beside the title opened them.
 */

import { Link, useLocation } from 'react-router-dom'
import { Tooltip } from '../ui'
import { toggleExpandParam, variantChip } from './reportDisplayRows'

interface Props {
  groupKey: string
  /** Rows in the group, including this one (>1). */
  variantCount: number
  appCount?: number
  expanded: boolean
  className?: string
}

export function SimilarReportsLink({ groupKey, variantCount, appCount = 1, expanded, className = '' }: Props) {
  const location = useLocation()
  const chip = variantChip(variantCount, appCount)
  const search = toggleExpandParam(new URLSearchParams(location.search), groupKey).toString()
  return (
    <Tooltip portal content={expanded ? 'Hide them' : `Show ${chip.tooltip}`}>
      <Link
        to={{ pathname: location.pathname, search: search ? `?${search}` : '' }}
        replace
        aria-expanded={expanded}
        onClick={(e) => e.stopPropagation()}
        className={`shrink-0 whitespace-nowrap rounded-sm px-1.5 py-px text-2xs text-fg-secondary underline underline-offset-2 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 ${className}`}
        data-testid="report-row-similar"
      >
        {chip.label}
      </Link>
    </Tooltip>
  )
}
