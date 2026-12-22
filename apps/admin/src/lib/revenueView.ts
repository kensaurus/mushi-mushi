/**
 * FILE: apps/admin/src/lib/revenueView.ts
 * PURPOSE: What /revenue shows: the shape of GET /v1/admin/kensaurus/revenue and the words and
 *          sums around it. Amounts are in the currency they were paid in, in its smallest unit.
 *          Nothing here converts a currency, so nothing adds yen to dollars.
 */

import { formatMoney } from './opsView'
import type { RunStatus } from '../components/signal/StatusMark'

type Rail = 'stripe' | 'app_store' | 'play_store'
type PaymentStatus = 'paid' | 'partly_refunded' | 'refunded' | 'disputed' | 'failed'

interface Money {
  count: number
  paid: number
  refunded: number
  kept: number
}

export interface RevenueTotal {
  app: string
  rail: Rail
  currency: string
  month: Money
  all: Money
}

interface RevenuePayment {
  at: string
  app: string
  product: string
  rail: Rail
  amount: number | null
  refunded: number
  currency: string | null
  status: PaymentStatus
  test: boolean
  link: string | null
  ref: string | null
}

interface RevenueSubscription {
  app: string
  rail: Rail
  active: number
  trial: number
  cancelling: number
  past_due: number
  ended: number
}

interface RevenueException {
  at: string
  app: string
  provider: string
  ref: string | null
  reason: string
  amount: number | null
  currency: string | null
}

export interface RevenueData {
  generated_at: string
  month: string
  totals: RevenueTotal[]
  payments: RevenuePayment[]
  payments_total: number
  tests_left_out: number
  subscriptions: RevenueSubscription[]
  exceptions: RevenueException[]
  webhooks: { rail: Rail; last_at: string | null; last_type: string | null }[]
  gaps: { code: string; count?: number }[]
}

export interface RevenueReadResponse {
  revenue: RevenueData
  fetched_at: string
  cached: boolean
}

export const RAIL_NAME: Record<Rail, string> = {
  stripe: 'Web (Stripe)',
  app_store: 'App Store',
  play_store: 'Google Play',
}

/** The apps that sell something, so an app with no sale is named instead of missing. */
const SELLING_APPS = ['how-to-talk-to-girls', 'yen-yen', 'glot-it', 'the-wanting-mind', 'help-her-take-photo', 'tsumagoi', 'mushi-mushi'] as const

export const PAYMENT_STATUS: Record<PaymentStatus, { label: string; key: RunStatus }> = {
  paid: { label: 'Paid', key: 'passed' },
  partly_refunded: { label: 'Partly refunded', key: 'slow' },
  refunded: { label: 'Refunded', key: 'cancelled' },
  disputed: { label: 'Disputed', key: 'failed' },
  failed: { label: 'Did not go through', key: 'failed' },
}

/** "¥35,100", or words when the store sent no price. */
export function moneyText(amount: number | null, currency: string | null): string {
  return amount === null || !currency ? 'Price not recorded' : formatMoney(amount, currency)
}

interface CurrencySum {
  currency: string
  month: Money
  all: Money
}

const add = (a: Money, b: Money): Money => ({
  count: a.count + b.count,
  paid: a.paid + b.paid,
  refunded: a.refunded + b.refunded,
  kept: a.kept + b.kept,
})

/** One sum per currency across every app; currencies are never added together. */
export function currencySums(totals: readonly RevenueTotal[]): CurrencySum[] {
  const by = new Map<string, CurrencySum>()
  for (const t of totals) {
    const row = by.get(t.currency)
    by.set(t.currency, row ? { currency: t.currency, month: add(row.month, t.month), all: add(row.all, t.all) } : { currency: t.currency, month: t.month, all: t.all })
  }
  return [...by.values()].sort((a, b) => b.all.count - a.all.count || a.currency.localeCompare(b.currency))
}

