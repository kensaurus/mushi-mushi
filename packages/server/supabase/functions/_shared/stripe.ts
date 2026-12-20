// ============================================================
// Thin Stripe wrapper for Mushi Mushi Cloud.
//
// Wraps just the operations the Edge Functions actually need:
//   1. createCustomer / retrieveCustomer  — sign-up bootstrap
//   2. createCheckoutSession              — sign-up + plan upgrade redirect
//   3. createBillingPortalSession         — manage card / cancel / switch
//   4. listInvoices                       — billing UI history
//   5. recordMeterEvent                   — usage push (Stripe Meter Events)
//   6. retrieveSubscription               — webhook hydrate w/ items expanded
//   7. migrate / preview / update          — in-app plan change (Indie ↔ Pro,
//                                            monthly ↔ annual), see
//                                            api/routes/billing-change-plan.ts
//
// Plus signature verification for the webhook receiver.
//
// Direct REST calls — no `npm:stripe@x` SDK so we can run on Deno Edge
// without bundling 600KB. The contract is documented inline.
// ============================================================
import { fetchWithTimeout } from './http.ts'
import { log } from './logger.ts'
import { SUPPORT_EMAIL } from './support.ts'
import { planChangeItemFields, type PlanChangeItem } from './billing-rules.ts'

const stripeLog = log.child('stripe')

const STRIPE_API = 'https://api.stripe.com/v1'

export interface StripeConfig {
  secretKey: string
  webhookSecret: string
  /**
   * Stripe Billing Meter `event_name` for ingested user reports.
   * Defaults to `mushi_reports_ingested` to avoid name collisions with
   * other projects on the same Stripe account. The legacy alias
   * `reports_ingested` is also accepted by `stripeFromEnv()` for
   * backwards compatibility with installs that haven't run the bootstrap
   * script yet.
   */
  meterEventName: string
  /** Meter event name for successfully merged auto-fix PRs (value-based pricing). */
  fixesMeterEventName: string
  /** Meter event name for completed Stage-2 diagnoses (new billing unit, Phase 2). */
  diagnosesMeterEventName: string
  /** Legacy single-price alias — the Starter base price ID. Kept for the */
  /** pre-tier-rollout `/billing/checkout` callers that didn't pass a plan. */
  defaultPriceId: string
  successUrl: string
  cancelUrl: string
  portalReturnUrl: string
}

const form = (params: Record<string, string | number | boolean | undefined>) => {
  const u = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined) continue
    u.set(k, String(v))
  }
  return u
}

