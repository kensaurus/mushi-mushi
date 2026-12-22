/**
 * FILE: apps/admin/src/components/report-detail/DerivedLabels.tsx
 * PURPOSE: The old Category and Severity, small, under the Felt · Broke · Saw strip (North Star R2,
 *          the owner's spec 2026-12-14). They are labels derived from the breakdown, kept for the API
 *          and the filters. When a checked breakdown says otherwise, the breakdown wins: the stored
 *          category shows struck through, marked "derived", beside the breakdown's own category.
 *          Rules: lib/derivedLabels.ts. Changing them stays in the triage row below.
 *          Hidden without a breakdown, like the strip: then there is nothing to derive from.
 */

import { derivedCategory, severityNote, type DerivedLabelsReport } from '../../lib/derivedLabels'

export function DerivedLabels({ report }: { report: DerivedLabelsReport }) {
  const category = derivedCategory(report)
  if (!category) return null
  const severity = severityNote(report)
  return (
    <section
      aria-label="Labels derived from the breakdown"
      className="flex flex-wrap items-baseline gap-x-4 gap-y-1 border-t border-rule-subtle pt-2.5 text-xs text-fg-secondary"
      data-testid="derived-labels"
    >
      <span data-testid="derived-category" data-conflict={category.conflict || undefined}>
        <span className="font-semibold">Category </span>
        {category.conflict ? (
          <>
            <s data-testid="derived-category-old" title="The breakdown wins: this label disagrees with it.">
              {category.stored}
            </s>{' '}
            <span className="font-semibold text-fg" data-testid="derived-category-new">{category.derived}</span>
            <span> · derived from the breakdown</span>
          </>
        ) : category.unchecked ? (
          <>
            <span className="text-fg">{category.stored ?? 'Not set'}</span>
            <span> · not derived yet: the breakdown is not checked</span>
          </>
        ) : (
          <>
            <span className="text-fg">{category.stored ?? category.derived}</span>
            <span> · derived from the breakdown</span>
          </>
        )}
      </span>
      <span data-testid="derived-severity">
        <span className="font-semibold">Severity </span>
        <span className="text-fg">{severity.label}</span>
        <span> · {severity.note}</span>
      </span>
    </section>
  )
}
