/**
 * Nothing pays out to a banned sign-in (lead, 2026-12-07). accountState reads the ban fresh from the
 * auth server, because an access token outlives a ban by up to an hour, and an unread account is
 * 'unknown' so callers refuse. The redeem route asks before it deducts or creates anything.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { accountState } from '../../supabase/functions/_shared/account-ban.ts'

const NOW = Date.parse('2026-12-07T12:00:00Z')
const db = (user: unknown, error: unknown = null) => ({ auth: { admin: { getUserById: async () => ({ data: { user }, error }) } } }) as never

describe('accountState', () => {
  it('is banned while banned_until is ahead, ok once it has passed or was never set', async () => {
    expect(await accountState(db({ email: 'a@b.c', banned_until: '2026-12-08T00:00:00Z' }), 'u', NOW)).toEqual({ state: 'banned' })
    expect(await accountState(db({ email: 'a@b.c', banned_until: '2026-12-01T00:00:00Z' }), 'u', NOW)).toEqual({ state: 'ok', email: 'a@b.c' })
    expect(await accountState(db({ email: 'a@b.c' }), 'u', NOW)).toEqual({ state: 'ok', email: 'a@b.c' })
  })

  it('is unknown when the account cannot be read or is gone', async () => {
    expect(await accountState(db(null, { message: 'down' }), 'u', NOW)).toEqual({ state: 'unknown' })
    expect(await accountState(db(null), 'u', NOW)).toEqual({ state: 'unknown' })
    expect(await accountState({ auth: { admin: { getUserById: async () => { throw new Error('x') } } } } as never, 'u', NOW)).toEqual({ state: 'unknown' })
  })
})

describe('the redeem route', () => {
  // The route module imports Deno-only code, so this reads its source (as tester-plan-credit.test.ts).
  const src = readFileSync(resolve(__dirname, '../../supabase/functions/api/routes/tester-marketplace.ts'), 'utf8')
  const redeem = src.slice(src.indexOf("app.post('/v1/tester/wallet/redeem'"), src.indexOf("app.get('/v1/tester/wallet/history'"))

  it('refuses a banned or unreadable account before it deducts or creates anything', () => {
    const check = redeem.indexOf('await accountState(supabase, authUserId)')
    expect(check).toBeGreaterThan(0)
    expect(redeem).toContain("account.state === 'banned'")
    expect(redeem).toContain("account.state === 'unknown'")
    for (const later of ['validateRedeemRequestBody(', 'awardPointsChecked(', ".from('tester_redemptions')", "rpc('check_marketplace_budget'"]) {
      expect(redeem.indexOf(later), later).toBeGreaterThan(check)
    }
  })
})
