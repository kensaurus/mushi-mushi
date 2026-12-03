/**
 * ADR 0093: "Sign in with SSO" sends the email's domain to Supabase Auth's
 * signInWithSSO and follows the provider URL; a domain with no verified
 * provider gets a plain sentence.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const auth = vi.hoisted(() => ({ signInWithSSO: vi.fn() }))
vi.mock('./supabase', () => ({ supabase: { auth } }))
vi.mock('./authRedirect', () => ({ authRedirectUrl: (p: string) => `https://console.test${p}` }))

import { ssoDomainFromEmail, ssoErrorMessage, startSsoSignIn } from './ssoSignIn'

beforeEach(() => {
  auth.signInWithSSO.mockReset()
})

describe('ssoDomainFromEmail', () => {
  it('reads the domain of a work email', () => {
    expect(ssoDomainFromEmail(' Pat@Acme.COM ')).toBe('acme.com')
    expect(ssoDomainFromEmail('pat@sub.acme.co.uk')).toBe('sub.acme.co.uk')
  })
  it('is null for anything that is not an email', () => {
    for (const bad of ['', 'acme.com', '@acme.com', 'pat@', 'pat@acme', 'pat@acme com']) expect(ssoDomainFromEmail(bad)).toBeNull()
  })
})

describe('startSsoSignIn', () => {
  it('asks Supabase Auth for the domain and follows the provider URL', async () => {
    auth.signInWithSSO.mockResolvedValue({ data: { url: 'https://idp.test/sso' }, error: null })
    const assign = vi.fn()
    expect(await startSsoSignIn('pat@acme.com', '/dashboard', assign)).toEqual({})
    expect(auth.signInWithSSO).toHaveBeenCalledWith({ domain: 'acme.com', options: { redirectTo: 'https://console.test/dashboard' } })
    expect(assign).toHaveBeenCalledWith('https://idp.test/sso')
  })

  it('says so in plain words when the domain has no provider', async () => {
    auth.signInWithSSO.mockResolvedValue({ data: null, error: { message: 'No SSO provider assigned for this domain' } })
    expect(await startSsoSignIn('pat@acme.com')).toEqual({ error: 'Single sign-on is not set up for acme.com. Sign in another way, or ask your admin.' })
  })

  it('asks for an email before calling anything', async () => {
    expect(await startSsoSignIn('')).toEqual({ error: 'Enter your work email first.' })
    expect(auth.signInWithSSO).not.toHaveBeenCalled()
  })

  it('never shows a raw error', () => {
    expect(ssoErrorMessage('acme.com', 'fetch failed')).toBe('Could not start single sign-on. Try again, or sign in another way.')
  })
})
