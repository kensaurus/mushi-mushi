/**
 * FILE: apps/admin/src/components/dlq/QueueStatusBanner.tsx
 * PURPOSE: Processing queue posture — dead letter, failed, circuit breaker, stalled, healthy.
 */

import { NoAppState } from '../NoAppState'
import { scopedHref } from '../../lib/humanPageHints'
import { StatusBannerShell } from '../StatusBannerShell'
import { StatusBannerAction } from '../StatusBannerAction'
import type { QueueStats } from './QueueStatsTypes'
import { waitedLabel } from './types'

interface Props {
  stats: QueueStats
  /** The jobs this message is about are listed below: try them again from here. */
  onRetryListed?: () => void
  retryLabel?: string
  onRefresh?: () => void
  refreshing?: boolean
  onRecover?: () => void
  onFlush?: () => void
  recovering?: boolean
  flushing?: boolean
}

export function QueueStatusBanner({
  stats,
  onRetryListed,
  retryLabel = 'Try them again',
  onRefresh,
  refreshing,
  onRecover,
  onFlush,
  recovering,
  flushing,
}: Props) {
  const pid = stats.projectId

  if (!stats.hasAnyProject) {
    return (
      <NoAppState layout="banner" fallback="none" purpose="see the reports waiting to be read" />
    )
  }

  if (stats.topPriority === 'dead_letter') {
    return (
      <StatusBannerShell
        tone="danger"
        title={`${stats.deadLetter} job${stats.deadLetter === 1 ? '' : 's'} gave up after every try`}
        subtitle={`${stats.deadLetter === 1 ? 'Its report stays' : 'Their reports stay'} without a diagnosis until you try again. Fix the error below first, or ${stats.deadLetter === 1 ? 'it fails' : 'they fail'} again.`}
        action={
          onRetryListed ? (
            <StatusBannerAction kind="run" label={retryLabel} onClick={onRetryListed} tone="danger" />
          ) : (
            <StatusBannerAction label="See the jobs that gave up" to={scopedHref('/queue?status=dead_letter', pid)} tone="danger" />
          )
        }
      />
    )
  }

  if (stats.topPriority === 'failed') {
    return (
      <StatusBannerShell
        tone="warn"
        title={`${stats.failed} job${stats.failed === 1 ? '' : 's'} failed`}
        subtitle="Mushi Mushi tries each one again by itself. Read the last error to see why."
        action={
          onRetryListed ? (
            <StatusBannerAction kind="run" label={retryLabel} onClick={onRetryListed} tone="warn" />
          ) : (
            <StatusBannerAction label="See the jobs that failed" to={scopedHref('/queue?status=failed', pid)} tone="warn" />
          )
        }
      />
    )
  }

  if (stats.topPriority === 'circuit_breaker') {
    return (
      <StatusBannerShell
        tone="brand"
        title={`${stats.reportsQueued} report${stats.reportsQueued === 1 ? ' is' : 's are'} parked`}
        subtitle="The AI stopped answering, so they were set aside. Nothing is lost."
        action={
          onFlush ? (
            <StatusBannerAction kind="run"
              label={`Read ${stats.reportsQueued === 1 ? 'it' : 'them'} now`}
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
        title="Reports may have stopped moving"
        subtitle={
          // Composed here, not the server's "Oldest pending job is 34865m old"
          // (console audit 2026-11-21): an age in days reads at a glance.
          stats.oldestPendingMinutes != null
            ? `The oldest waiting job has waited ${waitedLabel(stats.oldestPendingMinutes)}. Start the stopped ones again.`
            : 'No report has been read for a while. Start the stopped ones again.'
        }
        action={
          onRecover ? (
            <StatusBannerAction kind="run"
              label="Start them again"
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
