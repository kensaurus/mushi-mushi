/**
 * FILE: apps/admin/src/components/billing/SellerNote.tsx
 * PURPOSE: Who a buyer is paying, and the rules, beside every place a plan is chosen or paid for
 *          (paid-screen rule, docs/DESIGN-SYSTEM.md). Every fact here is already published in the
 *          docs' legal pages; write no new terms in this file. The name is the English one: the
 *          registered full-width form draws spaced out in an English font and stays on the
 *          Japanese disclosure page (design-system/english-ui-letters.test.ts).
 *          Cloud only: a self-hosted console is run by someone else, who is not selling our plans.
 */

import { isCloudMode } from '../../lib/env'
import { SUPPORT_EMAIL } from '../../lib/supportContact'

const LEGAL = 'https://kensaur.us/mushi-mushi/docs/legal'

// The company-wide kensaur.us/tokushoho/ page does not list Mushi Mushi; this one is ours.
const LINKS: ReadonlyArray<{ label: string; href: string; lang?: string }> = [
  { label: 'Terms', href: `${LEGAL}/terms` },
  { label: 'Renewal and refunds', href: `${LEGAL}/terms#8-paid-plans-and-billing` },
  { label: 'Privacy', href: `${LEGAL}/privacy` },
  { label: '特定商取引法に基づく表記', href: `${LEGAL}/tokushoho`, lang: 'ja' },
]

export function SellerNote() {
  if (!isCloudMode()) return null
  return (
    <div className="space-y-1 border-t border-edge-subtle pt-2 text-xs text-fg-secondary" data-testid="seller-note">
      <p>
        Sold by Kensaurus LLC, Japan. Card payments are handled by Stripe.
      </p>
      <p className="flex flex-wrap gap-x-3 gap-y-1">
        {LINKS.map((l) => (
          <a key={l.label} href={l.href} lang={l.lang} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-fg">
            {l.label}
          </a>
        ))}
        <a href={`mailto:${SUPPORT_EMAIL}`} className="underline underline-offset-2 hover:text-fg">
          {SUPPORT_EMAIL}
        </a>
      </p>
    </div>
  )
}
