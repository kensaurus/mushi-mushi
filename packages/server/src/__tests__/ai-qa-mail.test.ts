/**
 * ADR 0114: Mushi's QA mailbox. Address minting, the receiving domain setting,
 * reading a sign-in code out of a mail, and reading only the right mailbox.
 */
import { describe, expect, it } from 'vitest'
import { mintQaLocal, newestSignInMail, qaMailDomain, QA_LOCAL_RE, signInSecretFrom } from '../../supabase/functions/_shared/ai-scan/qa-mail.ts'

describe('QA mailbox', () => {
  it('mints an address nobody types, and takes only a real domain as the setting', () => {
    const a = new Set(Array.from({ length: 200 }, () => mintQaLocal()))
    expect(a.size).toBe(200)
    for (const l of a) expect(l).toMatch(QA_LOCAL_RE)
    expect(qaMailDomain(' Abc123.Resend.App ')).toBe('abc123.resend.app')
    for (const bad of ['', 'localhost', 'a@b.com', 'qa.example.com/x', null, undefined]) expect(qaMailDomain(bad)).toBeNull()
  })

  it('reads the code a sign-in mail names, a lone code, or a verify link, and nothing else', () => {
    expect(signInSecretFrom('Your code is 482913. It expires in 1 hour.', null)).toEqual({ code: '482913' })
    expect(signInSecretFrom(null, '<p>ログインコード: <b>12345678</b></p>')).toEqual({ code: '12345678' })
    expect(signInSecretFrom('Sign in to Yen Yen\n\n  904112\n\nSent 2026-12-04', null)).toEqual({ code: '904112' })
    // A fake hash from a short repeat, so the secret scan of the tree stays clean.
    const fakeHash = 'pkce_' + 'ab'.repeat(10)
    expect(signInSecretFrom(null, `<a href="https://abc.supabase.co/auth/v1/verify?token=${fakeHash}&amp;type=magiclink">Sign in</a>`)).toEqual({ tokenHash: fakeHash })
    expect(signInSecretFrom('Welcome to the app! Order 2026 shipped.', null)).toBeNull()
    // Two different bare numbers and no word "code": not a guess.
    expect(signInSecretFrom('Ticket 123456 and 654321', null)).toBeNull()
    // A text part with no code must not hide the code that is only in the HTML.
    expect(signInSecretFrom('Welcome to the app! Order 2026 shipped.', '<p>Your code is <b>482913</b></p>')).toEqual({ code: '482913' })
  })

  it('lists only the QA address, re-checks the recipient, and takes only mail after the request', async () => {
    const addr = 'qa-abcdefghij0123456789@qa.example.test'
    const calls: string[] = []
    const pass = { spf: 'pass', dkim: 'pass', dmarc: 'pass' }
    const mails: Record<string, { to: string[]; text: string; authentication: unknown }> = {
      old: { to: [addr], text: 'code 111111', authentication: pass },
      other: { to: ['someone@qa.example.test'], text: 'code 999999', authentication: pass },
      new: { to: [addr], text: 'code 482913', authentication: pass },
    }
    const fetcher = async (url: string) => {
      calls.push(url)
      if (url.includes('/emails/receiving?')) {
        return new Response(JSON.stringify({ data: [
          { id: 'old', created_at: '2026-12-04T04:00:00Z', to: [addr] },
          { id: 'other', created_at: '2026-12-04T05:00:09Z', to: ['someone@qa.example.test'] },
          { id: 'new', created_at: '2026-12-04T05:00:05Z', to: [addr.toUpperCase()] },
        ] }), { status: 200 })
      }
      const id = url.split('/').pop()!
      return new Response(JSON.stringify(mails[id]), { status: 200 })
    }
    const got = await newestSignInMail(fetcher, 'k', addr, '2026-12-04T05:00:00Z')
    expect(got).toEqual({ secret: { code: '482913' }, at: '2026-12-04T05:00:05Z' })
    expect(calls[0]).toBe(`https://api.resend.com/emails/receiving?to=${encodeURIComponent(addr)}`)
    expect(calls).not.toContain('https://api.resend.com/emails/receiving/other')
    expect(await newestSignInMail(fetcher, 'k', addr, '2026-12-04T06:00:00Z')).toEqual({ none: true })
    // A sender that fails both SPF and DKIM is not read.
    mails.new!.authentication = { spf: 'fail', dkim: 'gray', dmarc: 'fail' }
    const forged = await newestSignInMail(fetcher, 'k', addr, '2026-12-04T05:00:00Z')
    expect('error' in forged && forged.error).toContain('failed its sender checks')
    const down = await newestSignInMail(async () => new Response('', { status: 401 }), 'k', addr, null)
    expect(down).toEqual({ error: "Mushi Mushi's mailbox answered HTTP 401" })
  })
})
