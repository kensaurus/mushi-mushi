/**
 * FILE: apps/admin/src/components/billing/BillingStatusBanner.tsx
 * PURPOSE: Plan + usage health — quota, Stripe posture, complimentary accounts.
 */

import { NoAppState } from '../NoAppState'
import { Btn } from '../ui'
import { usePageCopy } from '../../lib/copy'
import { fmtBillingLimit } from '../../lib/billingUsageForecast'
import { allowanceOfStats } from '../../lib/diagnosisAllowance'
import { consoleDate } from '../../lib/format'
import { StatusBannerShell } from '../StatusBannerShell'
import { formatBillingMoney } from './billing-tokens'
import type { BillingStats, BillingTabId, Invoice } from './types'

interface Props {
  stats: BillingStats
  /** The newest unpaid invoice, read only while a payment has failed. */
  owedInvoice?: Pick<Invoice, 'amount_due' | 'currency' | 'created' | 'next_payment_attempt'> | null
  onManage?: () => void
  onUpgrade?: () => void
  /** Goes to the spend cap, for a team that has reached it. */
  onRaiseCap?: () => void
  onTab?: (tab: BillingTabId) => void
  /** The button here is the view's one filled button. False where the view has its own (Plans, an open plan picker). */
  leads?: boolean
}

type BillingNotice = 'no-app' | 'past-due' | 'allowance' | 'over' | 'approaching' | 'ending' | 'payment-method' | 'unused-free'

/**
 * What the page has to say above its tabs, or null when all is well: the plan, its count and its
 * renewal are in the team's panel, so a green "Studio active" would say them a second time.
 */
export function billingNotice(stats: BillingStats): BillingNotice | null {
  if (stats.projectCount === 0) return 'no-app'
  if (stats.pastDueProjects > 0 || stats.subscriptionStatus === 'past_due') return 'past-due'
  const allowance = allowanceOfStats(stats)
  if (allowance && allowance.tone !== 'ok') return 'allowance'
  // A retired plan that counts reports.
  if (!allowance && stats.overQuota) return 'over'
  if (!allowance && stats.approachingQuota) return 'approaching'
  if (stats.cancelAtPeriodEnd) return 'ending'
  if (stats.hasStripeCustomer && !stats.paymentOk) return 'payment-method'
  if (stats.reportsUsed === 0 && (stats.planId === 'hobby' || stats.planId === 'free_cloud')) return 'unused-free'
  return null
}

