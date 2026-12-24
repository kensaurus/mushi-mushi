/**
 * FILE: packages/server/src/__tests__/points-30d-recount.runtime.test.ts
 * PURPOSE: Migration 20261224191000 on a real Postgres (PGlite): points_30d is what was earned in the
 *          last 30 days, and velocity_anomaly is set and cleared by it. Made-up rows.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const sql = (name: string) => readFileSync(resolve(__dirname, `../../supabase/migrations/${name}.sql`), 'utf8')
const cut = (text: string, from: string, to: string) => text.slice(text.indexOf(from), text.indexOf(to, text.indexOf(from)) + to.length)
/** The two functions and the trigger as the first migrations made them. */
const BEFORE = [
  cut(sql('20260517000000_rewards_program'), 'CREATE OR REPLACE FUNCTION private.apply_activity_points()', 'EXECUTE FUNCTION private.apply_activity_points();'),
  cut(sql('20260517005000_reward_disputes_and_fraud'), 'CREATE OR REPLACE FUNCTION private.detect_reward_anomalies()', '$$;'),
].join('\n')
const MIGRATION = sql('20261224191000_points_30d_recount')

const TEAM = '00000000-0000-4000-8000-0000000000a1'
const QUIET = '00000000-0000-4000-8000-0000000000a2'
const who = (n: number) => `00000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`

let db: PGlite
const person = (n: number, flags: string[] = [], team = TEAM) =>
  db.query('insert into end_users (id, organization_id, anti_fraud_flags) values ($1, $2, $3)', [who(n), team, flags])
const earn = (n: number, points: number, daysAgo = 0, team = TEAM) =>
  db.query(`insert into end_user_activity (end_user_id, organization_id, action, points_awarded, created_at) values ($1, $2, 'a', $3, now() - make_interval(days => $4))`, [who(n), team, points, daysAgo])
const dailyRun = () => db.exec('select private.detect_reward_anomalies()')
const totals = async (n: number) =>
  (await db.query<{ total: number; month: number; ever: number }>('select total_points as total, points_30d as month, points_lifetime as ever from end_user_points where end_user_id = $1', [who(n)])).rows[0]
const flags = async (n: number) => (await db.query<{ f: string[] }>('select anti_fraud_flags f from end_users where id = $1', [who(n)])).rows[0]!.f

beforeAll(async () => {
  db = new PGlite()
  await db.waitReady
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls; create schema private;
    create table end_users (id uuid primary key, organization_id uuid not null, anti_fraud_flags text[] not null default '{}', last_seen_at timestamptz, updated_at timestamptz);
    create table end_user_activity (id uuid primary key default gen_random_uuid(), end_user_id uuid not null references end_users(id) on delete cascade,
      organization_id uuid not null, action text not null, points_awarded int not null default 0, created_at timestamptz not null default now());
    create table end_user_points (end_user_id uuid primary key references end_users(id) on delete cascade, organization_id uuid not null,
      total_points int not null default 0 check (total_points >= 0), points_30d int not null default 0 check (points_30d >= 0),
      points_lifetime int not null default 0 check (points_lifetime >= 0), updated_at timestamptz);
  `)
  await db.exec(BEFORE)
  await db.exec(MIGRATION)
  await db.exec(MIGRATION) // Applying it twice changes nothing.
}, 60_000)
beforeEach(() => db.exec('truncate end_users cascade'))
afterAll(() => db.close())

describe('points_30d', () => {
  it('grows with each award, and a daily run takes out what is older than 30 days', async () => {
    await person(1)
    await earn(1, 40, 45)
    await earn(1, 25, 29)
    await earn(1, 10)
    await earn(1, -5)
    expect(await totals(1)).toEqual({ total: 70, month: 75, ever: 75 })
    await dailyRun()
    expect(await totals(1)).toEqual({ total: 70, month: 35, ever: 75 })
    await earn(1, 10)
    expect((await totals(1))!.month).toBe(45)
  })

  it('is 0 for somebody who earned nothing in 30 days, or whose old rows are gone from the log', async () => {
    await person(1)
    await person(2)
    await earn(1, 40, 31)
    await earn(2, 40, 31)
    await db.query('delete from end_user_activity where end_user_id = $1', [who(2)])
    await dailyRun()
    expect(await totals(1)).toEqual({ total: 40, month: 0, ever: 40 })
    expect(await totals(2)).toEqual({ total: 40, month: 0, ever: 40 })
  })

  it('applying the migration changes no row', async () => {
    await person(1, ['velocity_anomaly'])
    await earn(1, 40, 45)
    const before = [await totals(1), await flags(1)]
    await db.exec(MIGRATION)
    expect([await totals(1), await flags(1)]).toEqual(before)
  })
})

describe('velocity_anomaly', () => {
  it('goes to those above 5 times the median of the last 30 days, and leaves other flags alone', async () => {
    for (const n of [1, 2, 3]) {
      await person(n, n === 3 ? ['suspicious'] : [])
      await earn(n, n === 3 ? 101 : 20)
    }
    await person(4)
    await earn(4, 900, 40)
    await dailyRun()
    await dailyRun()
    expect([await flags(1), await flags(2), await flags(3), await flags(4)]).toEqual([[], [], ['suspicious', 'velocity_anomaly'], []])
  })

  it('is cleared when the points are no longer in the last 30 days', async () => {
    for (const n of [1, 2]) {
      await person(n, n === 2 ? ['velocity_anomaly', 'suspicious'] : [])
      await earn(n, 20)
    }
    await earn(2, 900, 40)
    await dailyRun()
    expect(await flags(2)).toEqual(['suspicious'])
  })

  it('is cleared for a person who earned little or nothing, also in a team with too little to compare', async () => {
    await person(1, ['velocity_anomaly'], QUIET)
    await earn(1, 500, 60, QUIET)
    for (const n of [2, 3, 4]) {
      await person(n, n === 2 ? ['velocity_anomaly'] : [])
      await earn(n, n === 2 ? 50 : 2)
    }
    await dailyRun()
    expect([await flags(1), await flags(2)]).toEqual([[], []])
  })

  it('stays on a person far above a team with too little to compare, and nobody new gets it there', async () => {
    for (const n of [1, 2, 3, 4, 5]) {
      await person(n, n === 1 ? ['velocity_anomaly'] : [])
      await earn(n, n === 1 ? 3000 : n === 2 ? 2000 : 2)
    }
    await dailyRun()
    expect([await flags(1), await flags(2)]).toEqual([['velocity_anomaly'], []])
  })

  it('is cleared for the only person of a team with points: the median is their own, as it was before', async () => {
    await person(1, ['velocity_anomaly'], QUIET)
    await earn(1, 3000, 0, QUIET)
    await dailyRun()
    expect(await flags(1)).toEqual([])
  })
})
