/**
 * FILE: apps/admin/src/lib/supportContact.ts
 * PURPOSE: Where every console surface sends a person who needs help
 *          (feedback window, the self-report widget, billing, sales, public
 *          pages). Change it here, never in a component.
 *
 * On Mushi Mushi Cloud that is the product inbox. A self-hosted console never
 * sends its people there: it shows the address of whoever runs the server
 * (SUPPORT_EMAIL, as `/v1/admin/support/info` answers it), or the public
 * GitHub discussions while none is set.
 */

import { isCloudMode } from './env'

/** docs/adr/0015: the support inbox of Mushi Mushi Cloud. The server names it too while SUPPORT_EMAIL is not set. */
export const SUPPORT_EMAIL = 'kensaurus@gmail.com'

export const COMMUNITY_URL = 'https://github.com/kensaurus/mushi-mushi/discussions'

/** Said wherever a self-hosted console points at the discussions. */
export const COMMUNITY_IS_PUBLIC = 'Discussions are public: leave out secrets and personal data.'

/** The address to write to, or null on a self-hosted server that has not set its own. */
export function supportEmail(info?: { email?: string | null } | null): string | null {
  const named = info?.email?.trim() || null
  if (isCloudMode()) return named ?? SUPPORT_EMAIL
  return named && named.toLowerCase() !== SUPPORT_EMAIL ? named : null
}

/** A link to write to support: a mail with that subject, or the public discussions. */
export function supportHref(email: string | null, subject?: string): string {
  if (!email) return COMMUNITY_URL
  return `mailto:${email}${subject ? `?subject=${encodeURIComponent(subject)}` : ''}`
}
