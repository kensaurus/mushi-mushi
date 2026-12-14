/**
 * FILE: packages/server/supabase/functions/_shared/connectors/stripe.ts
 * PURPOSE: `stripe` (ADR 0098): a read-only count of paying customers per app,
 *          for the break-even card. An app is named by the `app` metadata key
 *          on a Stripe price or, failing that, on its product.
 *
 * Reads, per snapshot, with a restricted key that can only read:
 *   GET /v1/products?active=true                            product → app
 *   GET /v1/prices?active=true                              each app's list prices (the break-even price)
 *   GET /v1/subscriptions?status=active&expand[]=data.items.data.price
 *                                                           active subscriptions per app
 *   GET /v1/checkout/sessions?status=complete&created[gte]=30 days ago
 *   GET /v1/checkout/sessions/:id/line_items                one-time payers per app (mode=payment)
 *
 * Only counts and the products' list prices leave this file: no customer id,
 * email, payment amount or card is kept.
 * A subscription counts once per app even with several items; a one-time
 * payer counts once per app per 30 days. Lists Stripe paged past what Mushi
 * reads are marked truncated, so the counts are a floor.
 *
 * Bindings: externalId = the app key (the `app` metadata value), one per Mushi project.
 * readCredential: a restricted key (rk_live_…) with read on Products, Prices,
 * Subscriptions and Checkout Sessions. The owner creates and stores it.
 */

import { failureOfStatus, fetchJson, statusReason, vendorError } from './http-util.ts'
import { ConnectorError, notConnected, type ConnectorContext, type RecipeConnector } from './types.ts'

const API = 'https://api.stripe.com/v1'
const APP_KEY = /^[\w.-]{1,64}$/
/** Pages per list (100 a page) before it is marked truncated. */
const MAX_PAGES = 10
/** One-time sessions whose line items are read, at most, per snapshot. */
const MAX_SESSIONS = 100
const WINDOW_DAYS = 30
const READ_SCOPES = ['Products: read', 'Prices: read', 'Subscriptions: read', 'Checkout Sessions: read']

/** A list price of the app (not a payment): a recurring one per month or year, or a one-time one. */
export interface StripeListPrice {
  id: string
  /** In the currency's major unit (dollars, yen). */
  amount: number
  currency: string
  /** `month` / `year` for a recurring price (interval_count 1); `once` for a one-time price; other intervals are skipped. */
  interval: 'month' | 'year' | 'once'
  /** A one-time price whose price or product metadata says `kind: pack` is a credit pack; any other is a lifetime unlock. */
  pack: boolean
}

export interface StripeAppFacts {
  app: string
  activeSubscriptions: number
  oneTimePayers30d: number
  /** Absent on snapshots taken before list prices were read. */
  prices?: StripeListPrice[]
}

interface StripeFacts {
  apps: StripeAppFacts[]
  truncated: { products: boolean; prices?: boolean; subscriptions: boolean; sessions: boolean }
}

/** Currencies Stripe counts in whole units (no cents). */
const ZERO_DECIMAL = new Set(['bif', 'clp', 'djf', 'gnf', 'jpy', 'kmf', 'krw', 'mga', 'pyg', 'rwf', 'ugx', 'vnd', 'vuv', 'xaf', 'xof', 'xpf'])
/** List prices kept per app, at most. */
const MAX_PRICES_PER_APP = 20

/** A Stripe price as a list price, or null when it is not one Mushi can use (tiered, metered, odd interval). */
export function listPriceOf(price: Obj, productMeta: unknown): StripeListPrice | null {
  const unit = Number(price.unit_amount)
  const currency = String(price.currency ?? '').toLowerCase()
  if (!Number.isFinite(unit) || unit <= 0 || !/^[a-z]{3}$/.test(currency)) return null
  const amount = ZERO_DECIMAL.has(currency) ? unit : unit / 100
  const kind = (m: unknown) => (m as Obj | null)?.kind
  if (price.type === 'one_time') return { id: String(price.id), amount, currency: currency.toUpperCase(), interval: 'once', pack: kind(price.metadata) === 'pack' || kind(productMeta) === 'pack' }
  const r = price.recurring as Obj | null
  if (!r || r.usage_type === 'metered' || Number(r.interval_count ?? 1) !== 1 || (r.interval !== 'month' && r.interval !== 'year')) return null
  return { id: String(price.id), amount, currency: currency.toUpperCase(), interval: r.interval, pack: false }
}

type Obj = Record<string, any>

function get(ctx: ConnectorContext, url: string) {
  return fetchJson<Obj>(ctx, url, { headers: { Authorization: `Bearer ${ctx.readCredential}` } })
}

async function listAll(ctx: ConnectorContext, path: string): Promise<{ items: Obj[]; truncated: boolean }> {
  const items: Obj[] = []
  let after: string | null = null
  for (let page = 0; page < MAX_PAGES; page++) {
    const sep = path.includes('?') ? '&' : '?'
    const res = await get(ctx, `${API}${path}${sep}limit=100${after ? `&starting_after=${encodeURIComponent(after)}` : ''}`)
    if (res.status !== 200) throw vendorError('Stripe', res.status)
    const data = (res.body?.data ?? []) as Obj[]
    items.push(...data)
    if (res.body?.has_more !== true || data.length === 0) return { items, truncated: false }
    after = String(data[data.length - 1].id)
  }
  return { items, truncated: true }
}

const appOf = (m: unknown): string | null => {
  const v = (m as Obj | null)?.app
  return typeof v === 'string' && APP_KEY.test(v) ? v : null
}