export function BillingStatusBanner({ stats, owedInvoice = null, onManage, onUpgrade, onRaiseCap, onTab, leads = true }: Props) {
  // Filled only where the allowance stops something, or is about to.
  const first = leads ? 'primary' : 'ghost'
  const notice = billingNotice(stats)
  const copy = usePageCopy('/billing')
  const actions = copy?.actionLabels ?? {}
  const projectLabel = stats.projectName ?? 'active project'
  const allowance = allowanceOfStats(stats)
  const pct = stats.usagePct
  const limitLine = fmtBillingLimit(
    stats.reportsUsed,
    stats.reportsLimit,
    stats.diagnosesUsed,
    stats.diagnosesLimit,
    pct,
  )

  if (notice === 'no-app') {
    return (
      <NoAppState layout="banner" fallback="none" purpose="see its usage here" />
    )
  }

  if (notice === 'past-due') {
    // The amount, the date and what happens next, in Terms §8's words (review 2026-12-18: it said
    // only "update payment method or ingest may stop").
    const retry = owedInvoice?.next_payment_attempt ? ` Stripe tries again on ${consoleDate(owedInvoice.next_payment_attempt * 1000)}.` : ''
    return (
      <StatusBannerShell
        tone="danger"
        title={
          owedInvoice
            ? `Payment of ${formatBillingMoney(owedInvoice.amount_due, owedInvoice.currency)}, due ${consoleDate(owedInvoice.created * 1000)}, failed.${retry}`
            : 'A payment failed. Update your card.'
        }
        subtitle="Stripe retries for 14 days and emails you. Then the team moves to Free limits, and reports older than Free keeps are deleted."
        action={
          onManage ? (
            <Btn external kind="open" size="sm" variant="primary" onClick={onManage}>
              {actions.payment ?? 'Update payment'}
            </Btn>
          ) : null
        }
      />
    )
  }

  if (notice === 'allowance' && allowance) {
    const capped = allowance.state === 'cap'
    return (
      <StatusBannerShell
        tone={allowance.tone === 'danger' ? 'danger' : 'warn'}
        title={allowance.title}
        subtitle={allowance.text}
        action={
          capped && onRaiseCap ? (
            <Btn kind="open" size="sm" variant={first} onClick={onRaiseCap}>
              Change the cap
            </Btn>
          ) : onUpgrade && allowance.state !== 'near' ? (
            <Btn kind="send" glyph="pay" size="sm" variant={first} onClick={onUpgrade}>
              {actions.upgrade ?? 'Upgrade plan'}
            </Btn>
          ) : onTab && !stats.isComplimentary ? (
            <Btn kind="open" size="sm" variant={first} onClick={() => onTab('plans')}>
              {actions.plans ?? 'Compare plans'}
            </Btn>
          ) : null
        }
      />
    )
  }

  if (notice === 'over') {
    return (
      <StatusBannerShell
        tone="danger"
        title="Over quota: upgrade to keep ingesting"
        subtitle={`${limitLine} this period on ${stats.planDisplayName}. Upgrade or wait for the next billing cycle.`}
        action={
          onUpgrade ? (
            <Btn kind="send" glyph="pay" size="sm" variant={first} onClick={onUpgrade}>
              {actions.upgrade ?? 'Upgrade plan'}
            </Btn>
          ) : onTab ? (
            <Btn kind="open" size="sm" variant={first} onClick={() => onTab('plans')}>
              {actions.plans ?? 'Compare plans'}
            </Btn>
          ) : null
        }
      />
    )
  }

  if (notice === 'approaching') {
    return (
      <StatusBannerShell
        tone="warn"
        title={`Approaching quota: ${pct ?? '?'}% used`}
        subtitle={`${limitLine} on ${projectLabel}. Headroom is shrinking this period.`}
        action={
          onTab ? (
            <Btn kind="open" size="sm" variant={first} onClick={() => onTab('plans')}>
              {actions.plans ?? 'View plans'}
            </Btn>
          ) : null
        }
      />
    )
  }

  if (notice === 'ending') {
    // A date, not "in 12 days" (review 2026-12-18).
    const ends = stats.renewsAt ?? stats.periodEnd
    return (
      <StatusBannerShell
        tone="warn"
        title={ends ? `${stats.planDisplayName} ends on ${consoleDate(ends)}` : `${stats.planDisplayName} ends at the end of this period`}
        subtitle="It stays on until then and nothing more is charged. To keep it, renew it under Manage." 
        action={
          onManage ? (
            <Btn external kind="open" size="sm" variant="ghost" onClick={onManage}>
              {actions.manage ?? 'Manage in Stripe'}
            </Btn>
          ) : null
        }
      />
    )
  }

  if (notice === 'payment-method') {
    return (
      <StatusBannerShell
        tone="warn"
        title="Payment method needs attention"
        subtitle={`Stripe customer exists for ${projectLabel} but default payment isn't confirmed — open Manage to verify card on file.`}
        action={
          onManage ? (
            <Btn external kind="open" size="sm" variant="ghost" onClick={onManage}>
              {actions.manage ?? 'Open portal'}
            </Btn>
          ) : null
        }
      />
    )
  }

  if (notice === 'unused-free') {
    return (
      <StatusBannerShell
        tone="info"
        title={'Free plan — no usage yet'}
        subtitle={`3 apps and ${(stats.diagnosesLimit ?? 300).toLocaleString()} diagnoses a month included. Send a test report from Health or wire the SDK widget.`}
        action={
          <Btn kind="open" to="/health" size="sm" variant="ghost">{actions.health ?? 'Run Health test'}</Btn>
        }
      />
    )
  }

  return null
}
