/**
 * FILE: apps/admin/src/lib/upgradeTarget.ts
 * PURPOSE: The plan that unlocks a feature, read from the real plan catalog (pricing_plans, sent
 *          with /v1/admin/billing — the same read the header's plan badge makes, so this adds no
 *          request). A lock names it: "Needs Studio or higher". Before, /inventory's lock said
 *          only "Locked on your current plan" (Screens check f27bd011), and plan names were
 *          typed into copy by hand.
 */

import { useMemo } from 'react'
import { usePageData } from './usePageData'
import { isSalesLedPlan } from './salesContact'
import type { FeatureFlag, UpgradeTarget } from './useEntitlements'
import type { BillingResponse, PlanCatalog } from '../components/billing/types'

/** The cheapest active plan that includes the flag, by catalog order. */
export function cheapestPlanWith(plans: readonly PlanCatalog[] | undefined, flag: string): PlanCatalog | null {
  return (
    [...(plans ?? [])]
      .filter((p) => p.active !== false && p.feature_flags?.[flag] === true)
      .sort((a, b) => a.position - b.position || a.monthly_price_usd - b.monthly_price_usd)[0] ?? null
  )
}

/** "Needs Studio or higher"; a plan arranged with sales (the top one) reads "Needs Enterprise". */
export function needsPlanLine(target: UpgradeTarget): string {
  return isSalesLedPlan(target) ? `Needs ${target.display_name}` : `Needs ${target.display_name} or higher`
}

/** The plan that unlocks `flag`, or null while the catalog is loading or no plan includes it. */
export function useUpgradeTarget(flag: FeatureFlag): UpgradeTarget | null {
  const { data } = usePageData<BillingResponse>('/v1/admin/billing?view=plan')
  return useMemo(() => {
    const p = cheapestPlanWith(data?.plans, flag)
    return p ? { id: p.id, display_name: p.display_name, monthly_price_usd: p.monthly_price_usd, is_self_serve: p.is_self_serve } : null
  }, [data, flag])
}
