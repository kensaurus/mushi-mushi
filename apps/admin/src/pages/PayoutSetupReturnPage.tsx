/**
 * FILE: apps/admin/src/pages/PayoutSetupReturnPage.tsx
 * PURPOSE: Public `/rewards/payout/complete` and `/rewards/payout/onboard`: where Stripe Connect
 *          sends an app's end user back after payout setup, or when the setup link ran out
 *          (lib/payoutSetupReturn.ts). Not auth-gated and without console chrome, like
 *          ReporterEmailLinkPage: the person here uses someone else's app.
 */

import { EntryPage } from '../components/entry/EntryPage'
import { PAYOUT_SETUP_COPY, type PayoutSetupState } from '../lib/payoutSetupReturn'

export function PayoutSetupReturnPage({ state }: { state: PayoutSetupState }) {
  const copy = PAYOUT_SETUP_COPY[state]
  return <EntryPage brand={false} announce="status" title={copy.title} lead={copy.body} data-testid={`payout-setup-${state}`} />
}
