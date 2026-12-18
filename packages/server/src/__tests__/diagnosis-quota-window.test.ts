/**
 * FILE: packages/server/src/__tests__/diagnosis-quota-window.test.ts
 * PURPOSE: The diagnosis gate counts a monthly subscriber over its own Stripe period, the window
 *          Stripe meters the included diagnoses over, and enforces the spend cap on it (lead,
 *          2026-12-18). A team that subscribed on 15 December is counted from 15 December to
 *          15 January, also on 3 January; before, the 1 January calendar reset gave it a second
 *          allowance Stripe did not.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => ({}) }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})

const PLAN = {
  id: 'indie', display_name: 'Builder', position: 11, monthly_price_usd: 29,
  base_price_lookup_key: 'mushi:indie:base:v2', overage_price_lookup_key: 'mushi:diagnoses:overage:indie:v3',
  included_reports_per_month: null, overage_unit_amount_decimal: null, included_diagnoses_per_month: 1000,
  overage_unit_amount_decimal_diagnoses: 0.03, monthly_spend_cap_usd: 50, retention_days: 90, seat_limit: 1,
  is_self_serve: true, active: true, feature_flags: {},
}
let plan: Record<string, unknown> = PLAN
vi.mock('../../supabase/functions/_shared/plans.ts', () => ({
  getPlan: async () => plan,
  resolvePlanFromSubscription: async () => plan,
}))

import { checkDiagnosisQuota, checkIngestQuota, invalidateDiagnosisCache, invalidateQuotaCache } from '../../supabase/functions/_shared/quota.ts'

const SUB = {
  status: 'active',
  plan_id: 'indie',
  overage_subscription_item_id: 'si_overage',
  current_period_start: '2026-12-15T09:30:00.000Z',
  current_period_end: '2027-01-15T09:30:00.000Z',
}

/** A chainable query stub that records the usage window it is asked for. */
function makeDb(count: number, sub: unknown, windows: Array<{ gte?: string; lt?: string }>) {
  const query = (single: unknown, awaited: unknown, usage = false) => {
    const q: Record<string, unknown> = {}
    const w: { gte?: string; lt?: string } = {}
    if (usage) windows.push(w)
    // The gate subtracts shadow rows with a second count (`metadata->>shadow` = true): none here.
    let shadow = false
    for (const m of ['select', 'order', 'limit', 'not', 'in']) q[m] = () => q
    q.eq = (c: string, v: unknown) => ((shadow ||= c === 'metadata->>shadow' && v === 'true'), q)
    q.gte = (_c: string, v: string) => ((w.gte = v), q)
    q.lt = (_c: string, v: string) => ((w.lt = v), q)
    q.maybeSingle = async () => single
    q.then = (resolve: (v: unknown) => unknown) => resolve(shadow ? { count: 0, error: null } : awaited)
    return q
  }
  return {
    from: (table: string) => {
      if (table === 'billing_subscriptions') return query({ data: sub, error: null }, { data: sub ? [sub] : [], error: null })
      if (table === 'projects')
        return query(
          { data: { organization_id: 'org-1', organizations: { billing_mode: 'stripe', plan_id: 'indie' } }, error: null },
          { data: [{ id: 'proj-a' }, { id: 'proj-b' }], error: null },
        )
      if (table === 'usage_events') return query({ count, error: null }, { count, error: null }, true)
      return query({ data: null, error: null }, { data: null, error: null })
    },
  } as unknown as Parameters<typeof checkDiagnosisQuota>[0]
}

beforeEach(() => {
  plan = PLAN
  invalidateQuotaCache()
  invalidateDiagnosisCache()
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2027-01-03T00:00:00Z'))
})
afterEach(() => vi.useRealTimers())

describe('the diagnosis gate counts over the Stripe period', () => {
  it('a subscriber from the 15th is counted from the 15th, across the new year, and resets with Stripe', async () => {
    const windows: Array<{ gte?: string; lt?: string }> = []
    const v = await checkDiagnosisQuota(makeDb(200, SUB, windows), 'proj-window-under')
    expect(v.allowed).toBe(true)
    expect(windows.some((w) => w.gte === SUB.current_period_start && w.lt === SUB.current_period_end)).toBe(true)
    expect(windows.some((w) => w.gte === '2027-01-01T00:00:00.000Z')).toBe(false)
    expect(v.periodResetsAt).toBe(SUB.current_period_end)
  })

  it('enforces the spend cap on that same window', async () => {
    // 2,667 diagnoses since 15 December: 1,667 over × $0.03 = $50.01, past the $50 cap.
    const windows: Array<{ gte?: string; lt?: string }> = []
    const v = await checkDiagnosisQuota(makeDb(2667, SUB, windows), 'proj-window-cap')
    expect(v.allowed).toBe(false)
    expect(v.reason).toBe('SPEND_CAP_REACHED')
    expect(windows.every((w) => w.gte === SUB.current_period_start)).toBe(true)
  })

  it('a subscription with no stored period falls back to the calendar month', async () => {
    const windows: Array<{ gte?: string; lt?: string }> = []
    await checkDiagnosisQuota(makeDb(10, { ...SUB, current_period_start: null }, windows), 'proj-window-fallback')
    expect(windows.some((w) => w.gte === '2027-01-01T00:00:00.000Z')).toBe(true)
  })

  // No plan has a report limit today, so nothing else runs this path: it must still count and reset
  // on the team's window (PR C's first push left a dead variable in it, which only a type check saw).
  it('the report gate counts and resets on the same window when a plan has a report limit', async () => {
    plan = { ...PLAN, included_reports_per_month: 10, overage_price_lookup_key: null }
    const windows: Array<{ gte?: string; lt?: string }> = []
    const v = await checkIngestQuota(makeDb(12, SUB, windows) as unknown as Parameters<typeof checkIngestQuota>[0], 'proj-window-ingest')
    expect(v.periodResetsAt).toBe(SUB.current_period_end)
    expect(windows.every((w) => w.gte === SUB.current_period_start)).toBe(true)
  })
})
