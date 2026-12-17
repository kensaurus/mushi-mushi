/**
 * FILE: apps/admin/src/components/reports/ProvenanceTag.tsx
 * PURPOSE: "Read in code · Suspected" beside a finding an audit worked out from code (lib/reportProvenance.ts).
 *          Quiet unless it was checked: muted words and a hairline, the meaning in the tooltip. Nothing
 *          for a report someone lived or a monitor measured.
 */

import { provenanceTag, type ProvenanceFields } from '../../lib/reportProvenance'

export function ProvenanceTag({ report, className = '' }: { report: ProvenanceFields; className?: string }) {
  const tag = provenanceTag(report)
  if (!tag) return null
  return (
    <span
      className={`inline-flex shrink-0 items-center rounded-sm border border-edge-subtle px-1 text-2xs leading-tight ${tag.checked ? 'font-medium text-fg' : 'text-fg-muted'} ${className}`}
      title={tag.hint}
      data-testid="provenance-tag"
      data-checked={tag.checked ? 'yes' : 'no'}
    >
      {tag.word}
    </span>
  )
}
