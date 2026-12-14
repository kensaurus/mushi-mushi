/**
 * Monthly reward payouts: the budget check and the claim, on real Postgres
 * (PGlite) with migration 20261216231000 (security pass 2026-12-14).
 *   - the cap is the lowest any app of the organization sets, whatever the
 *     row order (it was `LIMIT 1` without ORDER BY);
 *   - an organization with no app settings still gets an answer (it got none);
 *   - spend counts payouts paid this month and in flight;
 *   - a claim over budget withholds the payout, and the same payout is
 *     claimable again once the budget allows; an anti-fraud withhold is not.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

const SQL = readFileSync(resolve(__dirname, '../../supabase/migrations/20261216231000_reward_payout_budget_claim.sql'), 'utf8')
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const ORG = id(1), ORG_EMPTY = id(2), P1 = id(11), P2 = id(12), EU = id(21)

let db: PGlite
const budget = async (org: string, amount: number) =>
  (await db.query<{ r: Record<string, unknown> | null }>('select public.check_payout_budget($1, $2) as r', [org, amount])).rows[0].r
const claim = async (payout: string) =>
  (await db.query<{ r: Record<string, unknown> }>('select public.claim_reward_payout($1) as r', [payout])).rows[0].r
const row = async (payout: string) =>
  (await db.query<{ status: string; withheld_reason: string | null }>('select status, withheld_reason from public.reward_payouts where id = $1', [payout])).rows[0]
/** `extra` = one more column and its SQL value, e.g. ['paid_at', 'now()']. */
const payout = (n: number, amount: number, status = 'pending', extra?: [string, string]) =>
  db.exec(`insert into public.reward_payouts (id, end_user_id, organization_id, amount_usd, status${extra ? `, ${extra[0]}` : ''})
           values ('${id(n)}', '${EU}', '${ORG}', ${amount}, '${status}'${extra ? `, ${extra[1]}` : ''})`)

beforeEach(async () => {
  await db?.close()
  db = new PGlite()
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin;
    create table public.projects (id uuid primary key, organization_id uuid not null);
    create table public.project_settings (project_id uuid primary key, rewards_monthly_payout_budget_usd numeric(10,2));
    create table public.reward_payouts (
      id uuid primary key, end_user_id uuid, organization_id uuid not null, amount_usd numeric(10,2) not null,
      currency text not null default 'usd',
      status text not null default 'pending' check (status in ('pending','processing','paid','failed','cancelled','withheld')),
      withheld_reason text, requested_at timestamptz not null default now(),
      processing_started_at timestamptz, paid_at timestamptz);
    insert into public.projects values ('${P1}', '${ORG}'), ('${P2}', '${ORG}');
    -- The looser cap is stored first: a LIMIT 1 read without ORDER BY returns it.
    insert into public.project_settings values ('${P1}', 100), ('${P2}', 50);
  `)
  await db.exec(SQL)
}, 60_000)
afterAll(() => db.close())

describe('check_payout_budget', () => {
  it("uses the organization's lowest cap, whatever the row order", async () => {
    expect(await budget(ORG, 60)).toMatchObject({ cap: 50, would_exceed: true })
    expect(await budget(ORG, 50)).toMatchObject({ would_exceed: false })
  })

  it('answers for an organization with no app settings (no cap)', async () => {
    expect(await budget(ORG_EMPTY, 1_000)).toMatchObject({ cap: null, would_exceed: false })
  })

  it('counts payouts paid this month and in flight, not by request date', async () => {
    await payout(31, 20, 'paid', ['paid_at', 'now()'])
    await payout(32, 20, 'processing')
    await db.exec(`update public.reward_payouts set requested_at = now() - interval '45 days' where id = '${id(31)}'`)
    // Paid last month: does not count.
    await payout(33, 40, 'paid', ['paid_at', `now() - interval '45 days'`])
    expect(await budget(ORG, 10)).toMatchObject({ paid_this_month: 40, would_exceed: false })
    expect(await budget(ORG, 11)).toMatchObject({ would_exceed: true })
  })
})

describe('claim_reward_payout', () => {
  it('claims a pending payout once', async () => {
    await payout(41, 30)
    expect(await claim(id(41))).toMatchObject({ claimed: true })
    expect((await row(id(41))).status).toBe('processing')
    expect(await claim(id(41))).toMatchObject({ claimed: false, reason: 'not_claimable' })
  })

  it('withholds a payout over budget, then claims it once the budget allows', async () => {
    await payout(42, 40)
    await payout(43, 40)
    expect(await claim(id(42))).toMatchObject({ claimed: true })
    expect(await claim(id(43))).toMatchObject({ claimed: false, withheld: true })
    expect(await row(id(43))).toEqual({ status: 'withheld', withheld_reason: 'monthly_budget_cap_exceeded' })
    await db.exec(`update public.project_settings set rewards_monthly_payout_budget_usd = 200`)
    expect(await claim(id(43))).toMatchObject({ claimed: true })
    expect(await row(id(43))).toEqual({ status: 'processing', withheld_reason: null })
  })

  it('never claims an anti-fraud withhold, a withhold without a reason, or an unknown payout', async () => {
    await payout(44, 1, 'withheld', ['withheld_reason', `'anti_fraud_flags: velocity_anomaly'`])
    await payout(45, 1, 'withheld')
    expect(await claim(id(44))).toMatchObject({ claimed: false, reason: 'not_claimable' })
    expect(await claim(id(45))).toMatchObject({ claimed: false, reason: 'not_claimable' })
    expect(await claim(id(99))).toMatchObject({ claimed: false, reason: 'not_found' })
  })

  it('is callable by service_role only', async () => {
    const grants = await db.query<{ grantee: string }>(
      `select grantee from information_schema.routine_privileges where routine_name = 'claim_reward_payout' and privilege_type = 'EXECUTE'`)
    expect(grants.rows.map((r) => r.grantee)).not.toEqual(expect.arrayContaining(['anon']))
    expect(grants.rows.map((r) => r.grantee)).not.toEqual(expect.arrayContaining(['authenticated']))
    expect(grants.rows.map((r) => r.grantee)).toEqual(expect.arrayContaining(['service_role']))
  })
})
