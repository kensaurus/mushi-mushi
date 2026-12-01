/**
 * FILE: apps/admin/src/components/notifications/types.ts
 */

import { CHIP_TONE } from '../../lib/chipTone'

export interface ReporterNotification {
  id: string
  project_id: string
  report_id: string | null
  reporter_token_hash: string
  notification_type: string
  message: string | null
  payload: Record<string, unknown> | null
  read_at: string | null
  created_at: string
}

type NotificationTopPriority =
  | 'no_project'
  | 'disabled'
  | 'unread_backlog'
  | 'no_messages'
  | 'healthy'

/** Bug reports whose reporter was told, opened an update, and replied after it. */
export interface ReporterFunnel {
  told: number
  opened: number
  replied: number
  /** Told reports left out because no person wrote them (errors the SDK caught, checks, test reports). */
  leftOut?: number
}

export interface NotificationStats {
  hasAnyProject: boolean
  projectId: string | null
  projectName: string | null
  /** Every update sent (exact count). */
  total: number
  /** True when the funnel and by-type split count only the latest `sampleSize` updates. */
  sampled?: boolean
  sampleSize?: number
  unread: number
  last24h: number
  lastNotificationAt: string | null
  daysSinceLastNotification: number | null
  byType: Record<string, number>
  notificationsEnabled: boolean
  fixFailedCount: number
  /** Null (or absent on an older server) when the replies could not be read. */
  funnel?: ReporterFunnel | null
  topPriority: NotificationTopPriority
  topPriorityLabel: string | null
  topPriorityTo: string | null
}

export const EMPTY_NOTIFICATIONS_STATS: NotificationStats = {
  hasAnyProject: false,
  projectId: null,
  projectName: null,
  total: 0,
  unread: 0,
  last24h: 0,
  lastNotificationAt: null,
  daysSinceLastNotification: null,
  byType: {},
  notificationsEnabled: false,
  fixFailedCount: 0,
  topPriority: 'no_project',
  topPriorityLabel: null,
  topPriorityTo: null,
}

export type NotificationTabId = 'overview' | 'inbox' | 'outbox' | 'setup'

export const TYPE_BADGE: Record<string, string> = {
  classified: CHIP_TONE.info,
  fixed: CHIP_TONE.ok,
  fix_failed: CHIP_TONE.danger,
  reward: CHIP_TONE.warn,
  comment_reply: 'bg-surface-overlay text-fg-muted border border-edge-subtle',
}

export const TYPE_OPTIONS = ['', 'classified', 'fixed', 'fix_failed', 'reward', 'comment_reply']
