/**
 * FILE: apps/admin/src/components/providers/ProvidersAlerts.tsx
 * PURPOSE: What is wrong on /providers, worst first, one line each on rules:
 *          providers down (critical) or warn, open critical incidents, apps
 *          that cost more than they sell. A press opens the tab with the
 *          evidence.
 */

import type { ProvidersAlert, ProvidersTab } from '../../lib/providersView'
import { StatusGlyph } from '../signal/StatusGlyph'
import { Card } from '../ui'

export function ProvidersAlerts({ alerts, onOpen }: { alerts: readonly ProvidersAlert[]; onOpen: (tab: ProvidersTab) => void }) {
  if (alerts.length === 0) return null
  return (
    <Card>
    <ul className="flex list-none flex-col divide-y divide-rule-subtle p-0" aria-label="What needs you" data-testid="providers-alerts">
      {alerts.map((a) => (
        <li key={a.id} className="relative flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5 px-1 py-2 text-sm hover:bg-surface-overlay" data-testid={`providers-alert-${a.id}`} data-severity={a.severity}>
          <span className="inline-flex w-28 shrink-0 items-center gap-1.5 self-center">
            <StatusGlyph tone={a.severity === 'critical' ? 'danger' : 'warn'} />
            <span className={`font-semibold ${a.severity === 'critical' ? 'text-danger-foreground' : 'text-warn-foreground'}`}>{a.label}</span>
          </span>
          <button type="button" onClick={() => onOpen(a.tab)} className="text-left font-semibold text-fg after:absolute after:inset-0 focus-visible:underline focus-visible:outline-none">
            {a.title}
          </button>
          <span className="min-w-0 truncate text-fg-secondary" title={a.detail}>{a.detail}</span>
          <span className="ml-auto text-fg-secondary tabular-nums"><b className="text-fg">{a.metric.value}</b> {a.metric.unit}</span>
        </li>
      ))}
    </ul>
    </Card>
  )
}
