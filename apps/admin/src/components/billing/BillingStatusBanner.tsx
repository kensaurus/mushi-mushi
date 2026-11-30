/**
 * FILE: apps/admin/src/components/billing/BillingStatusBanner.tsx
 * PURPOSE: Plan + usage health — quota, Stripe posture, complimentary accounts.
 */

import { Btn, RelativeTime } from '../ui'
import { usePageCopy } from '../../lib/copy'
import { fmtBillingLimit } from '../../lib/billingUsageForecast'
import { StatusBannerShell } from '../StatusBannerShell'
import type { BillingStats, BillingTabId } from './types'

interface Props {
  stats: BillingStats
  onManage?: () => void
  onUpgrade?: () => void
  onTab?: (tab: BillingTabId) => void
  plainBanner?: boolean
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

export function BillingStatusBanner({ stats, onManage, onUpgrade, onTab, plainBanner = false }: Props) {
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
      <StatusBannerShell
        tone="warn"
        title={plainBanner ? 'Create a project first' : 'No projects yet'}
        subtitle={
          plainBanner
            ? 'Plans are per team — add your first app on Projects, then usage appears here.'
            : 'A plan covers every app in your team — create an app first, then usage and invoices appear here.'
        }
        action={
          <Btn to="/projects" size="sm" variant="ghost">{actions.projects ?? 'Create project'}</Btn>
        }
      />
    )
  }

  if (stats.pastDueProjects > 0 || stats.subscriptionStatus === 'past_due') {
    return (
      <StatusBannerShell
        tone="danger"
        title={plainBanner ? 'Payment failed — update your card' : `Payment past due for ${projectLabel}`}
        subtitle="Stripe couldn't charge the card on file — update payment method or ingest may stop."
        action={
          onManage ? (
            <Btn size="sm" variant="ghost" onClick={onManage}>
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
            ? plainBanner
              ? 'Diagnosis quota reached'
              : 'Diagnosis quota reached — plain-English reads paused'
            : plainBanner
              ? 'Over quota — upgrade to keep ingesting'
              : 'Over quota — new reports may be rejected'
        }
        subtitle={`${limitLine} this period on ${stats.planDisplayName}. Upgrade or wait for the next billing cycle.`}
        action={
          onUpgrade ? (
            <Btn size="sm" variant="ghost" onClick={onUpgrade}>
              {actions.upgrade ?? 'Upgrade plan'}
            </Btn>
          ) : onTab ? (
            <Btn size="sm" variant="ghost" onClick={() => onTab('plans')}>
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
            <Btn size="sm" variant="ghost" onClick={() => onTab('plans')}>
              {actions.plans ?? 'View plans'}
            </Btn>
          ) : null
        }
      />
    )
  }

  if (stats.cancelAtPeriodEnd) {
    return (
      <StatusBannerShell
        tone="warn"
        title="Subscription cancels at period end"
        subtitle={
          stats.periodEnd ? (
            <>Access continues until <RelativeTime value={stats.periodEnd} /></>
          ) : (
            'Reactivate in Stripe before the period ends to avoid downgrade.'
          )
        }
        action={
          onManage ? (
            <Btn size="sm" variant="ghost" onClick={onManage}>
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
        title={<span className="text-fg">{plainBanner ? 'Admin account — no charges' : 'Admin account — complimentary billing'}</span>}
        subtitle={`${stats.planDisplayName} features on ${projectLabel}; nothing is billed.`}
        action={
          <Btn to="/team?view=spend" size="sm" variant="ghost">{actions.cost ?? 'See AI spend'}</Btn>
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
            <Btn size="sm" variant="ghost" onClick={onManage}>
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
        title={plainBanner ? 'Free plan — no usage yet' : 'Free plan — no usage this period yet'}
        subtitle={`3 apps and ${(stats.diagnosesLimit ?? 300).toLocaleString()} diagnoses a month included. Send a test report from Health or wire the SDK widget.`}
        action={
          <Btn to="/health" size="sm" variant="ghost">{actions.health ?? 'Run Health test'}</Btn>
        }
      />
    )
  }

  return (
    <StatusBannerShell
      tone="ok"
      title={
        plainBanner
          ? `${stats.planDisplayName} active`
          : `${stats.planDisplayName} active for ${projectLabel}`
      }
      subtitle={
        <>
          {limitLine} this period
          {stats.llmCostUsdMonth > 0 ? ` · $${stats.llmCostUsdMonth.toFixed(4)} LLM COGS` : ''}
        </>
      }
      action={
        onTab ? (
          <Btn size="sm" variant="ghost" onClick={() => onTab('plans')}>
            {actions.plans ?? 'Compare plans'}
          </Btn>
        ) : null
      }
    />
  )
}
