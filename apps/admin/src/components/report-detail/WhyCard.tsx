/**
 * FILE: apps/admin/src/components/report-detail/WhyCard.tsx
 * PURPOSE: The argument at the top of "Why Mushi Mushi thinks this" (North Star R4/G7, the owner's
 *          spec 2026-12-14): Claim, Grounds, How sure (○ ◐ ●) and What would prove this wrong, each
 *          from what the diagnosis stored (lib/whyCard.ts). A row with nothing stored is left out.
 *          Nothing renders without a claim. The step-by-step diagnosis map stays below it.
 */

import { whyRows, type WhyReport } from '../../lib/whyCard'
import type { RungView } from '../../lib/evidenceRung'

export function WhyCard({ report, rung }: { report: WhyReport; rung: RungView }) {
  const rows = whyRows(report, rung)
  if (rows.length === 0) return null
  return (
    <dl className="grid gap-x-6 gap-y-2 text-xs sm:grid-cols-2" data-testid="why-card">
      {rows.map((r) => (
        <div
          key={r.id}
          data-testid={`why-${r.id}`}
          className={r.id === 'falsifier' ? 'rounded-sm bg-surface-overlay px-2 py-1.5 sm:col-span-2' : 'min-w-0'}
        >
          <dt className="font-semibold text-fg">{r.label}</dt>
          <dd className="whitespace-pre-line text-fg-secondary wrap-break-word" title={r.id === 'qualifier' ? rung.hint : undefined}>
            {r.text}
          </dd>
        </div>
      ))}
    </dl>
  )
}
