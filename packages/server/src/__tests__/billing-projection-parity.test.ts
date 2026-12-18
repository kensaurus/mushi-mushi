/**
 * FILE: packages/server/src/__tests__/billing-projection-parity.test.ts
 * PURPOSE: The console's projected bill (apps/admin estimateDiagnosisBill) must never be lower than
 *          what the server's diagnosis gate (decideDiagnosisQuota) lets a team run up. The console
 *          took the base price off the spend cap, while the gate applies the cap to overage on top
 *          of the base: at the cap the console said $50 for a Builder bill of $29 + $50 (2026-12-18).
 *
 *          This steps the gate one diagnosis at a time to find the last overage diagnosis it allows,
 *          prices that, and checks the console's figure against it.
 */
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => ({}) }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/plans.ts', () => ({
  getPlan: async () => ({}),
  resolvePlanFromSubscription: async () => ({}),
}))

import { decideDiagnosisQuota } from '../../supabase/functions/_shared/quota.ts'
import type { PricingPlan } from '../../supabase/functions/_shared/plans.ts'
import { estimateDiagnosisBill } from '../../../../apps/admin/src/lib/billingUsageForecast.ts'

const plan = (id: string, base: number, included: number, rate: number, cap: number): PricingPlan =>
  ({
    id,
    display_name: id,
    position: 0,
    monthly_price_usd: base,
    base_price_lookup_key: null,
    overage_price_lookup_key: null,
    included_reports_per_month: null,
    overage_unit_amount_decimal: null,
    included_diagnoses_per_month: included,
    overage_unit_amount_decimal_diagnoses: rate,
    monthly_spend_cap_usd: cap,
    retention_days: 90,
    feature_flags: {},
  }) as unknown as PricingPlan

/** The most diagnoses the gate lets the team run in a period, and what Stripe bills for them. */
function serverMaximum(p: PricingPlan, cap: number): { diagnoses: number; billUsd: number } {
  const included = p.included_diagnoses_per_month!
  const rate = p.overage_unit_amount_decimal_diagnoses!
  let used = included
  // `used` is the count before the next call, as in checkDiagnosisQuota.
  while (
    decideDiagnosisQuota({ plan: p, used, hasSubscription: true, spendCapUsd: cap, periodResetsAt: '2027-01-01T00:00:00Z' })
      .allowed
  ) {
    used += 1
    if (used > included + 1_000_000) throw new Error('the gate never stops')
  }
  return { diagnoses: used, billUsd: p.monthly_price_usd + (used - included) * rate }
}

const PLANS = [
  { p: plan('indie', 29, 1000, 0.03, 50), cap: 50 },
  { p: plan('pro', 79, 3000, 0.03, 200), cap: 200 },
  { p: plan('indie', 29, 1000, 0.03, 12), cap: 12 },
]

describe('the console projection follows the server gate', () => {
  for (const { p, cap } of PLANS) {
    it(`${p.id} with a $${cap} cap: the projection is the base plus the capped overage`, () => {
      const max = serverMaximum(p, cap)
      const inputs = {
        baseUsd: p.monthly_price_usd,
        included: p.included_diagnoses_per_month!,
        overageRate: p.overage_unit_amount_decimal_diagnoses!,
        spendCapUsd: cap,
      }
      // Far past the cap: the console shows the most the team can be billed.
      const far = estimateDiagnosisBill(inputs, max.diagnoses * 3)
      expect(far.capped).toBe(true)
      expect(far.total).toBeCloseTo(p.monthly_price_usd + cap, 2)
      // Never below what the gate really lets through (at most one diagnosis' price above the cap).
      expect(far.total).toBeGreaterThanOrEqual(max.billUsd - p.overage_unit_amount_decimal_diagnoses! - 1e-9)
      expect(max.billUsd).toBeLessThanOrEqual(p.monthly_price_usd + cap + p.overage_unit_amount_decimal_diagnoses!)
      // Under the cap, the projection is the plain price of what was used.
      const under = estimateDiagnosisBill(inputs, p.included_diagnoses_per_month! + 100)
      expect(under).toEqual({ total: p.monthly_price_usd + 100 * p.overage_unit_amount_decimal_diagnoses!, capped: false })
    })
  }
})