/** The app a price belongs to: its own `app` metadata, else its product's. */
function priceApp(price: Obj | null | undefined, productApp: Map<string, string>): string | null {
  if (!price) return null
  const own = appOf(price.metadata)
  if (own) return own
  const product = typeof price.product === 'string' ? price.product : price.product?.id
  return product ? productApp.get(product) ?? null : null
}

async function readStripe(ctx: ConnectorContext, appKeys: readonly string[]): Promise<StripeFacts> {
  const wanted = new Set(appKeys)
  const products = await listAll(ctx, '/products?active=true')
  const productApp = new Map<string, string>()
  const productMeta = new Map<string, unknown>()
  for (const p of products.items) {
    const a = appOf(p.metadata)
    if (a) productApp.set(String(p.id), a)
    productMeta.set(String(p.id), p.metadata)
  }

  const priceList = await listAll(ctx, '/prices?active=true')
  const pricesOf = new Map<string, StripeListPrice[]>()
  for (const pr of priceList.items) {
    const a = priceApp(pr, productApp)
    if (!a || !wanted.has(a)) continue
    const product = typeof pr.product === 'string' ? pr.product : pr.product?.id
    const lp = listPriceOf(pr, product ? productMeta.get(product) : null)
    if (!lp) continue
    const list = pricesOf.get(a) ?? []
    if (list.length < MAX_PRICES_PER_APP) list.push(lp)
    pricesOf.set(a, list)
  }

  const subs = await listAll(ctx, '/subscriptions?status=active&expand[]=data.items.data.price')
  const subCount = new Map<string, number>()
  for (const s of subs.items) {
    const apps = new Set<string>()
    for (const it of (s.items?.data ?? []) as Obj[]) {
      const a = priceApp(it.price, productApp)
      if (a && wanted.has(a)) apps.add(a)
    }
    for (const a of apps) subCount.set(a, (subCount.get(a) ?? 0) + 1)
  }

  const since = Math.floor(ctx.now().getTime() / 1000) - WINDOW_DAYS * 86_400
  const sessions = await listAll(ctx, `/checkout/sessions?status=complete&created[gte]=${since}`)
  const oneTime = sessions.items.filter((s) => s.mode === 'payment' && s.payment_status === 'paid')
  const payers = new Map<string, Set<string>>()
  let sessionsTruncated = sessions.truncated || oneTime.length > MAX_SESSIONS
  for (const s of oneTime.slice(0, MAX_SESSIONS)) {
    // Who paid is only used to count each payer once; it is not kept.
    const who = String(s.customer ?? s.customer_details?.email ?? s.id)
    const apps = new Set<string>()
    const own = appOf(s.metadata)
    if (own) apps.add(own)
    else {
      const li = await get(ctx, `${API}/checkout/sessions/${encodeURIComponent(String(s.id))}/line_items?limit=100`)
      if (li.status !== 200) throw vendorError('Stripe', li.status)
      if (li.body?.has_more === true) sessionsTruncated = true
      for (const item of (li.body?.data ?? []) as Obj[]) {
        const a = priceApp(item.price, productApp)
        if (a) apps.add(a)
      }
    }
    for (const a of apps) {
      if (!wanted.has(a)) continue
      if (!payers.has(a)) payers.set(a, new Set())
      payers.get(a)!.add(who)
    }
  }

  return {
    apps: [...wanted].map((app) => ({ app, activeSubscriptions: subCount.get(app) ?? 0, oneTimePayers30d: payers.get(app)?.size ?? 0, prices: pricesOf.get(app) ?? [] })),
    truncated: { products: products.truncated, prices: priceList.truncated, subscriptions: subs.truncated, sessions: sessionsTruncated },
  }
}

export const stripeConnector: RecipeConnector = {
  kind: 'stripe',
  title: 'Stripe',
  capabilities: ['snapshot'],
  requiredScopes: { snapshot: READ_SCOPES },
  credentialNote: 'Create a restricted key in Stripe (Developers → API keys → Create restricted key) with Read on Products, Prices, Subscriptions and Checkout Sessions and nothing else. Name each app with an `app` metadata key on its prices or products, and bind the app here with that value. Mushi Mushi keeps counts per app and the list prices of your products (for the break-even price): no customers, payment amounts or cards.',
  actions: [],
  async probe(ctx) {
    if (!ctx.readCredential) return notConnected('Add a Stripe restricted key with read access to Products, Prices, Subscriptions and Checkout Sessions.')
    if (/^sk_/.test(ctx.readCredential)) return { ok: false, status: 'error', granted: [], missing: [], reason: 'This is a secret key, which can move money. Use a restricted key (rk_…) that can only read.', failure: 'other' }
    const res = await get(ctx, `${API}/products?limit=1`)
    if (res.status === 200) return { ok: true, status: 'connected', granted: READ_SCOPES, missing: [] }
    return { ok: false, status: 'error', granted: [], missing: res.status === 403 ? READ_SCOPES : [], reason: statusReason('Stripe', res.status), failure: failureOfStatus(res.status) }
  },
  async snapshot(ctx, bindings) {
    if (!ctx.readCredential) throw new ConnectorError('Stripe is not connected.', 'not_connected')
    if (/^sk_/.test(ctx.readCredential)) throw new ConnectorError('Stripe needs a restricted read-only key (rk_…), not a secret key.', 'error')
    const keys = [...new Set(bindings.map((b) => b.externalId).filter((k) => APP_KEY.test(k)))].slice(0, 50)
    const facts = await readStripe(ctx, keys)
    return {
      observedAt: ctx.now().toISOString(),
      elements: {},
      resources: keys.map((k) => ({ kind: 'stripe_app', externalId: k, role: 'billing' })),
      facts: facts as unknown as Record<string, unknown>,
    }
  },
}
