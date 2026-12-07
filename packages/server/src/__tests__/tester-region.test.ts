import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkTesterCountry, REGION_GRACE_DAYS, REGION_GRACE_UNTIL, REGION_RULE_FROM } from '../../supabase/functions/_shared/tester-region.ts'

const ROOT = resolve(__dirname, '../../supabase')
const ROUTES = readFileSync(resolve(ROOT, 'functions/api/routes/tester-marketplace.ts'), 'utf8')

describe('where Bounties testers may live', () => {
  it('needs a country', () => {
    for (const c of [undefined, null, '', 'J', 'JPN', '12', 'EU', 'ZZ']) expect(checkTesterCountry(c)).toMatchObject({ ok: false, status: 400, code: 'country_required' })
  })

  it('refuses the EU and EEA, territories included, and says why', () => {
    for (const c of ['DE', 'fr', ' IE ', 'GR', 'EL', 'NO', 'IS', 'LI', 'RE', 'GP']) expect(checkTesterCountry(c), c).toMatchObject({ ok: false, status: 403, code: 'region_not_supported' })
    const r = checkTesterCountry('DE')
    expect(r.ok ? '' : r.message).toContain('EU rules on platform work')
  })

  it('lets everyone else in, the UK and Switzerland included', () => {
    for (const c of ['JP', 'th', 'US', 'GB', 'CH']) expect(checkTesterCountry(c)).toEqual({ ok: true, country: c.toUpperCase() })
  })

  it('is asked before someone joins Bounties, joins an app or sends a report', () => {
    const body = (route: string) => ROUTES.slice(ROUTES.indexOf(`app.post('${route}'`), ROUTES.indexOf(`app.post('${route}'`) + 1600)
    expect(body('/v1/tester/enroll').indexOf('checkTesterCountry(body.country)')).toBeGreaterThan(0)
    expect(body('/v1/tester/enroll').indexOf('checkTesterCountry(body.country)')).toBeLessThan(body('/v1/tester/enroll').indexOf('provisionTesterAccount('))
    for (const r of ['/v1/tester/apps/:idOrSlug/join', '/v1/tester/submissions']) expect(body(r), r).toContain('checkTesterCountry(tester.country_code, { testerSince: tester.created_at })')
  })

  it('the sign-up trigger no longer creates testers', () => {
    const sql = readFileSync(resolve(ROOT, 'migrations/20261212600200_testers_join_through_the_form.sql'), 'utf8')
    expect(sql.slice(sql.indexOf('create or replace'))).not.toMatch(/insert into/i)
  })

  // Terms section 16: 30 days' notice for a change that reduces an existing tester's rights.
  describe('an existing tester who lives in the EU or EEA', () => {
    const before = '2026-11-01T00:00:00Z'
    const day = (iso: string, days: number) => new Date(Date.parse(iso) + days * 86_400_000)

    it('keeps full access for 30 days after the rule starts, then is refused', () => {
      expect(REGION_GRACE_DAYS).toBe(30)
      expect(Date.parse(REGION_GRACE_UNTIL) - Date.parse(REGION_RULE_FROM)).toBe(30 * 86_400_000)
      expect(checkTesterCountry('DE', { testerSince: before, now: day(REGION_RULE_FROM, 1) })).toEqual({ ok: true, country: 'DE' })
      expect(checkTesterCountry('DE', { testerSince: before, now: day(REGION_RULE_FROM, 29.9) })).toEqual({ ok: true, country: 'DE' })
      expect(checkTesterCountry('DE', { testerSince: before, now: day(REGION_RULE_FROM, 30) })).toMatchObject({ ok: false, code: 'region_not_supported' })
    })

    it('gets no grace when they became a tester after the rule started, or when joining now', () => {
      expect(checkTesterCountry('FR', { testerSince: day(REGION_RULE_FROM, 1).toISOString(), now: day(REGION_RULE_FROM, 2) })).toMatchObject({ ok: false, code: 'region_not_supported' })
      expect(checkTesterCountry('FR', { now: day(REGION_RULE_FROM, 2) })).toMatchObject({ ok: false, code: 'region_not_supported' })
    })

    it('still has to give a country', () => {
      expect(checkTesterCountry('', { testerSince: before, now: day(REGION_RULE_FROM, 1) })).toMatchObject({ ok: false, code: 'country_required' })
    })
  })
})