/** "December 2026" from "2026-12". */
export function monthName(month: string): string {
  const [y, m] = month.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })
}

const listed = (parts: string[]): string => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`)

/** The page's one sentence: a paid-for-nothing first, then this month. */
export function revenueLead(data: RevenueData): { tone: 'danger' | 'ok' | 'neutral'; sentence: string } {
  const open = data.exceptions.length
  if (open > 0) {
    return { tone: 'danger', sentence: `${open} ${open === 1 ? 'payment' : 'payments'} arrived, but the buyer may not have what they paid for.` }
  }
  const sums = currencySums(data.totals)
  if (data.gaps.some((g) => g.code === 'stripe_unavailable')) {
    return { tone: 'danger', sentence: 'Stripe did not answer, so web payments are missing below. Refresh to try again.' }
  }
  if (sums.length === 0) return { tone: 'neutral', sentence: 'No sales yet, in any app.' }
  const month = sums.filter((s) => s.month.count > 0)
  if (month.length === 0) return { tone: 'neutral', sentence: `No sales in ${monthName(data.month)} yet.` }
  const kept = listed(month.map((s) => formatMoney(s.month.kept, s.currency)))
  const back = month.filter((s) => s.month.refunded > 0).map((s) => formatMoney(s.month.refunded, s.currency))
  return { tone: 'ok', sentence: `${kept} kept in ${monthName(data.month)}${back.length > 0 ? `, after ${listed(back)} refunded` : ''}.` }
}

/** Apps that could sell and have not. */
export function appsWithoutSales(totals: readonly RevenueTotal[], name: (app: string) => string): string[] {
  const sold = new Set(totals.map((t) => t.app))
  return SELLING_APPS.filter((a) => !sold.has(a)).map(name)
}

/** What the page cannot see, in words. The last two are always true. */
export function blindSpots(data: RevenueData): string[] {
  const out: string[] = []
  for (const g of data.gaps) {
    if (g.code === 'stripe_unavailable') out.push('Stripe did not answer. Web payments and subscriptions are missing.')
    if (g.code === 'stripe_partial') out.push('Stripe holds more payments than this page reads. The oldest are missing from the totals.')
    if (g.code === 'store_unavailable') out.push('App Store and Google Play sales could not be read.')
    if (g.code === 'store_amount_missing') {
      out.push(`${g.count} store ${g.count === 1 ? 'purchase has' : 'purchases have'} no price on record and ${g.count === 1 ? 'is' : 'are'} not in the totals. Find ${g.count === 1 ? 'it' : 'them'} in RevenueCat.`)
    }
  }
  out.push("Tsumagoi's PayPay payments never pass through Stripe, so they are not here.")
  out.push('Amounts are before card and store fees. Payouts are in Stripe, App Store Connect and Play Console.')
  return out
}

const REASON: Record<string, string> = {
  unknown_pack: 'The pack is not in the catalog.',
  no_matching_buyer: 'No account matches the buyer.',
  retries_running_out: 'Crediting kept failing.',
  trial_not_linked: 'A free trial nobody has linked yet.',
  unknown_product: 'The product is not known.',
}

/** A stored reason code as a sentence; an unknown code as plain words. */
export function exceptionReason(code: string): string {
  return REASON[code] ?? `${code.replace(/[_-]+/g, ' ')}.`
}

/** Where a payment is refunded or looked up. Refunds happen there, never here. */
export const MANAGE_LINKS = [
  { label: 'Stripe payments', href: 'https://dashboard.stripe.com/payments', note: 'Refund a web payment or a Tsumagoi booking.' },
  { label: 'RevenueCat', href: 'https://app.revenuecat.com/', note: 'Find a store buyer by order number.' },
  { label: 'App Store sales', href: 'https://appstoreconnect.apple.com/trends', note: 'Apple handles refunds itself.' },
  { label: 'Google Play orders', href: 'https://play.google.com/console/', note: 'Open Order management to refund.' },
] as const
