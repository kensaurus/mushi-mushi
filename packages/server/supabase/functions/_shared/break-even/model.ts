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

import { ASSUMED_MONTHLY_PRICE, type BenchmarkCategory, D35_BENCHMARK, FX_PER_USD, type ForeignCurrency, PRICES } from './vendor-fees.ts'

/**
 * How a price is paid. `lifetime` (a one-time unlock) and `pack` (a credit
 * pack) are one-time sales: their target counts sales a month, and their
 * margin follows a payback model, not a monthly one.
 */
export const PRICE_PERIODS = ['month', 'year', 'lifetime', 'pack'] as const
export type PricePeriod = (typeof PRICE_PERIODS)[number]
export const CURRENCIES = ['USD', 'JPY'] as const
export type Currency = (typeof CURRENCIES)[number]

/** Where a price came from. The order is connector (RevenueCat, Stripe), then entered, then assumed. */
export type PriceOrigin =
  | { kind: 'revenuecat' | 'stripe'; ref: string; asOf: string | null }
  | { kind: 'entered' }
  | { kind: 'assumed'; url: string; readDate: string }

/** A price as sold: the amount in its own currency. */
export interface AppPrice {
  amount: number
  currency: Currency
  period: PricePeriod
}

/** The amount in USD, and the rate when it was converted. */
export interface PriceFx {
  amount: number
  currency: ForeignCurrency
  rate: number
  rateDate: string
  url: string
}

export interface PriceOption extends AppPrice {
  origin: PriceOrigin
  amountUsd: number
  fx: PriceFx | null
}

const ONE_TIME: ReadonlySet<PricePeriod> = new Set(['lifetime', 'pack'])
export const isOneTime = (p: PricePeriod) => ONE_TIME.has(p)

/** A price in USD; a JPY price is divided by the dated Federal Reserve rate. */
export function priceOption(p: AppPrice, origin: PriceOrigin): PriceOption {
  if (p.currency === 'USD') return { ...p, origin, amountUsd: p.amount, fx: null }
  const r = FX_PER_USD[p.currency]
  return { ...p, origin, amountUsd: p.amount / r.value, fx: { amount: p.amount, currency: p.currency, rate: r.value, rateDate: r.rateDate, url: r.url } }
}

const PERIOD_RANK: Record<PricePeriod, number> = { month: 0, year: 1, lifetime: 2, pack: 3 }

/**
 * The one price the arithmetic uses among an app's prices: a monthly
 * subscription, else a yearly one, else a lifetime unlock, else a pack; the
 * lowest within a kind (the smallest pack). The others stay listed.
 */
export function pickPrice(options: readonly PriceOption[]): PriceOption | null {
  return [...options].filter((o) => o.amountUsd > 0).sort((a, b) => PERIOD_RANK[a.period] - PERIOD_RANK[b.period] || a.amountUsd - b.amountUsd)[0] ?? null
}

export interface ResolvedPrices {
  /** Which source the prices come from: the first in the order that has any. */
  source: PriceOrigin['kind']
  /** Every price of that source, in USD. */
  options: PriceOption[]
  /** The one the arithmetic uses. */
  chosen: PriceOption
  /** Prices entered on the card that a connector's prices replace; listed, not used. */
  enteredUnused: AppPrice[]
}

/**
 * Prices by source, in order: the prices a bound connector reads (RevenueCat's
 * current offering, Stripe's prices for the app), then the prices entered on
 * the card, then the assumed median monthly price. Never a blank: the assumed
 * price is labelled wherever it is used.
 */
export function resolvePrices(connector: readonly PriceOption[], entered: readonly AppPrice[]): ResolvedPrices {
  const fromConnector = connector.filter((o) => o.amountUsd > 0)
  if (fromConnector.length > 0) {
    const chosen = pickPrice(fromConnector)!
    return { source: chosen.origin.kind, options: fromConnector, chosen, enteredUnused: [...entered] }
  }
  const typed = entered.filter((p) => p.amount > 0).map((p) => priceOption(p, { kind: 'entered' }))
  if (typed.length > 0) return { source: 'entered', options: typed, chosen: pickPrice(typed)!, enteredUnused: [] }
  const assumed = priceOption({ amount: ASSUMED_MONTHLY_PRICE.value, currency: 'USD', period: 'month' }, { kind: 'assumed', url: ASSUMED_MONTHLY_PRICE.url, readDate: ASSUMED_MONTHLY_PRICE.readDate })
  return { source: 'assumed', options: [assumed], chosen: assumed, enteredUnused: [] }
}

