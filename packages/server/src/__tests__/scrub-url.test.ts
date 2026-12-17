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

describe('scrubUrl, paths', () => {
  it('cleans an email, a JWT or a key in a path segment', () => {
    expect(scrubUrl('/users/jake@example.com/orders')).toBe('/users/[REDACTED_EMAIL]/orders')
    expect(scrubUrl('https://a.test/users/jake%40example.com?tab=1')).toBe('https://a.test/users/[REDACTED_EMAIL]?tab=1')
    expect(scrubUrl('/reset/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl')).toBe('/reset/[REDACTED_JWT]')
    expect(scrubUrl('/#/profile/jake@example.com?tab=x')).toBe('/#/profile/[REDACTED_EMAIL]?tab=x')
  })

  it.each(['/orders/2024-1234-5678', '/api/v2/items/4111111111111111', '/u/550e8400-e29b-41d4-a716-446655440000', '/r/192.168.0.1/status', '/articles/how-to-train-your-dragon'])(
    'keeps a real ID path as it is: %s',
    (path) => {
      expect(scrubUrl(path)).toBe(path)
    },
  )
})
