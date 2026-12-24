// ============================================================
// Stripe webhook receiver — production-hardened.
//
// Listens for the event families that drive subscription state and
// payment-method readiness:
//
//   * customer.subscription.{created,updated,deleted,paused,resumed}
//   * customer.updated  (default_payment_method changes)
//   * invoice.payment_failed   (flip status to past_due quickly)
//   * invoice.payment_succeeded (flip past_due → active when retry recovers)
//   * checkout.session.completed (link Stripe customer back to project)
//   * checkout.session.async_payment_failed (Sentry alert only)
//
// The endpoint (STRIPE_WEBHOOK_ENDPOINT_ID) subscribes to exactly these ten
// types. Add a type here and to the endpoint in the same change.
//
// Mirrors them into `billing_subscriptions` / `billing_customers`, and writes
// the team's plan to `organizations.plan_id`. A plan belongs to the team
// (organization), not to one app: every gate resolves it through
// `_shared/org-billing.ts`. Complimentary organizations are never written.
//
// Hardening:
//   * Verifies Stripe-Signature with `verifyStripeSignature` BEFORE parsing.
//   * Idempotency via `stripe_processed_events` (PRIMARY KEY = event.id). Only a
//     row with `completed_at` is a duplicate: a run that died part-way is
//     picked up again by Stripe's retry.
//   * A paid subscription whose plan could not be switched on is written to
//     `payment_exceptions` and alerted before the 200; no row → 500.
//   * The Stripe account is shared with other apps, and Stripe sends this
//     endpoint all of their events. Nothing below runs, notifies or reports
//     unless `isOurEvent` recognises the event as ours.
//   * On DB error → returns 500 so Stripe RETRIES (per Stripe docs, any
//     non-2xx triggers automatic retry with exponential backoff). The
//     pre-hardening version swallowed errors and returned 200, silently
//     dropping subscription state.
//   * Plan resolution from line item lookup_keys → pricing_plans.id.
//   * Period start/end pulled from `items.data[0]` (Stripe API
//     2025-03-31.basil moved them off the subscription object).
// ============================================================
import { bodyTooLarge, withinBodyLimit } from '../_shared/body-limit.ts'
import { answerAfterBody } from '../_shared/read-body-capped.ts'
import { getServiceClient } from '../_shared/db.ts'
import { log } from '../_shared/logger.ts'
import {
  retrieveSubscription,
  readSubscriptionPeriod,
  stripeFromEnv,
  subscriptionIdFromInvoice,
  verifyStripeSignature,
  type StripeSubscription,
} from '../_shared/stripe.ts'
import { getPlan, getPlanByBaseLookupKey } from '../_shared/plans.ts'
import {
  baseSubscriptionItem,
  customerPaymentMethodChanged,
  overageSubscriptionItem,
  tierFromBasePrice,
} from '../_shared/billing-rules.ts'
import { invalidateDiagnosisCache, invalidateQuotaCache } from '../_shared/quota.ts'
import { syncOrganizationPlan } from '../_shared/org-billing.ts'
import { reportMessage, withSentry } from '../_shared/sentry.ts'
import { notifyOperator, type NotifyField } from '../_shared/operator-notify.ts'
import { emitProductEvent } from '../_shared/product-events.ts'
import { isMushiSubscription, recordPaymentException } from '../_shared/payment-exceptions.ts'

const wlog = log.child('stripe-webhooks')

interface StripeEvent {
  id: string
  type: string
  data: { object: Record<string, unknown> }
  created: number
}

type Db = ReturnType<typeof getServiceClient>

// Stripe sometimes sends the same event multiple times (retries, our timeouts,
// network blips). Dedup by event.id BEFORE doing any work — the table has
// PRIMARY KEY on event_id so a unique-violation means "seen before".
//
// Seen is not the same as done. The row is written first, so a run that was
// killed (or whose rollback failed) leaves one behind, and Stripe's retry used
// to be answered 200 as a duplicate: a paid event lost with no trace. A row
// without `completed_at` is therefore taken over once it is older than any run
// can be (edge functions stop well inside STALE_RUN_MS); until then the retry
// is told to come back. Every handler below is an upsert, so running one twice
// is safe.
const STALE_RUN_MS = 10 * 60 * 1000

