/**
 * FILE: apps/admin/src/components/billing/CheckoutReturnNotice.tsx
 * PURPOSE: What happened at Stripe Checkout, said on the page the buyer lands on and kept there
 *          until they close it: a toast was gone in 3.5 seconds, and leaving checkout said nothing.
 *          Stripe sends the buyer back before its webhook lands, so a payment says what is true now
 *          and names the plan once it is on.
 */

import { Btn } from '../ui'
import { StatusBannerShell } from '../StatusBannerShell'
import type { CheckoutOutcome } from '../../lib/billingFunnel'

interface Props {
  outcome: CheckoutOutcome | null
  /** The team's plan name once a paid plan is on; null while it is still Free. */
  paidPlanName: string | null
  onClose: () => void
}

export function CheckoutReturnNotice({ outcome, paidPlanName, onClose }: Props) {
  if (!outcome) return null
  const close = (
    <Btn kind="quiet" size="sm" variant="cancel" onClick={onClose}>
      Close
    </Btn>
  )
  if (outcome === 'cancelled') {
    return (
      <StatusBannerShell
        tone="info"
        title="Checkout closed. You were not charged."
        subtitle="Your plan is the same as before."
        action={close}
      />
    )
  }
  return (
    <StatusBannerShell
      tone="info"
      title={paidPlanName ? `Payment received. Your team is on ${paidPlanName}.` : 'Payment received'}
      subtitle={paidPlanName ? 'The invoice is under Invoices below.' : 'Your plan changes here within a minute, once Stripe confirms the payment.'}
      action={close}
    />
  )
}
