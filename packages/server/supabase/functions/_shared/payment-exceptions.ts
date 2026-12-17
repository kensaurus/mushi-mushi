/**
 * FILE: _shared/payment-exceptions.ts
 * PURPOSE: A payment we took and could not fulfil is recorded before the webhook answers 200.
 *
 * - recordPaymentException() writes `payment_exceptions`, then alerts #payments and Sentry once.
 *   It throws when the row cannot be written, so the webhook answers 500 and Stripe retries: a paid
 *   event is never acknowledged while it is neither fulfilled nor recorded.
 * - reportOpenPaymentExceptions() repeats the open ones once a day. The first alert is sent after the
 *   row is written, so a run killed in between leaves a row nobody heard about, and Stripe's retry
 *   finds it on record and stays quiet. This is what catches it.
 * - The row, the alert and the Sentry event carry ids and a reason code only, no personal data.
 */
import type { getServiceClient } from './db.ts'
import { notifyOperator } from './operator-notify.ts'
import { reportMessage } from './sentry.ts'

type PaymentExceptionReason =
  /** A Mushi Mushi subscription that names no team, so there is nobody to give the plan to. */
  | 'missing_owner_metadata'
  /** The price maps to no plan we know. */
  | 'unknown_plan'
  /** The team is complimentary (or gone), so a Stripe plan is never applied to it. */
  | 'team_not_on_stripe_billing'
  /** The plan is known and the team bills through Stripe, but the team is still on Free. */
  | 'plan_not_applied'
  /** A paid renewal of a subscription we hold no row for. */
  | 'unknown_subscription'

interface PaymentException {
  eventId: string
  /** The subscription id (sub_…). */
  ref: string
  reason: PaymentExceptionReason
  livemode: boolean
  /** Only when the event itself says what was paid; a list price is not what the customer paid. */
  amountMinor?: number | null
  currency?: string | null
}

const WHAT: Record<PaymentExceptionReason, string> = {
  missing_owner_metadata: 'The subscription names no team',
  unknown_plan: 'Its price matches no plan',
  team_not_on_stripe_billing: 'The team is on a complimentary plan, so the paid plan was not applied',
  plan_not_applied: 'The team is still on Free',
  unknown_subscription: 'A renewal was paid for a subscription we have no record of',
}

/**
 * A subscription on one of our prices. The Stripe account is shared, so this endpoint also receives
 * other apps' subscriptions; those are not exceptions. stripe-bootstrap.mjs stamps every price.
 */
export function isMushiSubscription(raw: Record<string, unknown>): boolean {
  if ((raw.metadata as Record<string, string> | undefined)?.source === 'mushi-mushi') return true
  const items = (raw.items as { data?: Array<{ price?: { lookup_key?: string | null; metadata?: Record<string, string> | null } | null }> } | undefined)?.data ?? []
  return items.some((i) => i.price?.metadata?.project === 'mushi-mushi' || !!i.price?.lookup_key?.startsWith('mushi:'))
}

/** Returns true when this call wrote the row; false when the problem is already on record. */
export async function recordPaymentException(
  db: ReturnType<typeof getServiceClient>,
  ex: PaymentException,
): Promise<boolean> {
  const { error } = await db.from('payment_exceptions').insert({
    app: 'mushi-mushi',
    provider: 'stripe',
    provider_event_id: ex.eventId,
    session_ref: ex.ref,
    reason: ex.reason,
    amount_minor: ex.amountMinor ?? null,
    currency: ex.currency ?? null,
    livemode: ex.livemode,
  })
  // 23505: this event, or an open row for the same subscription and reason. Already alerted.
  if (error?.code === '23505') return false
  if (error) throw new Error(`payment_exception_record_failed: ${error.message}`)

  reportMessage('stripe.payment_exception', 'error', {
    tags: { reason: ex.reason },
    extra: { ref: ex.ref, reason: ex.reason },
  })
  await notifyOperator({
    category: 'payments',
    title: 'Paid, but the plan is not on',
    testMode: !ex.livemode,
    kind: 'payment.exception',
    dedupeKey: `stripe:${ex.eventId}:exception`,
    threadKey: `subscription:${ex.ref}`,
    level: 'urgent',
    body: `${WHAT[ex.reason]}. Open the subscription in Stripe, then switch the plan on or refund it.`,
    fields: [
      { label: 'Reason', value: ex.reason },
      { label: 'Stripe', value: ex.ref },
    ],
    url: `https://dashboard.stripe.com/${ex.livemode ? '' : 'test/'}subscriptions/${ex.ref}`,
    footer: 'recorded in payment_exceptions',
  }).catch(() => {})
  return true
}

/** 00:xx UTC, 09:xx in Japan. The caller (usage-alerts) runs every hour. */
const DAILY_HOUR_UTC = 0

const age = (from: string, now: Date): string => {
  const hours = Math.max(0, Math.floor((now.getTime() - Date.parse(from)) / 3_600_000))
  return hours < 48 ? `${hours} h` : `${Math.floor(hours / 24)} days`
}

/** Once a day: the open live rows and how old they are. Says nothing at zero. Returns how many. */
export async function reportOpenPaymentExceptions(
  db: ReturnType<typeof getServiceClient>,
  now: Date,
): Promise<number> {
  if (now.getUTCHours() !== DAILY_HOUR_UTC) return 0
  const { data, error } = await db
    .from('payment_exceptions')
    .select('created_at, session_ref, reason')
    .is('resolved_at', null)
    .eq('livemode', true)
    .order('created_at', { ascending: true })
  if (error) throw new Error(`open_payment_exceptions_read_failed: ${error.message}`)
  const open = (data ?? []) as Array<{ created_at: string; session_ref: string | null; reason: string }>
  if (open.length === 0) return 0
  const oldest = open[0]
  await notifyOperator({
    category: 'payments',
    title: open.length === 1 ? '1 paid subscription still has no plan' : `${open.length} paid subscriptions still have no plan`,
    testMode: false,
    kind: 'payment.exceptions_open',
    dedupeKey: `payment-exceptions:open:${now.toISOString().slice(0, 10)}`,
    level: 'urgent',
    body: `The oldest has waited ${age(oldest.created_at, now)}. Switch the plan on or refund it, then set resolved_at on its payment_exceptions row.`,
    fields: open.slice(0, 5).map((r) => ({ label: r.session_ref ?? 'no reference', value: `${r.reason}, ${age(r.created_at, now)}` })),
    ...(oldest.session_ref ? { url: `https://dashboard.stripe.com/subscriptions/${oldest.session_ref}` } : {}),
    footer: 'payment_exceptions, daily',
  })
  return open.length
}
