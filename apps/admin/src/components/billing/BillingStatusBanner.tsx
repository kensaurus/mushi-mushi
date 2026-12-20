/**
 * FILE: apps/admin/src/components/billing/BillingStatusBanner.tsx
 * PURPOSE: Plan + usage health — quota, Stripe posture, complimentary accounts.
 */

import { NoAppState } from '../NoAppState'
import { Btn } from '../ui'
import { usePageCopy } from '../../lib/copy'
import { fmtBillingLimit } from '../../lib/billingUsageForecast'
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
  onTab?: (tab: BillingTabId) => void
}

function usagePct(stats: BillingStats): number | null {
  if (stats.diagnosesLimit != null) return stats.diagnosesUsagePct ?? null
  return stats.usagePct
}

function isOverQuota(stats: BillingStats): boolean {
  return stats.overDiagnosisQuota ?? stats.overQuota
}

function isApproachingQuota(stats: BillingStats): boolean {
  return stats.approachingDiagnosisQuota ?? stats.approachingQuota
}

export function BillingStatusBanner({ stats, owedInvoice = null, onManage, onUpgrade, onTab }: Props) {
  const copy = usePageCopy('/billing')
  const actions = copy?.actionLabels ?? {}
  const projectLabel = stats.projectName ?? 'active project'
  const pct = usagePct(stats)
  const limitLine = fmtBillingLimit(
    stats.reportsUsed,
    stats.reportsLimit,
    stats.diagnosesUsed,
    stats.diagnosesLimit,
    pct,
  )

  if (stats.projectCount === 0) {
    return (
      <NoAppState layout="banner" fallback="none" purpose="see its usage here" />
    )
  }

  if (stats.pastDueProjects > 0 || stats.subscriptionStatus === 'past_due') {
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
        subtitle="Stripe retries for 14 days and emails you. Then the team moves to Free limits; your data stays."
        action={
          onManage ? (
            <Btn external kind="open" size="sm" variant="ghost" onClick={onManage}>
              {actions.payment ?? 'Update payment'}
            </Btn>
          ) : null
        }
      />
    )
  }

  if (isOverQuota(stats)) {
    return (
      <StatusBannerShell
        tone="danger"
        title={
          stats.overDiagnosisQuota
            ? 'Diagnosis quota reached'
            : 'Over quota — upgrade to keep ingesting'
        }
        subtitle={`${limitLine} this period on ${stats.planDisplayName}. Upgrade or wait for the next billing cycle.`}
        action={
          onUpgrade ? (
            <Btn kind="send" glyph="pay" size="sm" variant="ghost" onClick={onUpgrade}>
              {actions.upgrade ?? 'Upgrade plan'}
            </Btn>
          ) : onTab ? (
            <Btn kind="open" size="sm" variant="ghost" onClick={() => onTab('plans')}>
              {actions.plans ?? 'Compare plans'}
            </Btn>
          ) : null
        }
      />
    )
  }

  if (isApproachingQuota(stats)) {
    return (
      <StatusBannerShell
        tone="warn"
        title={`Approaching quota — ${pct ?? '?'}% used`}
        subtitle={`${limitLine} on ${projectLabel}. Headroom is shrinking this period.`}
        action={
          onTab ? (
            <Btn kind="open" size="sm" variant="ghost" onClick={() => onTab('plans')}>
              {actions.plans ?? 'View plans'}
            </Btn>
          ) : null
        }
      />
    )
  }

  if (stats.cancelAtPeriodEnd) {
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

  if (stats.isComplimentary) {
    return (
      // Not a problem, so not the red brand tone; usage is the tile right below.
      <StatusBannerShell
        tone="info"
        // Ink, not the info blue: a title in link colour that isn't a link (2026-11-19).
        title={<span className="text-fg">{'Admin account — no charges'}</span>}
        subtitle={`${stats.planDisplayName} features on ${projectLabel}; nothing is billed.`}
        action={
          <Btn kind="open" to="/team?view=spend" size="sm" variant="ghost">{actions.cost ?? 'See AI spend'}</Btn>
        }
      />
    )
  }

  if (stats.hasStripeCustomer && !stats.paymentOk) {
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

  if (stats.reportsUsed === 0 && (stats.planId === 'hobby' || stats.planId === 'free_cloud')) {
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

  return (
    <StatusBannerShell
      tone="ok"
      title={
        `${stats.planDisplayName} active`
      }
      // Mushi Mushi's own AI cost is not the customer's bill, so it is not shown here (review
      // 2026-12-18: "LLM COGS"). A paid plan says when it renews.
      subtitle={
        <>
          {limitLine} this period
          {stats.renewsAt ? ` · Renews ${consoleDate(stats.renewsAt)}` : ''}
        </>
      }
      action={
        onTab ? (
          <Btn kind="open" size="sm" variant="ghost" onClick={() => onTab('plans')}>
            {actions.plans ?? 'Compare plans'}
          </Btn>
        ) : null
      }
    />
  )
}
