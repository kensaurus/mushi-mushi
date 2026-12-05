/**
 * FILE: apps/admin/src/lib/breakEvenTypes.ts
 * PURPOSE: The break-even card's API shapes (ADR 0098). Mirrors
 *          packages/server/supabase/functions/_shared/break-even/{lines,model,derive}.ts.
 *
 * Data: GET /v1/admin/orgs/:orgId/break-even → BreakEvenResponse
 */

export type CostSource = 'override' | 'bill' | 'measured' | 'repo_derived' | 'list_price' | 'assumption'
type Confidence = 'high' | 'medium' | 'low'
type LineOrigin = 'override' | 'bill' | 'importer' | 'estimator'

export interface CostLine {
  projectId: string | null
  component: string
  vendor: string
  kind: 'fixed' | 'variable_per_payer'
  label: string
  monthlyUsd: number
  p90Usd?: number | null
  formula: string
  inputs: Record<string, string | number | boolean | null>
  source: CostSource
  confidence: Confidence
  asOf: string
  origin: LineOrigin
  share?: { key: string; fraction: number; basis: string; totalUsd: number } | null
}

interface FormulaLine {
  label: string
  formula: string
  usd: number
  /** What `usd` counts when it is not money. */
  unit?: 'count' | 'months'
}

export type PayerSource =
  | { source: 'revenuecat' | 'stripe'; state: 'read'; count: number; asOf: string | null }
  | { source: 'revenuecat' | 'stripe'; state: 'shared_unsplit'; projectTotal: number; apps: number; asOf: string | null }
  | { source: 'revenuecat' | 'stripe'; state: 'not_connected' | 'error'; reason: string }

type PayersNow =
  | { state: 'known'; count: number; sources: PayerSource[] }
  | { state: 'unknown'; reason: string; sources: PayerSource[] }

interface Conversion {
  rate: number
  basis: 'override' | 'measured' | 'benchmark'
  label: string
  url: string | null
}

type BreakEvenState = 'no_cost' | 'no_price' | 'never' | 'covered' | 'short' | 'not_sold'

interface BreakEvenResult {
  state: BreakEvenState
  /** What the target counts: paying customers, or sales a month for a one-time price. */
  unit: 'payer' | 'sale'
  /** Why the margin is less certain than its arithmetic looks. */
  caveat: string | null
  monthlyCostUsd: number | null
  net: { grossMonthlyUsd: number; feeRate: number; netMonthlyUsd: number; lines: FormulaLine[] } | null
  variableUsd: number
  marginUsd: number | null
  target: number | null
  p90Target: number | null | 'never'
  payers: PayersNow
  gapPayers: number | null
  gapUsd: number | null
  progress: number | null
  installs: { count: number; conversion: Conversion } | null
  lines: FormulaLine[]
}

export const BENCHMARK_CATEGORIES = [
  'overall', 'business', 'education', 'gaming', 'health_fitness', 'media_entertainment',
  'photo_video', 'productivity', 'shopping', 'social_lifestyle', 'travel', 'utilities',
] as const
export type BenchmarkCategory = (typeof BENCHMARK_CATEGORIES)[number]

export const PRICE_PERIODS = ['month', 'year', 'lifetime', 'pack'] as const
export type PricePeriod = (typeof PRICE_PERIODS)[number]
export const CURRENCIES = ['USD', 'JPY'] as const
export type Currency = (typeof CURRENCIES)[number]

type PriceOrigin =
  | { kind: 'revenuecat' | 'stripe'; ref: string; asOf: string | null }
  | { kind: 'entered' }
  | { kind: 'assumed'; url: string; readDate: string }

export interface AppPrice {
  amount: number
  currency: Currency
  period: PricePeriod
}

export interface PriceOption extends AppPrice {
  origin: PriceOrigin
  amountUsd: number
  fx: { amount: number; currency: string; rate: number; rateDate: string; url: string } | null
}

interface AppInputs {
  /** Prices entered on the card; they count only when no connector reads a price. */
  prices: AppPrice[]
  /** Source order: connector (RevenueCat, Stripe), then entered, then assumed. */
  price: { source: PriceOrigin['kind']; options: PriceOption[]; chosen: PriceOption; enteredUnused: AppPrice[] }
  tablePrefixes: string[]
  mix: { appStore: number; play: number; stripe: number }
  mixSet: boolean
  stripeFxShare: number
  category: BenchmarkCategory
  conversionOverride: number | null
  /** Marked not sold: no price, no target; the cost still counts. Absent on older servers. */
  notSold?: boolean
  updatedAt: string | null
}

interface AppCost {
  monthlyUsd: number
  confidence: Confidence
  estimated: boolean
  fixed: CostLine[]
  variable: CostLine | null
}

export interface BreakEvenApp {
  projectId: string
  name: string
  inputs: AppInputs
  cost: AppCost | null
  lines: CostLine[]
  superseded: Array<CostLine & { supersededBy: string }>
  result: BreakEvenResult
}

interface ListPrice {
  value: number
  unit: string
  url: string
  quote: string
  readDate: string
}

export interface BreakEvenResponse {
  organizationId: string
  asOf: string
  canEdit: boolean
  apps: BreakEvenApp[]
  unattributed: { lines: CostLine[]; usd: number }
  totals: {
    monthlyCostUsd: number
    appsWithCost: number
    payersNow: number | null
    target: number | null
    appsWithTarget: number
    appsNever: number
    appsPriceAssumed: number
    /** Apps marked not sold. Absent on older servers. */
    appsNotSold?: number
    gapUsd: number | null
  }
  followUps: string[]
  /** The owner's own estimate of the monthly total (never a bill) against the lines. */
  calibration: { knownMonthlyUsd: number; knownAsOf: string | null; attributedUsd: number; residualUsd: number; notBilled: string[] } | null
  calibrationNote: string | null
  readErrors: string[]
  pricing: { fees: Record<string, ListPrice>; benchmark: Record<string, ListPrice> }
}
