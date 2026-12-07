import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkTesterCountry, REGION_GRACE_DAYS, regionRuleFrom } from '../../supabase/functions/_shared/tester-region.ts'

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
    for (const r of ['/v1/tester/apps/:idOrSlug/join', '/v1/tester/submissions']) expect(body(r), r).toContain('checkTesterCountry(tester.country_code, { testerSince: tester.created_at, ruleFrom: await regionRuleFrom(supabase) })')
  })

  it('the sign-up trigger no longer creates testers', () => {
    const sql = readFileSync(resolve(ROOT, 'migrations/20261212600200_testers_join_through_the_form.sql'), 'utf8')
    expect(sql.slice(sql.indexOf('create or replace'))).not.toMatch(/insert into/i)
  })

  // Terms section 16: 30 days' notice for a change that reduces an existing tester's rights.
  describe('an existing tester who lives in the EU or EEA', () => {
    const RULE_FROM = '2026-12-09T03:00:00Z'
    const before = '2026-11-01T00:00:00Z'
    const day = (iso: string, days: number) => new Date(Date.parse(iso) + days * 86_400_000)
    const at = (days: number, testerSince: string | undefined = before, ruleFrom: string | null = RULE_FROM) => checkTesterCountry('DE', { testerSince, ruleFrom, now: day(RULE_FROM, days) })

    it('keeps full access for 30 days after the rule starts, then is refused', () => {
      expect(REGION_GRACE_DAYS).toBe(30)
      expect(at(1)).toEqual({ ok: true, country: 'DE' })
      expect(at(29.9)).toEqual({ ok: true, country: 'DE' })
      expect(at(30)).toMatchObject({ ok: false, code: 'region_not_supported' })
    })

    it('gets no grace when they became a tester after the rule started, when joining now, or when the date is unknown', () => {
      expect(at(2, day(RULE_FROM, 1).toISOString())).toMatchObject({ ok: false, code: 'region_not_supported' })
      expect(checkTesterCountry('FR', { now: day(RULE_FROM, 2) })).toMatchObject({ ok: false, code: 'region_not_supported' })
      expect(at(1, before, null)).toMatchObject({ ok: false, code: 'region_not_supported' })
    })

    it('still has to give a country', () => {
      expect(checkTesterCountry('', { testerSince: before, ruleFrom: RULE_FROM, now: day(RULE_FROM, 1) })).toMatchObject({ ok: false, code: 'country_required' })
    })
  })

  describe('the date the rule started', () => {
    const db = (row: unknown, error: unknown = null) => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row, error }) }) }) }) }) as never

    it('is the one the migration wrote at deploy', async () => {
      expect(await regionRuleFrom(db({ value: '2026-12-09T03:00:00Z' }))).toBe('2026-12-09T03:00:00Z')
      const sql = readFileSync(resolve(ROOT, 'migrations/20261212600400_tester_region_rule_from.sql'), 'utf8')
      expect(sql).toMatch(/'tester_region_rule_from', to_char\(now\(\) AT TIME ZONE 'UTC'/)
      expect(sql).toMatch(/ON CONFLICT \(key\) DO NOTHING/)
    })

    it('is null when missing, unreadable or not a date', async () => {
      expect(await regionRuleFrom(db(null))).toBeNull()
      expect(await regionRuleFrom(db(null, { message: 'down' }))).toBeNull()
      expect(await regionRuleFrom(db({ value: 'soon' }))).toBeNull()
    })
  })
})
