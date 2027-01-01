// ============================================================
// Reward payout aggregator (cron, monthly on the 1st at 09:00 UTC).
//
// Processes all reward_payouts rows in status = 'pending':
//   1. Verifies the end_user has a completed KYC (reward_payout_accounts.kyc_status = 'complete').
//   2. Checks anti-fraud flags on the end_user.
//   3. Calls Stripe Transfers API to move funds to the Connect Express account.
//   4. Updates reward_payouts.status to 'paid' or 'failed'.
//
// Idempotent via reward_payouts.idempotency_key (Stripe-level + DB UNIQUE).
//
// Schedule (configured in Supabase dashboard cron):
//   0 9 1 * * → runs at 09:00 UTC on the 1st of every month.
//
// Gated by pricing_plans.feature_flags.rewards_monetary.
// ============================================================

import { getServiceClient } from '../_shared/db.ts'
import { log } from '../_shared/logger.ts'
import { errorForLog } from '../_shared/log-error.ts'
import { withSentry } from '../_shared/sentry.ts'
import { requireServiceRoleAuth } from '../_shared/auth.ts'
import {
  stripeFromEnv,
  retrieveConnectAccount,
  createConnectTransfer,
} from '../_shared/stripe.ts'

declare const Deno: { serve: (handler: (req: Request) => Promise<Response>) => void }

const plog = log.child('reward-payout-aggregator')

// How many payouts to process per run (safety cap)
const BATCH_SIZE = 100

/**
 * withheld_reason set by claim_reward_payout (migration 20261216231000) when a
 * payout would exceed its organization's monthly cap. Only this withhold is
 * retried on later runs; an anti-fraud withhold waits for a person.
 */
const BUDGET_WITHHELD_REASON = 'monthly_budget_cap_exceeded'

/** Answer of claim_reward_payout. */
interface PayoutClaim {
  claimed: boolean
  withheld?: boolean
  reason?: string
  pct_used?: number | null
}

interface PendingPayout {
  id: string
  end_user_id: string
  organization_id: string
  amount_usd: number
  currency: string
  tier_slug: string | null
  idempotency_key: string | null
  reward_payout_accounts: {
    stripe_connect_account_id: string
    kyc_status: string
  } | null
  end_users: {
    anti_fraud_flags: string[]
  } | null
}