async function claimEvent(db: Db, event: StripeEvent): Promise<'run' | 'done' | 'in_flight'> {
  const { error } = await db
    .from('stripe_processed_events')
    .insert({ event_id: event.id, event_type: event.type, completed_at: null })
  if (!error) return 'run'
  // 23505 = unique_violation. PostgREST surfaces this in `error.code`.
  // Anything else is unexpected — bubble up so we 500 and Stripe retries.
  if (error.code !== '23505') throw new Error(`stripe_processed_events insert failed: ${error.message}`)

  const { data, error: readErr } = await db
    .from('stripe_processed_events')
    .select('processed_at, completed_at')
    .eq('event_id', event.id)
    .maybeSingle()
  if (readErr) throw new Error(`stripe_processed_events read failed: ${readErr.message}`)
  const row = data as { processed_at: string; completed_at: string | null } | null
  if (row?.completed_at) return 'done'
  // No row: the other run just rolled back. The next retry starts clean.
  if (!row || Date.now() - Date.parse(row.processed_at) < STALE_RUN_MS) return 'in_flight'
  // Compare-and-set on processed_at: of two retries, one takes it over.
  const { data: taken, error: takeErr } = await db
    .from('stripe_processed_events')
    .update({ processed_at: new Date().toISOString() })
    .eq('event_id', event.id)
    .eq('processed_at', row.processed_at)
    .is('completed_at', null)
    .select('event_id')
  if (takeErr) throw new Error(`stripe_processed_events takeover failed: ${takeErr.message}`)
  return (taken?.length ?? 0) > 0 ? 'run' : 'in_flight'
}

  // Resolve the pricing_plans.id for a subscription. Priority order:
  //   1. The base price's `metadata.tier` — what the customer actually pays for
  //   2. A line item's `price.lookup_key` against pricing_plans.base_price_lookup_key
  //   3. `subscription.metadata.plan_id` (set by our Checkout Session)
  //   4. Default to null (caller logs the miss; billing.ts defaults to free_cloud quota).
