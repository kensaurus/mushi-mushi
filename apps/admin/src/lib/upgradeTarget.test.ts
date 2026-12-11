/**
 * Screens check f27bd011: /inventory's lock did not say which plan unlocks it. The plan comes from
 * the catalog (pricing_plans), never a typed-in name.
 */
import { describe, expect, it } from 'vitest'
import { cheapestPlanWith, needsPlanLine } from './upgradeTarget'
import type { PlanCatalog } from '../components/billing/types'

const plan = (id: string, display_name: string, position: number, flags: Record<string, boolean>, is_self_serve = true) =>
  ({ id, display_name, position, monthly_price_usd: position, is_self_serve, active: true, feature_flags: flags }) as unknown as PlanCatalog

// The live catalog on 2026-12-11: inventory_v2 on Studio and Enterprise, rewards from Builder.
const CATALOG = [
  plan('enterprise', 'Enterprise', 13, { inventory_v2: true, rewards_program: true, sso: true }, false),
  plan('free_cloud', 'Free', 10, {}),
  plan('pro', 'Studio', 12, { inventory_v2: true, rewards_program: true }),
  plan('indie', 'Builder', 11, { rewards_program: true }),
]

describe('the plan that unlocks a feature', () => {
  it('is the cheapest active plan with the flag, read from the catalog', () => {
    expect(cheapestPlanWith(CATALOG, 'inventory_v2')?.display_name).toBe('Studio')
    expect(cheapestPlanWith(CATALOG, 'rewards_program')?.display_name).toBe('Builder')
    expect(cheapestPlanWith(CATALOG, 'sso')?.display_name).toBe('Enterprise')
    expect(cheapestPlanWith(CATALOG, 'nothing')).toBeNull()
    expect(cheapestPlanWith([{ ...CATALOG[2]!, active: false } as PlanCatalog, CATALOG[0]!], 'inventory_v2')?.display_name).toBe('Enterprise')
  })

  it('reads "Needs Studio or higher"; a plan arranged with sales reads "Needs Enterprise"', () => {
    expect(needsPlanLine({ id: 'pro', display_name: 'Studio', monthly_price_usd: 79, is_self_serve: true })).toBe('Needs Studio or higher')
    expect(needsPlanLine({ id: 'enterprise', display_name: 'Enterprise', monthly_price_usd: 0, is_self_serve: false })).toBe('Needs Enterprise')
  })
})
