import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkTesterCountry } from '../../supabase/functions/_shared/tester-region.ts'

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
    for (const r of ['/v1/tester/apps/:idOrSlug/join', '/v1/tester/submissions']) expect(body(r), r).toContain('checkTesterCountry(tester.country_code)')
  })

  it('the sign-up trigger no longer creates testers', () => {
    const sql = readFileSync(resolve(ROOT, 'migrations/20261212600200_testers_join_through_the_form.sql'), 'utf8')
    expect(sql.slice(sql.indexOf('create or replace'))).not.toMatch(/insert into/i)
  })
})
