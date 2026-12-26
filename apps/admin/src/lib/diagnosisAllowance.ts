/**
 * FILE: apps/admin/src/lib/diagnosisAllowance.ts
 * PURPOSE: What happens to new diagnoses at a team's monthly allowance, in words. The cases are the
 *          server's (`_shared/quota.ts` decideDiagnosisQuota), in its order; the banner, the meter and
 *          the team's line all read this one answer (2026-12-24: a team past its allowance read
 *          "Approaching", and one at its cap read as billed).
 */

import { consoleDate } from './format'
import { monthlyQuotaWindowEnd } from './billingUsageForecast'
import type { BillingStats } from '../components/billing/types'
import type { BillingTeam } from './billingTeams'
import { isSalesLedPlan } from './salesContact'

/** @internal Exported for tests. */
export interface DiagnosisAllowanceInput {
  used: number
  /** The plan's diagnoses a month; null = no limit. */
  limit: number | null
  /** USD a diagnosis past the allowance; null when nothing on the subscription can bill it (Free, annual). */
  rateUsd: number | null
  /** The cap in force: the team's own, else the plan's. */
  capUsd: number | null
  resetsAt: string | null
  /** Mushi Mushi covers this team: the same gate, and no bill. */
  noCharge?: boolean
  /** ADR 0063: the free cap does not stop an app on its own AI key. */
  ownKey?: boolean
  /** The team's button for more (planButtonOf); left out where there is none, or where it stands beside the text. */
  planButton?: string | null
}

export interface DiagnosisAllowance {
  state: 'within' | 'near' | 'billed' | 'no-charge' | 'cap' | 'paused' | 'own-key'
  tone: 'ok' | 'warn' | 'danger'
  title: string
  text: string
}

/** Said for an app its own key keeps going while the team's allowance is used up. */
export const OWN_KEY_NOTE = 'Your own AI key runs these diagnoses, so the free cap does not stop them.'

const usd = (n: number, digits = 2) =>
  '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: digits })
const wholeUsd = (n: number) => (Number.isInteger(n) ? '$' + n.toLocaleString('en-US') : usd(n))

/** @internal Exported for tests. The console reads it through allowanceOfTeam and allowanceOfStats. */
export function diagnosisAllowance(input: DiagnosisAllowanceInput): DiagnosisAllowance | null {
  const { used, limit, rateUsd, capUsd, resetsAt, noCharge = false, ownKey = false, planButton = null } = input
  if (limit == null) return null

  if (used < limit) {
    // Rounded down: 2,999 of 3,000 is not "100% used".
    const pct = Math.floor((used / limit) * 100)
    const left = `${(limit - used).toLocaleString('en-US')} ${limit - used === 1 ? 'diagnosis' : 'diagnoses'} left this period.`
    return pct >= 80
      ? { state: 'near', tone: 'warn', title: `Approaching the monthly allowance: ${pct}% used`, text: left }
      : { state: 'within', tone: 'ok', title: 'Within the monthly allowance', text: left }
  }

  if (rateUsd == null || rateUsd <= 0) {
    if (ownKey) return { state: 'own-key', tone: 'ok', title: 'Own AI key', text: OWN_KEY_NOTE }
    return {
      state: 'paused',
      tone: 'danger',
      title: 'Diagnosis quota reached',
      text: `New diagnoses are paused until the quota resets. Reports are still captured.${planButton ? ` Use ${planButton} for more.` : ''}`,
    }
  }

  const extraUsd = (used - limit) * rateUsd
  if (capUsd != null && extraUsd >= capUsd) {
    const until = resetsAt && Number.isFinite(Date.parse(resetsAt)) ? consoleDate(resetsAt) : 'the quota resets'
    return {
      state: 'cap',
      tone: 'danger',
      // The gate stops a team that pays nothing at the same count; it has no cap of its own to raise.
      title: noCharge ? 'Monthly limit reached' : 'Spend cap reached',
      text: `New diagnoses are paused until ${until}. Reports are still captured.`,
    }
  }
  if (noCharge) {
    return { state: 'no-charge', tone: 'ok', title: 'Over the monthly allowance', text: 'New diagnoses go on, at no charge.' }
  }
  const cap = capUsd == null ? 'No spend cap is set.' : `The spend cap is ${wholeUsd(capUsd)}.`
  return {
    state: 'billed',
    tone: 'warn',
    title: 'Over the monthly allowance',
    text: `New diagnoses go on at ${usd(rateUsd, 4)} each: ${usd(extraUsd)} so far. ${cap}`,
  }
}

