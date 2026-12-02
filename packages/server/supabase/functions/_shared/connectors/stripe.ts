/**
 * FILE: packages/server/supabase/functions/_shared/connectors/stripe.ts
 * PURPOSE: `stripe` (ADR 0098): a read-only count of paying customers per app,
 *          for the break-even card. An app is named by the `app` metadata key
 *          on a Stripe price or, failing that, on its product.
 *
 * Reads, per snapshot, with a restricted key that can only read:
 *   GET /v1/products?active=true                            product → app
 *   GET /v1/subscriptions?status=active&expand[]=data.items.data.price
 *                                                           active subscriptions per app
 *   GET /v1/checkout/sessions?status=complete&created[gte]=30 days ago
 *   GET /v1/checkout/sessions/:id/line_items                one-time payers per app (mode=payment)
 *
 * Only counts leave this file: no customer id, email, amount or card is kept.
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

export interface StripeAppFacts {
  app: string
  activeSubscriptions: number
  oneTimePayers30d: number
}

export interface StripeFacts {
  apps: StripeAppFacts[]
  truncated: { products: boolean; subscriptions: boolean; sessions: boolean }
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
export function priceApp(price: Obj | null | undefined, productApp: Map<string, string>): string | null {
  if (!price) return null
  const own = appOf(price.metadata)
  if (own) return own
  const product = typeof price.product === 'string' ? price.product : price.product?.id
  return product ? productApp.get(product) ?? null : null
}

export async function readStripe(ctx: ConnectorContext, appKeys: readonly string[]): Promise<StripeFacts> {
  const wanted = new Set(appKeys)
  const products = await listAll(ctx, '/products?active=true')
  const productApp = new Map<string, string>()
  for (const p of products.items) {
    const a = appOf(p.metadata)
    if (a) productApp.set(String(p.id), a)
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
    apps: [...wanted].map((app) => ({ app, activeSubscriptions: subCount.get(app) ?? 0, oneTimePayers30d: payers.get(app)?.size ?? 0 })),
    truncated: { products: products.truncated, subscriptions: subs.truncated, sessions: sessionsTruncated },
  }
}

export const stripeConnector: RecipeConnector = {
  kind: 'stripe',
  title: 'Stripe',
  capabilities: ['snapshot'],
  requiredScopes: { snapshot: READ_SCOPES },
  credentialNote: 'Create a restricted key in Stripe (Developers → API keys → Create restricted key) with Read on Products, Prices, Subscriptions and Checkout Sessions and nothing else. Name each app with an `app` metadata key on its prices or products, and bind the app here with that value. Mushi keeps only counts per app: no customers, amounts or cards.',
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
