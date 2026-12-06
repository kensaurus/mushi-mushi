/**
 * FILE: ComplianceSnapshotStrip.tsx
 * PURPOSE: Compliance posture as one line of numbers (ADR 0081: four tiles in a card
 *          were a page's worth of boxes for four numbers).
 */

import { StatLineSection, useStatLineItems } from '../ui'
import type { ComplianceStats } from './types'
import {
  controlsTooltip,
  controlsDetail,
  openDsarsTooltip,
  openDsarsDetail,
  legalHoldsTooltip,
  legalHoldsDetail,
  clusterRegionTooltip,
  clusterRegionDetail,
} from '../../lib/statTooltips/compliance'
import { complianceLinks } from '../../lib/statCardLinks'
import { dataLocation } from '../../lib/dataLocation'

interface Props {
  stats: ComplianceStats
  statsFetchedAt: string | null
  statsValidating?: boolean
  sectionTitle?: string
  hint?: string
  statLabels?: Record<string, string>
}

export function ComplianceSnapshotStrip({
  stats,
  statsFetchedAt,
  statsValidating,
  sectionTitle = 'Compliance snapshot',
  statLabels,
}: Props) {
  const items = useStatLineItems([
    {
      key: 'controls',
      label: statLabels?.controls ?? 'Controls',
      value: `${stats.controlsPass}/${stats.controlsTotal}`,
      accent:
        stats.controlsFail > 0
          ? 'text-danger'
          : stats.controlsWarn > 0
            ? 'text-warn'
            : stats.controlsTotal > 0
              ? 'text-ok'
              : undefined,
      tooltip: controlsTooltip(stats),
      detail: controlsDetail(stats),
      to: complianceLinks.controls,
    },
    {
      key: 'open-dsars',
      label: statLabels?.openDsars ?? 'Open DSARs',
      value: stats.openDsars,
      accent: stats.overdueDsars > 0 ? 'text-danger' : stats.atRiskDsars > 0 ? 'text-warn' : undefined,
      tooltip: openDsarsTooltip(stats),
      detail: openDsarsDetail(stats),
      to: complianceLinks.openDsars,
    },
    {
      key: 'legal-holds',
      label: statLabels?.legalHolds ?? 'Legal holds',
      value: stats.legalHoldCount,
      accent: stats.legalHoldCount > 0 ? 'text-info' : undefined,
      tooltip: legalHoldsTooltip(stats),
      detail: legalHoldsDetail(stats),
      to: complianceLinks.legalHolds,
    },
    {
      key: 'cluster',
      label: statLabels?.cluster ?? 'Stored in',
      value: dataLocation().short,
      tooltip: clusterRegionTooltip(stats),
      detail: clusterRegionDetail(stats),
      to: complianceLinks.cluster,
    },
  ])
  // Zero-only strips hide until there is data (owner's sieve rule, ADR 0081 amended 2026-12-06):
  // the page's empty state comes first.
  if (!(stats.controlsTotal > 0 || stats.openDsars > 0 || stats.legalHoldCount > 0 || stats.policiesCount > 0)) return null
  return (
    <StatLineSection
      title={sectionTitle}
      items={items}
      freshness={{ at: statsFetchedAt, isValidating: statsValidating }}
      data-testid="compliance-snapshot"
    />
  )
}
