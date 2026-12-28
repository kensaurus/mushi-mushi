/**
 * FILE: apps/admin/src/components/bug/SeverityBlock.tsx
 * PURPOSE: How bad a bug is, as a filled block: the severity's colour, its shape and its word. A finding read in
 *          the code that nobody checked keeps its colour under stripes, with a question mark (ADR 0143, 0169):
 *          the colour alone would claim more than anyone knows.
 */

import type { ReactNode } from 'react'
import { mayBeRed, type ProvenanceFields } from '../../lib/reportProvenance'
import { severityLook } from '../../lib/severityTraffic'
import { SeverityMark } from '../signal/SeverityMark'

export const NOT_SURE = 'Not sure yet: Mushi Mushi read this in the code, and nobody has checked it.'

export function SeverityBlock({ row, mark, className = '' }: {
  row: ProvenanceFields & { severity: string | null | undefined }
  /** In place of the shape: the box to tick. */
  mark?: ReactNode
  className?: string
}) {
  const s = severityLook(row.severity)
  const unsure = Boolean(row.severity) && !mayBeRed(row)
  return (
    <span className={`sev-block ${s.bg} ${s.on} ${className}`} data-severity={s.key} data-unsure={unsure || undefined} data-testid="severity-block" title={unsure ? NOT_SURE : row.severity ? undefined : 'Not scored yet'}>
      {mark ?? <SeverityMark severity={row.severity} flat className="size-3.25" />}
      <span data-word="">{s.label}{unsure ? <span aria-hidden="true">?</span> : null}</span>
      {unsure ? <span className="sr-only">. {NOT_SURE}</span> : null}
    </span>
  )
}
