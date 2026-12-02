import type { Session } from '@supabase/supabase-js'
import { afterEach, describe, expect, it } from 'vitest'
import {
  SIGNED_IN_HINT_COOKIE,
  clearedHintCookie,
  hintActionFor,
  signedInHintCookie,
  syncSignedInHint,
} from './signedInHint'

const session = { access_token: 'secret-access', refresh_token: 'secret-refresh', user: { id: 'u1', email: 'a@b.c' } } as unknown as Session

describe('signed-in hint cookie', () => {
  it('is shared with kensaur.us from the console origin and the old console path', () => {
    for (const hostname of ['mushi.kensaur.us', 'kensaur.us']) {
      const c = signedInHintCookie({ hostname, protocol: 'https:' })
      expect(c).toMatch(/^mushi_signed_in=1; /)
      expect(c).toContain('Domain=kensaur.us')
      expect(c).toContain('Path=/')
      expect(c).toContain('SameSite=Lax')
      expect(c).toContain('Secure')
      expect(c).toContain(`Max-Age=${30 * 24 * 60 * 60}`)
    }
  })

  it('is host-only and not Secure on a local http console, so local checks still get it', () => {
    const c = signedInHintCookie({ hostname: '127.0.0.1', protocol: 'http:' })
    expect(c).not.toContain('Domain=')
    expect(c).not.toContain('Secure')
  })

  it('does not set a parent domain for look-alike hosts', () => {
    expect(signedInHintCookie({ hostname: 'evilkensaur.us', protocol: 'https:' })).not.toContain('Domain=')
  })

  it('clears with the same Domain and Path it was set with', () => {
    const c = clearedHintCookie({ hostname: 'mushi.kensaur.us', protocol: 'https:' })
    expect(c).toMatch(/^mushi_signed_in=; /)
    expect(c).toContain('Max-Age=0')
    expect(c).toContain('Domain=kensaur.us')
    expect(c).toContain('Path=/')
  })

  it('maps auth events: set on a session, clear on sign-out or a restore with none', () => {
    expect(hintActionFor('INITIAL_SESSION', session)).toBe('set')
    expect(hintActionFor('SIGNED_IN', session)).toBe('set')
    expect(hintActionFor('TOKEN_REFRESHED', session)).toBe('set')
    expect(hintActionFor('SIGNED_OUT', null)).toBe('clear')
    expect(hintActionFor('INITIAL_SESSION', null)).toBe('clear')
    expect(hintActionFor('PASSWORD_RECOVERY', session)).toBe('keep')
    expect(hintActionFor('USER_UPDATED', session)).toBe('keep')
  })
})

describe('syncSignedInHint in the browser', () => {
  const read = () =>
    document.cookie
      .split('; ')
      .find((c) => c.startsWith(`${SIGNED_IN_HINT_COOKIE}=`))

  afterEach(() => {
    document.cookie = `${SIGNED_IN_HINT_COOKIE}=; Path=/; Max-Age=0`
  })

  it('writes "1" and never a token or email, then removes it on sign-out', () => {
    syncSignedInHint('SIGNED_IN', session)
    expect(read()).toBe('mushi_signed_in=1')
    expect(document.cookie).not.toContain('secret')
    expect(document.cookie).not.toContain('a@b.c')
    syncSignedInHint('SIGNED_OUT', null)
    expect(read()).toBeUndefined()
  })

  it('heals a stale hint when the console starts with no session', () => {
    syncSignedInHint('SIGNED_IN', session)
    syncSignedInHint('INITIAL_SESSION', null)
    expect(read()).toBeUndefined()
  })
})
