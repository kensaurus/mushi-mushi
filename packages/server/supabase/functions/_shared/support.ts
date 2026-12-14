/**
 * FILE: _shared/support.ts
 * PURPOSE: Single source of truth for the support contact address used in:
 *   - Stripe Checkout `custom_text`
 *   - Stripe Billing Portal headline
 *   - The /v1/support/contact endpoint's reply-to header
 *   - The admin BillingPage "Need help?" panel (via /v1/admin/support/info)
 *   - The API's discovery contact, lifecycle email reply-to, the Enterprise
 *     sales contact (billing-rules.ts) and the public diagram page's report link
 *
 * NOTE: There is no real `*@mushimushi.dev` mailbox — that domain is used
 * for branding/URLs only. The default below is the maintainer's actual
 * inbox. Self-hosters should override with the SUPPORT_EMAIL env var so
 * their tenants don't email the upstream maintainer; we keep a real
 * fallback rather than a placeholder so a forgotten env var still routes
 * mail somewhere a human reads.
 */

const DEFAULT_SUPPORT_EMAIL = 'kensaurus@gmail.com'
const DEFAULT_SUPPORT_URL = 'https://kensaur.us/mushi-mushi/docs'

/** An env value, or '' where there is no Deno (Node tests import modules that read these). */
function envValue(name: string): string {
  return (typeof Deno !== 'undefined' ? Deno.env.get(name) ?? '' : '').trim()
}

export const SUPPORT_EMAIL = envValue('SUPPORT_EMAIL') || DEFAULT_SUPPORT_EMAIL

export const SUPPORT_URL = envValue('SUPPORT_URL') || DEFAULT_SUPPORT_URL

declare const Deno: { env: { get(name: string): string | undefined } }
