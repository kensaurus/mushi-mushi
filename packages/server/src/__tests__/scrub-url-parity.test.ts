/** The server's scrub of a page address and the SDK's give the same answer: older SDKs are covered by the first, new ones by both. */
import { describe, expect, it } from 'vitest'
import { scrubUrl as serverScrub } from '../../supabase/functions/_shared/scrub-url.ts'
import { scrubUrl as sdkScrub } from '../../../core/src/pii-scrubber.ts'

describe('scrubUrl, server and SDK', () => {
  it.each([
    'https://a.test/cb?code=abc&state=ok', 'https://a.test/cb#access_token=abc&expires_in=3600', 'https://a.test/#/cb#refresh_token=abc',
    'https://a.test/#/reset?token=abc', '/invite?email=jake%40example.com', '/x?user%5Bemail%5D=jake', '/list?tag=dragons&limit=10',
    '/pricing#plans', 'https://a.test/#/orders/7?tab=items', '/x?empty=&flag', '/x?bad=%E0%A4%A', '', '/x?session_id=1&sig=2&key=3&coder=4',
    '/users/jake@example.com/orders', 'https://a.test/users/jake%40example.com?tab=1', '/reset/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl', '/#/profile/jake@example.com?tab=x',
    '/orders/2024-1234-5678', '/api/v2/items/4111111111111111', '/u/550e8400-e29b-41d4-a716-446655440000', '/r/192.168.0.1/status',
  ])('%s', (url) => {
    expect(serverScrub(url)).toBe(sdkScrub(url))
  })
})
