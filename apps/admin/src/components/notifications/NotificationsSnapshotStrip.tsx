/**
 * FILE: NotificationsSnapshotStrip.tsx
 * PURPOSE: Reporter updates status: did the people who reported bugs hear back,
 *          and did they open it (PageStatus, P1). It is the page's ONE status
 *          row (round-2 review 2026-11-18): the "2 updates not opened" banner
 *          above it said the same count again, so its action lives here now.
 *          "Not opened" is normal, not a fault: neutral, never amber. A zero
 *          "Sent today" is not drawn.
 */

import { Btn, PageStatus, formatRelative, toMetrics } from '../ui'
import type { NotificationStats, NotificationTabId } from './types'
import { notificationsLinks } from '../../lib/statCardLinks'
import { notificationsStatusAction, notificationsStatusSentence, sentCount } from '../../lib/notificationsView'

interface Props {
  stats: NotificationStats
  fetchedAt: string | null
  isValidating?: boolean
  statLabels?: Record<string, string>
  onTab?: (tab: NotificationTabId) => void
  /** The open tab: a button to the tab that is open does nothing. */
  activeTab?: NotificationTabId
  /** Only an owner or admin turns updates on. */
  mayChange: boolean
  /** Only the sentence and its action: the page draws the numbers itself, or is about something else. */
  sentenceOnly?: boolean
}

export function NotificationsSnapshotStrip({ stats, fetchedAt, isValidating, statLabels, onTab, activeTab, mayChange, sentenceOnly = false }: Props) {
  const action = notificationsStatusAction(stats, mayChange)
  const sentence = notificationsStatusSentence(stats, stats.lastNotificationAt ? formatRelative(stats.lastNotificationAt) : null)
  // Zero-only strips hide until there is data (owner's sieve rule, ADR 0081 amended 2026-12-06):
  // the page's empty state comes first.
  if (!(stats.last24h > 0 || stats.unread > 0 || stats.lastNotificationAt != null || !stats.notificationsEnabled)) return null
  return (
    <PageStatus
      ariaLabel="Answers to reporters status"
      tone={!stats.notificationsEnabled ? 'warn' : stats.unread > 0 ? 'info' : 'ok'}
      sentence={sentence}
      freshness={{ at: fetchedAt, isValidating }}
      action={
        action && onTab && action.tab !== activeTab ? (
          <Btn kind="open" size="sm" variant={action.primary ? 'primary' : 'ghost'} onClick={() => onTab(action.tab)} data-testid="notifications-status-action">
            {action.label}
          </Btn>
        ) : null
      }
      metrics={sentenceOnly ? undefined : toMetrics([
        {
          label: statLabels?.total ?? 'Sent',
          value: sentCount(stats),
          hint: 'Updates sent to the people who reported bugs: diagnosed, fixed, shipped.',
          to: notificationsLinks.total,
        },
        {
          label: statLabels?.unread ?? 'Not opened',
          value: stats.unread,
          hint: 'Updates the reporter has not opened yet. Normal: they see them the next time they open the widget.',
          to: notificationsLinks.unread,
        },
        ...(stats.last24h > 0
          ? [
              {
                label: statLabels?.last24h ?? 'Sent today',
                value: stats.last24h,
                hint: 'Updates sent in the last 24 hours.',
                to: notificationsLinks.last24h,
              },
            ]
          : []),
      ])}
    />
  )
}
