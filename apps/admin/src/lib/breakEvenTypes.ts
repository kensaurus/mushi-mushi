/**
 * FILE: apps/admin/src/lib/breakEvenTypes.ts
 * PURPOSE: The break-even card's API shapes (ADR 0098). Mirrors
 *          packages/server/supabase/functions/_shared/break-even/{lines,model,derive}.ts.
 *
 * Data: GET /v1/admin/orgs/:orgId/break-even → BreakEvenResponse
 */

export type CostSource = 'override' | 'bill' | 'measured' | 'repo_derived' | 'list_price' | 'assumption'
export type Confidence = 'high' | 'medium' | 'low'
export type LineOrigin = 'override' | 'bill' | 'importer' | 'estimator'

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

export interface FormulaLine {
  label: string
  formula: string
  usd: number
}

export type PayerSource =
  | { source: 'revenuecat' | 'stripe'; state: 'read'; count: number; asOf: string | null }
  | { source: 'revenuecat' | 'stripe'; state: 'shared_unsplit'; projectTotal: number; apps: number; asOf: string | null }
  | { source: 'revenuecat' | 'stripe'; state: 'not_connected' | 'error'; reason: string }

export type PayersNow =
  | { state: 'known'; count: number; sources: PayerSource[] }
  | { state: 'unknown'; reason: string; sources: PayerSource[] }

export interface Conversion {
  rate: number
  basis: 'override' | 'measured' | 'benchmark'
  label: string
  url: string | null
}

export type BreakEvenState = 'no_cost' | 'no_price' | 'never' | 'covered' | 'short'

export interface BreakEvenResult {
  state: BreakEvenState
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

export interface AppInputs {
  priceUsd: number | null
  period: 'month' | 'year'
  mix: { appStore: number; play: number; stripe: number }
  mixSet: boolean
  stripeFxShare: number
  category: BenchmarkCategory
  conversionOverride: number | null
  updatedAt: string | null
}

export interface AppCost {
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

export interface ListPrice {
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
    appsNoPrice: number
    gapUsd: number | null
  }
  calibration: { knownMonthlyUsd: number; attributedUsd: number; residualUsd: number } | null
  calibrationNote: string | null
  readErrors: string[]
  pricing: { fees: Record<string, ListPrice>; benchmark: Record<string, ListPrice> }
}
