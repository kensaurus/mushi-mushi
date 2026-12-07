/**
 * FILE: apps/admin/src/components/dlq/QueueStatusBanner.tsx
 * PURPOSE: Processing queue posture — dead letter, failed, circuit breaker, stalled, healthy.
 */

import { deadLetterHint, scopedHref } from '../../lib/humanPageHints'
import { StatusBannerShell } from '../StatusBannerShell'
import { StatusBannerAction } from '../StatusBannerAction'
import type { QueueStats, QueueTabId } from './QueueStatsTypes'
import { waitedLabel } from './types'

interface Props {
  stats: QueueStats
  onTab?: (tab: QueueTabId) => void
  onRefresh?: () => void
  refreshing?: boolean
  onRecover?: () => void
  onFlush?: () => void
  recovering?: boolean
  flushing?: boolean
}

export function QueueStatusBanner({
  stats,
  onTab,
  onRefresh,
  refreshing,
  onRecover,
  onFlush,
  recovering,
  flushing,
}: Props) {
  const projectLabel = stats.projectName ?? 'workspace'
  const pid = stats.projectId

  if (!stats.hasAnyProject) {
    return (
      <StatusBannerShell
        tone="info"
        title="No projects — queue empty"
        subtitle="Create a project before reports enter the pipeline."
        action={<StatusBannerAction label="Go to Setup" to="/onboarding" tone="info" />}
      />
    )
  }

  if (stats.topPriority === 'dead_letter') {
    return (
      <StatusBannerShell
        tone="danger"
        title={
          `${stats.deadLetter} report${stats.deadLetter === 1 ? '' : 's'} stuck after retries on ${projectLabel}`
        }
        subtitle={stats.topPriorityLabel ?? deadLetterHint(stats.deadLetter)}
        action={
          stats.topPriorityTo ? (
            <StatusBannerAction
              label="See the jobs that gave up"
              to={stats.topPriorityTo}
              tone="danger"
            />
          ) : onTab ? (
            <StatusBannerAction label="Open stuck items" onClick={() => onTab('items')} tone="danger" />
          ) : (
            <StatusBannerAction
              label="See the jobs that gave up"
              to={scopedHref('/queue?status=dead_letter', pid)}
              tone="danger"
            />
          )
        }
      />
    )
  }

  if (stats.topPriority === 'failed') {
    return (
      <StatusBannerShell
        tone="warn"
        title={`${stats.failed} pipeline job${stats.failed === 1 ? '' : 's'} failed`}
        subtitle={
          stats.topPriorityLabel ??
          'A background step broke while processing reports — inspect the failure before replaying.'
        }
        action={
          stats.topPriorityTo ? (
            <StatusBannerAction label="Inspect failures" to={stats.topPriorityTo} tone="warn" />
          ) : (
            <StatusBannerAction
              label="Inspect failures"
              to={scopedHref('/queue?status=failed', pid)}
              tone="warn"
            />
          )
        }
      />
    )
  }

  if (stats.topPriority === 'circuit_breaker') {
    return (
      <StatusBannerShell
        tone="brand"
        title={`${stats.reportsQueued} report${stats.reportsQueued === 1 ? '' : 's'} paused by circuit breaker`}
        subtitle={
          stats.topPriorityLabel ??
          'Ingest is temporarily throttled to protect the pipeline — flush when the upstream issue is fixed.'
        }
        action={
          onFlush ? (
            <StatusBannerAction kind="run"
              label="Flush queued reports"
              onClick={onFlush}
              loading={flushing}
              disabled={flushing}
              tone="brand"
            />
          ) : null
        }
      />
    )
  }

  if (stats.topPriority === 'stalled') {
    return (
      <StatusBannerShell
        tone="warn"
        title="Pipeline may be stalled"
        subtitle={
          // Composed here, not the server's "Oldest pending job is 34865m old"
          // (console audit 2026-11-21): an age in days reads at a glance.
          stats.oldestPendingMinutes != null
            ? `The oldest waiting job has waited ${waitedLabel(stats.oldestPendingMinutes)}. Recover stranded jobs to start it again.`
            : (stats.topPriorityLabel ??
              'Reports are not moving through diagnosis — recover stuck jobs or refresh to see the current state.')
        }
        action={
          onRecover ? (
            <StatusBannerAction kind="run"
              label="Recover stranded jobs"
              onClick={onRecover}
              loading={recovering}
              disabled={recovering}
              tone="warn"
            />
          ) : onRefresh ? (
            <StatusBannerAction kind="bring"
              label="Refresh"
              onClick={onRefresh}
              loading={refreshing}
              disabled={refreshing}
              tone="warn"
              emphasis="ghost"
            />
          ) : null
        }
      />
    )
  }

  // A healthy queue needs no banner: the tiles below say the same, and the
  // page said "Queue healthy" twice (console sweep, 2026-10-28). Refresh
  // lives in the page header.
  return null
}
