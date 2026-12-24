/**
 * FILE: packages/server/src/__tests__/report-point-awards.runtime.test.ts
 * PURPOSE: Migrations 20261224180000 and 20261224190000 (the score) on a real Postgres (PGlite): a report gives its reporter the
 *          points of confirmed, fixed and dismissed once each; a "not fixed" answer shares the memory
 *          of the first report; a failed award leaves none. Made-up rows. Two sessions at the same
 *          moment are not covered here: PGlite has one.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { computeReputation } from '../../supabase/functions/_shared/reputation.ts'

const MIGRATION = ['20261224180000_report_point_awards', '20261224190000_reporter_score_formula']
  .map((name) => readFileSync(resolve(__dirname, `../../supabase/migrations/${name}.sql`), 'utf8')).join('\n')
const P = '00000000-0000-4000-8000-000000000001'
const OTHER = '00000000-0000-4000-8000-000000000002'
const id = (n: number) => `00000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`

interface Award { awarded: boolean; points: number; reason?: string }
let db: PGlite

const report = (n: number, o: { status?: string; token?: string | null; parent?: string; reopenedAt?: string } = {}) =>
  db.query(`insert into reports(id, project_id, status, reporter_token_hash, parent_report_id, reopened_at, summary) values ($1, $2, $3, $4, $5, $6, 's')`,
    [id(n), P, o.status ?? 'fixed', o.token === undefined ? 'tok' : o.token, o.parent ?? null, o.reopenedAt ?? null])
const award = async (reportId: string, action = 'fixed', base: number | null = 25, reputation = false, project = P): Promise<Award> =>
  (await db.query<{ v: Award }>(`select award_report_points_once($1, $2, $3, $4, $5) v`, [project, reportId, action, base, reputation])).rows[0]!.v
const notFixed = async (reportId: string, token = 'tok'): Promise<string> =>
  (await db.query<{ v: { child_report_id: string } }>(`select mushi_apply_reporter_feedback($1, 'not_fixed', $2) v`, [reportId, token])).rows[0]!.v.child_report_id
const reporter = async (token = 'tok') =>
  (await db.query<{ points: number; confirmed: number; dismissed: number; score: number }>(
    `select total_points points, confirmed_bugs confirmed, dismissed_reports dismissed, reputation_score score from reporter_reputation where reporter_token_hash = $1`, [token])).rows[0]!
const memories = async (reportId: string) => (await db.query(`select 1 from report_point_awards where report_id = $1`, [reportId])).rows.length
const as = (role: string) => db.exec(`reset role; set role ${role}`)

beforeAll(async () => {
  db = new PGlite()
  await db.waitReady
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    -- ADR 0093's helper, from an earlier migration; what it adds is tested there.
    create function public.require_second_step(regclass) returns void language sql as $$ select $$;
    create table projects (id uuid primary key);
    create table reports (
      id uuid primary key default gen_random_uuid(), project_id uuid not null, category text, description text, summary text, environment jsonb,
      reporter_token_hash text, reporter_user_id text, status text, parent_report_id uuid references reports(id) on delete set null,
      reopened_at timestamptz, verified_at timestamptz, app_version text, custom_metadata jsonb, regression_count int not null default 0,
      created_at timestamptz default now(), updated_at timestamptz);
    create table reporter_reputation (
      id uuid primary key default gen_random_uuid(), project_id uuid not null references projects(id), reporter_token_hash text not null,
      reputation_score double precision not null default 1, total_points int not null default 0, confirmed_bugs int not null default 0,
      dismissed_reports int not null default 0, total_reports int not null default 0, unique (project_id, reporter_token_hash));
    grant select, insert, update on reports, projects, reporter_reputation to service_role;
    insert into projects values ('${P}'), ('${OTHER}');
  `)
  await db.exec(MIGRATION)
  await db.exec(MIGRATION) // Applying it twice changes nothing.
  await as('service_role')
}, 60_000)
afterAll(() => db.close())

describe('award_report_points_once', () => {
  it('gives each of the three once, and moves counters and score once', async () => {
    await report(1)
    expect(await award(id(1))).toEqual({ awarded: true, points: 25 })
    expect(await award(id(1))).toMatchObject({ awarded: false, points: 0, reason: 'already_awarded' })
    for (const [action, base] of [['confirmed', 50], ['confirmed', 50], ['dismissed', -5], ['dismissed', -5]] as const) await award(id(1), action, base)
    expect(await reporter()).toEqual({ points: 70, confirmed: 1, dismissed: 1, score: expect.closeTo(2 / 3, 9) })
  })

  it('a "not fixed" report, and one sent after that, share the memory of the first', async () => {
    await report(2, { token: 't2' })
    await award(id(2))
    const second = await notFixed(id(2), 't2')
    await db.query(`update reports set status = 'fixed' where id = $1`, [second])
    const third = await notFixed(second, 't2')
    for (const x of [second, third]) expect((await award(x)).reason).toBe('already_awarded')
    expect((await reporter('t2')).points).toBe(25)
  })

  it('a duplicate has its own, from another reporter or the same one', async () => {
    await report(3)
    await award(id(3), 'dismissed', -5)
    await report(4, { status: 'dismissed', token: 'other', parent: id(3) })
    await report(5, { status: 'dismissed', parent: id(3) })
    for (const n of [4, 5]) expect((await award(id(n), 'dismissed', -5)).awarded).toBe(true)
  })

  it('gives nothing without a reporter or for another project, and refuses what it does not know', async () => {
    await report(6, { token: null })
    expect((await award(id(6))).reason).toBe('no_reporter')
    expect((await award(id(1), 'fixed', 25, false, OTHER)).reason).toBe('no_report')
    await expect(award(id(1), 'submit', 10)).rejects.toThrow('unknown action')
    await expect(award(id(1), 'fixed', null)).rejects.toThrow('no points given')
  })

  it('a failed award leaves no memory, so the next try pays', async () => {
    await report(7, { token: 't7' })
    await db.exec(`reset role; create function boom() returns trigger language plpgsql as $$ begin raise exception 'boom'; end $$;
      create trigger boom before update on reporter_reputation for each row execute function boom(); set role service_role`)
    await expect(award(id(7))).rejects.toThrow('boom')
    expect(await memories(id(7))).toBe(0)
    await db.exec('reset role; drop trigger boom on reporter_reputation; set role service_role')
    expect((await award(id(7))).awarded).toBe(true)
    expect((await reporter('t7')).points).toBe(25)
  })

  it('a rule that uses the reputation rounds as Math.round does', async () => {
    await report(8, { token: 't8' })
    await db.exec(`insert into reporter_reputation (project_id, reporter_token_hash, reputation_score) values ('${P}', 't8', 0.5)`)
    expect((await award(id(8), 'dismissed', -5, true)).points).toBe(Math.round(-2.5))
  })

  it('works out the score as the server code does, and leaves it alone for a fix', async () => {
    await db.exec('reset role')
    const scoreAfter = async (action: string, confirmed: number, dismissed: number) => {
      await db.exec(`truncate report_point_awards; update reporter_reputation set confirmed_bugs = ${confirmed}, dismissed_reports = ${dismissed}, reputation_score = 0.77 where reporter_token_hash = 't8'`)
      await award(id(8), action, 0)
      return (await reporter('t8')).score
    }
    for (const c of [0, 1, 2, 9]) {
      for (const d of [0, 1, 3, 30]) {
        expect(await scoreAfter('confirmed', c, d), `${c}/${d} + confirmed`).toBeCloseTo(computeReputation(c + 1, d), 9)
        expect(await scoreAfter('dismissed', c, d), `${c}/${d} + dismissed`).toBeCloseTo(computeReputation(c, d + 1), 9)
      }
    }
    expect(await scoreAfter('fixed', 3, 1)).toBe(0.77)
    expect([computeReputation(0, 0), computeReputation(5, 0), computeReputation(0, 1), computeReputation(1, 1), computeReputation(0, 50)]).toEqual([1, 1, 0.5, 2 / 3, 0.1])
    await db.exec('set role service_role')
  })

  it('a "not fixed" answer stamps the first report with the time of this reopening', async () => {
    await report(9, { token: 't9', reopenedAt: '2026-01-01T00:00:00Z' })
    await notFixed(id(9), 't9')
    const row = (await db.query<{ at: Date; status: string; n: number }>(`select reopened_at at, status, regression_count n from reports where id = $1`, [id(9)])).rows[0]!
    expect(row.at.getTime()).toBeGreaterThan(Date.parse('2026-06-01'))
    expect(row).toMatchObject({ status: 'fixed', n: 1 })
  })

  it('a "not fixed" report keeps a no to rewards that came with the first one, and no other answer', async () => {
    const child = async (n: number, metadata: object | null) => {
      await report(n, { token: `t${n}` })
      await db.query(`update reports set custom_metadata = $2 where id = $1`, [id(n), metadata])
      const { m } = (await db.query<{ m: Record<string, unknown> }>(`select custom_metadata m from reports where id = $1`, [await notFixed(id(n), `t${n}`)])).rows[0]!
      return m
    }
    const plain = (n: number) => ({ reopen_reason: 'not_fixed', reopened_from: id(n) })
    expect(await child(10, { rewardsAnswer: 'no', plan: 'x' })).toEqual({ ...plain(10), rewardsAnswer: 'no' })
    expect(await child(11, { rewardsAnswer: 'yes', plan: 'x' })).toEqual(plain(11))
    expect(await child(12, null)).toEqual(plain(12))
  })

  it('the memory goes with the report', async () => {
    await db.exec('reset role')
    await db.query(`delete from reports where id = $1`, [id(7)])
    expect(await memories(id(7))).toBe(0)
  })

  it.each(['anon', 'authenticated'])('%s can neither read the table nor call the functions', async (role) => {
    await as(role)
    await expect(db.query('select * from report_point_awards')).rejects.toThrow('permission denied')
    await expect(award(id(1))).rejects.toThrow('permission denied')
    await expect(notFixed(id(1))).rejects.toThrow('permission denied')
  })
})
