/**
 * FILE: apps/admin/src/components/rewards/RewardsStatusBanner.tsx
 */

import { Btn } from '../ui'
import { StatusBannerShell } from '../StatusBannerShell'
import type { RewardsStats, RewardsTabId } from './types'

interface Props {
  stats: RewardsStats
  rewardsEntitlement: boolean
  /** The plan the server answered; the lock line names it instead of assuming Free. */
  planName?: string
  onTab?: (tab: RewardsTabId) => void
  onRefresh?: () => void
  refreshing?: boolean
  /** Turns rewards on for stats.projectId. Absent → the banner links to Settings. */
  onEnableRewards?: () => void
  enabling?: boolean
}

function tabFromPath(path: string | null): RewardsTabId | null {
  if (!path) return null
  const tab = new URL(path, 'http://local').searchParams.get('tab')
  if (
    tab === 'overview' ||
    tab === 'rules' ||
    tab === 'tiers' ||
    tab === 'contributors' ||
    tab === 'quests' ||
    tab === 'analytics' ||
    tab === 'sandbox' ||
    tab === 'settings'
  ) {
    return tab
  }
  return null
}

export function RewardsStatusBanner({ stats, rewardsEntitlement, planName, onTab, onRefresh, refreshing, onEnableRewards, enabling }: Props) {
  const orgLabel = stats.organizationName ?? 'this organization'
  const projectLabel = stats.projectName ?? 'active project'

  if (!stats.organizationId) {
    return (
      <StatusBannerShell
        tone="warn"
        title="No organization selected"
        subtitle="Rewards is org-scoped — pick a team from the header org switcher before configuring rules or tiers."
      />
    )
  }

  if (!rewardsEntitlement) {
    return (
      <StatusBannerShell
        tone="warn"
        title="Rewards program needs Builder or higher"
        subtitle={`Preview tabs below are read-only on ${planName || 'your plan'} — upgrade to edit rules, tiers, and webhooks for ${orgLabel}.`}
        action={
          <Btn kind="open" to="/billing" size="sm" variant="ghost">View plans</Btn>
        }
      />
    )
  }

  const priority = stats.topPriority
  const label = stats.topPriorityLabel
  const actionTab = tabFromPath(stats.topPriorityTo)

  if (priority === 'project_disabled') {
    return (
      <StatusBannerShell
        tone="warn"
        title={`Rewards are off for ${projectLabel}`}
        subtitle={label ?? 'Activity from your app earns no points until rewards are turned on.'}
        action={
          // The old "Open Settings" link went to a tab with no rewards toggle.
          onEnableRewards ? (
            <Btn kind="save" size="sm" variant="primary" loading={enabling} onClick={onEnableRewards}>Turn on rewards</Btn>
          ) : onTab ? (
            <Btn kind="open" size="sm" variant="primary" onClick={() => onTab('settings')}>Open rewards settings</Btn>
          ) : (
            <Btn kind="open" to="/rewards?tab=settings" size="sm" variant="primary">Open rewards settings</Btn>
          )
        }
      />
    )
  }

  if (priority === 'webhooks_failing') {
    return (
      <StatusBannerShell
        tone="danger"
        title={`${stats.webhooksFailing} reward webhook${stats.webhooksFailing === 1 ? '' : 's'} failing`}
        subtitle={label}
        action={
          onTab && actionTab ? (
            <Btn kind="open" size="sm" variant="ghost" onClick={() => onTab(actionTab)}>Fix webhooks</Btn>
          ) : (
            <Btn kind="open" to="/rewards?tab=settings" size="sm" variant="ghost">Fix webhooks</Btn>
          )
        }
      />
    )
  }

  if (priority === 'open_disputes') {
    return (
      <StatusBannerShell
        tone="danger"
        title={`${stats.openDisputesCount} open dispute${stats.openDisputesCount === 1 ? '' : 's'}`}
        subtitle={label}
        action={
          onTab && actionTab ? (
            <Btn kind="open" size="sm" variant="ghost" onClick={() => onTab(actionTab)}>Review disputes</Btn>
          ) : (
            <Btn kind="open" to="/rewards?tab=settings" size="sm" variant="ghost">Review disputes</Btn>
          )
        }
      />
    )
  }

  if (priority === 'no_rules') {
    return (
      <StatusBannerShell
        tone="warn"
        title="No activity rules enabled"
        subtitle={label}
        action={onTab ? <Btn kind="open" size="sm" variant="primary" onClick={() => onTab('rules')}>Add rules</Btn> : null}
      />
    )
  }

  if (priority === 'high_rejection') {
    return (
      <StatusBannerShell
        tone="warn"
        title={`High rejection rate — ${stats.rejectionRatePct24h}% in 24h`}
        subtitle={label}
        action={onTab ? <Btn kind="open" size="sm" variant="ghost" onClick={() => onTab('overview')}>Debug feed</Btn> : null}
      />
    )
  }

  if (priority === 'no_contributors') {
    return (
      <StatusBannerShell
        tone="brand"
        title="Program configured — no contributor activity yet"
        subtitle={label}
        action={onTab ? <Btn kind="open" size="sm" variant="primary" onClick={() => onTab('sandbox')}>Run simulator</Btn> : null}
      />
    )
  }

  return (
    <StatusBannerShell
      tone="ok"
      title={`Rewards loop active for ${orgLabel}`}
      subtitle={label}
      action={
        onRefresh ? (
          <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={onRefresh} loading={refreshing} disabled={refreshing}>
            Refresh
          </Btn>
        ) : onTab ? (
          <Btn kind="open" size="sm" variant="ghost" onClick={() => onTab('contributors')}>View leaderboard</Btn>
        ) : null
      }
    />
  )
}
