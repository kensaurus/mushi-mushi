/**
 * FILE: apps/admin/src/components/intelligence/BenchmarkOptInCard.tsx
 * PURPOSE: Cross-customer benchmarking opt-in toggle card.
 */

import { Card, Toggle } from '../ui'
import type { BenchmarkSettings } from './types'
import { HelpNote } from '../ui/HelpNote'
import { consoleDate } from '../../lib/format'

interface Props {
  benchmark: BenchmarkSettings
  onToggle: (next: boolean) => void
  /** False for a viewer: the state in words, no switch. */
  mayChange: boolean
}

export function BenchmarkOptInCard({ benchmark, onToggle, mayChange }: Props) {
  return (
    <Card className={`p-4 ${benchmark.optIn ? 'border-ok/30 bg-ok/5' : 'border-edge-subtle'}`}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <div className="mb-1 flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-fg-secondary">
              Compare with other apps
            </span>
            {/* The toggle says on/off once; an "Opted out" chip beside "Sharing off"
                said it twice (round-2 sweep 2026-11-18). */}
          </div>
          <HelpNote>
            See your weekly numbers beside those of other apps. Only totals from groups of 5 or more apps are shared: never names, IDs or bug texts.
          </HelpNote>
          {benchmark.optInAt && benchmark.optIn && (
            <p className="mt-1 text-xs text-fg-faint">
              Sharing since {consoleDate(benchmark.optInAt, { time: true })}.
            </p>
          )}
        </div>
        {mayChange ? <Toggle
          checked={benchmark.optIn}
          onChange={onToggle}
          helpId="intelligence.benchmarking_optin"
          label={benchmark.optIn ? 'Sharing on' : 'Sharing off'}
        /> : <span className="shrink-0 text-sm text-fg-secondary">{benchmark.optIn ? 'Sharing on' : 'Sharing off'}</span>}
      </div>
    </Card>
  )
}
