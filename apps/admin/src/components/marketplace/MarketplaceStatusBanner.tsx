/**
 * FILE: apps/admin/src/components/marketplace/MarketplaceStatusBanner.tsx
 * PURPOSE: Stats-driven plugin marketplace health for the active project.
 */

import { Btn } from '../ui'
import { usePageCopy } from '../../lib/copy'
import { StatusBannerShell } from '../StatusBannerShell'
import type { MarketplaceStats, MarketplaceTabId } from './types'

interface Props {
  stats: MarketplaceStats
  pluginsUnlocked: boolean
  onTab?: (tab: MarketplaceTabId) => void
  onRefresh?: () => void
  refreshing?: boolean
}

function tabFromPath(path: string | null): MarketplaceTabId | null {
  if (!path) return null
  const tab = new URL(path, 'http://local').searchParams.get('tab')
  if (tab === 'browse' || tab === 'installed' || tab === 'deliveries' || tab === 'overview') return tab
  return null
}

export function MarketplaceStatusBanner({
  stats,
  pluginsUnlocked,
  onTab,
  onRefresh,
  refreshing,
}: Props) {
  const copy = usePageCopy('/marketplace')
  const actions = copy?.actionLabels ?? {}

  if (!stats.hasAnyProject) {
    return (
      <StatusBannerShell
        tone="info"
        title={'Pick a project first'}
        subtitle="Plugin installs and delivery logs are scoped to the active project."
      />
    )
  }

  if (!pluginsUnlocked) {
    return (
      <StatusBannerShell
        tone="warn"
        title={'Plugins need Builder'}
        subtitle="Browse the catalog read-only — installing webhook plugins needs the plugins entitlement."
        action={
          <Btn kind="open" to="/billing" size="sm" variant="ghost">{actions.plans ?? 'View plans'}</Btn>
        }
      />
    )
  }

  const priority = stats.topPriority
  const label = stats.topPriorityLabel
  const actionTab = tabFromPath(stats.topPriorityTo)

  if (priority === 'delivery_failures') {
    return (
      <StatusBannerShell
        tone="danger"
        title={
          `${stats.deliveriesFailed} webhook failure${stats.deliveriesFailed === 1 ? '' : 's'} (7d)`
        }
        subtitle={label}
        action={
          onTab && actionTab ? (
            <Btn kind="open" size="sm" variant="ghost" onClick={() => onTab(actionTab)}>{actions.deliveries ?? 'View deliveries'}</Btn>
          ) : (
            <Btn kind="open" to="/marketplace?tab=deliveries" size="sm" variant="ghost">{actions.deliveries ?? 'View deliveries'}</Btn>
          )
        }
      />
    )
  }

  if (priority === 'plugins_paused') {
    return (
      <StatusBannerShell
        tone="warn"
        title={`${stats.installedPaused} plugin${stats.installedPaused === 1 ? '' : 's'} paused`}
        subtitle={label}
        action={
          onTab ? (
            <Btn kind="open" size="sm" variant="primary" onClick={() => onTab('installed')}>{actions.resume ?? 'Resume plugins'}</Btn>
          ) : null
        }
      />
    )
  }

  if (priority === 'no_plugins_installed') {
    return (
      <StatusBannerShell
        tone="info"
        title={'No plugins installed yet'}
        subtitle={label}
        action={
          onTab ? (
            <Btn kind="open" size="sm" variant="primary" onClick={() => onTab('browse')}>{actions.browse ?? 'Browse catalog'}</Btn>
          ) : (
            <Btn kind="open" to="/marketplace?tab=browse" size="sm" variant="primary">{actions.browse ?? 'Browse catalog'}</Btn>
          )
        }
      />
    )
  }

  return (
    <StatusBannerShell
      tone="ok"
      title={'Plugins delivering'}
      subtitle={label}
      action={
        onRefresh ? (
          <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={onRefresh} loading={refreshing} disabled={refreshing}>
            {actions.refresh ?? 'Refresh'}
          </Btn>
        ) : onTab ? (
          <Btn kind="open" size="sm" variant="ghost" onClick={() => onTab('deliveries')}>{actions.deliveries ?? 'View log'}</Btn>
        ) : null
      }
    />
  )
}