const LIVE = ['active', 'trialing', 'past_due']
const FREE_PLANS = ['free_cloud', 'hobby']

/** The team's own subscription while it is in force, never the made-up one of a complimentary team. */
function liveSubscription({ app }: BillingTeam) {
  const sub = app.subscription
  return sub && !sub.synthetic && LIVE.includes(sub.status ?? '') ? sub : null
}

/**
 * A paid plan nobody is billed for: complimentary, or given to a team with no subscription. An
 * Enterprise plan without one is billed by contract, so it is not called free.
 */
export function isNoChargeTeam(team: BillingTeam): boolean {
  const { billing_mode, subscription, tier } = team.app
  if (billing_mode === 'complimentary' || subscription?.synthetic) return true
  return tier != null && Number(tier.monthly_price_usd) > 0 && !isSalesLedPlan(tier) && !liveSubscription(team) && subscription?.status !== 'unpaid'
}

/** The plan button in this team's panel, by its name. A complimentary team has none. */
export function planButtonOf(team: BillingTeam): string | null {
  if (team.app.billing_mode === 'complimentary') return null
  return liveSubscription(team) || isNoChargeTeam(team) ? 'Change team plan' : 'Upgrade team'
}

/** Paying teams have a cap; Free says why it has none. A plan given or by contract has neither, so no field. */
export function hasSpendCapField(team: BillingTeam): boolean {
  return !!liveSubscription(team) || Number(team.app.tier?.monthly_price_usd ?? 0) === 0
}

export function isNoChargeStats(stats: BillingStats): boolean {
  if (stats.isComplimentary) return true
  return stats.billingInterval === null && stats.unpaidProjects === 0 && !FREE_PLANS.includes(stats.planId) && !isSalesLedPlan({ id: stats.planId })
}

/** The open team, from GET /v1/admin/billing/stats: its rate is null where nothing can be billed. */
export function allowanceOfStats(stats: BillingStats): DiagnosisAllowance | null {
  return diagnosisAllowance({
    used: stats.diagnosesUsed ?? 0,
    limit: stats.diagnosesLimit ?? null,
    rateUsd: stats.overageRateDiagnoses ?? null,
    capUsd: stats.monthlySpendCapUsd ?? null,
    resetsAt: stats.quotaResetsAt ?? stats.periodEnd,
    noCharge: isNoChargeStats(stats),
    ownKey: stats.byokUncapped,
  })
}

/** When a team's allowance starts again: its Stripe period where extra diagnoses are billed, else the month (billing-rules.ts usageWindow). */
export function allowanceEnd(team: BillingTeam): string | null {
  const sub = liveSubscription(team)
  return (sub?.overage_subscription_item_id ? sub.current_period_end : null) ?? monthlyQuotaWindowEnd(team.app.period_start)
}

/** USD a diagnosis past the allowance, or null: an annual subscription has no item that could bill it. */
export function billableRate(team: BillingTeam): number | null {
  const sub = liveSubscription(team)
  if (sub && !sub.overage_subscription_item_id) return null
  return team.app.tier?.overage_unit_amount_decimal_diagnoses ?? null
}

/** Any team, from GET /v1/admin/billing. `planButton`: null away from Billing, where that button does not stand. */
export function allowanceOfTeam(team: BillingTeam, planButton: string | null = planButtonOf(team)): DiagnosisAllowance | null {
  const { app, apps } = team
  return diagnosisAllowance({
    used: app.diagnoses_used ?? 0,
    limit: app.limit_diagnoses ?? null,
    rateUsd: billableRate(team),
    capUsd: app.spend_cap_usd ?? null,
    resetsAt: allowanceEnd(team),
    noCharge: isNoChargeTeam(team),
    // One app on its own key goes on and the others are stopped: the team's line speaks for those.
    ownKey: apps.every((a) => a.byok_uncapped ?? false),
    planButton,
  })
}
