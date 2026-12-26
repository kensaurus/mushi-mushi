/**
 * FILE: apps/admin/src/components/anti-gaming/AntiGamingStatusBanner.tsx
 * PURPOSE: One line above the devices: what to look at first, or that nothing looks like abuse.
 */

import { NoAppState } from '../NoAppState'
import { Btn, PageStatus, RelativeTime } from '../ui'
import { StatusGlyph } from '../signal/StatusGlyph'
import type { AntiGamingStats, AntiGamingTabId } from './AntiGamingStatsTypes'

interface Props {
  stats: AntiGamingStats
  onTab?: (tab: AntiGamingTabId) => void
  onRefresh?: () => void
  refreshing?: boolean
}

export function AntiGamingStatusBanner({ stats, onTab, onRefresh, refreshing }: Props) {
  const projectLabel = stats.projectName ?? 'workspace'

  if (!stats.hasAnyProject) {
    return (
      <NoAppState layout="banner" fallback="none" purpose="see the devices that send its reports" />
    )
  }

  if (stats.topPriority === 'waiting') {
    // A setup state, not a failure (2026-11-18 sweep): it was a red banner
    // that also seemed to contradict "Total reports 4". Reports can arrive
    // without a device fingerprint; devices are only tracked from SDK reports.
    const reports = stats.totalReports
    return (
      <div
        data-testid="anti-gaming-not-checked"
        className="layout-section flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between"
      >
        <div className="flex min-w-0 items-start gap-2">
          <StatusGlyph tone="off" className="mt-0.5 shrink-0" />
          <div className="min-w-0 space-y-0.5">
            <p className="text-xs font-medium text-fg-secondary">Not checked</p>
            <p className="text-xs text-fg-muted">
              {reports > 0
                ? `${reports} report${reports === 1 ? '' : 's'} arrived, but none came from a tracked device. Devices are tracked once reports come through the SDK.`
                : 'Devices are tracked once reports come through the SDK.'}
            </p>
          </div>
        </div>
        <div className="shrink-0">
          <Btn kind="open" to="/onboarding?tab=verify" size="sm" variant="ghost" className="whitespace-nowrap">Send test report</Btn>
        </div>
      </div>
    )
  }

  if (stats.topPriority === 'cross_account') {
    return (
      <PageStatus
        ariaLabel="Spam & abuse status"
        tone="danger"
        sentence={`${stats.crossAccountDevices === 1 ? '1 device sends' : `${stats.crossAccountDevices} devices send`} reports under many accounts on ${projectLabel}.`}
        action={
          // The page's handler filters and scrolls; a bare link to the same
          // page only changed the URL.
          onTab ? (
            <Btn kind="open" size="sm" variant="ghost" onClick={() => onTab('devices')}>
              Review devices
            </Btn>
          ) : stats.topPriorityTo ? (
            <Btn kind="open" to={stats.topPriorityTo} size="sm" variant="ghost">Review devices</Btn>
          ) : null
        }
      />
    )
  }

  if (stats.topPriority === 'flagged') {
    return (
      <PageStatus
        ariaLabel="Spam & abuse status"
        tone="warn"
        // The count is in the top line; this says what to do.
        sentence={stats.flaggedDevices === 1 ? 'Check the flagged device before you unflag it.' : 'Check each flagged device before you unflag it.'}
        action={
          onTab ? (
            <Btn kind="open" size="sm" variant="ghost" onClick={() => onTab('devices')}>
              Open flagged
            </Btn>
          ) : stats.topPriorityTo ? (
            <Btn kind="open" to={stats.topPriorityTo} size="sm" variant="ghost">Open flagged</Btn>
          ) : null
        }
      />
    )
  }

  if (stats.topPriority === 'velocity') {
    return (
      <PageStatus
        ariaLabel="Spam & abuse status"
        tone="warn"
        sentence={`${stats.velocityEvents24h === 1 ? 'One reporter' : `${stats.velocityEvents24h} times a reporter`} sent too many reports in the last 24 hours.`}
        action={
          onTab ? (
            <Btn kind="open" size="sm" variant="ghost" onClick={() => onTab('events')}>
              Open events
            </Btn>
          ) : stats.topPriorityTo ? (
            <Btn kind="open" to={stats.topPriorityTo} size="sm" variant="ghost">Open events</Btn>
          ) : null
        }
      />
    )
  }

  return (
    <PageStatus
      ariaLabel="Spam & abuse status"
      tone="ok"
      sentence={
        <>
          No spam in new reports on {projectLabel}.
          {stats.lastEventAt ? (
            <span className="text-fg-secondary"> Last event <RelativeTime value={stats.lastEventAt} />.</span>
          ) : null}
        </>
      }
      action={
        onRefresh ? (
          <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={onRefresh} loading={refreshing} disabled={refreshing}>
            Refresh
          </Btn>
        ) : stats.topPriorityTo ? (
          <Btn kind="open" to={stats.topPriorityTo} size="sm" variant="ghost">View devices</Btn>
        ) : onTab ? (
          <Btn kind="open" size="sm" variant="ghost" onClick={() => onTab('devices')}>
            View devices
          </Btn>
        ) : null
      }
    />
  )
}
