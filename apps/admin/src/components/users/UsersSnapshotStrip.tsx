/**
 * FILE: UsersSnapshotStrip.tsx
 * PURPOSE: Super-admin operator KPI strip — MetricStrip layout for UsersPage.
 *
 * OVERVIEW:
 * - Six StatCards in two MetricStrip rows (3 + 3)
 * - Tooltips from statTooltips/users; deep links from usersLinks
 *
 * DEPENDENCIES:
 * - MetricStrip, Section, StatCard, SnapshotSectionHint
 * - UsersStats from ./UsersStatsTypes
 *
 * USAGE:
 * - Mount via PagePosture on UsersPage with metrics from GET /v1/super-admin/metrics.
 *   Pass that request's loading and error: a pending request shows placeholders,
 *   and a failure with no data says unavailable.
 */

import { StatLineSection, useStatLineItems } from '../ui'
import { BarCell } from '../signal/BarCell'
import type { UsersStats } from './UsersStatsTypes'
import {
  OPEN_ACCOUNTS_LABEL,
  churn30dDetail,
  churn30dTooltip,
  mrrDetail,
  mrrTooltip,
  paidUsersDetail,
  paidUsersTooltip,
  signups30dDetail,
  signups30dTooltip,
  signups7dDetail,
  signups7dTooltip,
  totalSignupsDetail,
  totalSignupsTooltip,
} from '../../lib/statTooltips/users'
import { usersLinks } from '../../lib/statCardLinks'

interface Props {
  /** Metrics once the request has returned them. `null` is not a zero result. */
  stats: UsersStats | null
  fetchedAt: string | null
  isValidating?: boolean
  /** True while the metrics request has not settled. */
  loading?: boolean
  /** Set when the metrics request failed. With no data, every metric says unavailable. */
  error?: string | null
  sectionTitle?: string
  hint?: string
}

export function UsersSnapshotStrip({
  stats,
  fetchedAt,
  isValidating,
  loading = false,
  error = null,
  sectionTitle = 'Who pays',
}: Props) {
  // Six numbers on one line (wrapping on a phone), not two rows of three tiles in a card (ADR 0081).
  // Missing metrics are placeholders only while the request is still in flight. A failure
  // with no data is unavailable, so a stuck request cannot keep reading as "Loading…".
  const pending = !stats && !error && (loading || Boolean(isValidating))
  const items = useStatLineItems(stats ? loadedTiles(stats) : pending ? LOADING_TILES : UNAVAILABLE_TILES).map((i) =>
    // The share that pays, drawn on the whole of the accounts.
    i.key === 'paid-users' && stats && stats.total_users > 0 ? { ...i, trailing: <BarCell value={stats.paid_users} max={stats.total_users} label={`${stats.paid_users} of ${stats.total_users} accounts pay`} widthClass="w-24" /> } : i,
  )
  // Zero-only strips hide until there is data (owner's sieve rule, ADR 0081 amended 2026-12-06):
  // the page's empty state comes first.
  if (stats && !(stats.total_users > 0 || stats.signups_last_30d > 0 || stats.paid_users > 0 || stats.mrr_usd > 0)) return null
  return <StatLineSection title={sectionTitle} items={items} freshness={{ at: fetchedAt, isValidating }} data-testid="users-snapshot" />
}

const METRIC_LABELS = [
  { key: 'total-signups', label: OPEN_ACCOUNTS_LABEL },
  { key: 'paid-users', label: 'Paid users' },
  { key: 'mrr', label: 'MRR (USD)' },
  { key: 'signups-7d', label: 'Signups · 7d' },
  { key: 'signups-30d', label: 'Signups · 30d' },
  { key: 'churn-30d', label: 'Churn · 30d' },
]

const LOADING_TILES = METRIC_LABELS.map((t) => ({ ...t, value: '—', detail: 'Loading…' }))
const UNAVAILABLE_TILES = METRIC_LABELS.map((t) => ({ ...t, value: 'Unavailable' }))

function loadedTiles(stats: UsersStats) {
  return [
    { key: 'total-signups', label: OPEN_ACCOUNTS_LABEL, value: stats.total_users ?? '—', tooltip: totalSignupsTooltip(stats), detail: totalSignupsDetail(), to: usersLinks.totalSignups },
    { key: 'paid-users', label: 'Paid users', value: stats.paid_users ?? '—', tooltip: paidUsersTooltip(stats), detail: paidUsersDetail(stats), to: usersLinks.paidUsers },
    { key: 'mrr', label: 'MRR (USD)', value: `$${stats.mrr_usd.toLocaleString()}`, tooltip: mrrTooltip(stats), detail: mrrDetail(), to: usersLinks.mrr },
    { key: 'signups-7d', label: 'Signups · 7d', value: stats.signups_last_7d ?? '—', tooltip: signups7dTooltip(stats), detail: signups7dDetail(), to: usersLinks.signups7d },
    { key: 'signups-30d', label: 'Signups · 30d', value: stats.signups_last_30d ?? '—', tooltip: signups30dTooltip(stats), detail: signups30dDetail(stats), to: usersLinks.signups30d },
    {
      key: 'churn-30d',
      label: 'Churn · 30d',
      value: stats.churn_last_30d ?? '—',
      accent: stats.churn_last_30d > 0 ? 'text-warn' : undefined,
      tooltip: churn30dTooltip(stats),
      detail: churn30dDetail(),
      to: usersLinks.churn30d,
    },
  ]
}
