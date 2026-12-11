/**
 * FILE: apps/admin/src/lib/statTooltips/users.ts
 * PURPOSE: Human-readable StatCard tooltips for the Users operator metrics strip.
 */

import type { MetricTooltipData } from '../../components/ui'
import { metricTip } from '../metricTooltipBuilder'

export interface UsersMetrics {
  total_users: number
  paid_users: number
  mrr_usd: number
  signups_last_7d: number
  signups_last_30d: number
  churn_last_30d: number
}

/**
 * Review r9 NEW 2 (2026-12-11): "Total signups 26", described as every account since the start, was 29
 * that morning. Closing an account deletes it, and the daily sweep deletes Mushi Mushi's own 24-hour
 * test accounts, which the number counted until migration 20261216220000. It is the accounts open
 * now, test accounts left out, and it can go down; the name and the words say so.
 */
export const OPEN_ACCOUNTS_LABEL = 'Accounts open now'

export function totalSignupsTooltip(metrics: UsersMetrics | null | undefined): MetricTooltipData {
  const total = metrics?.total_users ?? 0
  const takeaway =
    total > 0
      ? `${total.toLocaleString()} Mushi Mushi account${total === 1 ? '' : 's'} open now.`
      : 'No accounts yet. This fills in after the first person signs up.'

  return metricTip(
    'Mushi Mushi accounts across the whole platform (super-admin view).',
    "Every account open now. A closed account is deleted, so it leaves this count; Mushi Mushi's own 24-hour test accounts are never counted. The number can go down.",
    takeaway,
  )
}

export function totalSignupsDetail(): string {
  return 'Closed and test accounts not counted'
}

export function paidUsersTooltip(metrics: UsersMetrics | null | undefined): MetricTooltipData {
  const paid = metrics?.paid_users ?? 0
  const total = metrics?.total_users ?? 0
  const pct = total > 0 ? Math.round((paid / total) * 100) : 0
  const takeaway =
    paid > 0
      ? `${paid} paid subscriber${paid === 1 ? '' : 's'} of ${total.toLocaleString()} total (${pct}% conversion).`
      : 'No paid subscribers yet — all accounts on free/hobby tiers.'

  return metricTip(
    'Accounts on a paid plan (Builder or above) with active billing.',
    'Accounts whose plan, as billing last reported it, is a paid one.',
    takeaway,
  )
}

export function paidUsersDetail(metrics: UsersMetrics | null | undefined): string {
  const paid = metrics?.paid_users ?? 0
  return paid > 0 ? 'Paid plan tier' : 'No paid users'
}

export function mrrTooltip(metrics: UsersMetrics | null | undefined): MetricTooltipData {
  const mrr = metrics?.mrr_usd ?? 0
  const takeaway =
    mrr > 0
      ? `$${mrr.toLocaleString()} monthly recurring revenue (USD) from active subscriptions.`
      : 'Zero MRR — no active paid subscriptions billing this month.'

  return metricTip(
    'Monthly recurring revenue in USD from active paid subscriptions.',
    'Sum of normalized monthly subscription amounts from Stripe/RevenueCat billing sync (USD).',
    takeaway,
  )
}

export function mrrDetail(): string {
  return 'USD · active subs'
}

export function signups7dTooltip(metrics: UsersMetrics | null | undefined): MetricTooltipData {
  const count = metrics?.signups_last_7d ?? 0
  const takeaway =
    count > 0
      ? `${count} new signup${count === 1 ? '' : 's'} in the last 7 days — compare with 30d trend below.`
      : 'No signups in the last 7 days — acquisition may be quiet or tracking lag.'

  return metricTip(
    'New account registrations in the rolling last 7 days (UTC).',
    'Accounts created in the last 7 days.',
    takeaway,
  )
}

export function signups7dDetail(): string {
  return 'Rolling 7 days'
}

export function signups30dTooltip(metrics: UsersMetrics | null | undefined): MetricTooltipData {
  const count = metrics?.signups_last_30d ?? 0
  const count7 = metrics?.signups_last_7d ?? 0
  const takeaway =
    count > 0
      ? `${count} signup${count === 1 ? '' : 's'} in 30d (${count7} in the last 7d).`
      : 'No signups in the last 30 days.'

  return metricTip(
    'New account registrations in the rolling last 30 days (UTC).',
    'Accounts created in the last 30 days.',
    takeaway,
  )
}

export function signups30dDetail(metrics: UsersMetrics | null | undefined): string {
  const count7 = metrics?.signups_last_7d ?? 0
  return count7 > 0 ? `${count7} in last 7d` : 'Rolling 30 days'
}

export function churn30dTooltip(metrics: UsersMetrics | null | undefined): MetricTooltipData {
  const churn = metrics?.churn_last_30d ?? 0
  const takeaway =
    churn > 0
      ? `${churn} paid account${churn === 1 ? '' : 's'} churned in the last 30 days — review cancellation reasons in billing.`
      : 'Zero churn in 30d — no paid cancellations recorded.'

  return metricTip(
    'Paid accounts that cancelled or downgraded to free in the last 30 days.',
    'Paid plans cancelled or moved to a cheaper plan in the last 30 days.',
    takeaway,
    churn > 0
      ? { tone: 'warn', text: `${churn} churn event${churn === 1 ? '' : 's'} in 30d — check Billing for details.` }
      : undefined,
  )
}

export function churn30dDetail(): string {
  return 'Paid cancellations · 30d'
}
