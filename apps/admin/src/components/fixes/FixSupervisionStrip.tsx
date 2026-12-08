/**
 * FILE: apps/admin/src/components/fixes/FixSupervisionStrip.tsx
 * PURPOSE: How AI fixes were supervised over the last 30 days (ADR 0132,
 *          show only), as marks and bars, not sentences (DESIGN-SYSTEM.md,
 *          "Draw the state"):
 *            - shipped without a person reading the diff, out of shipped;
 *            - who decided each fix (person, fold agent, Mushi policy,
 *              external: ADR 0124's four kinds);
 *            - shipped fixes the regression watch flagged (ADR 0035).
 *          Data: `supervision` on GET /v1/admin/fixes/queue. A number the
 *          server could not read is "Not checked yet", never 0.
 */

import { BarCell } from '../signal/BarCell'
import { StackedShareBar, type ShareSegment } from '../charts/StackedShareBar'

export interface FixSupervision {
  days: number
  shipped: number
  shippedUnread: number | null
  byKind: { person: number; fold_agent: number; mushi_policy: number; external: number }
  regressed: number | null
}

function ratio(n: number | null, of: number, tone: 'danger' | 'warn', label: string) {
  if (n === null) return <span className="text-2xs text-fg-muted">Not checked yet</span>
  return <BarCell value={n} max={Math.max(of, 1)} tone={n > 0 ? tone : 'ok'} text={`${n}/${of}`} label={label} widthClass="w-12" />
}

export function FixSupervisionStrip({ data }: { data: FixSupervision | null | undefined }) {
  if (!data) return null
  const k = data.byKind
  const segments: ShareSegment[] = [
    { key: 'person', label: 'Person', value: k.person, barClass: 'bg-ok', textClass: 'text-ok', glyph: '●' },
    { key: 'fold_agent', label: 'Fold agent', value: k.fold_agent, barClass: 'bg-warn', textClass: 'text-warn', glyph: '■' },
    { key: 'mushi_policy', label: 'Mushi policy', value: k.mushi_policy, barClass: 'bg-info', textClass: 'text-info', glyph: '▲' },
    { key: 'external', label: 'External', value: k.external, barClass: 'bg-fg-secondary', textClass: 'text-fg-secondary', glyph: '◆' },
  ]
  return (
    <section aria-label={`Supervision, last ${data.days} days`} className="layout-section" data-testid="fix-supervision">
      <h2 className="mb-1 flex items-baseline gap-2 text-sm font-semibold text-fg">
        Supervision
        <span className="text-xs font-normal text-fg-muted">{data.days} d</span>
      </h2>
      <dl className="flex flex-wrap items-center gap-x-6 gap-y-1.5 text-2xs">
        <div className="flex items-center gap-2">
          <dt className="text-fg-secondary">Shipped unread</dt>
          <dd data-testid="fix-supervision-unread">{ratio(data.shippedUnread, data.shipped, 'danger', 'Shipped without a person reading the diff')}</dd>
        </div>
        <div className="flex min-w-60 flex-1 items-center gap-2 sm:max-w-md">
          <dt className="shrink-0 text-fg-secondary">Decided by</dt>
          <dd className="min-w-0 flex-1" data-testid="fix-supervision-deciders">
            <StackedShareBar segments={segments} ariaLabel="Who decided each fix" />
          </dd>
        </div>
        <div className="flex items-center gap-2">
          <dt className="text-fg-secondary">Regressed</dt>
          <dd data-testid="fix-supervision-regressed">{ratio(data.regressed, data.shipped, 'warn', 'Shipped fixes that regressed')}</dd>
        </div>
      </dl>
    </section>
  )
}
