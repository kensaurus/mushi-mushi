/**
 * FILE: CostSnapshotStrip.tsx
 * PURPOSE: The AI spend page's totals as one line.
 */

import { StatLineSection, useStatLineItems } from '../ui'
import type { CostStats } from './types'
import {
  totalLoggedDetail,
  totalLoggedTooltip,
  spend24hTooltip,
  spendMonthTooltip,
  topDriverTooltip,
  operationsTooltip,
  keySourceTooltip,
} from '../../lib/costStatTooltips'
import { resolveOperation } from '../../lib/llmOperations'
import { costLinks } from '../../lib/statCardLinks'
import { costTileDetails, formatSpendUsd as fmtSpend, keySourceView } from '../../lib/costView'

const KEY_SOURCE_ACCENT = { neutral: undefined, warn: 'text-warn', muted: 'text-fg-muted' } as const

interface Props {
  stats: CostStats
  fetchedAt: string | null
  isValidating?: boolean
  sectionTitle?: string
  hint?: string
  statLabels?: Record<string, string>
}

export function CostSnapshotStrip({
  stats,
  fetchedAt,
  isValidating,
  sectionTitle = 'Spend snapshot',
  statLabels,
}: Props) {
  // Details stay short; the hover has the rest.
  const details = costTileDetails(stats)
  const keySource = keySourceView(stats)
  // One line of numbers, not six tiles in the Summary card (ADR 0081).
  const items = useStatLineItems([
    { key: 'total', label: statLabels?.total ?? 'Total logged', value: fmtSpend(stats.totalSpendUsd), tooltip: totalLoggedTooltip(stats), detail: totalLoggedDetail(stats), to: costLinks.totalLogged },
    {
      key: 'day24h',
      label: statLabels?.day24h ?? '24h spend',
      value: fmtSpend(stats.spend24hUsd),
      // A cost is ink, not green; amber only for a spike.
      accent: stats.spendSpike24h ? 'text-warn' : undefined,
      tooltip: spend24hTooltip(stats),
      detail: details.spend24h,
      to: costLinks.spend24h,
    },
    { key: 'month', label: statLabels?.month ?? 'This month', value: fmtSpend(stats.spendMonthUsd), tooltip: spendMonthTooltip(stats), detail: details.month, to: costLinks.spendMonth },
    {
      key: 'top-driver',
      label: statLabels?.topDriver ?? 'Top driver · 30 days',
      value: stats.topOperation ? resolveOperation(stats.topOperation.split(':')[0]!).label : '—',
      tooltip: topDriverTooltip(stats),
      detail: details.topDriver,
      to: costLinks.topDriver,
    },
    { key: 'operations', label: statLabels?.operations ?? 'Tasks · models · 30 days', value: `${stats.operationsCount} · ${stats.modelsCount}`, tooltip: operationsTooltip(stats), detail: details.operations, to: costLinks.operations },
    {
      key: 'key-source',
      label: statLabels?.keySource ?? 'Key source · 24h',
      value: keySource.value,
      accent: KEY_SOURCE_ACCENT[keySource.tone],
      tooltip: keySourceTooltip(stats),
      detail: keySource.detail,
      to: costLinks.keySource,
    },
  ])
  // Zero-only strips hide until there is data (owner's sieve rule, ADR 0081 amended 2026-12-06):
  // the page's empty state comes first.
  if (!(stats.totalSpendUsd > 0 || stats.operationsCount > 0 || stats.modelsCount > 0)) return null
  return <StatLineSection title={sectionTitle} items={items} freshness={{ at: fetchedAt, isValidating }} data-testid="cost-snapshot" />
}
