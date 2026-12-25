/**
 * FILE: packages/server/src/__tests__/house-signup-domain.test.ts
 * PURPOSE: Accounts on a reserved mail domain, or on one the instance names as
 *          its own, are not counted as people from outside (20261225110000),
 *          and that is the only change to the two counting functions.
 *
 * There is no Postgres in this suite: the pattern for reserved names is read
 * from the newest migration that declares the rule and run as a JavaScript
 * regex. The instance's own domains, which live in a setting, are tested in
 * packages/server/supabase/tests/house_signup_domains.test.sql.
 */
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const MIGRATIONS = resolve(__dirname, '../../supabase/migrations')
const DECLARED_IN = '20261225110000_house_domains_leave_company_counts.sql'

/** The function's text as Postgres stores it, without comments and white space. */
function bareBody(file: string, fn: string): string {
  const sql = readFileSync(resolve(MIGRATIONS, file), 'utf8').replaceAll('\r\n', '\n')
  const declaration = sql.slice(sql.indexOf(`create or replace function public.${fn}(`))
  const quote = /\bas (\$[a-z_]*\$)/.exec(declaration)
  if (!quote) throw new Error(`no body for ${fn} in ${file}`)
  const start = quote.index + quote[0].length
  return declaration
    .slice(start, declaration.indexOf(quote[1], start))
    .replace(/--[^\n]*/g, '')
    .replace(/\s+/g, '')
}

/** From `create or replace function public.<fn>(` to the end of the newest file that has it. */
function latest(fn: string): string {
  const marker = `create or replace function public.${fn}(`
  const file = readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith('.sql') && readFileSync(resolve(MIGRATIONS, f), 'utf8').includes(marker))
    .sort()
    .at(-1)
  if (!file) throw new Error(`no migration declares ${fn}`)
  const sql = readFileSync(resolve(MIGRATIONS, file), 'utf8')
  return sql.slice(sql.indexOf(marker))
}

const declared = latest('is_house_signup_domain')
const rule = declared.slice(0, declared.indexOf('$rule$;'))
const pattern = /'(\^\(\([^']+\$)'/.exec(rule)?.[1]
if (!pattern) throw new Error('no pattern in is_house_signup_domain')
const isReserved = (email: string) => {
  const domain = /^[^@]+@([a-z0-9.-]+)$/.exec(email.trim().toLowerCase())?.[1]
  return domain !== undefined && new RegExp(pattern).test(domain)
}

describe('is_house_signup_domain', () => {
  it.each([
    'a@example.com',
    'A@Example.net',
    'a@sub.example.org',
    'a@shop.example',
    'a@anything.test',
    'a@nowhere.invalid',
    'a@localhost',
  ])('leaves %s out of the count on every instance', (email) => {
    expect(isReserved(email)).toBe(true)
  })

  it.each([
    'a@notexample.com',
    'a@example.com.br',
    'a@example.co',
    'someone@kensaur.us',
    'someone@mushimushi.dev', // owned-domains: ok, only compared, never written to
    'example.com@gmail.com',
    'a@test.com',
    'a@contest',
    'not-an-email',
    '',
  ])('keeps %s', (email) => {
    expect(isReserved(email)).toBe(false)
  })

  it('names domains only, never an address', () => {
    expect(rule).not.toMatch(/[a-z0-9]@[a-z0-9]/i)
  })

  it('takes the instance\'s own domains from a setting that starts empty', () => {
    expect(rule).toContain("c.key = 'house_mail_domains'")
    expect(rule).not.toMatch(/kensaur|mushimushi/)
    const file = readFileSync(resolve(MIGRATIONS, DECLARED_IN), 'utf8')
    expect(file).toMatch(/insert into public\.mushi_runtime_config \(key, value\)\s+values \('house_mail_domains', ''\)\s+on conflict \(key\) do nothing;/)
  })

  it('is for the service role only', () => {
    expect(declared).toContain('revoke all on function public.is_house_signup_domain(text) from public, anon, authenticated;')
  })
})

describe.each(['company_funnel_weekly', 'gtm_daily_scorecard'])('%s', (fn) => {
  it('applies the rule where people are chosen', () => {
    const body = latest(fn)
    const start = body.indexOf('\n    people as (')
    const people = body.slice(start, body.indexOf('\n    ),', start))
    expect(people).toContain('and not public.is_house_signup_domain(u.email)')
  })
})

/**
 * The bodies running on the hosted instance on 2026-12-24, before this change:
 * md5 over pg_proc.prosrc without comments and white space.
 */
describe.each([
  ['company_funnel_weekly', '20261114090000_funnel_real_reports_cookieless_visits.sql', '8d03e9fa8cf83386ad89f2fa964b2e10'],
  ['gtm_daily_scorecard', '20261130173000_scorecard_views_by_referrer.sql', 'facf452a78b11412e862005bbb89cf23'],
])('%s, re-declared', (fn, before, live) => {
  const line = 'andnotpublic.is_house_signup_domain(u.email)'

  it('is the running body plus one condition', () => {
    const now = bareBody(DECLARED_IN, fn)
    expect(now.split(line)).toHaveLength(2)
    const without = now.replace(line, '')
    expect(without).toBe(bareBody(before, fn))
    expect(createHash('md5').update(without).digest('hex')).toBe(live)
  })
})