export interface ChannelMix {
  /** Fractions of payers by channel; they are normalised to sum to 1. */
  appStore: number
  play: number
  stripe: number
}

export interface PriceInput {
  /** Gross price in USD per `period`. Null: not set. */
  amountUsd: number | null
  period: PricePeriod
  mix: ChannelMix
  /** Fraction of Stripe payments that need a currency conversion (+2% on stripe.com/jp/pricing). */
  stripeFxShare: number
  /** Where the amount came from; absent for a price typed in a test. */
  origin?: PriceOrigin | null
  /** Set when the price was in another currency. */
  fx?: PriceFx | null
}

export interface FormulaLine {
  label: string
  formula: string
  usd: number
  /** What `usd` counts when it is not money: payers or sales, or months. */
  unit?: 'count' | 'months'
}

export interface NetPrice {
  /** Per month for a subscription; per sale for a one-time price. */
  grossMonthlyUsd: number
  feeRate: number
  netMonthlyUsd: number
  lines: FormulaLine[]
}

const round2 = (n: number) => Math.round(n * 100) / 100
const pct = (n: number) => `${round2(n * 100)}%`

/** A gross price per month (per sale for a one-time price): a yearly price is divided by 12. */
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

/** "¥450" or "$5.49". */
export function moneyText(amount: number, currency: Currency): string {
  return currency === 'JPY' ? `¥${Math.round(amount).toLocaleString('en-US')}` : `$${round2(amount)}`
}

/** Where a price came from, as it reads after the amount. */
export function priceOriginText(origin: PriceOrigin | null | undefined): string {
  if (!origin) return ''
  switch (origin.kind) {
    case 'entered':
      return ' · your figure'
    case 'assumed':
      return ` · assumed: the median monthly price in RevenueCat's State of Subscription Apps 2026, read ${origin.readDate}`
    default:
      return ` · ${origin.kind === 'revenuecat' ? 'RevenueCat offering' : 'Stripe price'} ${origin.ref}${origin.asOf ? `, read ${origin.asOf.slice(0, 10)}` : ''}`
  }
}

/** "$5.49 a month", "¥4,500 ÷ 159.52 JPY per USD (2026-11-27) a year ÷ 12", "$3.49 a pack". */
function priceText(input: PriceInput & { amountUsd: number }): string {
  const amount = input.fx ? `${moneyText(input.fx.amount, input.fx.currency)} ÷ ${input.fx.rate} ${input.fx.currency} per USD (${input.fx.rateDate})` : moneyText(input.amountUsd, 'USD')
  const per = input.period === 'year' ? `${amount} a year ÷ 12` : input.period === 'lifetime' ? `${amount} once, a lifetime unlock` : input.period === 'pack' ? `${amount} a pack` : `${amount} a month`
  return `${per}${priceOriginText(input.origin)}`
}

