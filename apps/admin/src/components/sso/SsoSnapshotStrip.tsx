/**
 * FILE: SsoSnapshotStrip.tsx
 * PURPOSE: SSO identity KPI strip using MetricStrip — replaces hand-rolled grid on SsoPage.
 */

import { StatLineSection, useStatLineItems } from '../ui'
import type { SsoStats } from './types'
import {
  registeredCountTooltip,
  registeredCountDetail,
  pendingFailedTooltip,
  pendingFailedDetail,
  domainCountTooltip,
  domainCountDetail,
  planGateTooltip,
  planGateDetail,
} from '../../lib/statTooltips/sso'
import { ssoLinks } from '../../lib/statCardLinks'

interface Props {
  stats: SsoStats
  statsFetchedAt: string | null
  statsValidating?: boolean
  sectionTitle?: string
  hint?: string
  statLabels?: Record<string, string>
}

export function SsoSnapshotStrip({
  stats,
  statsFetchedAt,
  statsValidating,
  sectionTitle = 'Summary',
  statLabels,
}: Props) {
  const pendingFailed = stats.pendingCount + stats.failedCount
  // One line of numbers, not four tiles in a card (ADR 0081).
  const items = useStatLineItems([
    {
      key: 'registered',
      label: statLabels?.registered ?? 'Registered',
      value: stats.registeredCount,
      accent: stats.registeredCount > 0 ? 'text-ok' : stats.ssoEntitlement ? 'text-warn' : undefined,
      tooltip: registeredCountTooltip(stats),
      detail: registeredCountDetail(stats),
      to: ssoLinks.registered,
    },
    {
      key: 'pending-failed',
      label: statLabels?.pendingFailed ?? 'Pending or failed',
      value: pendingFailed,
      accent: stats.failedCount > 0 ? 'text-danger' : stats.pendingCount > 0 ? 'text-warn' : 'text-ok',
      tooltip: pendingFailedTooltip(stats),
      detail: pendingFailedDetail(stats),
      to: ssoLinks.pendingFailed,
    },
    {
      key: 'domains',
      label: statLabels?.domains ?? 'Domains',
      value: stats.domainCount,
      accent: stats.domainCount > 0 ? 'text-info' : undefined,
      tooltip: domainCountTooltip(stats),
      detail: domainCountDetail(),
      to: ssoLinks.emailDomains,
    },
    {
      key: 'plan',
      label: statLabels?.planGate ?? 'Plan',
      value: stats.ssoEntitlement ? 'Included' : 'Not included',
      accent: stats.ssoEntitlement ? 'text-ok' : 'text-warn',
      tooltip: planGateTooltip(stats),
      detail: planGateDetail(stats),
      to: ssoLinks.planGate,
    },
  ])
  return (
    <StatLineSection
      title={sectionTitle}
      items={items}
      freshness={{ at: statsFetchedAt, isValidating: statsValidating }}
      data-testid="sso-snapshot"
    />
  )
}
