// ============================================================
// tremendous-redemption-worker — Mushi Bounties gift-card cron.
//
// Runs every minute via pg_cron. For each `tremendous_orders` row
// with status='pending':
//   1. Calls Tremendous POST /v2/orders to create the order.
//   2. Updates tremendous_orders with status='processing' + external_id.
//   3. Marks the linked tester_redemptions row as 'processing'.
//
// Completed/failed orders are resolved by the Tremendous webhook
// receiver at POST /v1/webhooks/tremendous in the main API.
//
// A failed POST is retried with backoff; a non-retryable 4xx, or the 10th
// failure, gives up: the order goes 'failed' and the redemption 'withheld'
// for ops, with no automatic refund (_shared/tremendous-retry.ts).
//
// Idempotent (security pass 2026-12-14): before the POST a run claims the
// order (status 'pending' → 'sending' in one conditional UPDATE), so two runs
// never send the same order. Every POST carries the order's own idempotency
// key (`mushi-bounties:<order id>`), which never changes, so a re-send of an
// order Tremendous already has returns that order instead of paying twice.
// An order a crashed run left in 'sending' is claimed again after
// SENDING_STALE_AFTER_MS and re-sent under the same key.
//
// Schedule: every minute → * * * * *
// Auth: requireServiceRoleAuth (only pg_cron may call this)
// ============================================================

import { giftCardBudget, redemptionsOpen } from '../_shared/tester-marketplace-helpers.ts'
import { getServiceClient } from '../_shared/db.ts'
import { log } from '../_shared/logger.ts'
import { withSentry } from '../_shared/sentry.ts'
import { requireServiceRoleAuth } from '../_shared/auth.ts'
import { minimalTremendousPayload, scrubEmails } from '../_shared/tremendous-payload.ts'
import { attemptsSoFar, isRetryDue, onTremendousFailure } from '../_shared/tremendous-retry.ts'
import { accountState } from '../_shared/account-ban.ts'

declare const Deno: {
  serve: (handler: (req: Request) => Promise<Response>) => void
  env: { get(name: string): string | undefined }
}

const wlog = log.child('tremendous-redemption-worker')
const BATCH_SIZE = 50
/**
 * A claimed order still in 'sending' after this long belongs to a run that
 * died (the POST times out after 30 s, an edge run ends within minutes): the
 * next run claims it again and re-sends it under the same idempotency key.
 */
const SENDING_STALE_AFTER_MS = 15 * 60_000
const ORDER_COLUMNS = `
  id,
  tester_id,
  redemption_id,
  status,
  amount_usd,
  sku,
  external_id,
  raw_payload,
  last_synced_at,
  mushi_testers ( auth_user_id, display_name )
`

/** The idempotency key Tremendous dedupes on: one per order row, never changed. */
function tremendousIdempotencyKey(orderId: string): string {
  return `mushi-bounties:${orderId}`
}

interface PendingOrder {
  id: string
  status: string
  tester_id: string
  redemption_id: string
  amount_usd: number
  sku: string
  external_id: string | null
  raw_payload: unknown
  last_synced_at: string | null
  mushi_testers: {
    auth_user_id: string
    display_name: string | null
  } | null
}

interface TremendousOrderPayload {
  external_id: string
  payment: { funding_source_id: string }
  rewards: Array<{
    value: { denomination: number; currency_code: string }
    delivery: { method: 'EMAIL'; email: string }
    products: [string]
  }>
}

async function callTremendous(
  baseUrl: string,
  path: string,
  method: 'GET' | 'POST',
  body?: unknown,
): Promise<{ ok: boolean; data?: unknown; error?: string; status: number | null }> {
  const apiKey = Deno.env.get('TREMENDOUS_API_KEY')
  // Not a Tremendous answer: retryable once the operator sets the key.
  if (!apiKey) return { ok: false, error: 'TREMENDOUS_API_KEY not set', status: null }

  const url = `${baseUrl}${path}`

  let res: Response
  try {
    res = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30_000),
    })
  } catch (err) {
    return { ok: false, error: `Tremendous network error: ${String(err)}`, status: null }
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => res.statusText)
    return { ok: false, error: `Tremendous ${res.status}: ${errText}`, status: res.status }
  }

  const data = await res.json().catch(() => null)
  return { ok: true, data, status: res.status }
}