/** What one payer (or one sale) leaves after store and payment fees. Null when no price is set. */
export function netPerPayer(input: PriceInput): NetPrice | null {
  if (input.amountUsd === null || !Number.isFinite(input.amountUsd) || input.amountUsd <= 0) return null
  const mix = normaliseMix(input.mix) ?? { appStore: 0, play: 0, stripe: 1 }
  const rates = channelFeeRates(input.stripeFxShare)
  const feeRate = mix.appStore * rates.appStore + mix.play * rates.play + mix.stripe * rates.stripe
  const gross = monthlyGross(input.amountUsd, input.period)
  const net = gross * (1 - feeRate)
  const per = input.period === 'pack' ? 'pack' : isOneTime(input.period) ? 'sale' : null
  const lines: FormulaLine[] = [
    { label: per ? `Price per ${per}` : 'Price per month', formula: priceText({ ...input, amountUsd: input.amountUsd }), usd: round2(gross) },
    {
      label: 'Store and payment fees',
      formula: `App Store ${pct(mix.appStore)} × ${pct(rates.appStore)} + Google Play ${pct(mix.play)} × ${pct(rates.play)} + Stripe ${pct(mix.stripe)} × ${pct(rates.stripe)} = ${pct(feeRate)}`,
      usd: -round2(gross * feeRate),
    },
    { label: per ? `Net per ${per}` : 'Net per payer', formula: `$${round2(gross)} × (1 − ${pct(feeRate)})`, usd: round2(net) },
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
  /** The owner marked the app as not sold (a free app, a portal): its cost counts, with no target. */
  notSold?: boolean
}

export type BreakEvenState = 'no_cost' | 'no_price' | 'never' | 'covered' | 'short' | 'not_sold'

/** Why an app marked not sold has no target. */
export const NOT_SOLD_CAVEAT = 'Marked not sold: its cost counts in the team total, and it has no paying-customer target.'

export interface BreakEvenResult {
  state: BreakEvenState
  /** What the target counts: paying customers, or sales a month for a one-time price. */
  unit: 'payer' | 'sale'
  /** Why the margin is less certain than its arithmetic looks; null when nothing is known to be missing. */
  caveat: string | null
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

/**
 * One-time prices follow a payback model. A sale pays once: its net counts in
 * full against the month it lands in, so the target is sales a month =
 * ceil(monthly cost ÷ net per sale). What a buyer keeps costing is not
 * subtracted from a one-time margin; it is shown as the payback:
 *   lifetime  net per sale ÷ the buyer's monthly use = months the sale covers
 *   pack      the AI use the credits buy is not counted yet, and says so
 */
export function breakEven(input: BreakEvenInput): BreakEvenResult {
  const net = netPerPayer(input.price)
  const period = input.price.period
  const oneTime = isOneTime(period)
  const unit: BreakEvenResult['unit'] = oneTime ? 'sale' : 'payer'
  // A subscription subtracts its payer's monthly use; a one-time sale does not (see above).
  const variableUsd = oneTime ? 0 : input.variable?.medianUsd ?? 0
  let caveat: string | null = null
  if (period === 'pack') caveat = 'A pack buys AI use. What that use costs is not counted yet, so the real margin is lower.'
  const base = {
    unit,
    caveat,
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
  if (input.notSold) return { ...base, state: 'not_sold', caveat: NOT_SOLD_CAVEAT, net: null, marginUsd: null, target: null, lines: [] }
  if (input.monthlyCostUsd === null) return { ...base, state: 'no_cost', marginUsd: null, target: null }
  if (!net) return { ...base, state: 'no_price', marginUsd: null, target: null }

  if (oneTime) {
    const lines: FormulaLine[] = [...net.lines]
    const use = input.variable?.medianUsd ?? 0
    if (period === 'lifetime') {
      if (input.variable && use > 0) {
        const months = Math.floor(net.netMonthlyUsd / use)
        lines.push({ label: "A buyer's use a month", formula: input.variable.basis, usd: -round2(use) })
        lines.push({ label: 'Payback: months one sale covers', formula: `floor($${round2(net.netMonthlyUsd)} ÷ $${round2(use)})`, usd: months, unit: 'months' })
        caveat = `A lifetime buyer keeps costing about $${round2(use)} a month. One sale covers ${months} month${months === 1 ? '' : 's'} of it; after that the buyer costs money.`
      } else {
        lines.push({ label: "A buyer's use a month", formula: 'None measured or set: the payback is not known', usd: 0 })
      }
    } else {
      lines.push({ label: 'Cost of the credits in a pack', formula: 'Not counted yet: what the AI use a pack buys costs', usd: 0 })
    }
    if (net.netMonthlyUsd <= 0) return { ...base, caveat, lines, state: 'never', marginUsd: net.netMonthlyUsd, target: null }
    const target = input.monthlyCostUsd <= 0 ? 0 : Math.ceil(input.monthlyCostUsd / net.netMonthlyUsd - 1e-9)
    lines.push({ label: period === 'pack' ? 'Target packs a month' : 'Target sales a month', formula: `ceil($${round2(input.monthlyCostUsd)} ÷ $${round2(net.netMonthlyUsd)})`, usd: target, unit: 'count' })
    // Paying customers are subscribers; one-time sales are not, so the two are never compared.
    return { ...base, caveat, lines, state: 'short', marginUsd: net.netMonthlyUsd, target }
  }

  const margin = net.netMonthlyUsd - variableUsd
  const lines: FormulaLine[] = [
    ...net.lines,
    { label: 'Variable cost per payer', formula: input.variable ? input.variable.basis : 'None measured or set', usd: -round2(variableUsd) },
    { label: 'Margin per payer', formula: `$${round2(net.netMonthlyUsd)} − $${round2(variableUsd)}`, usd: round2(margin) },
  ]
  if (margin <= 0) return { ...base, lines, state: 'never', marginUsd: margin, target: null }
  const target = input.monthlyCostUsd <= 0 ? 0 : Math.ceil(input.monthlyCostUsd / margin - 1e-9)
  lines.push({ label: 'Target payers', formula: `ceil($${round2(input.monthlyCostUsd)} ÷ $${round2(margin)})`, usd: target, unit: 'count' })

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
