// ============================================================
// reward-webhooks.ts
//
// HMAC-signed delivery of reward events to host-registered
// webhook endpoints (reward_webhooks table).
//
// Each delivery:
//   - Signs the body with HMAC-SHA256 of the raw secret
//     (same "Stripe-style" format as plugin-dispatch).
//   - Posts with a 8-second timeout.
//   - Updates last_delivered_at + last_status on the row.
//   - Does NOT retry inline — the existing plugin-dispatch-retry
//     cron handles retries for failed deliveries logged here.
// ============================================================

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { log } from './logger.ts'
import { errorForLog } from './log-error.ts'
import { publicFetch } from './safe-fetch.ts'

const wlog = log.child('reward-webhooks')
const TIMEOUT_MS = 8_000
/** Only the status matters; the body is read (and dropped) up to this size. */
const RESPONSE_MAX_BYTES = 4_096

export type RewardEventName =
  | 'reward.points_awarded'
  | 'reward.tier_changed'
  | 'reward.payout_requested'
  | 'reward.payout_paid'
  | 'reward.quest_completed'

export interface RewardEventPayload {
  event: RewardEventName
  end_user_id: string
  occurred_at: string
  [key: string]: unknown
}

async function sha256Hmac(secret: string, body: string): Promise<string> {
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(body))
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

/** Loads the raw webhook secret (Workstream D2 — Vault-backed).
 *
 *  The `reward_webhooks.vault_secret_id` column holds a Vault reference to the
 *  raw HMAC signing secret (the value shown once at creation, API-key style).
 *  We dereference it server-side via the `vault_get_secret` RPC and never
 *  return it to clients. `secret_hash` is retained only for display/equality.
 *
 *  Backward-compat: if a webhook predates the vault column, fall back to the
 *  legacy per-id env var so existing deliveries keep signing.
 */
async function loadWebhookSecret(
  db: SupabaseClient,
  webhookId: string,
): Promise<string | null> {
  const { data: row, error } = await db
    .from('reward_webhooks')
    .select('vault_secret_id')
    .eq('id', webhookId)
    .maybeSingle()

  if (!error && row?.vault_secret_id) {
    const { data: secret, error: vaultErr } = await db.rpc('vault_get_secret', {
      secret_id: row.vault_secret_id as string,
    })
    if (vaultErr) {
      wlog.warn('vault_get_secret failed for reward webhook', { webhookId, error: errorForLog(vaultErr) })
    } else if (typeof secret === 'string' && secret.length > 0) {
      return secret
    }
  }

  // Legacy fallback: MUSHI_REWARD_WEBHOOK_SECRET_<uppercased-id-no-dashes>.
  const envKey = `MUSHI_REWARD_WEBHOOK_SECRET_${webhookId.replace(/-/g, '').toUpperCase()}`
  return Deno.env.get(envKey) ?? null
}

/** What one endpoint answered. `status` 0 means no HTTP response (timeout, DNS, TLS). */
export interface RewardWebhookDelivery {
  webhookId: string
  url: string
  status: number
  /** Set when the delivery was not attempted. */
  skipped?: 'no_secret'
}

/**
 * Deliver one event to every matching enabled webhook of the organization.
 * Resolves with one entry per endpoint so callers that need the outcome (the
 * console's "Send test event") can report it; fire-and-forget callers ignore it.
 */
export async function dispatchRewardWebhook(
  db: SupabaseClient,
  organizationId: string,
  payload: RewardEventPayload,
): Promise<RewardWebhookDelivery[]> {
  const { data: rows, error } = await db
    .from('reward_webhooks')
    .select('id, url, events')
    .eq('organization_id', organizationId)
    .eq('enabled', true)

  if (error) {
    wlog.warn('load_webhooks_failed', { organizationId, error: errorForLog(error) })
    return []
  }

  if (!rows?.length) return []

  const matching = (rows as Array<{ id: string; url: string; events: string[] }>).filter(
    (r) => r.events.length === 0 || r.events.includes('*') || r.events.includes(payload.event),
  )

  const settled = await Promise.allSettled(matching.map((w) => deliverOne(db, w, payload)))
  return settled.map((r, i) =>
    r.status === 'fulfilled'
      ? r.value
      : { webhookId: matching[i]!.id, url: matching[i]!.url, status: 0 },
  )
}

async function deliverOne(
  db: SupabaseClient,
  webhook: { id: string; url: string },
  payload: RewardEventPayload,
): Promise<RewardWebhookDelivery> {
  const body = JSON.stringify({ ...payload, webhookId: webhook.id })
  const secret = await loadWebhookSecret(db, webhook.id)
  if (!secret) {
    wlog.warn('delivery_skipped_no_secret', { webhookId: webhook.id, url: webhook.url })
    return { webhookId: webhook.id, url: webhook.url, status: 0, skipped: 'no_secret' }
  }
  const signature = `sha256=${await sha256Hmac(secret, body)}`

  let status = 0
  // publicFetch: https only, no private, loopback or metadata host (checked
  // again after DNS), no redirects for a POST. A plain fetch followed
  // redirects and reached any host the URL named (security pass 2026-12-14).
  try {
    const res = await publicFetch(webhook.url, {
      timeoutMs: TIMEOUT_MS,
      maxBytes: RESPONSE_MAX_BYTES,
      jsonPost: {
        body,
        headers: { 'X-Mushi-Signature': signature, 'X-Mushi-Event': payload.event, 'X-Mushi-Delivery': crypto.randomUUID() },
      },
    })
    status = res.status
  } catch (err) {
    wlog.warn('delivery_failed', { webhookId: webhook.id, url: webhook.url, error: errorForLog(err) })
    status = 0
  }

  await db
    .from('reward_webhooks')
    .update({
      last_delivered_at: new Date().toISOString(),
      last_status: status,
      updated_at: new Date().toISOString(),
    })
    .eq('id', webhook.id)
  return { webhookId: webhook.id, url: webhook.url, status }
}
