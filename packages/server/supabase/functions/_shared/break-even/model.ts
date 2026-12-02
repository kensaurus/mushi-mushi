/**
 * FILE: packages/server/supabase/functions/_shared/break-even/model.ts
 * PURPOSE: The break-even arithmetic (ADR 0098). Pure: no I/O.
 *
 *   net per payer      = monthly price × (1 − weighted store and payment fee)
 *   margin per payer   = net per payer − variable cost per payer
 *   target payers      = ceil(monthly cost ÷ margin per payer)
 *   ≈ installs needed  = (target − paying now) ÷ download-to-paid conversion
 *
 * Every state that has no honest number says so instead of producing one:
 * no cost yet, no price set, a margin at or below zero ("never breaks even at
 * this price"), paying customers not connected, or a shared source that is
 * not split by app.
 */

import { type BenchmarkCategory, D35_BENCHMARK, PRICES } from './vendor-fees.ts'

export type PricePeriod = 'month' | 'year'

export interface ChannelMix {
  /** Fractions of payers by channel; they are normalised to sum to 1. */
  appStore: number
  play: number
  stripe: number
}

export interface PriceInput {
  /** Gross price a payer pays per `period`, in USD. Null: not set. */
  amountUsd: number | null
  period: PricePeriod
  mix: ChannelMix
  /** Fraction of Stripe payments that need a currency conversion (+2% on stripe.com/jp/pricing). */
  stripeFxShare: number
}

export interface FormulaLine {
  label: string
  formula: string
  usd: number
}

export interface NetPrice {
  grossMonthlyUsd: number
  feeRate: number
  netMonthlyUsd: number
  lines: FormulaLine[]
}

const round2 = (n: number) => Math.round(n * 100) / 100
const pct = (n: number) => `${round2(n * 100)}%`

/** A gross price per month: a yearly price is divided by 12. */
export function monthlyGross(amountUsd: number, period: PricePeriod): number {
  return period === 'year' ? amountUsd / 12 : amountUsd
}

/** Fee rate per channel, from the dated list prices. */
export function channelFeeRates(stripeFxShare: number): { appStore: number; play: number; stripe: number } {
  const fx = Math.min(1, Math.max(0, stripeFxShare))
  return {
    appStore: PRICES.appleSmallBusinessCommission.value,
    play: PRICES.playSubscriptionServiceFee.value + PRICES.playBillingFee.value,
    stripe: PRICES.stripeJpCard.value + fx * PRICES.stripeJpCurrencyConversion.value,
  }
}

export function normaliseMix(mix: ChannelMix): ChannelMix | null {
  const parts = [mix.appStore, mix.play, mix.stripe].map((n) => (Number.isFinite(n) && n > 0 ? n : 0))
  const sum = parts[0] + parts[1] + parts[2]
  if (sum <= 0) return null
  return { appStore: parts[0] / sum, play: parts[1] / sum, stripe: parts[2] / sum }
}

/** What one payer leaves after store and payment fees, per month. Null when no price is set. */
export function netPerPayer(input: PriceInput): NetPrice | null {
  if (input.amountUsd === null || !Number.isFinite(input.amountUsd) || input.amountUsd <= 0) return null
  const mix = normaliseMix(input.mix) ?? { appStore: 0, play: 0, stripe: 1 }
  const rates = channelFeeRates(input.stripeFxShare)
  const feeRate = mix.appStore * rates.appStore + mix.play * rates.play + mix.stripe * rates.stripe
  const gross = monthlyGross(input.amountUsd, input.period)
  const net = gross * (1 - feeRate)
  const lines: FormulaLine[] = [
    { label: 'Price per month', formula: input.period === 'year' ? `$${round2(input.amountUsd)} a year ÷ 12` : `$${round2(input.amountUsd)} a month`, usd: round2(gross) },
    {
      label: 'Store and payment fees',
      formula: `App Store ${pct(mix.appStore)} × ${pct(rates.appStore)} + Google Play ${pct(mix.play)} × ${pct(rates.play)} + Stripe ${pct(mix.stripe)} × ${pct(rates.stripe)} = ${pct(feeRate)}`,
      usd: -round2(gross * feeRate),
    },
    { label: 'Net per payer', formula: `$${round2(gross)} × (1 − ${pct(feeRate)})`, usd: round2(net) },
  ]
  return { grossMonthlyUsd: gross, feeRate, netMonthlyUsd: net, lines }
}

/** Paying customers now, per source. A source that is not connected is never a 0. */
export type PayerSource =
  | { source: 'revenuecat' | 'stripe'; state: 'read'; count: number; asOf: string | null }
  | { source: 'revenuecat' | 'stripe'; state: 'shared_unsplit'; projectTotal: number; apps: number; asOf: string | null }
  | { source: 'revenuecat' | 'stripe'; state: 'not_connected' | 'error'; reason: string }

export type PayersNow =
  | { state: 'known'; count: number; sources: PayerSource[] }
  /** At least one source is read but cannot be split to this app, or none is connected. */
  | { state: 'unknown'; reason: string; sources: PayerSource[] }

/** Paying now from every source: known only when every connected source gives this app a count. */
export function combinePayers(sources: PayerSource[]): PayersNow {
  const read = sources.filter((s): s is Extract<PayerSource, { state: 'read' }> => s.state === 'read')
  const shared = sources.filter((s) => s.state === 'shared_unsplit')
  if (shared.length > 0) {
    return { state: 'unknown', reason: 'A payments source is shared by several apps and is not split by app.', sources }
  }
  if (read.length === 0) {
    const errored = sources.some((s) => s.state === 'error')
    return { state: 'unknown', reason: errored ? 'Paying customers could not be read.' : 'Not connected', sources }
  }
  return { state: 'known', count: read.reduce((n, s) => n + s.count, 0), sources }
}

