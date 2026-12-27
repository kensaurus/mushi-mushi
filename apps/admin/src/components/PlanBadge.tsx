/**
 * FILE: apps/admin/src/components/PlanBadge.tsx
 * PURPOSE: Compact "you're on <plan>" pill. Gives paid members an always-
 *          visible signal that their subscription is active AND surfaces the
 *          free-tier quota percentage so hobby users can see how close they
 *          are to upgrading without opening /billing first.
 *
 *          Clickable — deep-links to `/billing`. Tier tones match the existing
 *          `TIER_TONE` map on `BillingPage` so the badge feels consistent
 *          whether you see it in the header, sidebar, in a picker, or on a card.
 */

import { Link } from 'react-router-dom'
import { COMPLIMENTARY_NOTE, useActivePlan } from '../lib/useActivePlan'
import { CHIP_TONE } from '../lib/chipTone'
import { Sign } from './signal/Sign'

// A plan is a tag, not a state: every tier is the outlined neutral tag and the
// glyph tells them apart (ADR 0077). A green "Studio" read as "healthy".
// Keys are pricing_plans ids, not names: free_cloud = Free, indie = Builder, pro = Studio. The
// badge always shows the plan's display_name; hobby and starter are retired rows kept for old
// subscriptions.
const TONE: Record<string, string> = {
  hobby: CHIP_TONE.neutral,
  starter: CHIP_TONE.neutral,
  free_cloud: CHIP_TONE.neutral,
  indie: CHIP_TONE.neutral,
  pro: CHIP_TONE.neutral,
  enterprise: CHIP_TONE.neutral,
}

const GLYPH: Record<string, string> = {
  hobby: '○',
  starter: '◆',
  free_cloud: '○',
  indie: '◆',
  pro: '◆◆',
  enterprise: '★',
}

/** @internal Exported for tests: the glyph a plan id gets (unknown ids read as Free). */
export function planGlyph(planId: string): string {
  return GLYPH[planId] ?? GLYPH.free_cloud
}

const SHAPE = 'inline-flex w-full min-w-0 shrink-0 items-center justify-center gap-1 border-0 bg-transparent text-2xs font-medium'

/** The plan's name in the account row; the rest (used, free of charge) is in its name and title. */
export function PlanBadge() {
  const { plan, loading } = useActivePlan()

  if (loading) {
    return (
      <span
        aria-busy="true"
        className={`text-fg-faint motion-safe:animate-pulse ${SHAPE}`}
      >
        Plan…
      </span>
    )
  }
  if (!plan) return null

  const usageHint = plan.diagnosesLimit != null && plan.diagnosesUsagePct != null
    ? `${plan.diagnosesUsagePct}% of ${plan.diagnosesLimit.toLocaleString()} diagnoses used`
    : plan.diagnosesLimit != null
      ? `0% of ${plan.diagnosesLimit.toLocaleString()} diagnoses used`
      : plan.includedReportsPerMonth != null && plan.usagePct != null
        ? `${plan.usagePct}% of ${plan.includedReportsPerMonth.toLocaleString()} reports used`
        : plan.includedReportsPerMonth == null
          ? 'Unlimited reports'
          : null

  // Complimentary accounts (Mushi staff / sponsored / beta) intentionally take
  // over the entire pill — showing "Studio $79/mo" on a comp account
  // misrepresents the relationship. We surface "Admin" as the primary identity
  // and demote the entitlement tier to a secondary chip so the user still
  // knows which feature set they have access to.
  if (plan.isComplimentary) {
    const tooltip = [
      `Admin account — billed by Mushi Mushi at no cost`,
      `Feature set tracks the ${plan.displayName} tier`,
      usageHint,
    ]
      .filter(Boolean)
      .join(' · ')
    return (
      <Link
        to="/billing"
        title={tooltip}
        // The name starts with the words on the badge (WCAG 2.5.3, Screens axe check walk r9: it
        // began "Admin account with Studio entitlements" beside "Studio · no charge").
        aria-label={`${plan.displayName} plan, ${COMPLIMENTARY_NOTE}. Admin account with ${plan.displayName} entitlements. ${usageHint ? `${usageHint}. ` : ''}Open billing.`}
        data-tour-id="plan-badge"
        className={`text-fg-muted hover:text-brand motion-safe:transition-opacity ${SHAPE}`}
      >
        <Sign char="◆" className="text-brand/80" />
        <span className="truncate font-semibold text-fg-secondary">{plan.displayName} plan</span>
      </Link>
    )
  }

  const tone = TONE[plan.planId] ?? TONE.hobby
  const glyph = planGlyph(plan.planId)
  const label = plan.displayName
  const tooltip = [
    `${plan.displayName}${plan.monthlyPriceUsd > 0 ? ` · $${plan.monthlyPriceUsd}/mo` : ''}`,
    usageHint,
    plan.cancelAtPeriodEnd ? 'Cancels at period end' : null,
  ].filter(Boolean).join(' · ')

  return (
    <Link
      to="/billing"
      title={tooltip}
      // The shown words first (WCAG 2.5.3): the plan, then the warning the badge shows, if any.
      aria-label={`${label} plan${plan.overQuota ? ', over quota' : plan.usagePct != null && plan.usagePct >= 80 ? `, ${plan.usagePct}% used` : ''}. ${usageHint ? `${usageHint}. ` : ''}Open billing.`}
      data-tour-id="plan-badge"
      className={`motion-safe:transition-opacity hover:brightness-110 ${tone} ${SHAPE}`}
    >
      <span aria-hidden="true" className="shrink-0 scale-90 leading-none">{glyph}</span>
      <span className="min-w-0 truncate">{label} plan</span>{' '}
      {plan.overQuota && (
        <span className="ml-0.5 shrink-0 text-2xs font-bold text-danger-foreground" aria-label="Over quota">
          !
        </span>
      )}
      {!plan.overQuota && plan.usagePct != null && plan.usagePct >= 80 && (
        <span className="ml-0.5 shrink-0 text-2xs font-semibold text-warn-foreground" aria-label={`${plan.usagePct}% used`}>
          {plan.usagePct}%
        </span>
      )}
    </Link>
  )
}
