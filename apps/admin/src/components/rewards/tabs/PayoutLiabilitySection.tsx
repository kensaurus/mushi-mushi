/**
 * FILE: apps/admin/src/components/rewards/tabs/PayoutLiabilitySection.tsx
 * PURPOSE: The payout ledger on the Rewards Settings tab.
 */

import { usePageData } from '../../../lib/usePageData'
import { useEntitlements } from '../../../lib/useEntitlements'
import { Section, Badge, EmptyState, ErrorAlert, RelativeTime } from '../../ui'
import { TableSkeleton } from '../../skeletons/TableSkeleton'
import { HelpNote } from '../../ui/HelpNote'
import { CHIP_TONE, chipToneKeyOf } from '../../../lib/chipTone'

interface PayoutRow {
  id: string
  amount_usd: number
  currency: string
  status: string
  tier_slug: string | null
  requested_at: string
  paid_at: string | null
  end_user_id: string
}

const PAYOUT_BADGE: Record<string, string> = {
  paid:       CHIP_TONE.ok,
  pending:    CHIP_TONE.warn,
  processing: CHIP_TONE.info,
  failed:     CHIP_TONE.danger,
  withheld:   'bg-surface-overlay text-fg-secondary',
  cancelled:  'bg-surface-overlay text-fg-secondary',
}

export function PayoutLiabilitySection() {
  const { has } = useEntitlements()
  const { data: payouts, loading, error, reload } = usePageData<PayoutRow[]>('/v1/admin/rewards/payouts')
  if (!has('rewards_monetary')) return null
  if (loading) return <TableSkeleton rows={3} />
  if (error) {
    return (
      <Section title="Payout ledger" icon={<IconBilling />}>
        <ErrorAlert message={error} onRetry={reload} />
      </Section>
    )
  }

  return (
    <Section title="Payout ledger" icon={<IconBilling />}>
      {/* The KYC rule before money moves stays on screen (text walls round 3, regression fix). */}
      <div className="mb-3 flex flex-wrap items-center gap-1 text-xs text-fg-secondary">
        <span>KYC must be complete and anti-fraud flags clear before any payout.</span>
        <HelpNote>Monetary payouts via Stripe Connect Express. The payout run is set for the 1st of each month. It is not switched on in the hosted service.</HelpNote>
      </div>
      {(payouts ?? []).length === 0 ? (
        <EmptyState
          title="No payouts yet"
          description="Payouts are enqueued when a user reaches a tier with monetary_reward_usd configured."
        />
      ) : (
        <div className="divide-y divide-edge-subtle text-xs">
          {(payouts ?? []).map((p) => (
            <div key={p.id} className="flex items-center justify-between py-2.5">
              <div>
                <span className="font-medium text-fg">${Number(p.amount_usd).toFixed(2)} {p.currency.toUpperCase()}</span>
                {p.tier_slug && <span className="text-fg-secondary ml-2 capitalize">{p.tier_slug}</span>}
                <div className="text-xs text-fg-secondary mt-0.5">
                  <RelativeTime value={p.requested_at} />
                  {p.paid_at && <> → paid <RelativeTime value={p.paid_at} /></>}
                </div>
              </div>
              <Badge tone={chipToneKeyOf(PAYOUT_BADGE[p.status])}>
                {p.status}
              </Badge>
            </div>
          ))}
        </div>
      )}
    </Section>
  )
}

function IconBilling(p: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className={p.className ?? 'h-3.5 w-3.5'} aria-hidden>
      <rect x="1" y="3" width="14" height="10" rx="1.5" />
      <path d="M1 6h14" />
    </svg>
  )
}