export interface ConversionInput {
  category: BenchmarkCategory
  /** An owner's own figure (fraction), which wins when set. */
  override: number | null
  /** Paying customers and new customers over the same window, when measured. */
  measured: { payers: number; newCustomers: number; window: string } | null
}

export interface Conversion {
  rate: number
  basis: 'override' | 'measured' | 'benchmark'
  label: string
  url: string | null
}

/**
 * The download-to-paid rate for the installs line. Measured is used only
 * once someone has paid: 0 payers from N new customers says "not yet", not
 * "never", so the benchmark is used and the measured count is named.
 */
export function pickConversion(input: ConversionInput): Conversion {
  if (input.override !== null && input.override > 0 && input.override <= 1) {
    return { rate: input.override, basis: 'override', label: `Your figure: ${pct(input.override)}`, url: null }
  }
  const m = input.measured
  if (m && m.payers > 0 && m.newCustomers > 0) {
    const rate = Math.min(1, m.payers / m.newCustomers)
    return { rate, basis: 'measured', label: `Measured: ${m.payers} paying of ${m.newCustomers} new customers (${m.window}). New customers are app users, not store downloads.`, url: null }
  }
  const b = D35_BENCHMARK[input.category]
  const seen = m && m.newCustomers > 0 ? ` No one has paid yet among ${m.newCustomers} new customers (${m.window}), so the benchmark is used.` : ''
  return { rate: b.value, basis: 'benchmark', label: `Benchmark: RevenueCat State of Subscription Apps 2026, day-35 median (${input.category.replace('_', ' & ')}) ${pct(b.value)}, read ${b.readDate}.${seen}`, url: b.url }
}

export interface BreakEvenInput {
  /** Monthly cost to cover. Null: no cost data yet. */
  monthlyCostUsd: number | null
  price: PriceInput
  /** Variable cost per payer per month (median), and the p90 for a sensitivity line. */
  variable: { medianUsd: number; p90Usd: number | null; basis: string } | null
  payers: PayersNow
  conversion: ConversionInput
}

export type BreakEvenState = 'no_cost' | 'no_price' | 'never' | 'covered' | 'short'

export interface BreakEvenResult {
  state: BreakEvenState
  monthlyCostUsd: number | null
  net: NetPrice | null
  variableUsd: number
  marginUsd: number | null
  target: number | null
  /** Target if payers cost what the p90 user costs; null when there is no p90 or no margin there. */
  p90Target: number | null | 'never'
  payers: PayersNow
  /** Payers still needed; null unless both target and paying now are known. */
  gapPayers: number | null
  /** Monthly money still missing: cost − paying now × margin, never below 0. */
  gapUsd: number | null
  /** paying now ÷ target, capped at 1; null unless both are known. */
  progress: number | null
  installs: { count: number; conversion: Conversion } | null
  lines: FormulaLine[]
}

export function breakEven(input: BreakEvenInput): BreakEvenResult {
  const net = netPerPayer(input.price)
  const variableUsd = input.variable?.medianUsd ?? 0
  const base = {
    monthlyCostUsd: input.monthlyCostUsd,
    net,
    variableUsd,
    payers: input.payers,
    p90Target: null as BreakEvenResult['p90Target'],
    gapPayers: null,
    gapUsd: null,
    progress: null,
    installs: null,
    lines: net?.lines ?? [],
  }
  if (input.monthlyCostUsd === null) return { ...base, state: 'no_cost', marginUsd: null, target: null }
  if (!net) return { ...base, state: 'no_price', marginUsd: null, target: null }
  const margin = net.netMonthlyUsd - variableUsd
  const lines: FormulaLine[] = [
    ...net.lines,
    { label: 'Variable cost per payer', formula: input.variable ? input.variable.basis : 'None measured or set', usd: -round2(variableUsd) },
    { label: 'Margin per payer', formula: `$${round2(net.netMonthlyUsd)} − $${round2(variableUsd)}`, usd: round2(margin) },
  ]
  if (margin <= 0) return { ...base, lines, state: 'never', marginUsd: margin, target: null }
  const target = input.monthlyCostUsd <= 0 ? 0 : Math.ceil(input.monthlyCostUsd / margin - 1e-9)
  lines.push({ label: 'Target payers', formula: `ceil($${round2(input.monthlyCostUsd)} ÷ $${round2(margin)})`, usd: target })

  let p90Target: BreakEvenResult['p90Target'] = null
  if (input.variable?.p90Usd != null) {
    const m90 = net.netMonthlyUsd - input.variable.p90Usd
    p90Target = m90 <= 0 ? 'never' : Math.ceil(input.monthlyCostUsd / m90 - 1e-9)
  }

  if (input.payers.state !== 'known') return { ...base, lines, state: 'short', marginUsd: margin, target, p90Target }
  const now = input.payers.count
  const gap = Math.max(0, target - now)
  const conversion = pickConversion(input.conversion)
  return {
    ...base,
    lines,
    state: gap === 0 ? 'covered' : 'short',
    marginUsd: margin,
    target,
    p90Target,
    gapPayers: gap,
    gapUsd: round2(Math.max(0, input.monthlyCostUsd - now * margin)),
    progress: target === 0 ? 1 : Math.min(1, now / target),
    installs: gap > 0 ? { count: Math.ceil(gap / conversion.rate), conversion } : null,
  }
}
