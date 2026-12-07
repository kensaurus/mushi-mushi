/**
 * FILE: apps/admin/src/components/drift/DriftStatusBanner.tsx
 * PURPOSE: Contract drift posture — never scanned, critical/warn findings, stale, healthy.
 */

import { usePageCopy } from '../../lib/copy'
import {
  driftCriticalHint,
  driftHealthyHint,
  driftNeverScannedHint,
  driftStaleHint,
  driftWarnHint,
  scopedHref,
} from '../../lib/humanPageHints'
import { StatusBannerShell } from '../StatusBannerShell'
import { StatusBannerAction } from '../StatusBannerAction'
import type { DriftStats, DriftTabId } from './DriftStatsTypes'

/** Healthy posture is covered by the page hero + snapshot — skip the banner. */
export function isDriftStatusBannerCritical(stats: DriftStats): boolean {
  if (!stats.hasAnyProject) return true
  return stats.topPriority !== 'healthy'
}

interface Props {
  stats: DriftStats
  onTab?: (tab: DriftTabId) => void
  onRefresh?: () => void
  refreshing?: boolean
}

export function DriftStatusBanner({ stats, onTab, onRefresh, refreshing }: Props) {
  const copy = usePageCopy('/drift')
  const actions = copy?.actionLabels ?? {}
  const pid = stats.projectId

  if (!stats.hasAnyProject) {
    return (
      <StatusBannerShell
        tone="info"
        title={'Pick a project first'}
        subtitle={
          'Contract checks are per app — choose one in the header.'
        }
        action={
          <StatusBannerAction label={actions.setup ?? 'Go to Setup'} to="/onboarding" tone="info" />
        }
      />
    )
  }

  if (stats.topPriority === 'critical_findings') {
    const n = stats.criticalOpen
    return (
      <StatusBannerShell
        tone="danger"
        title={
          `${n} API mismatch${n === 1 ? '' : 'es'} need review`
        }
        subtitle={stats.topPriorityLabel ?? driftCriticalHint(n)}
        action={
          stats.topPriorityTo ? (
            <StatusBannerAction
              label={actions.findings ?? 'Review findings'}
              to={stats.topPriorityTo}
              tone="danger"
            />
          ) : onTab ? (
            <StatusBannerAction
              label={actions.findings ?? 'Review findings'}
              onClick={() => onTab('findings')}
              tone="danger"
            />
          ) : (
            <StatusBannerAction
              label={actions.findings ?? 'Review findings'}
              to={scopedHref('/drift?tab=findings', pid)}
              tone="danger"
            />
          )
        }
      />
    )
  }

  if (stats.topPriority === 'warn_findings') {
    const n = stats.warnOpen
    return (
      <StatusBannerShell
        tone="warn"
        title={`${n} warning${n === 1 ? '' : 's'} need review`}
        subtitle={stats.topPriorityLabel ?? driftWarnHint(n)}
        action={
          stats.topPriorityTo ? (
            <StatusBannerAction
              label={actions.review ?? 'Review findings'}
              to={stats.topPriorityTo}
              tone="warn"
            />
          ) : onTab ? (
            <StatusBannerAction
              label={actions.review ?? 'Review findings'}
              onClick={() => onTab('findings')}
              tone="warn"
            />
          ) : (
            <StatusBannerAction
              label={actions.review ?? 'Review findings'}
              to={scopedHref('/drift?tab=findings', pid)}
              tone="warn"
            />
          )
        }
      />
    )
  }

  if (stats.topPriority === 'never_scanned') {
    return (
      <StatusBannerShell
        tone="brand"
        title={'No baseline scan yet'}
        subtitle={stats.topPriorityLabel ?? driftNeverScannedHint()}
        action={
          stats.topPriorityTo ? (
            <StatusBannerAction
              label={actions.firstScan ?? 'Run first scan'}
              to={stats.topPriorityTo}
              tone="brand"
              emphasis="primary"
            />
          ) : onTab ? (
            <StatusBannerAction
              label={actions.firstScan ?? 'Run first scan'}
              onClick={() => onTab('scanner')}
              tone="brand"
              emphasis="primary"
            />
          ) : (
            <StatusBannerAction
              label={actions.firstScan ?? 'Run first scan'}
              to={scopedHref('/drift?tab=scanner', pid)}
              tone="brand"
              emphasis="primary"
            />
          )
        }
      />
    )
  }

  if (stats.topPriority === 'stale_scan') {
    return (
      <StatusBannerShell
        tone="warn"
        title={'Baseline scan is stale'}
        subtitle={stats.topPriorityLabel ?? driftStaleHint()}
        action={
          stats.topPriorityTo ? (
            <StatusBannerAction
              label={actions.scan ?? 'Run scan'}
              to={stats.topPriorityTo}
              tone="warn"
            />
          ) : onTab ? (
            <StatusBannerAction
              label={actions.scan ?? 'Run scan'}
              onClick={() => onTab('scanner')}
              tone="warn"
            />
          ) : (
            <StatusBannerAction
              label={actions.scan ?? 'Run scan'}
              to={scopedHref('/drift?tab=scanner', pid)}
              tone="warn"
            />
          )
        }
      />
    )
  }

  return (
    <StatusBannerShell
      tone="ok"
      title={'API contracts in sync'}
      subtitle={stats.topPriorityLabel ?? driftHealthyHint()}
      action={
        onRefresh ? (
          <StatusBannerAction kind="bring"
            label={actions.refresh ?? 'Refresh'}
            onClick={onRefresh}
            loading={refreshing}
            disabled={refreshing}
            tone="ok"
          />
        ) : stats.topPriorityTo ? (
          <StatusBannerAction
            label={actions.snapshots ?? 'View snapshots'}
            to={stats.topPriorityTo}
            tone="ok"
          />
        ) : null
      }
    />
  )
}