Deno.serve(
  withSentry(async (req: Request) => {
    const authError = requireServiceRoleAuth(req)
    if (authError) return authError

    const db = getServiceClient()

    // Points are not spendable yet: send no order, pending ones wait.
    if (!(await redemptionsOpen(db))) {
      return new Response(JSON.stringify({ ok: true, skipped: 'redemptions_closed' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    // Pull the configured funding source.
    const { data: runtimeCfg } = await db
      .from('mushi_runtime_config')
      .select('value')
      .eq('key', 'tremendous_funding_source_id')
      .single()

    const fundingSourceId = (runtimeCfg?.value as string | null) ?? ''
    const SENTINEL_FUNDING_SOURCE = 'REPLACE_WITH_YOUR_TREMENDOUS_FUNDING_SOURCE_ID'
    // Tremendous funding source IDs look like `FUND_xxx` or a UUID — reject
    // the seed sentinel explicitly so an un-configured install fails fast
    // with 503 instead of silently calling Tremendous with garbage.
    if (!fundingSourceId || fundingSourceId === SENTINEL_FUNDING_SOURCE) {
      wlog.error('tremendous_funding_source_id is not configured', {
        is_sentinel: fundingSourceId === SENTINEL_FUNDING_SOURCE,
      })
      return new Response(JSON.stringify({ error: 'funding_source_not_configured' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    // No default host. Defaulting to the sandbox would accept real
    // redemptions and never pay them; defaulting to production would spend
    // real money from a test deploy. The operator sets it explicitly:
    // https://testflight.tremendous.com/api/v2 or https://www.tremendous.com/api/v2.
    const tremendousApiUrl = Deno.env.get('TREMENDOUS_API_URL')
    if (!tremendousApiUrl) {
      wlog.error('TREMENDOUS_API_URL is not set')
      return new Response(JSON.stringify({ error: 'tremendous_api_url_not_configured' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    // Orders waiting to be sent, and orders a crashed run left claimed. An
    // approved order keeps its external_id, so pending is the only signal.
    // Least recently tried first, so orders in backoff don't starve new ones.
    const staleBefore = new Date(Date.now() - SENDING_STALE_AFTER_MS).toISOString()
    const [pendingRes, staleRes] = await Promise.all([
      db.from('tremendous_orders').select(ORDER_COLUMNS)
        .eq('status', 'pending')
        .order('last_synced_at', { ascending: true })
        .limit(BATCH_SIZE),
      db.from('tremendous_orders').select(ORDER_COLUMNS)
        .eq('status', 'sending')
        .lt('last_synced_at', staleBefore)
        .order('last_synced_at', { ascending: true })
        .limit(BATCH_SIZE),
    ])
    const fetchErr = pendingRes.error ?? staleRes.error
    const byId = new Map<string, PendingOrder>()
    for (const o of [...(staleRes.data ?? []), ...(pendingRes.data ?? [])] as unknown as PendingOrder[]) byId.set(o.id, o)
    const orders = [...byId.values()]

    if (fetchErr) {
      wlog.error('Failed to fetch pending orders', { error: fetchErr.message })
      return new Response(JSON.stringify({ error: fetchErr.message }), { status: 500, headers: { 'Content-Type': 'application/json' } })
    }

    let processed = 0
    let failed = 0
    let gaveUp = 0
    const now = Date.now()

    for (const order of orders) {
      const previousAttempts = attemptsSoFar(order.raw_payload)
      if (!isRetryDue(previousAttempts, order.last_synced_at, now)) continue

      const tester = order.mushi_testers
      if (!tester) {
        wlog.warn('Order has no tester row', { orderId: order.id })
        continue
      }

      // Claim the order in one conditional UPDATE. No row back means another
      // run claimed it first: that run sends it, this one moves on.
      const claimedAt = new Date().toISOString()
      const claim = order.status === 'sending'
        ? db.from('tremendous_orders').update({ last_synced_at: claimedAt })
          .eq('id', order.id).eq('status', 'sending').lt('last_synced_at', staleBefore)
        : db.from('tremendous_orders').update({ status: 'sending', last_synced_at: claimedAt })
          .eq('id', order.id).eq('status', 'pending')
      const { data: claimed, error: claimErr } = await claim.select('id')
      if (claimErr) {
        wlog.error('Could not claim order', { orderId: order.id, error: claimErr.message })
        failed++
        continue
      }
      if (!claimed || claimed.length === 0) continue

      // A banned sign-in is never paid (its token can outlive the ban by an hour). Read fresh.
      const account = await accountState(db, tester.auth_user_id)
      if (account.state === 'banned') {
        wlog.warn('Order for a banned account withheld', { orderId: order.id, testerId: order.tester_id })
        await db
          .from('tremendous_orders')
          .update({ status: 'failed', raw_payload: { error: 'account_banned' }, last_synced_at: new Date().toISOString() })
          .eq('id', order.id)
        await db
          .from('tester_redemptions')
          .update({ status: 'withheld', failure_reason: 'account_banned', withheld_reason: 'account_banned' })
          .eq('id', order.redemption_id)
        failed++
        continue
      }
      // No budget, no gift card, checked again when paying (ADR 0146): a budget set to 0 after the
      // order, or an app that can no longer be told, withholds it. A budget that cannot be read now
      // leaves it for the next run.
      const budget = await giftCardBudget(db, order.tester_id, 0)
      if (!budget.ok && budget.code === 'budget_unavailable') {
        await db.from('tremendous_orders').update({ status: 'pending' }).eq('id', order.id).eq('status', 'sending')
        failed++
        continue
      }
      if (!budget.ok) {
        wlog.warn('Order withheld: no gift-card budget', { orderId: order.id, code: budget.code })
        await db
          .from('tremendous_orders')
          .update({ status: 'failed', raw_payload: { error: budget.code }, last_synced_at: new Date().toISOString() })
          .eq('id', order.id)
        await db
          .from('tester_redemptions')
          .update({ status: 'withheld', failure_reason: budget.code, withheld_reason: budget.code })
          .eq('id', order.redemption_id)
        failed++
        continue
      }
      const email = account.state === 'ok' ? account.email : null
      if (!email) {
        wlog.warn('Cannot resolve tester email', { orderId: order.id, testerId: order.tester_id })
        await db
          .from('tremendous_orders')
          .update({ status: 'failed', raw_payload: { error: 'email_not_found' }, last_synced_at: new Date().toISOString() })
          .eq('id', order.id)
        // Withheld, not failed: ops sees it in the withheld queue and either
        // re-sends once the email is fixed or refunds (no automatic refund).
        await db
          .from('tester_redemptions')
          .update({ status: 'withheld', failure_reason: 'tester_email_not_found', withheld_reason: 'gift_card_order_failed' })
          .eq('id', order.redemption_id)
        failed++
        continue
      }

      const payload: TremendousOrderPayload = {
        external_id: tremendousIdempotencyKey(order.id),
        payment: { funding_source_id: fundingSourceId },
        rewards: [
          {
            value: { denomination: order.amount_usd, currency_code: 'USD' },
            delivery: { method: 'EMAIL', email },
            products: [order.sku],
          },
        ],
      }

      const result = await callTremendous(tremendousApiUrl, '/orders', 'POST', payload)

      if (result.ok) {
        const extData = result.data as Record<string, unknown>
        const extOrder = (extData?.order as Record<string, unknown>) ?? {}
        // A missing id in the answer never erases the one already stored.
        const extId = (extOrder?.id as string | undefined) ?? order.external_id ?? null

        const { error: orderErr } = await db
          .from('tremendous_orders')
          .update({
            status: 'processing',
            external_id: extId,
            // Ids, status and amounts only: the response echoes the
            // recipient's email and the gift card's redeem link.
            raw_payload: minimalTremendousPayload(extData),
            last_synced_at: new Date().toISOString(),
          })
          .eq('id', order.id)

        const { error: redemptionErr } = await db
          .from('tester_redemptions')
          .update({ status: 'processing', tremendous_order_id: extId })
          .eq('id', order.redemption_id)

        // The order stays 'sending' if this write failed: a later run
        // re-sends it under the same key and Tremendous returns this order.
        if (orderErr || redemptionErr) {
          wlog.error('Order sent but its status was not saved', {
            orderId: order.id,
            externalId: extId,
            error: (orderErr ?? redemptionErr)?.message,
          })
        }

        wlog.info('Order sent to Tremendous', { orderId: order.id, externalId: extId })
        processed++
      } else {
        // The error body can echo the request, recipient email included.
        const lastError = scrubEmails(result.error ?? 'unknown error')
        wlog.error('Tremendous order failed', { orderId: order.id, error: lastError })

        const outcome = onTremendousFailure(result.status, previousAttempts)

        if (outcome.giveUp) {
          // A non-retryable 4xx or the last attempt: stop re-POSTing. The
          // redemption goes to the withheld queue with the reason; points
          // are not refunded automatically (owner decision 2026-10-10).
          await db
            .from('tremendous_orders')
            .update({
              status: 'failed',
              raw_payload: { last_error: lastError, attempts: outcome.attempts, gave_up: outcome.reason },
              last_synced_at: new Date().toISOString(),
            })
            .eq('id', order.id)
          await db
            .from('tester_redemptions')
            .update({ status: 'withheld', failure_reason: outcome.reason, withheld_reason: 'gift_card_order_failed' })
            .eq('id', order.redemption_id)
          wlog.error('Tremendous order given up; redemption withheld for review', {
            orderId: order.id,
            attempts: outcome.attempts,
            reason: outcome.reason,
          })
          gaveUp++
        } else {
          // Retryable (5xx, 429, network): stays pending, retried after a backoff.
          await db
            .from('tremendous_orders')
            .update({
              status: 'pending',
              raw_payload: { last_error: lastError, attempts: outcome.attempts },
              last_synced_at: new Date().toISOString(),
            })
            .eq('id', order.id)
        }

        failed++
      }
    }

    wlog.info('Tremendous redemption worker run complete', { processed, failed, gaveUp, total: orders.length })

    return new Response(
      JSON.stringify({ ok: true, processed, failed, gave_up: gaveUp }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )
  }),
)