async function resolvePlanId(
  db: Db,
  sub: StripeSubscription,
): Promise<string | null> {
  const items = sub.items?.data ?? []
  const fromPrice = tierFromBasePrice(items)
  if (fromPrice) return fromPrice

  for (const item of items) {
    const lookup = item.price?.lookup_key
    if (!lookup) continue
    const plan = await getPlanByBaseLookupKey(lookup)
    if (plan) return plan.id
  }

  const fromMetadata = sub.metadata?.plan_id
  if (fromMetadata) return fromMetadata

  wlog.warn('plan_resolution_failed', { sub_id: sub.id, item_count: items.length })
  return null
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Metadata we wrote: our own marker, or the id of a team or app in our database. */
async function isOurMetadata(db: Db, meta: Record<string, string> | null | undefined): Promise<boolean> {
  if (meta?.source === 'mushi-mushi') return true
  for (const [table, id] of [['organizations', meta?.organization_id], ['projects', meta?.project_id]] as const) {
    // Other apps use these names too, for ids of their own shape.
    if (!id || !UUID.test(id)) continue
    const { data, error } = await db.from(table).select('id').eq('id', id).maybeSingle()
    if (error) throw new Error(`event_owner_lookup_failed: ${error.message}`)
    if (data) return true
  }
  return false
}

/**
 * Is this event about a Mushi Mushi payment? Decided by what we recognise, never
 * by the absence of another app's marker: until 2026-12-18 another app's sale
 * was announced as our "New paid customer" and its cancellation reported as ours.
 */
async function isOurEvent(db: Db, event: StripeEvent): Promise<boolean> {
  const obj = event.data.object
  const meta = obj.metadata as Record<string, string> | null | undefined
  if (event.type.startsWith('customer.subscription.')) return isMushiSubscription(obj) || isOurMetadata(db, meta)
  if (event.type.startsWith('checkout.session.')) return isOurMetadata(db, meta)
  if (event.type.startsWith('invoice.')) {
    const parent = obj.parent as { subscription_details?: { metadata?: Record<string, string> | null } } | null | undefined
    if (await isOurMetadata(db, parent?.subscription_details?.metadata)) return true
    const subId = subscriptionIdFromInvoice(obj)
    if (!subId) return false
    const { data, error } = await db
      .from('billing_subscriptions')
      .select('stripe_subscription_id')
      .eq('stripe_subscription_id', subId)
      .maybeSingle()
    if (error) throw new Error(`event_owner_lookup_failed: ${error.message}`)
    return !!data
  }
  // Only writes to the row that holds this customer id, and tells nobody.
  return event.type === 'customer.updated'
}

// Prefer the period from a hydrated subscription (we expand items.data when
// re-fetching). Fall back to the webhook payload's items.data[0] which is
// the post-2025-03-31 location for these fields.
function periodFromAny(
  sub: Record<string, unknown>,
): { start: number | null; end: number | null } {
  return readSubscriptionPeriod(sub as unknown as StripeSubscription)
}

// The team a Stripe object belongs to, and the app its rows are anchored to.
// `organization_id` is NOT NULL on billing_subscriptions and
// billing_customers, and an upsert checks it even when the row already exists.
// Without it every subscription and checkout event failed with 23502, so a
// buyer was charged and never got the plan. Throwing makes Stripe retry.
//
// Checkouts since the team-billing change carry `metadata.organization_id`
// (copied onto the subscription through `subscription_data[metadata]`);
// older ones only carry `project_id`, mapped to its organization. The anchor
// is the metadata app when it still exists, else the team's oldest app
// (projects-crud moves anchors on delete; this covers a race). Null anchor =
// the team has no apps left.
async function resolveBillingOwner(
  db: Db,
  metadata: Record<string, string> | undefined,
): Promise<{ organizationId: string; anchorProjectId: string | null }> {
  const metaOrg = metadata?.['organization_id'] || null
  const metaProject = metadata?.['project_id'] || null
  if (metaProject) {
    const { data, error } = await db
      .from('projects')
      .select('id, organization_id')
      .eq('id', metaProject)
      .maybeSingle()
    if (error) throw new Error(`project_lookup_failed: ${error.message}`)
    const row = data as { id: string; organization_id: string | null } | null
    if (row?.organization_id && (!metaOrg || metaOrg === row.organization_id)) {
      return { organizationId: row.organization_id, anchorProjectId: row.id }
    }
    if (!metaOrg) {
      throw new Error(`project ${metaProject} has no organization_id and the event carries none`)
    }
  }
  if (!metaOrg) throw new Error('event metadata names neither organization_id nor project_id')
  const { data: anchor, error: anchorErr } = await db
    .from('projects')
    .select('id')
    .eq('organization_id', metaOrg)
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle()
  if (anchorErr) throw new Error(`anchor_lookup_failed: ${anchorErr.message}`)
  return { organizationId: metaOrg, anchorProjectId: (anchor as { id?: string } | null)?.id ?? null }
}

// Every app in the team shares the plan, so a plan change resets every cached
// verdict in this isolate (other functions' caches expire within 60 s).
function invalidateTeamQuotaCaches(): void {
  invalidateQuotaCache()
  invalidateDiagnosisCache()
}

const upsertSubscription = async (db: Db, raw: Record<string, unknown>, eventId: string) => {
  const subId = raw.id as string
  const meta = raw.metadata as Record<string, string> | undefined
  if (!meta?.['project_id'] && !meta?.['organization_id']) {
    wlog.warn('subscription_missing_owner_metadata', { id: subId })
    // Ours (one of our prices), paid (`active`), and nobody to give the plan to.
    if (raw.status === 'active') {
      await recordPaymentException(db, { eventId, ref: subId, reason: 'missing_owner_metadata', livemode: !stripeTestMode(raw) })
    }
    return
  }

  // Webhook payloads include `items.data` but with a slimmer shape than the
  // API call returns. Re-fetch so we have a stable view of price + period.
  // A failed re-fetch throws (500, Stripe retries the event): until
  // 2026-12-14 it fell back to the event payload, which can be older than the
  // subscription's current state (events arrive out of order) and would then
  // write a stale plan, status or period. A deleted subscription still
  // re-fetches (Stripe keeps canceled subscriptions retrievable).
  const cfg = stripeFromEnv()
  let sub: StripeSubscription
  try {
    sub = await retrieveSubscription(cfg, subId)
  } catch (err) {
    throw new Error(`subscription_refetch_failed ${subId}: ${err instanceof Error ? err.message : String(err)}`)
  }

  // The base (flat) item, not items[0]: after an in-app plan change adds or
  // removes the overage item, Stripe does not keep the base item first.
  const item = baseSubscriptionItem(sub.items?.data ?? [])
  const priceId = item?.price?.id
  if (!priceId) {
    throw new Error(`subscription ${subId} has no base item price id — cannot persist`)
  }

  const planId = await resolvePlanId(db, sub)
  const { start, end } = periodFromAny(sub as unknown as Record<string, unknown>)
  const overageItem = overageSubscriptionItem(sub.items.data)

  const { organizationId, anchorProjectId } = await resolveBillingOwner(db, sub.metadata ?? meta)
  if (!anchorProjectId) {
    // The team deleted every app. A live subscription with nowhere to store
    // it must page someone (Stripe retries meanwhile); an ended one only
    // needs the team's plan dropped to Free.
    if (['active', 'trialing', 'past_due'].includes(sub.status)) {
      throw new Error(`subscription ${subId}: organization ${organizationId} has no app to anchor it to`)
    }
    await syncOrganizationPlan(db, organizationId)
    invalidateTeamQuotaCaches()
    return
  }
  const projectId = anchorProjectId
  const { error } = await db.from('billing_subscriptions').upsert(
    {
      project_id: projectId,
      organization_id: organizationId,
      stripe_subscription_id: subId,
      stripe_price_id: priceId,
      plan_id: planId,
      overage_subscription_item_id: overageItem?.id ?? null,
      status: sub.status,
      current_period_start: new Date((start ?? 0) * 1000).toISOString(),
      current_period_end: new Date((end ?? 0) * 1000).toISOString(),
      cancel_at_period_end: Boolean(sub.cancel_at_period_end),
      metadata: sub.metadata ?? {},
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'stripe_subscription_id' },
  )
  if (error) throw new Error(`subscription_upsert_failed: ${error.message}`)
  // The team's plan, from its newest live subscription (Free when none), so
  // the seat cap and every other org-level reader agree with Stripe. A late
  // `deleted` for an old subscription cannot drop a team that pays on a newer
  // one. Complimentary teams are skipped.
  const appliedPlan = await syncOrganizationPlan(db, organizationId)
  // `active` = paid (a trial is `trialing`, an unpaid first invoice
  // `incomplete`). If the team still has no paid plan, the buyer got nothing.
  if (sub.status === 'active' && (!planId || !appliedPlan || appliedPlan === 'free_cloud')) {
    await recordPaymentException(db, {
      eventId,
      ref: subId,
      reason: !planId ? 'unknown_plan' : !appliedPlan ? 'team_not_on_stripe_billing' : 'plan_not_applied',
      livemode: !stripeTestMode(raw),
    })
  }
  // A plan change can add or remove the overage item, which decides whether
  // diagnoses above the included quota are allowed.
  invalidateTeamQuotaCaches()

  // Company funnel (mushi-self): a paid plan going active. Dedup on the Stripe
  // subscription id so created/updated retries collapse to one row.
  if (sub.status === 'active' && planId && planId !== 'free_cloud') {
    // Actor: the project's owner (a webhook carries no console user).
    void emitProductEvent(db, {
      actorFallback: 'project_owner',
      eventName: 'upgrade_completed',
      surface: 'server',
      properties: { project_id: projectId, organization_id: organizationId, plan: planId },
      dedupKey: `upgrade_completed:${subId}`,
    })
  }
}

// `checkout.session.completed` doesn't necessarily mean the card is good —
// Stripe also fires it for synchronous-failure flows. Read `payment_status`
// to set `default_payment_ok` honestly so the UI doesn't lie.
const linkCustomerOnCheckout = async (db: Db, session: Record<string, unknown>) => {
  const meta = session.metadata as Record<string, string> | undefined
  const projectId = meta?.['project_id']
  const customerId = session.customer as string | undefined
  const email = (session.customer_details as { email?: string } | undefined)?.email
  if ((!projectId && !meta?.['organization_id']) || !customerId) return

  // Guard: test-fixture IDs (cus_test_*) must never be written to
  // billing_customers in production — they indicate a QA event that leaked
  // into the live webhook stream and would cause resource_missing errors on
  // every subsequent invoice or portal lookup.
  const isProd = (Deno.env.get('SUPABASE_ENV') ?? Deno.env.get('DENO_ENV') ?? 'production') === 'production'
  if (isProd && customerId.startsWith('cus_test_')) {
    wlog.warn('billing.test_customer_id_in_webhook', { projectId, customerId })
    return
  }
  const paymentOk = session.payment_status === 'paid' || session.payment_status === 'no_payment_required'
  const { organizationId, anchorProjectId } = await resolveBillingOwner(db, meta)
  // One customer per team. Update the team's row in place (checkout writes it
  // before the session opens, so it usually exists); insert only when absent.
  // The row keeps the app it was first created from.
  const now = new Date().toISOString()
  const { data: updated, error: updErr } = await db
    .from('billing_customers')
    .update({ stripe_customer_id: customerId, email: email ?? '', default_payment_ok: paymentOk, updated_at: now })
    .eq('organization_id', organizationId)
    .select('project_id')
  if (updErr) throw new Error(`customer_update_failed: ${updErr.message}`)
  if ((updated?.length ?? 0) === 0) {
    if (!anchorProjectId) throw new Error(`organization ${organizationId} has no app to anchor its customer to`)
    const { error } = await db.from('billing_customers').insert({
      project_id: anchorProjectId,
      organization_id: organizationId,
      stripe_customer_id: customerId,
      email: email ?? '',
      default_payment_ok: paymentOk,
      updated_at: now,
    })
    if (error) throw new Error(`customer_insert_failed: ${error.message}`)
  }
  invalidateTeamQuotaCaches()
}

const markPaymentDelinquent = async (db: Db, invoice: Record<string, unknown>) => {
  const subId = subscriptionIdFromInvoice(invoice)
  if (!subId) {
    // 2025-03-31.basil moved this id to `parent.subscription_details.subscription`.
    // If we hit this branch on a real production event the Stripe API version
    // pinned in `_shared/stripe.ts` has drifted ahead of the resolver again —
    // surface it loudly so dunning doesn't silently no-op.
    wlog.warn('invoice_missing_subscription_id', {
      invoice_id: invoice.id as string | undefined,
      parent_type: (invoice.parent as { type?: string } | null | undefined)?.type ?? null,
    })
    return
  }
  const { error } = await db
    .from('billing_subscriptions')
    .update({ status: 'past_due', updated_at: new Date().toISOString() })
    .eq('stripe_subscription_id', subId)
  if (error) throw new Error(`mark_past_due_failed: ${error.message}`)
  invalidateQuotaCache()
}

// Returns true when the row was actually flipped (i.e. it was past_due and
// is now active). Lets the caller decide whether to fire the
// "payment recovered" operator notification — a routine successful invoice
// on an already-active sub doesn't deserve a Slack ping.
const recoverFromDelinquent = async (db: Db, invoice: Record<string, unknown>): Promise<boolean> => {
  const subId = subscriptionIdFromInvoice(invoice)
  if (!subId) return false
  const { data, error } = await db
    .from('billing_subscriptions')
    .update({ status: 'active', updated_at: new Date().toISOString() })
    .eq('stripe_subscription_id', subId)
    .eq('status', 'past_due')
    .select('stripe_subscription_id')
  if (error) throw new Error(`recover_active_failed: ${error.message}`)
  invalidateQuotaCache()
  return (data?.length ?? 0) > 0
}

// A renewal we were paid for, on a subscription we have no row for: the
// `created` event never landed (Stripe stops retrying after a few days), so the
// team is on Free while its card is charged. Renewals only: a first invoice can
// arrive before `customer.subscription.created` has been handled.
const recordUnknownRenewal = async (db: Db, invoice: Record<string, unknown>, eventId: string) => {
  const subId = subscriptionIdFromInvoice(invoice)
  const amountPaid = Number(invoice.amount_paid ?? 0)
  if (!subId || invoice.billing_reason !== 'subscription_cycle' || !(amountPaid > 0)) return
  const { data, error } = await db
    .from('billing_subscriptions')
    .select('stripe_subscription_id')
    .eq('stripe_subscription_id', subId)
    .maybeSingle()
  if (error) throw new Error(`renewal_lookup_failed: ${error.message}`)
  if (data) return
  await recordPaymentException(db, {
    eventId,
    ref: subId,
    reason: 'unknown_subscription',
    livemode: !stripeTestMode(invoice),
    amountMinor: amountPaid,
    currency: typeof invoice.currency === 'string' ? invoice.currency : null,
  })
}

const updateCustomerPaymentOk = async (
  db: Db,
  customer: Record<string, unknown>,
  previousAttributes: Record<string, unknown> | undefined,
) => {
  const customerId = customer.id as string | undefined
  if (!customerId) return
  // An address or name change (Checkout saves both) must not reset the flag
  // that checkout.session.completed set from the real payment status.
  if (!customerPaymentMethodChanged(previousAttributes)) return
  const settings = customer.invoice_settings as { default_payment_method?: string | null } | undefined
  const ok = !!settings?.default_payment_method
  const { error } = await db
    .from('billing_customers')
    .update({ default_payment_ok: ok, updated_at: new Date().toISOString() })
    .eq('stripe_customer_id', customerId)
  if (error) throw new Error(`customer_payment_update_failed: ${error.message}`)
}

// ============================================================
// Operator notifications.
//
// Fired AFTER the database mutation succeeds — we'd rather lose a Slack
// ping than corrupt billing state. All helpers swallow their own errors;
// the caller wraps with `.catch(() => {})` for belt-and-braces safety.
// ============================================================

/**
 * True unless Stripe says the object is live (`livemode`, on every object we
 * handle). Every payment notice says which, so a test checkout is never read
 * as a sale.
 */
function stripeTestMode(obj: Record<string, unknown>): boolean {
  return obj.livemode !== true
}

/** The Stripe dashboard the object is in: live and test are separate. */
function dashboardRoot(obj: Record<string, unknown>): string {
  return stripeTestMode(obj) ? 'https://dashboard.stripe.com/test' : 'https://dashboard.stripe.com'
}

function projectName(metadata: Record<string, string> | undefined): string {
  return metadata?.['project_id']?.slice(0, 8) ?? 'unknown'
}

function maskEmail(email: string | null | undefined): string {
  if (!email) return 'unknown@—'
  const [local, domain] = email.split('@')
  if (!domain || !local) return email
  const prefix = local.length <= 2 ? local : `${local.slice(0, 2)}…`
  return `${prefix}@${domain}`
}

async function notifyCheckoutCompleted(
  session: Record<string, unknown>,
): Promise<void> {
  const projectId = (session.metadata as Record<string, string> | undefined)?.['project_id']
  const planMetadata = (session.metadata as Record<string, string> | undefined)?.['plan_id']
  const customerId = session.customer as string | undefined
  const email = (session.customer_details as { email?: string } | undefined)?.email
  const amountTotal = session.amount_total as number | undefined
  const currency = (session.currency as string | undefined)?.toUpperCase() ?? 'USD'
  const paymentStatus = session.payment_status as string | undefined

  let planLabel = planMetadata ?? 'unknown'
  if (planMetadata) {
    try {
      const plan = await getPlan(planMetadata)
      planLabel = `${plan.display_name} ($${plan.monthly_price_usd}/mo)`
    } catch {
      // fall through with the metadata id as label
    }
  }

  const fields: NotifyField[] = [
    { label: 'Plan', value: planLabel },
    { label: 'Project', value: projectName(session.metadata as Record<string, string> | undefined) },
    { label: 'Email', value: maskEmail(email) },
    { label: 'Payment', value: paymentStatus ?? 'unknown' },
  ]
  if (amountTotal != null) {
    fields.push({ label: 'Charged', value: `${(amountTotal / 100).toFixed(2)} ${currency}` })
  }

  await notifyOperator({
    category: 'payments',
    title: 'New paid customer',
    testMode: stripeTestMode(session),
    kind: 'payment.succeeded',
    dedupeKey: typeof session.id === 'string' ? `stripe:${session.id}` : undefined,
    ...(amountTotal != null ? { amountMinor: amountTotal, currency } : {}),
    body: `${maskEmail(email)} paid for ${planLabel}${amountTotal != null ? ` (${(amountTotal / 100).toFixed(2)} ${currency})` : ''}.`,
    level: 'info',
    fields,
    url: customerId ? `${dashboardRoot(session)}/customers/${customerId}` : undefined,
    footer: `event: checkout.session.completed`,
  }).catch(() => {})
}

async function notifySubscriptionDeleted(
  raw: Record<string, unknown>,
): Promise<void> {
  const subId = raw.id as string | undefined
  const customerId = raw.customer as string | undefined
  const meta = raw.metadata as Record<string, string> | undefined
  const planId = meta?.['plan_id']
  const cancelReason = (raw.cancellation_details as { reason?: string } | undefined)?.reason

  await notifyOperator({
    category: 'payments',
    title: 'Customer cancelled',
    testMode: stripeTestMode(raw),
    kind: 'subscription.cancelled',
    dedupeKey: subId ? `stripe:${subId}:deleted` : undefined,
    threadKey: subId ? `subscription:${subId}` : undefined,
    body: `Subscription \`${subId ?? '?'}\` ended. The team that bought it from app \`${projectName(meta)}\` has dropped to Free.`,
    level: 'warn',
    fields: [
      { label: 'Plan', value: planId ?? 'unknown' },
      { label: 'Project', value: projectName(meta) },
      { label: 'Reason', value: cancelReason ?? 'not provided' },
    ],
    url: customerId ? `${dashboardRoot(raw)}/customers/${customerId}` : undefined,
    footer: 'event: customer.subscription.deleted',
  }).catch(() => {})

  // Fingerprint so Sentry clusters one issue per plan_id rather than one per
  // subscription id. Paid-plan churn is high-signal — we want a dashboard
  // alert for every lost customer so the operator can reach out.
  reportMessage('stripe.subscription.deleted', 'warning', {
    tags: { event: 'customer.subscription.deleted', plan: planId ?? 'unknown' },
    extra: {
      subscription_id: subId,
      customer_id: customerId,
      project: projectName(meta),
      cancel_reason: cancelReason ?? null,
    },
  })
}

async function notifyPaymentFailed(
  invoice: Record<string, unknown>,
): Promise<void> {
  const invoiceId = invoice.id as string | undefined
  const customerId = invoice.customer as string | undefined
  const customerEmail = invoice.customer_email as string | undefined
  const amountDue = invoice.amount_due as number | undefined
  const currency = (invoice.currency as string | undefined)?.toUpperCase() ?? 'USD'
  const attempt = invoice.attempt_count as number | undefined
  const nextAttempt = invoice.next_payment_attempt as number | undefined

  const fields: NotifyField[] = [
    { label: 'Customer', value: maskEmail(customerEmail) },
    { label: 'Attempt', value: String(attempt ?? '?') },
  ]
  if (amountDue != null) {
    fields.push({ label: 'Amount due', value: `${(amountDue / 100).toFixed(2)} ${currency}` })
  }
  if (nextAttempt) {
    fields.push({
      label: 'Next retry',
      value: new Date(nextAttempt * 1000).toUTCString(),
    })
  }

  await notifyOperator({
    category: 'payments',
    title: 'Payment failed',
    testMode: stripeTestMode(invoice),
    kind: 'payment.failed',
    dedupeKey: invoiceId ? `stripe:${invoiceId}:failed:${attempt ?? 0}` : undefined,
    threadKey: invoiceId ? `invoice:${invoiceId}` : undefined,
    body: `${maskEmail(customerEmail)}'s card was declined. Stripe will retry; their plan keeps working until the retries run out, so nothing to do yet unless it fails again.`,
    level: 'urgent',
    fields,
    url: invoiceId ? `${dashboardRoot(invoice)}/invoices/${invoiceId}` : undefined,
    footer: 'event: invoice.payment_failed',
  }).catch(() => {})

  // Surface paid-plan payment failures as Sentry warnings — this is a
  // revenue-affecting blocker the operator must see alongside any other
  // paid-plan incident, not just in a Slack channel that can be muted.
  // Level is 'warning' on the first attempt, 'error' once Stripe has
  // retried multiple times — by then it's almost certainly real churn risk.
  const level: 'warning' | 'error' = (attempt ?? 0) >= 3 ? 'error' : 'warning'
  reportMessage('stripe.invoice.payment_failed', level, {
    tags: {
      event: 'invoice.payment_failed',
      attempt: String(attempt ?? 0),
    },
    extra: {
      invoice_id: invoiceId,
      customer_id: customerId,
      amount_due: amountDue,
      currency,
      next_attempt_at: nextAttempt ? new Date(nextAttempt * 1000).toISOString() : null,
    },
  })
}

async function notifyPaymentRecovered(
  invoice: Record<string, unknown>,
): Promise<void> {
  const customerId = invoice.customer as string | undefined
  const customerEmail = invoice.customer_email as string | undefined
  const amountPaid = invoice.amount_paid as number | undefined
  const currency = (invoice.currency as string | undefined)?.toUpperCase() ?? 'USD'

  await notifyOperator({
    category: 'payments',
    title: 'Payment recovered',
    testMode: stripeTestMode(invoice),
    kind: 'payment.recovered',
    dedupeKey: typeof invoice.id === 'string' ? `stripe:${invoice.id}:recovered` : undefined,
    threadKey: typeof invoice.id === 'string' ? `invoice:${invoice.id}` : undefined,
    ...(amountPaid != null ? { amountMinor: amountPaid, currency } : {}),
    body: `${maskEmail(customerEmail)} paid the invoice that had failed. Their plan is active again.`,
    level: 'info',
    fields: [
      { label: 'Customer', value: maskEmail(customerEmail) },
      {
        label: 'Paid',
        value: amountPaid != null ? `${(amountPaid / 100).toFixed(2)} ${currency}` : 'unknown',
      },
    ],
    url: customerId ? `${dashboardRoot(invoice)}/customers/${customerId}` : undefined,
    footer: 'event: invoice.payment_succeeded (recovery)',
  }).catch(() => {})
}

const handler = async (req: Request): Promise<Response> => {
  if (req.method !== 'POST') return new Response('method_not_allowed', { status: 405 })

  const cfg = stripeFromEnv()
  if (!cfg.webhookSecret) {
    wlog.error('missing_webhook_secret')
    return new Response('misconfigured', { status: 500 })
  }

  const sized = await withinBodyLimit(req, 'stripe')
  if (!sized) return bodyTooLarge('stripe')
  const rawBody = await sized.text()
  const ok = await verifyStripeSignature({
    rawBody,
    signatureHeader: req.headers.get('stripe-signature'),
    secret: cfg.webhookSecret,
  })
  if (!ok) {
    wlog.warn('signature_verification_failed')
    return new Response('bad_signature', { status: 400 })
  }

  let event: StripeEvent
  try {
    event = JSON.parse(rawBody) as StripeEvent
  } catch {
    return new Response('invalid_json', { status: 400 })
  }

  const db = getServiceClient()

  // Idempotency BEFORE work: 'run' means this invocation owns the event.
  let claim: Awaited<ReturnType<typeof claimEvent>>
  try {
    claim = await claimEvent(db, event)
  } catch (err) {
    wlog.error('idempotency_check_failed', {
      event_id: event.id,
      err: err instanceof Error ? err.message : String(err),
    })
    return new Response('db_error', { status: 500 })
  }
  if (claim === 'done') {
    wlog.debug('event_already_processed', { event_id: event.id, type: event.type })
    return Response.json({ ok: true, deduped: true, event_id: event.id })
  }
  if (claim === 'in_flight') {
    // Not finished, so not acknowledged: any non-2xx makes Stripe retry.
    wlog.warn('event_in_flight', { event_id: event.id, type: event.type })
    return new Response('in_flight', { status: 409 })
  }

  try {
    const ours = await isOurEvent(db, event)
    if (!ours) wlog.debug('event_not_ours', { event_id: event.id, type: event.type })
    else switch (event.type) {
      case 'customer.subscription.created':
        await upsertSubscription(db, event.data.object, event.id)
        // Note: the matching `checkout.session.completed` event also fires
        // and carries the rich payment context — we ping there, not here,
        // to avoid double-paging on every new sub.
        break
      case 'customer.subscription.updated': {
        await upsertSubscription(db, event.data.object, event.id)
        // Detect a downgrade-signal: the customer flipped on
        // `cancel_at_period_end`. Stripe doesn't fire `.deleted` until the
        // period ACTUALLY ends, which can be 30 days away — by then the
        // signal to retain them is stale. Surface it the moment they hit
        // "Cancel" in the Billing Portal.
        const obj = event.data.object as Record<string, unknown>
        const previous = (event.data as { previous_attributes?: Record<string, unknown> }).previous_attributes
        const wasNotCancelling = previous && 'cancel_at_period_end' in previous
          ? previous.cancel_at_period_end === false
          : false
        const isCancellingNow = obj.cancel_at_period_end === true
        if (wasNotCancelling && isCancellingNow) {
          await notifyOperator({
    category: 'payments',
            title: 'Cancellation scheduled',
            testMode: stripeTestMode(obj),
            kind: 'subscription.cancel_scheduled',
            dedupeKey: `stripe:${event.id}`,
            threadKey: typeof obj.id === 'string' ? `subscription:${obj.id}` : undefined,
            body: `A customer scheduled cancellation at period end. You have ~30 days to reach out.`,
            level: 'warn',
            fields: [
              { label: 'Project', value: projectName(obj.metadata as Record<string, string> | undefined) },
              { label: 'Plan', value: (obj.metadata as Record<string, string> | undefined)?.['plan_id'] ?? 'unknown' },
              { label: 'Period ends', value: typeof obj.current_period_end === 'number'
                  ? new Date((obj.current_period_end as number) * 1000).toUTCString()
                  : 'unknown' },
            ],
            url: typeof obj.customer === 'string'
              ? `${dashboardRoot(obj)}/customers/${obj.customer}`
              : undefined,
            footer: 'event: customer.subscription.updated (cancel_at_period_end → true)',
          }).catch(() => {})
        }
        break
      }
      case 'customer.subscription.deleted':
        await upsertSubscription(db, event.data.object, event.id)
        await notifySubscriptionDeleted(event.data.object)
        break
      case 'customer.subscription.paused':
      case 'customer.subscription.resumed':
        await upsertSubscription(db, event.data.object, event.id)
        break
      case 'checkout.session.completed':
        await linkCustomerOnCheckout(db, event.data.object)
        await notifyCheckoutCompleted(event.data.object)
        break
      case 'checkout.session.async_payment_failed': {
        // Async payment methods (ACH, SEPA, etc.) fail after the checkout
        // redirect succeeded — the subscription row still exists but the
        // payment never cleared. Surface to Sentry so the operator reaches
        // out before the customer even notices their account isn't active.
        const session = event.data.object
        reportMessage('stripe.checkout.async_payment_failed', 'error', {
          tags: { event: 'checkout.session.async_payment_failed' },
          extra: {
            session_id: session.id as string | undefined,
            customer_id: session.customer as string | undefined,
            amount_total: session.amount_total as number | undefined,
          },
        })
        break
      }
      case 'invoice.payment_failed':
        await markPaymentDelinquent(db, event.data.object)
        await notifyPaymentFailed(event.data.object)
        break
      case 'invoice.payment_succeeded': {
        const wasRecovery = await recoverFromDelinquent(db, event.data.object)
        // Only ping on actual recovery. Routine renewals every month don't
        // deserve a notification — they'd train the operator to ignore the
        // channel.
        if (wasRecovery) await notifyPaymentRecovered(event.data.object)
        else await recordUnknownRenewal(db, event.data.object, event.id)
        break
      }
      case 'customer.updated':
        await updateCustomerPaymentOk(
          db,
          event.data.object,
          (event.data as { previous_attributes?: Record<string, unknown> }).previous_attributes,
        )
        break
      default:
        wlog.debug('event_ignored', { type: event.type })
    }
  } catch (err) {
    // Roll back the idempotency row so Stripe's retry actually re-enters
    // this handler. Without this, the next attempt would dedup and 200.
    // If the rollback itself fails, retries get 409 until the row is stale and
    // then run the event again; page the operator in case Stripe stops first.
    const { error: rollbackErr } = await db.from('stripe_processed_events').delete().eq('event_id', event.id)
    wlog.error('event_handler_failed', {
      event_id: event.id,
      type: event.type,
      err: err instanceof Error ? err.message : String(err),
    })
    if (rollbackErr) {
      reportMessage('stripe.webhook.idempotency_rollback_failed', 'error', {
        tags: { event: event.type },
        extra: { event_id: event.id, err: rollbackErr.message },
      })
    }
    return new Response('handler_error', { status: 500 })
  }

  // Left null, a later duplicate only runs the same upserts again.
  const { error: doneErr } = await db
    .from('stripe_processed_events')
    .update({ completed_at: new Date().toISOString() })
    .eq('event_id', event.id)
  if (doneErr) wlog.warn('event_complete_mark_failed', { event_id: event.id, err: doneErr.message })

  return Response.json({ ok: true, event_id: event.id })
}

Deno.serve(answerAfterBody(withSentry('stripe-webhooks', handler)))

declare const Deno: {
  serve(handler: (req: Request) => Response | Promise<Response>): void
  env: { get(name: string): string | undefined }
}
