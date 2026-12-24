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
 * On Mushi Mushi Cloud that is the product inbox (docs/adr/0015), or SUPPORT_EMAIL.
 * A self-hosted server names its own SUPPORT_EMAIL and never our inbox: we cannot
 * help with somebody else's server. Without one, a text sends people to whoever runs
 * the server, and a link leads to the public discussions. The console follows the
 * same rule (apps/admin/src/lib/supportContact.ts).
 */

import { instanceModeFrom } from './instance-mode.ts'

const CLOUD_SUPPORT_EMAIL = 'kensaurus@gmail.com'
const DEFAULT_SUPPORT_URL = 'https://kensaur.us/mushi-mushi/docs'

/** An env value, or '' where there is no Deno (Node tests import modules that read these). */
function envValue(name: string): string {
  return (typeof Deno !== 'undefined' ? Deno.env.get(name) ?? '' : '').trim()
}

export const COMMUNITY_URL = 'https://github.com/kensaurus/mushi-mushi/discussions'

/** Who to ask, in a sentence, when a self-hosted server has not set its own address. */
export const SERVER_PERSON = 'the person who runs this server'

/** The address to write to, or null on a self-hosted server without a SUPPORT_EMAIL. Read per call, never at load. */
export function ownSupportEmail(): string | null {
  const own = envValue('SUPPORT_EMAIL')
  if (own) return own
  return instanceModeFrom(envValue('MUSHI_INSTANCE_MODE'), envValue('SUPABASE_URL')) === 'hosted' ? CLOUD_SUPPORT_EMAIL : null
}

/** The next step inside a sentence: "email help@example.com" or "ask the person who runs this server". */
export function askSupport(): string {
  const email = ownSupportEmail()
  return email ? `email ${email}` : `ask ${SERVER_PERSON}`
}

/** A link to write to support: a mail with that subject, or the public discussions. */
export function supportHref(subject: string): string {
  const email = ownSupportEmail()
  return email ? `mailto:${email}?subject=${encodeURIComponent(subject)}` : COMMUNITY_URL
}

export const SUPPORT_URL = envValue('SUPPORT_URL') || DEFAULT_SUPPORT_URL

declare const Deno: { env: { get(name: string): string | undefined } }
