/**
 * FILE: apps/admin/src/lib/ssoSignIn.ts
 * PURPOSE: "Sign in with SSO" on the sign-in page (ADR 0093). The email's
 *          domain picks the team's SAML provider in Supabase Auth, which
 *          routes only domains the team proved with a DNS TXT record.
 */
import { supabase } from './supabase'
import { authRedirectUrl } from './authRedirect'

/** @internal Exported for tests. The domain part of a work email, lower-cased; null when it is not an email. */
export function ssoDomainFromEmail(email: string): string | null {
  const at = email.trim().lastIndexOf('@')
  if (at < 1) return null
  const domain = email.trim().slice(at + 1).toLowerCase().replace(/\.$/, '')
  return /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*$/.test(domain) ? domain : null
}

/** @internal Exported for tests. Plain sentence for a refused SSO start. */
export function ssoErrorMessage(domain: string, raw: string | undefined): string {
  const text = (raw ?? '').toLowerCase()
  if (text.includes('no sso provider') || text.includes('not found') || text.includes('sso_provider_not_found')) {
    return `Single sign-on is not set up for ${domain}. Sign in another way, or ask your admin.`
  }
  return 'Could not start single sign-on. Try again, or sign in another way.'
}

export async function startSsoSignIn(
  email: string,
  next = '/dashboard',
  go: (url: string) => void = (url) => window.location.assign(url),
): Promise<{ error?: string }> {
  const domain = ssoDomainFromEmail(email)
  if (!domain) return { error: 'Enter your work email first.' }
  const { data, error } = await supabase.auth.signInWithSSO({
    domain,
    options: { redirectTo: authRedirectUrl(next) },
  })
  if (error || !data?.url) return { error: ssoErrorMessage(domain, error?.message) }
  go(data.url)
  return {}
}
