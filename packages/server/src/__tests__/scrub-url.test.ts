/** Page addresses lose sign-in codes, tokens and emails before a report is stored. */
import { describe, expect, it } from 'vitest'
import { scrubEnvironment, scrubTrail, scrubUrl } from '../../supabase/functions/_shared/scrub-url.ts'

const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl' // gitleaks:allow

describe('scrubUrl', () => {
  it.each([
    ['https://a.test/cb?code=abc123&state=ok', 'https://a.test/cb?code=[Scrubbed]&state=ok'],
    ['https://a.test/cb#access_token=abc&expires_in=3600', 'https://a.test/cb#access_token=[Scrubbed]&expires_in=3600'],
    ['https://a.test/#/cb#refresh_token=abc', 'https://a.test/#/cb#refresh_token=[Scrubbed]'],
    ['https://a.test/#/reset?token=abc', 'https://a.test/#/reset?token=[Scrubbed]'],
    ['/invite?email=jake%40example.com', '/invite?email=[Scrubbed]'],
    ['/x?user%5Bemail%5D=jake', '/x?user%5Bemail%5D=[Scrubbed]'],
  ])('%s', (url, clean) => {
    expect(scrubUrl(url)).toBe(clean)
  })

  it('finds a token or an email under an ordinary name', () => {
    expect(scrubUrl(`/x?next=${JWT}`)).not.toContain(JWT)
    expect(scrubUrl(`/x#to=jake@example.com`)).not.toContain('jake@')
  })

  it('leaves ordinary queries, anchors and hash routes alone', () => {
    for (const url of ['', '/orders', 'https://a.test/list?tag=dragons&limit=10&ts=1718000000000', '/pricing#plans', 'https://a.test/#/orders/7?tab=items', '/x?empty=&flag', '/x?bad=%E0%A4%A']) {
      expect(scrubUrl(url)).toBe(url)
    }
  })
})

describe('what ingest scrubs', () => {
  it('url and referrer, nothing else in environment', () => {
    const env = { url: 'https://a.test/cb?code=1', referrer: 'https://b.test/#id_token=2', route: '/cb', viewport: { width: 1, height: 1 } }
    expect(scrubEnvironment(env)).toEqual({ ...env, url: 'https://a.test/cb?code=[Scrubbed]', referrer: 'https://b.test/#id_token=[Scrubbed]' })
  })

  it('clicks and routes in the timeline', () => {
    expect(scrubTrail({ tag: 'button', text: 'Mail jake@example.com', href: 'https://a.test/#access_token=1', status: 200 })).toEqual({
      tag: 'button', text: 'Mail [REDACTED_EMAIL]', href: 'https://a.test/#access_token=[Scrubbed]', status: 200,
    })
  })
})