const stripeFetch = async <T>(
  cfg: StripeConfig,
  path: string,
  // `idempotencyKey`: Stripe replays the first response for a retried POST with the same key.
  // `stripeVersion`: a per-request API version, for a parameter the pinned version lacks.
  init: { method: string; body?: URLSearchParams; idempotencyKey?: string; stripeVersion?: string } = { method: 'GET' },
): Promise<T> => {
  const res = await fetchWithTimeout(`${STRIPE_API}${path}`, {
    method: init.method,
    headers: {
      Authorization: `Bearer ${cfg.secretKey}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      'Stripe-Version': init.stripeVersion ?? '2025-08-27.basil',
      ...(init.idempotencyKey ? { 'Idempotency-Key': init.idempotencyKey } : {}),
    },
    body: init.body?.toString(),
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')

    // Parse the Stripe error envelope to distinguish expected client errors
    // (e.g. resource_missing when a billing_customers row is stale) from real
    // server faults. Expected invalid_request_errors are warnings — they're
    // already handled gracefully by callers — so they must not open Sentry
    // exception issues that page on-call for operator-side data hygiene.
    let parsedBody: { error?: { type?: string; code?: string } } | null = null
    try { parsedBody = JSON.parse(text) } catch { /* non-JSON body is fine */ }
    const stripeErrType = parsedBody?.error?.type
    const stripeErrCode = parsedBody?.error?.code
    const isExpectedClientError =
      stripeErrType === 'invalid_request_error' &&
      (stripeErrCode === 'resource_missing' || stripeErrCode === 'resource_already_exists')

    if (isExpectedClientError) {
      stripeLog.warn('stripe_http_error', { path, status: res.status, stripe_code: stripeErrCode, body: text })
    } else {
      stripeLog.error('stripe_http_error', { path, status: res.status, stripe_code: stripeErrCode, body: text })
    }
    throw new Error(`stripe ${path} -> ${res.status}: ${text}`)
  }
  return (await res.json()) as T
}

export interface StripeCustomer {
  id: string
  email: string | null
  default_source?: string | null
  invoice_settings?: { default_payment_method: string | null }
}

export const createCustomer = (
  cfg: StripeConfig,
  args: { email: string; name?: string; projectId: string; organizationId: string },
): Promise<StripeCustomer> =>
  stripeFetch(cfg, '/customers', {
    method: 'POST',
    body: form({
      email: args.email,
      name: args.name,
      // One customer per team; project_id is the app it was created from.
      'metadata[organization_id]': args.organizationId,
      'metadata[project_id]': args.projectId,
      'metadata[source]': 'mushi-mushi',
    }),
  })

export const retrieveCustomer = (cfg: StripeConfig, id: string): Promise<StripeCustomer> =>
  stripeFetch(cfg, `/customers/${id}`)

export interface CheckoutSession {
  id: string
  url: string
  customer: string
  /** Unix seconds. */
  created?: number
}

export interface CheckoutLineItem {
  /** Stripe Price ID. */
  price: string
  /** Optional fixed quantity. Metered prices must omit this. */
  quantity?: number
}

export interface CreateCheckoutSessionArgs {
  customer: string
  /** The app the plan was bought from (an anchor; the plan is the team's). */
  projectId: string
  /**
   * The team the plan belongs to. Copied to the subscription through
   * `subscription_data[metadata]`, so every subscription event carries it.
   */
  organizationId: string
  /**
   * Plan we're upgrading the customer to. Persisted as `metadata.plan_id` on
   * both the Checkout Session and the resulting Subscription so the webhook
   * can hydrate `billing_subscriptions.plan_id` without a Stripe round-trip.
   */
  planId: string
  /**
   * Line items for the subscription. The first item is the flat base fee;
   * subsequent items are metered overage prices (no quantity).
   */
  lineItems: CheckoutLineItem[]
  /** Optional Checkout Session-level override (e.g. self-serve coupon code). */
  promotionCode?: string
}

/**
 * Shown above the Pay button. Japan's Act on Specified Commercial Transactions (Art. 12-6) wants the
 * renewal, charge date, cancellation and refund rules on the page where the order is placed, so they
 * are here in both languages. Keep them the same as apps/docs/content/legal/tokushoho.mdx; the test
 * in checkout-terms.test.ts compares the prices. Stripe allows 1,200 characters; we stay under 1,000.
 */
export const checkoutTerms = (supportEmail: string): string => {
  const legal = 'https://kensaur.us/mushi-mushi/docs/legal'
  return [
    '**自動更新:** 解約するまで、同じ条件で自動更新されます。料金は本日と各更新日に前払いです。月額プランで、含まれる診断数を超えた分は1件0.03ドル（上限は管理画面で設定）。決済後すぐ使えます。',
    '**解約・返金:** 管理画面の Billing → Manage でいつでも解約でき、現在の期間の終わりに終了します。途中解約の返金はありません（法令で必要な場合を除く）。' + `[特定商取引法に基づく表記](${legal}/tokushoho)`,
    `**Renewal:** renews automatically until you cancel. You pay today and on each renewal date, in advance. On monthly plans, extra diagnoses cost $0.03 each, up to the cap you set. Starts right after payment.`,
    `**Cancel any time** in Billing → Manage. It ends with the current period. No refund for a part period, unless the law requires one. [Terms](${legal}/terms)`,
    `Questions / お問い合わせ: ${supportEmail}`,
  ].join('\n\n')
}

/**
 * Who the hosted Checkout page says the buyer is paying (paid-trust 2026-12-17). Every kensaurus app
 * shares one Stripe account, so without this the page shows the company name and logo, not the
 * product the buyer chose. The legal name still appears in Stripe's terms and on the receipt.
 * `branding_settings` needs API version 2025-09-30.clover or later; only this request uses it.
 */
export const CHECKOUT_BRANDING = {
  displayName: 'Mushi Mushi',
  /** Square 512 px PNG served by the public docs site. */
  iconUrl: 'https://kensaur.us/mushi-mushi/docs/icon-512.png',
} as const
export const CHECKOUT_STRIPE_VERSION = '2025-09-30.clover'

export const createCheckoutSession = async (
  cfg: StripeConfig,
  args: CreateCheckoutSessionArgs,
): Promise<CheckoutSession> => {
  // Read from the canonical SUPPORT_EMAIL helper rather than re-implementing
  // the env-var fallback inline (the previous duplicate hard-coded
  // an unowned domain and silently drifted out of sync with
  // `_shared/support.ts` once we changed the maintainer inbox).
  const supportEmail = SUPPORT_EMAIL
  const body = form({
    mode: 'subscription',
    customer: args.customer,
    success_url: cfg.successUrl,
    cancel_url: cfg.cancelUrl,
    'metadata[organization_id]': args.organizationId,
    'metadata[project_id]': args.projectId,
    'metadata[plan_id]': args.planId,
    'subscription_data[metadata][organization_id]': args.organizationId,
    'subscription_data[metadata][project_id]': args.projectId,
    'subscription_data[metadata][plan_id]': args.planId,
    'subscription_data[metadata][source]': 'mushi-mushi',
    // `automatic_tax` is an object. The flat `automatic_tax=true` form made
    // Stripe reject every session with `400 Invalid object` (live probe
    // 2026-10-09), so no checkout ever reached the payment page.
    'automatic_tax[enabled]': 'true',
    // Automatic tax needs an address on the Customer, and we create the
    // Customer with an email only. `auto` saves the billing address (and
    // name) entered in Checkout back to the Customer; without it Stripe
    // refuses the session ("requires a valid address on the Customer").
    'customer_update[address]': 'auto',
    'customer_update[name]': 'auto',
    payment_method_collection: 'always',
    allow_promotion_codes: 'true',
    billing_address_collection: 'auto',
    // Surface the support address on the Checkout page so prospects know
    // where to ask questions BEFORE they hand over their card, with the
    // renewal, cancellation and refund terms.
    'custom_text[submit][message]': checkoutTerms(supportEmail),
    'custom_text[after_submit][message]':
      `Receipt + login link will arrive at the email you entered. Questions? ${supportEmail}`,
    'branding_settings[display_name]': CHECKOUT_BRANDING.displayName,
    'branding_settings[icon][type]': 'url',
    'branding_settings[icon][url]': CHECKOUT_BRANDING.iconUrl,
    // Clover makes `flexible` the default billing mode for new subscriptions. Keep the mode new
    // subscriptions had on the pinned version; a plan change migrates to flexible when it needs to
    // (billing-change-plan.ts), so this request changes only the branding.
    'subscription_data[billing_mode][type]': 'classic',
  })
  args.lineItems.forEach((item, i) => {
    body.set(`line_items[${i}][price]`, item.price)
    if (item.quantity !== undefined) {
      body.set(`line_items[${i}][quantity]`, String(item.quantity))
    }
  })
  if (args.promotionCode) body.set('discounts[0][promotion_code]', args.promotionCode)
  const session = await stripeFetch<CheckoutSession>(cfg, '/checkout/sessions', { method: 'POST', body, stripeVersion: CHECKOUT_STRIPE_VERSION })
  // One payable checkout per team (the customer is the team's, ADR 0057). Two
  // tabs, or two apps of one team, could each open a session and pay both:
  // the ALREADY_SUBSCRIBED check only sees subscriptions, not open sessions.
  // After creating ours, expire this customer's OLDER open plan checkouts
  // (created earlier; same second: lower id). Two requests at once then never
  // expire each other: the newest always survives and every older one closes.
  // A failure throws: the caller answers 502 and this session's URL is never
  // handed out. Plan checkouts only: a one-time payment opened elsewhere stays payable.
  const open = await stripeFetch<{ data?: Array<{ id: string; mode?: string; created?: number }> }>(cfg, `/checkout/sessions?customer=${encodeURIComponent(args.customer)}&status=open&limit=100`)
  const mine = session.created ?? Infinity
  for (const s of open.data ?? []) {
    const older = (s.created ?? 0) < mine || ((s.created ?? 0) === mine && s.id < session.id)
    if (s.id !== session.id && s.mode === 'subscription' && older) await stripeFetch(cfg, `/checkout/sessions/${encodeURIComponent(s.id)}/expire`, { method: 'POST' })
  }
  return session
}

export interface PortalSession {
  id: string
  url: string
}

export const createBillingPortalSession = (
  cfg: StripeConfig,
  customer: string,
): Promise<PortalSession> =>
  stripeFetch(cfg, '/billing_portal/sessions', {
    method: 'POST',
    body: form({ customer, return_url: cfg.portalReturnUrl }),
  })

export interface StripeInvoice {
  id: string
  number: string | null
  status: string
  amount_due: number
  amount_paid: number
  currency: string
  created: number
  hosted_invoice_url: string | null
  invoice_pdf: string | null
  period_start: number
  period_end: number
}

export const listInvoices = (
  cfg: StripeConfig,
  customer: string,
  limit = 10,
): Promise<{ data: StripeInvoice[] }> =>
  stripeFetch(cfg, `/invoices?customer=${encodeURIComponent(customer)}&limit=${limit}`)

/** The fields of a Stripe Price object the console's plan picker needs. */
export interface StripePrice {
  id: string
  active: boolean
  currency: string
  unit_amount: number | null
  recurring: { interval: string; interval_count: number } | null
}

export const retrievePrice = (cfg: StripeConfig, id: string): Promise<StripePrice> =>
  stripeFetch(cfg, `/prices/${encodeURIComponent(id)}`)

// ----------------------------------------------------------------
// Subscription hydration
// ----------------------------------------------------------------
//
// Stripe API version 2025-03-31.basil moved `current_period_start` and
// `current_period_end` from the Subscription onto each Subscription Item,
// because subscriptions can now have items with mixed billing cycles. The
// pre-2025 webhook payload still includes these fields at the subscription
// level for backwards compatibility — but only when reading via API call,
// not in webhook events. To get a stable view, we pull the subscription
// with `expand[]=items.data` and read the period from `items.data[0]`.
export interface StripeSubscriptionItem {
  id: string
  price: {
    id: string
    lookup_key?: string | null
    metadata?: Record<string, string>
    recurring?: { interval?: string | null; interval_count?: number | null } | null
  }
  current_period_start: number
  current_period_end: number
  metadata?: Record<string, string>
}
export interface StripeSubscription {
  id: string
  status: string
  customer: string
  cancel_at_period_end: boolean
  current_period_start?: number
  current_period_end?: number
  metadata: Record<string, string>
  items: { data: StripeSubscriptionItem[] }
  /** `{ type: 'classic' | 'flexible' }` on current API versions; a bare string on some. */
  billing_mode?: { type?: string } | string | null
}

/** 'flexible' or 'classic' (the default for subscriptions created before migration). */
export function subscriptionBillingMode(sub: Pick<StripeSubscription, 'billing_mode'>): string {
  const bm = sub.billing_mode
  if (typeof bm === 'string') return bm
  return bm?.type ?? 'classic'
}

export const retrieveSubscription = (
  cfg: StripeConfig,
  subscriptionId: string,
): Promise<StripeSubscription> =>
  stripeFetch(
    cfg,
    `/subscriptions/${encodeURIComponent(subscriptionId)}?expand[]=items.data.price`,
  )

/**
 * Pull the canonical (start, end) for a subscription regardless of which
 * Stripe API quirk it came from. Falls back through every known location:
 *
 *   1. Newest API: `items.data[i].current_period_start/_end`
 *   2. Pre-2025-03-31: subscription-level fields (kept for old test fixtures)
 *   3. Last resort: `null` so the caller can decide whether to refetch
 */
export function readSubscriptionPeriod(
  sub: StripeSubscription | Record<string, unknown>,
): { start: number | null; end: number | null } {
  const items = (sub as StripeSubscription).items?.data ?? []
  const first = items[0]
  if (first?.current_period_start && first?.current_period_end) {
    return { start: first.current_period_start, end: first.current_period_end }
  }
  const start = (sub as { current_period_start?: number }).current_period_start ?? null
  const end = (sub as { current_period_end?: number }).current_period_end ?? null
  return { start, end }
}

// Re-exported from `./invoice.ts` so production AND the vitest test file
// share the exact same implementation. See `./invoice.ts` for the why.
export { subscriptionIdFromInvoice } from './invoice.ts'

// ----------------------------------------------------------------
// Meter Events — Stripe's per-record usage reporting API
// (https://docs.stripe.com/billing/subscriptions/usage-based/recording-usage)
// ----------------------------------------------------------------
export interface MeterEventPayload {
  identifier: string                  // unique key for idempotency
  customer: string                    // Stripe customer ID
  value: number                       // units in this event
  timestamp?: number                  // unix seconds; defaults to now
  /**
   * Optional override of the meter event name. Defaults to the config's
   * `meterEventName`. Pass to record `mushi_fixes_succeeded` from the
   * fix-worker without threading a second config through.
   */
  eventName?: string
}

export const recordMeterEvent = async (
  cfg: StripeConfig,
  payload: MeterEventPayload,
): Promise<{ identifier: string }> => {
  const body = form({
    event_name: payload.eventName ?? cfg.meterEventName,
    'payload[stripe_customer_id]': payload.customer,
    'payload[value]': payload.value,
    identifier: payload.identifier,
    timestamp: payload.timestamp,
  })
  return stripeFetch(cfg, '/billing/meter_events', { method: 'POST', body })
}

// ----------------------------------------------------------------
// Webhook signature verification — see
// https://docs.stripe.com/webhooks/signature
// ----------------------------------------------------------------
const TOLERANCE_SECONDS = 300

const hmacSha256Hex = async (key: string, body: string): Promise<string> => {
  const enc = new TextEncoder()
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    enc.encode(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const sig = await crypto.subtle.sign('HMAC', cryptoKey, enc.encode(body))
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

const constantTimeEqual = (a: string, b: string) => {
  if (a.length !== b.length) return false
  let mismatch = 0
  for (let i = 0; i < a.length; i++) mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return mismatch === 0
}

export const verifyStripeSignature = async (args: {
  rawBody: string
  signatureHeader: string | null
  secret: string
  now?: number
}): Promise<boolean> => {
  if (!args.signatureHeader) return false
  // While a signing secret is being rolled, Stripe sends one `v1` per secret in the same
  // header. Keep every one: the old code kept only the last, so a valid event could fail.
  let t = 0
  const v1: string[] = []
  for (const p of args.signatureHeader.split(',')) {
    const [k, v = ''] = p.split('=').map((x) => x.trim())
    if (k === 't') t = Number(v)
    else if (k === 'v1' && v) v1.push(v)
  }
  if (!t || !v1.length) return false

  const now = args.now ?? Math.floor(Date.now() / 1000)
  if (Math.abs(now - t) > TOLERANCE_SECONDS) return false

  const expected = await hmacSha256Hex(args.secret, `${t}.${args.rawBody}`)
  return v1.some((s) => constantTimeEqual(expected, s))
}

export const stripeFromEnv = (): StripeConfig => ({
  secretKey: Deno.env.get('STRIPE_SECRET_KEY') ?? '',
  webhookSecret: Deno.env.get('STRIPE_WEBHOOK_SECRET') ?? '',
  // Default to the namespaced meter name created by `scripts/stripe-bootstrap.mjs`.
  // Old installs setting `STRIPE_METER_EVENT_NAME=reports_ingested` keep working.
  meterEventName: Deno.env.get('STRIPE_METER_REPORTS_EVENT_NAME')
    ?? Deno.env.get('STRIPE_METER_EVENT_NAME')
    ?? 'mushi_reports_ingested',
  fixesMeterEventName: Deno.env.get('STRIPE_METER_FIXES_EVENT_NAME') ?? 'mushi_fixes_succeeded',
  diagnosesMeterEventName: Deno.env.get('STRIPE_METER_DIAGNOSES_EVENT_NAME') ?? 'mushi_diagnoses',
  defaultPriceId: Deno.env.get('STRIPE_DEFAULT_PRICE_ID') ?? Deno.env.get('STRIPE_PRICE_STARTER_BASE') ?? '',
  successUrl: Deno.env.get('STRIPE_SUCCESS_URL') ?? 'https://mushi.kensaur.us/billing/success',
  cancelUrl: Deno.env.get('STRIPE_CANCEL_URL') ?? 'https://mushi.kensaur.us/billing/cancel',
  portalReturnUrl: Deno.env.get('STRIPE_PORTAL_RETURN_URL') ?? 'https://mushi.kensaur.us/settings/billing',
})

// ----------------------------------------------------------------
// Stripe Connect Express — reward monetary payouts
// Used by reward-payout-aggregator/ and POST /v1/sdk/me/payout/onboard
// ----------------------------------------------------------------

export interface StripeConnectAccount {
  id: string
  charges_enabled: boolean
  payouts_enabled: boolean
  details_submitted: boolean
  requirements: { currently_due: string[]; eventually_due: string[]; disabled_reason: string | null }
}

export const createConnectAccount = (
  cfg: StripeConfig,
  // `idempotencyKey` (optional): pass one derived from the end user so a retry after a lost
  // response returns the same account instead of creating a second one.
  args: { email?: string; country?: string; endUserId: string; metadata?: Record<string, string>; idempotencyKey?: string },
): Promise<StripeConnectAccount> =>
  stripeFetch(cfg, '/accounts', {
    method: 'POST',
    idempotencyKey: args.idempotencyKey,
    body: form({
      type: 'express',
      ...(args.email ? { email: args.email } : {}),
      country: args.country ?? 'US',
      'capabilities[transfers][requested]': 'true',
      'metadata[mushi_end_user_id]': args.endUserId,
      'metadata[source]': 'mushi-rewards',
      ...Object.fromEntries(
        Object.entries(args.metadata ?? {}).map(([k, v]) => [`metadata[${k}]`, v]),
      ),
    }),
  })

export interface StripeAccountLink {
  url: string
  expires_at: number
}

export const createConnectOnboardingLink = (
  cfg: StripeConfig,
  args: { accountId: string; returnUrl: string; refreshUrl: string },
): Promise<StripeAccountLink> =>
  stripeFetch(cfg, '/account_links', {
    method: 'POST',
    body: form({
      account: args.accountId,
      type: 'account_onboarding',
      return_url: args.returnUrl,
      refresh_url: args.refreshUrl,
    }),
  })

export const retrieveConnectAccount = (
  cfg: StripeConfig,
  accountId: string,
): Promise<StripeConnectAccount> =>
  stripeFetch(cfg, `/accounts/${encodeURIComponent(accountId)}`)

export interface StripeTransfer {
  id: string
  amount: number
  currency: string
  destination: string
  created: number
}

export const createConnectTransfer = async (
  cfg: StripeConfig,
  args: {
    amountCents: number
    currency: string
    destination: string
    idempotencyKey: string
    metadata?: Record<string, string>
  },
): Promise<StripeTransfer> => {
  const body = form({
    amount: args.amountCents,
    currency: args.currency,
    destination: args.destination,
    ...Object.fromEntries(
      Object.entries(args.metadata ?? {}).map(([k, v]) => [`metadata[${k}]`, v]),
    ),
  })
  const res = await fetchWithTimeout(`${STRIPE_API}/transfers`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.secretKey}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      'Stripe-Version': '2025-08-27.basil',
      // Idempotency key prevents double-transfer on retries
      'Idempotency-Key': args.idempotencyKey,
    },
    body: body.toString(),
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`stripe /transfers -> ${res.status}: ${text}`)
  }
  return (await res.json()) as StripeTransfer
}

export const createCustomerBalanceCredit = async (
  cfg: StripeConfig,
  args: {
    customerId: string
    amountCents: number
    currency: string
    description: string
    idempotencyKey: string
  },
): Promise<void> => {
  const body = form({
    amount: -Math.abs(args.amountCents), // negative = credit
    currency: args.currency,
    description: args.description,
  })
  const res = await fetchWithTimeout(
    `${STRIPE_API}/customers/${encodeURIComponent(args.customerId)}/balance_transactions`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.secretKey}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        'Stripe-Version': '2025-08-27.basil',
        'Idempotency-Key': args.idempotencyKey,
      },
      body: body.toString(),
    },
  )
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`stripe /customers/${args.customerId}/balance_transactions -> ${res.status}: ${text}`)
  }
}

declare const Deno: { env: { get(name: string): string | undefined } }

// ----------------------------------------------------------------
// In-app plan change (Subscriptions API; the portal cannot update a
// subscription with a metered item — docs.stripe.com/customer-management)
// ----------------------------------------------------------------

/**
 * Move a classic subscription to flexible billing mode. Flexible mode
 * invoices a removed usage-based item's unbilled usage instead of dropping it
 * (docs.stripe.com/billing/subscriptions/billing-mode/compare). One-way.
 * Source: docs.stripe.com/api/subscriptions/migrate
 */
export const migrateSubscriptionToFlexible = (
  cfg: StripeConfig,
  subscriptionId: string,
): Promise<StripeSubscription> =>
  stripeFetch(cfg, `/subscriptions/${encodeURIComponent(subscriptionId)}/migrate`, {
    method: 'POST',
    body: form({ 'billing_mode[type]': 'flexible' }),
  })

export interface PlanChangeRequest {
  subscriptionId: string
  customerId: string
  items: readonly PlanChangeItem[]
  resetBillingAnchor: boolean
  planId: string
}

export interface StripeInvoicePreview {
  /** When the previewed invoice would be created (unix seconds). */
  created?: number
  amount_due: number
  total: number
  currency: string
  /** Negative when the customer ends up with credit. */
  starting_balance?: number
  ending_balance?: number | null
  lines?: { data: Array<{ description: string | null; amount: number }> }
}

/**
 * What the change would invoice right now, without changing anything.
 * Source: docs.stripe.com/api/invoices/create_preview
 */
export const previewPlanChange = (
  cfg: StripeConfig,
  req: PlanChangeRequest,
  nowSec: number,
): Promise<StripeInvoicePreview> => {
  const body = form({
    customer: req.customerId,
    subscription: req.subscriptionId,
    'subscription_details[proration_behavior]': 'always_invoice',
    'subscription_details[proration_date]': nowSec,
    'subscription_details[billing_cycle_anchor]': req.resetBillingAnchor ? 'now' : undefined,
  })
  for (const [k, v] of planChangeItemFields('subscription_details[items]', req.items)) body.set(k, v)
  return stripeFetch(cfg, '/invoices/create_preview', { method: 'POST', body })
}

/**
 * Apply the change. `always_invoice` bills or credits the proration now;
 * `error_if_incomplete` makes Stripe refuse the whole update (HTTP 402) when
 * that invoice cannot be paid, so a declined card never leaves a half-changed
 * subscription. Source: docs.stripe.com/billing/subscriptions/change-price
 */
export const applyPlanChange = (
  cfg: StripeConfig,
  req: PlanChangeRequest,
): Promise<StripeSubscription> => {
  const body = form({
    proration_behavior: 'always_invoice',
    payment_behavior: 'error_if_incomplete',
    billing_cycle_anchor: req.resetBillingAnchor ? 'now' : undefined,
    'metadata[plan_id]': req.planId,
  })
  for (const [k, v] of planChangeItemFields('items', req.items)) body.set(k, v)
  return stripeFetch(cfg, `/subscriptions/${encodeURIComponent(req.subscriptionId)}`, {
    method: 'POST',
    body,
  })
}
