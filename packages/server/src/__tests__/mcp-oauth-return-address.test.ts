import { describe, expect, it } from 'vitest'
import { redirectAddress } from '../../supabase/functions/_shared/mcp-oauth-helpers.ts'

describe('the return address the consent page shows', () => {
  it.each([
    ['http://localhost:4567/callback', 'localhost:4567'],
    ['https://claude.ai/api/mcp/auth_callback', 'claude.ai'],
    ['cursor://anysphere.cursor-mcp/oauth/callback', 'cursor://anysphere.cursor-mcp'],
    ['example://claude.ai/callback', 'example://claude.ai'],
    ['example:/callback', 'example:/callback'],
  ])('%s shows as %s', (uri, shown) => {
    expect(redirectAddress(uri)).toBe(shown)
  })
})
