/**
 * FILE: apps/admin/src/pages/PayoutSetupReturnPage.tsx
 * PURPOSE: Public `/rewards/payout/complete` and `/rewards/payout/onboard`: where Stripe Connect
 *          sends an app's end user back after payout setup, or when the setup link ran out
 *          (lib/payoutSetupReturn.ts). Not auth-gated and without console chrome, like
 *          ReporterEmailLinkPage: the person here uses someone else's app.
 */

import { PAYOUT_SETUP_COPY, type PayoutSetupState } from '../lib/payoutSetupReturn'

export function PayoutSetupReturnPage({ state }: { state: PayoutSetupState }) {
  const copy = PAYOUT_SETUP_COPY[state]
  return (
    <div className="min-h-screen flex items-center justify-center bg-surface-root p-4">
      <main className="w-full max-w-sm rounded-lg border border-edge-subtle bg-surface p-6 space-y-3" data-testid={`payout-setup-${state}`}>
        <h1 className="text-lg font-semibold text-fg">{copy.title}</h1>
        <p className="text-sm text-fg-secondary" role="status">
          {copy.body}
        </p>
      </main>
    </div>
  )
}
