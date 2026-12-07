/**
 * FILE: apps/admin/src/components/notifications/NotificationsStatusBanner.tsx
 * PURPOSE: Stats-driven reporter notification health for the active project.
 */

import { Btn } from '../ui'
import { usePageCopy } from '../../lib/copy'
import { StatusBannerShell } from '../StatusBannerShell'
import type { NotificationStats, NotificationTabId } from './types'

interface Props {
  stats: NotificationStats
  onTab?: (tab: NotificationTabId) => void
}

function tabFromPath(path: string | null): NotificationTabId | null {
  if (!path) return null
  const tab = new URL(path, 'http://local').searchParams.get('tab')
  if (tab === 'inbox' || tab === 'setup' || tab === 'overview') return tab
  return null
}

export function NotificationsStatusBanner({
  stats,
  onTab,
}: Props) {
  const copy = usePageCopy('/notifications')
  const actions = copy?.actionLabels ?? {}

  if (!stats.hasAnyProject) {
    return (
      <StatusBannerShell
        tone="info"
        title={'Pick a project first'}
        subtitle={
          'Reporter updates are per app — choose one in the header.'
        }
      />
    )
  }

  const priority = stats.topPriority
  const label = stats.topPriorityLabel
  const actionTab = tabFromPath(stats.topPriorityTo)

  if (priority === 'disabled') {
    return (
      <StatusBannerShell
        tone="warn"
        title={'Reporter updates are turned off'}
        subtitle={label}
        action={
          // The switch is on the Setup tab; Settings has no such control.
          onTab ? (
            <Btn kind="open" size="sm" variant="primary" onClick={() => onTab('setup')}>Turn on reporter updates</Btn>
          ) : (
            <Btn kind="open" to="/notifications?tab=setup" size="sm" variant="primary">Turn on reporter updates</Btn>
          )
        }
      />
    )
  }

  // read_at is set when the reporter opens the update in the widget (or an
  // admin marks it read). Unread is normal, not a fault, so no warn tone.
  if (priority === 'unread_backlog') {
    return (
      <StatusBannerShell
        tone="info"
        title={`${stats.unread} update${stats.unread === 1 ? '' : 's'} not opened by reporters yet`}
        subtitle="Reporters see them the next time they open the widget."
        action={
          onTab ? (
            <Btn kind="open" size="sm" variant="ghost" onClick={() => onTab('inbox')}>{actions.inbox ?? 'Review inbox'}</Btn>
          ) : actionTab ? (
            <Btn kind="open" to={stats.topPriorityTo ?? '/notifications?tab=inbox'} size="sm" variant="ghost">{actions.inbox ?? 'Review inbox'}</Btn>
          ) : null
        }
      />
    )
  }

  if (priority === 'no_messages') {
    return (
      <StatusBannerShell
        tone="brand"
        title={'No reporter messages yet'}
        subtitle={label}
        action={
          onTab ? (
            <Btn kind="open" size="sm" variant="primary" onClick={() => onTab('setup')}>{actions.setup ?? 'Open Setup'}</Btn>
          ) : (
            <Btn kind="open" to="/notifications?tab=setup" size="sm" variant="primary">{actions.setup ?? 'Open Setup'}</Btn>
          )
        }
      />
    )
  }

  return (
    <StatusBannerShell
      tone="ok"
      title={'Reporter updates are working'}
      subtitle={label}
      action={
        onTab ? (
          <Btn kind="open" size="sm" variant="ghost" onClick={() => onTab('inbox')}>{actions.viewInbox ?? 'View inbox'}</Btn>
        ) : null
      }
    />
  )
}
