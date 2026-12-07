/**
 * Bounties: who may accept a submission, and the limits on what it pays.
 * The limits run on real Postgres (PGlite) with migration 20261212300100.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { FakeDb } from './__stubs__/fake-supabase.ts'
import {
  buildWalletCatalogItems,
  reviewerSharesTeamWithTester,
} from '../../supabase/functions/_shared/tester-marketplace-helpers.ts'

const SQL = readFileSync(resolve(__dirname, '../../supabase/migrations/20261212300100_bounty_award_limits.sql'), 'utf8')
const ROUTE = readFileSync(resolve(__dirname, '../../supabase/functions/api/routes/tester-marketplace.ts'), 'utf8')
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const T1 = id(1), T2 = id(2), APP = id(11), APP2 = id(12)

let db: PGlite
type Award = { error?: string; idempotent_skip?: boolean; balance_after?: number }
const award = async (tester: string, points: number, reason: string, submission: string | null, app: string | null, key: string): Promise<Award> =>
  (await db.query<{ r: Award }>('select public.award_tester_points($1,$2,$3,$4,$5,$6) as r', [tester, points, reason, submission, app, key])).rows[0].r

beforeEach(async () => {
  await db?.close()
  db = new PGlite()
  await db.exec(`
    create schema private;
    create table public.mushi_runtime_config (key text primary key, value text);
    create table public.tester_balances (tester_id uuid primary key, current_points int not null default 0);
    create table public.tester_credit_ledger (id uuid primary key default gen_random_uuid(), tester_id uuid not null, delta_points int not null,
      balance_after_points int not null, reason text not null, submission_id uuid, app_id uuid, idempotency_key text unique, created_at timestamptz not null default now());
    create function private.sync() returns trigger language plpgsql as $$ begin
      insert into public.tester_balances values (new.tester_id, new.balance_after_points)
      on conflict (tester_id) do update set current_points = excluded.current_points; return new; end $$;
    create trigger s after insert on public.tester_credit_ledger for each row execute function private.sync();
  `)
  await db.exec(SQL)
}, 60_000)
afterAll(() => db.close())

describe('award_tester_points limits', () => {
  it('pays a submission once, whatever the key', async () => {
    expect(await award(T1, 500, 'submission_accepted', id(21), APP, 'a')).toMatchObject({ balance_after: 500, idempotent_skip: false })
    expect(await award(T1, 500, 'submission_accepted', id(21), APP, 'b')).toMatchObject({ balance_after: 500, idempotent_skip: true })
    expect(await award(T1, 500, 'submission_accepted', id(21), APP, 'a')).toMatchObject({ idempotent_skip: true })
  })

  it('refuses more than 2,500 points for one report', async () => {
    expect(await award(T1, 2501, 'submission_accepted', id(21), APP, 'a')).toMatchObject({ error: 'report_limit' })
    expect(await award(T1, 2500, 'submission_accepted', id(21), APP, 'a')).toMatchObject({ balance_after: 2500 })
  })

  it('stops at 10,000 points a month per app, and per tester across apps; last month does not count', async () => {
    await db.exec(`insert into public.tester_credit_ledger (tester_id, delta_points, balance_after_points, reason, app_id, created_at)
      values ('${T1}', 9000, 0, 'submission_accepted', '${APP}', now() - interval '40 days')`)
    for (let i = 0; i < 4; i++) expect((await award(T1, 2500, 'submission_accepted', id(30 + i), APP, `k${i}`)).error).toBeUndefined()
    expect(await award(T2, 1, 'submission_accepted', id(40), APP, 'x')).toMatchObject({ error: 'app_month_limit' })
    expect(await award(T1, 1, 'submission_accepted', id(41), APP2, 'y')).toMatchObject({ error: 'tester_month_limit' })
    expect((await award(T2, 1, 'submission_accepted', id(42), APP2, 'z')).error).toBeUndefined()
  })

  it('spends points only while redemptions are switched on; refunds and grants always work', async () => {
    expect((await award(T1, 3000, 'admin_grant', null, null, 'g')).balance_after).toBe(3000)
    expect(await award(T1, -1000, 'redemption', null, null, 'r1')).toMatchObject({ error: 'redemptions_closed' })
    await db.exec(`insert into public.mushi_runtime_config values ('bounty_redemptions', 'on')`)
    expect((await award(T1, -1000, 'redemption', null, null, 'r1')).balance_after).toBe(2000)
    expect(await award(T1, -9000, 'redemption', null, null, 'r2')).toMatchObject({ error: 'insufficient_balance' })
    expect((await award(T1, 1000, 'reversal', null, null, 'v')).balance_after).toBe(3000)
  })
})

describe('reviewing a submission', () => {
  const ORG = id(51), PROJECT = id(52), TESTER_USER = id(61), REVIEWER = id(62)
  const seed = (extra: Record<string, Array<Record<string, unknown>>> = {}) =>
    new FakeDb({
      mushi_testers: [{ id: T1, auth_user_id: TESTER_USER }],
      published_apps: [{ id: APP, organization_id: ORG, project_id: PROJECT, owner_user_id: REVIEWER }],
      projects: [{ id: PROJECT, owner_id: REVIEWER }],
      organization_members: [],
      project_members: [],
      ...extra,
    })
  const shares = (fake: FakeDb, reviewer = REVIEWER) => reviewerSharesTeamWithTester(fake as never, reviewer, T1, APP)

  it('is refused for your own submission and for anyone on the app\'s team; an outside tester is fine', async () => {
    expect(await shares(seed())).toBe(false)
    expect(await shares(seed(), TESTER_USER)).toBe(true)
    expect(await shares(seed({ organization_members: [{ organization_id: ORG, user_id: TESTER_USER, role: 'member' }] }))).toBe(true)
    expect(await shares(seed({ project_members: [{ project_id: PROJECT, user_id: TESTER_USER, role: 'viewer' }] }))).toBe(true)
    expect(await shares(seed({ projects: [{ id: PROJECT, owner_id: TESTER_USER }] }))).toBe(true)
  })

  it('is refused when the tester or the team cannot be read', async () => {
    expect(await shares(seed({ mushi_testers: [] }))).toBe(true)
    expect(await shares(seed({ published_apps: [] }))).toBe(true)
  })

  it('takes the points from the schedule, never from the submission row, and pays before it marks', () => {
    const review = ROUTE.slice(ROUTE.indexOf('async function handleReview'), ROUTE.indexOf("app.post('/v1/admin/tester-submissions/:id/accept'"))
    expect(review).not.toMatch(/sub\.points_awarded/)
    expect(review).toMatch(/Math\.min\(bounty\.points, BOUNTY_REPORT_MAX_POINTS\)/)
    expect(review.indexOf('reviewerSharesTeamWithTester')).toBeGreaterThan(-1)
    expect(review.indexOf('reviewerSharesTeamWithTester')).toBeLessThan(review.indexOf('awardPointsChecked('))
    expect(review.indexOf('awardPointsChecked(')).toBeLessThan(review.indexOf('.update({'))
  })
})

it('the wallet shows every reward as unavailable, with the reason, while redemptions are off', () => {
  for (const item of buildWalletCatalogItems('cleared', null, false)) {
    expect(item).toMatchObject({ isAvailable: false, unavailableReason: 'Redeeming points is not open yet. Your points stay in your wallet.' })
  }
  expect(buildWalletCatalogItems('cleared', null, true).every((i) => i.isAvailable)).toBe(true)
})