async function runAggregator(): Promise<{
  processed: number
  paid: number
  failed: number
  withheld: number
  skipped: number
}> {
  const db = getServiceClient()
  const cfg = stripeFromEnv()

  const stats = { processed: 0, paid: 0, failed: 0, withheld: 0, skipped: 0 }

  // Fetch pending payouts with their account + fraud info
  const { data: payouts, error } = await db
    .from('reward_payouts')
    .select(`
      id,
      end_user_id,
      organization_id,
      amount_usd,
      currency,
      tier_slug,
      idempotency_key,
      reward_payout_accounts (
        stripe_connect_account_id,
        kyc_status
      ),
      end_users (
        anti_fraud_flags
      )
    `)
    // Pending payouts, and payouts withheld only for the monthly budget: those
    // are paid on a later run once the budget allows (claim_reward_payout
    // decides), instead of staying withheld for ever.
    .or(`status.eq.pending,and(status.eq.withheld,withheld_reason.eq.${BUDGET_WITHHELD_REASON})`)
    .order('requested_at', { ascending: true })
    .limit(BATCH_SIZE) as { data: PendingPayout[] | null; error: unknown }

  if (error) {
    plog.error('fetch_pending_failed', { error: errorForLog(error) })
    return stats
  }

  for (const payout of payouts ?? []) {
    stats.processed++

    // Anti-fraud gate: withheld if flagged
    const fraudFlags = payout.end_users?.anti_fraud_flags ?? []
    if (fraudFlags.length > 0) {
      await db.from('reward_payouts').update({
        status: 'withheld',
        withheld_reason: `anti_fraud_flags: ${fraudFlags.join(', ')}`,
      }).eq('id', payout.id)
      stats.withheld++
      plog.warn('payout_withheld', { payoutId: payout.id, flags: fraudFlags })
      continue
    }

    // KYC gate: must be complete
    const account = payout.reward_payout_accounts
    if (!account || account.kyc_status !== 'complete') {
      stats.skipped++
      plog.info('payout_skipped_kyc', { payoutId: payout.id, kycStatus: account?.kyc_status ?? 'not_started' })
      continue
    }

    // Verify Stripe account is still payouts-enabled
    let stripeAccount
    try {
      stripeAccount = await retrieveConnectAccount(cfg, account.stripe_connect_account_id)
    } catch (err) {
      plog.warn('stripe_account_retrieve_failed', { payoutId: payout.id, error: errorForLog(err) })
      stats.skipped++
      continue
    }

    if (!stripeAccount.payouts_enabled) {
      stats.skipped++
      plog.info('payout_skipped_payouts_disabled', { payoutId: payout.id, accountId: account.stripe_connect_account_id })
      continue
    }

    // P3: the monthly budget check and the claim (status -> processing) are one
    // transaction under a per-organization lock, so two runs cannot both pass
    // the same headroom or pay the same row. Until 2026-12-14 a failed budget
    // read came back as null and the payout went ahead: any error, or an
    // answer that is not a claim, now pays nothing and leaves the payout as it
    // was for the next run.
    const { data: claim, error: claimErr } = await db.rpc('claim_reward_payout', {
      p_payout_id: payout.id,
    }) as { data: PayoutClaim | null; error: { message: string } | null }

    if (claimErr || !claim) {
      plog.error('payout_claim_failed', { payoutId: payout.id, error: errorForLog(claimErr ?? 'no answer') })
      stats.skipped++
      continue
    }
    if (claim.withheld) {
      plog.warn('payout_budget_cap_exceeded', {
        payoutId: payout.id,
        amountUsd: payout.amount_usd,
        pctUsed: claim.pct_used ?? null,
      })
      stats.withheld++
      continue
    }
    if (claim.claimed !== true) {
      plog.info('payout_not_claimable', { payoutId: payout.id, reason: claim.reason ?? 'unknown' })
      stats.skipped++
      continue
    }

    // Build idempotency key (stable across retries)
    const idempotencyKey = payout.idempotency_key ?? `mushi-payout-${payout.id}`
    const amountCents = Math.round(payout.amount_usd * 100)

    try {
      const transfer = await createConnectTransfer(cfg, {
        amountCents,
        currency: payout.currency,
        destination: account.stripe_connect_account_id,
        idempotencyKey,
        metadata: {
          mushi_payout_id: payout.id,
          mushi_end_user_id: payout.end_user_id,
          mushi_org_id: payout.organization_id,
          tier_slug: payout.tier_slug ?? '',
        },
      })

      const { error: paidErr } = await db.from('reward_payouts').update({
        status: 'paid',
        stripe_transfer_id: transfer.id,
        paid_at: new Date().toISOString(),
        idempotency_key: idempotencyKey,
      }).eq('id', payout.id)
      // The money moved; the row stays 'processing' (never picked again, so
      // never paid twice). Page with the transfer id so it can be recorded.
      if (paidErr) plog.error('payout_paid_record_failed', { payoutId: payout.id, transferId: transfer.id, error: errorForLog(paidErr) })

      stats.paid++
      plog.info('payout_paid', { payoutId: payout.id, transferId: transfer.id, amountCents })
    } catch (err) {
      const errMsg = String(err)
      const { error: failedErr } = await db.from('reward_payouts').update({
        status: 'failed',
        stripe_failure_code: errMsg.slice(0, 256),
        idempotency_key: idempotencyKey,
      }).eq('id', payout.id)
      if (failedErr) plog.error('payout_failed_record_failed', { payoutId: payout.id, error: errorForLog(failedErr) })

      stats.failed++
      plog.error('payout_failed', { payoutId: payout.id, error: errMsg })
    }
  }

  return stats
}

Deno.serve(withSentry(async (req: Request) => {
  const authError = requireServiceRoleAuth(req)
  if (authError) return authError

  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ ok: false, error: 'POST only' }), { status: 405 })
  }

  plog.info('run_start')
  const stats = await runAggregator()
  plog.info('run_complete', stats)

  return new Response(JSON.stringify({ ok: true, data: stats }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}))
