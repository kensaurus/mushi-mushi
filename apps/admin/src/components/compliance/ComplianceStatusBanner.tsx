/**
 * FILE: apps/admin/src/components/compliance/ComplianceStatusBanner.tsx
 * PURPOSE: SOC 2 / GDPR posture — entitlement, failing controls, DSAR SLA, evidence freshness.
 */

import { NoAppState } from '../NoAppState'
import { Btn, RelativeTime } from '../ui'
import { StatusBannerShell } from '../StatusBannerShell'
import type { ComplianceStats, ComplianceTabId } from './types'

/** Green / informational posture is covered by the page hero + snapshot. */
export function isComplianceStatusBannerCritical(stats: ComplianceStats): boolean {
  if (!stats.projectId) return true
  if (!stats.soc2Entitlement) return true
  if (stats.controlsFail > 0) return true
  if (stats.overdueDsars > 0) return true
  if (stats.evidenceNeverGenerated) return true
  if (stats.controlsWarn > 0 || stats.atRiskDsars > 0) return true
  return false
}

interface Props {
  stats: ComplianceStats
  onTab?: (tab: ComplianceTabId) => void
  onFilter?: (status: 'fail' | 'open' | 'legal_hold') => void
  onRefreshEvidence?: () => void
  refreshing?: boolean
}

export function ComplianceStatusBanner({
  stats,
  onTab,
  onFilter,
  onRefreshEvidence,
  refreshing,
}: Props) {
  const projectLabel = stats.projectName ?? 'active project'

  if (!stats.projectId) {
    return (
      <NoAppState layout="banner" purpose="see its compliance evidence and data requests" />
    )
  }

  if (!stats.soc2Entitlement) {
    return (
      <StatusBannerShell
        tone="warn"
        title="SOC 2 console needs Enterprise"
        subtitle={`${stats.planDisplayName} on ${projectLabel} doesn't include the compliance pack. Upgrade to unlock the evidence vault and data request tools.`}
        action={
          <Btn kind="open" to="/billing?tab=plans" size="sm" variant="ghost">View plans</Btn>
        }
      />
    )
  }

  // A person waits for this answer, and the law sets its day: it goes before a control.
  if (stats.overdueDsars > 0) {
    return (
      <StatusBannerShell
        tone="danger"
        title={`${stats.overdueDsars} data request${stats.overdueDsars === 1 ? '' : 's'} within 9 days of the 30-day limit`}
        subtitle="GDPR / CCPA require an answer within 30 days. Mark it complete, or reject it with a reason."
        action={
          onTab ? (
            <Btn kind="open" size="sm" variant="primary" onClick={() => onTab('dsars')}>
              Open data requests
            </Btn>
          ) : null
        }
      />
    )
  }

  if (stats.controlsFail > 0) {
    return (
      <StatusBannerShell
        tone="danger"
        title={`${stats.controlsFail} control${stats.controlsFail === 1 ? ' needs' : 's need'} a fix`}
        subtitle="Fix it before your next audit. Press View on a row to see what the nightly check found."
        action={
          onFilter ? (
            <Btn kind="open" size="sm" variant="primary" onClick={() => onFilter('fail')}>
              View failing
            </Btn>
          ) : onTab ? (
            <Btn kind="open" size="sm" variant="primary" onClick={() => onTab('evidence')}>
              Open evidence
            </Btn>
          ) : null
        }
      />
    )
  }

  if (stats.evidenceNeverGenerated) {
    return (
      <StatusBannerShell
        tone="info"
        title="No evidence snapshot yet"
        subtitle={`The nightly check runs at 04:30 UTC.${onRefreshEvidence ? ` Press Refresh evidence to check ${projectLabel} now.` : ''}`}
        action={
          onRefreshEvidence ? (
            <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={onRefreshEvidence} loading={refreshing} disabled={refreshing}>
              Refresh evidence
            </Btn>
          ) : null
        }
      />
    )
  }

  if (stats.controlsWarn > 0 || stats.atRiskDsars > 0) {
    return (
      <StatusBannerShell
        tone="warn"
        title="Items need triage"
        subtitle={
          <>
            {stats.controlsWarn > 0 ? `${stats.controlsWarn} warning control${stats.controlsWarn === 1 ? '' : 's'}` : ''}
            {stats.controlsWarn > 0 && stats.atRiskDsars > 0 ? ' · ' : ''}
            {stats.atRiskDsars > 0 ? `${stats.atRiskDsars} data request${stats.atRiskDsars === 1 ? '' : 's'} close to the 30-day limit` : ''}
          </>
        }
        action={
          onFilter ? (
            <Btn kind="open" size="sm" variant="ghost" onClick={() => onFilter('open')}>
              View open items
            </Btn>
          ) : null
        }
      />
    )
  }

  if (stats.legalHoldCount > 0) {
    return (
      <StatusBannerShell
        tone="info"
        title={`${stats.legalHoldCount} project${stats.legalHoldCount === 1 ? '' : 's'} on legal hold`}
        subtitle="Automatic deletion is paused for these projects. Lift the hold when the legal matter ends."
        action={
          onFilter ? (
            <Btn kind="open" size="sm" variant="ghost" onClick={() => onFilter('legal_hold')}>
              View holds
            </Btn>
          ) : null
        }
      />
    )
  }

  return (
    <StatusBannerShell
      tone="ok"
      title={`${stats.controlsPass} control${stats.controlsPass === 1 ? '' : 's'} passed the last check of ${projectLabel}`}
      subtitle={
        <>
          {stats.openDsars === 0 ? 'No open data requests' : `${stats.openDsars} open data request${stats.openDsars === 1 ? '' : 's'}`}
          {stats.latestEvidenceAt ? (
            <> · evidence <RelativeTime value={stats.latestEvidenceAt} /></>
          ) : null}
        </>
      }
      action={
        onTab ? (
          <Btn kind="open" size="sm" variant="ghost" onClick={() => onTab('overview')}>
            View snapshot
          </Btn>
        ) : null
      }
    />
  )
}
