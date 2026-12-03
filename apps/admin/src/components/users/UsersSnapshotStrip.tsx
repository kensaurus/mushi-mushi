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
 * - Mount via PagePosture on UsersPage with metrics from GET /v1/super-admin/metrics
 */

import { StatLineSection, useStatLineItems } from '../ui'
import type { UsersStats } from './UsersStatsTypes'
import {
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
  /** `null` while the metrics load: every number reads "—", never a zero. */
  stats: UsersStats | null
  fetchedAt: string | null
  isValidating?: boolean
  sectionTitle?: string
  hint?: string
}

export function UsersSnapshotStrip({
  stats,
  fetchedAt,
  isValidating,
  sectionTitle = 'Users snapshot',
}: Props) {
  // Six numbers on one line (wrapping on a phone), not two rows of three tiles in a card (ADR 0081).
  const items = useStatLineItems(stats ? loadedTiles(stats) : LOADING_TILES)
  return <StatLineSection title={sectionTitle} items={items} freshness={{ at: fetchedAt, isValidating }} data-testid="users-snapshot" />
}

const LOADING_TILES = [
  { key: 'total-signups', label: 'Total signups' },
  { key: 'paid-users', label: 'Paid users' },
  { key: 'mrr', label: 'MRR (USD)' },
  { key: 'signups-7d', label: 'Signups · 7d' },
  { key: 'signups-30d', label: 'Signups · 30d' },
  { key: 'churn-30d', label: 'Churn · 30d' },
].map((t) => ({ ...t, value: '—', detail: 'Loading…' }))

function loadedTiles(stats: UsersStats) {
  return [
    { key: 'total-signups', label: 'Total signups', value: stats.total_users ?? '—', tooltip: totalSignupsTooltip(stats), detail: totalSignupsDetail(), to: usersLinks.totalSignups },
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
