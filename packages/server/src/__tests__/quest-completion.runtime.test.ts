/**
 * FILE: packages/server/src/__tests__/quest-completion.runtime.test.ts
 * PURPOSE: Quests from the first step to the bonus. The tracker (quest-tracker.ts) runs against a small
 *          stand-in for the database client whose tables live in a real Postgres (PGlite) with
 *          migrations 20260517004000 and 20261224192000. Made-up rows. Two sessions at the same moment
 *          are not covered: PGlite has one.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const sql = (name: string) => readFileSync(resolve(__dirname, `../../supabase/migrations/${name}.sql`), 'utf8')
const cut = (text: string, from: string, to: string) => text.slice(text.indexOf(from), text.indexOf(to, text.indexOf(from)) + to.length)

let pg: PGlite
const warnings: string[] = []
const webhooks: Array<Record<string, unknown>> = []
const tiers: unknown[][] = []

/** select/insert/update with eq and limit: what the tracker uses, turned into SQL. */
function from(table: string) {
  let write: { kind: 'insert' | 'update'; row: Record<string, unknown> } | null = null
  const where: Array<[string, unknown]> = []
  const run = async () => {
    const values: unknown[] = []
    const arg = (v: unknown) => `$${values.push(v)}`
    const filter = () => (where.length ? ` where ${where.map(([k, v]) => `${k} = ${arg(v)}`).join(' and ')}` : '')
    const row = Object.entries(write?.row ?? {})
    const text = write?.kind === 'insert'
      ? `insert into ${table} (${row.map(([k]) => k).join(', ')}) values (${row.map(([, v]) => arg(v)).join(', ')}) returning *`
      : write
        ? `update ${table} set ${row.map(([k, v]) => `${k} = ${arg(v)}`).join(', ')}${filter()} returning *`
        : `select * from ${table}${filter()}`
    try {
      return { data: (await pg.query<Record<string, unknown>>(text, values)).rows, error: null }
    } catch (e) {
      return { data: null, error: e as { message: string; code?: string } }
    }
  }
  const one = async () => { const r = await run(); return { data: r.data?.[0] ?? null, error: r.error } }
  const q = {
    select: () => q,
    limit: () => q,
    eq: (k: string, v: unknown) => { where.push([k, v]); return q },
    insert: (row: Record<string, unknown>) => { write = { kind: 'insert', row }; return q },
    update: (row: Record<string, unknown>) => { write = { kind: 'update', row }; return q },
    single: one,
    maybeSingle: one,
    then: (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => run().then(ok, no),
  }
  return q
}
const client = {
  from,
  rpc: async (fn: string, args: Record<string, unknown>) => {
    const keys = Object.keys(args)
    try {
      const { rows } = await pg.query<{ v: unknown }>(`select ${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) v`, keys.map((k) => args[k]))
      return { data: rows[0]!.v, error: null }
    } catch (e) {
      return { data: null, error: e as { message: string } }
    }
  },
}

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => client }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const l = { info: () => {}, warn: (what: string) => void warnings.push(what), error: () => {}, debug: () => {}, child: () => l }
  return { log: l }
})
vi.mock('../../supabase/functions/_shared/reward-webhooks.ts', () => ({ dispatchRewardWebhook: async (_db: unknown, _org: string, e: Record<string, unknown>) => void webhooks.push(e) }))
vi.mock('../../supabase/functions/_shared/tier-evaluator.ts', () => ({ evaluateTier: async (_db: unknown, ...args: unknown[]) => void tiers.push(args) }))
const { evaluateQuestProgress } = await import('../../supabase/functions/_shared/quest-tracker.ts')

const TEAM = '00000000-0000-4000-8000-0000000000a1'
const APP = '00000000-0000-4000-8000-0000000000b1'
const SECOND_APP = '00000000-0000-4000-8000-0000000000b2'
const PERSON = '00000000-0000-4000-8000-0000000000c1'

const quest = async (o: { steps?: string[]; points?: number; repeatable?: boolean; app?: string | null; days?: number } = {}) =>
  (await pg.query<{ id: string }>(
    `insert into reward_quests (organization_id, project_id, name, steps, completion_points, repeatable, expires_after_days) values ($1, $2, 'Q', $3, $4, $5, $6) returning id`,
    [TEAM, o.app === undefined ? APP : o.app, JSON.stringify((o.steps ?? ['a', 'b']).map((action) => ({ action, label: action }))), o.points ?? 150, o.repeatable ?? false, o.days ?? null])).rows[0]!.id
/** One batch: its events one after the other, as the activity route sends them. */
const act = async (actions: string, projectId = APP) => {
  for (const action of actions) await evaluateQuestProgress({ endUserId: PERSON, organizationId: TEAM, projectId, action, metadata: {} })
}
const bonuses = async () => (await pg.query<{ p: number }>(`select points_awarded p from end_user_activity order by created_at`)).rows.map((r) => r.p)
const total = async () => (await pg.query<{ t: number }>('select total_points t from end_user_points')).rows[0]?.t ?? 0
/** Moves every completion to this distance from the start of today, UTC. */
const finishedAt = (offset: string) =>
  pg.exec(`update quest_progress set completed_at = (date_trunc('day', now() at time zone 'UTC') + ${offset}) at time zone 'UTC' where status = 'completed'`)
const states = async () => (await pg.query<{ s: string }>('select status s from quest_progress order by created_at, id')).rows.map((r) => r.s)

beforeAll(async () => {
  pg = new PGlite()
  await pg.waitReady
  await pg.exec(`
    create role anon; create role authenticated; create role service_role bypassrls; create schema private;
    create function private.is_org_member(uuid) returns boolean language sql as 'select true';
    create function private.has_org_role(uuid, text[]) returns boolean language sql as 'select true';
    create function set_updated_at() returns trigger language plpgsql as 'begin new.updated_at := now(); return new; end';
    create table organizations (id uuid primary key); create table projects (id uuid primary key);
    create table end_users (id uuid primary key, organization_id uuid not null, opted_in_to_rewards boolean not null default false,
      rewards_consent_at timestamptz, rewards_consent_text text, last_seen_at timestamptz, updated_at timestamptz);
    create table end_user_activity (id uuid primary key default gen_random_uuid(), end_user_id uuid not null references end_users(id) on delete cascade,
      organization_id uuid not null, project_id uuid, action text not null check (length(action) between 1 and 64), points_awarded int not null default 0,
      metadata jsonb, created_at timestamptz not null default clock_timestamp());
    create table end_user_points (end_user_id uuid primary key references end_users(id) on delete cascade, organization_id uuid not null,
      total_points int not null default 0, points_30d int not null default 0, points_lifetime int not null default 0, updated_at timestamptz);
    insert into organizations values ('${TEAM}'); insert into projects values ('${APP}'), ('${SECOND_APP}');
  `)
  await pg.exec(cut(sql('20260517000000_rewards_program'), 'CREATE OR REPLACE FUNCTION private.apply_activity_points()', 'EXECUTE FUNCTION private.apply_activity_points();'))
  await pg.exec(sql('20260517004000_reward_quests'))
  await pg.exec(cut(sql('20260922000010_cron_repairs_and_http_watchdog'), 'alter table public.quest_progress drop constraint', "where status = 'completed';"))
  for (let i = 0; i < 2; i++) await pg.exec(sql('20261224192000_quest_completion_once')) // Applying it twice changes nothing.
}, 60_000)
beforeEach(async () => {
  await pg.exec(`truncate end_users, reward_quests cascade; insert into end_users values ('${PERSON}', '${TEAM}', true, now(), 't1')`)
  for (const list of [warnings, webhooks, tiers]) list.length = 0
})
afterAll(() => pg.close())

describe('a completed quest', () => {
  it('gives exactly its bonus, with all steps in one batch', async () => {
    const id = await quest()
    await act('ab')
    expect([await bonuses(), await total(), await states()]).toEqual([[150], 150, ['completed']])
    expect(webhooks).toMatchObject([{ event: 'reward.quest_completed', quest_id: id, bonus_points: 150 }])
    expect(tiers).toEqual([[PERSON, TEAM, 150]])
    const { rows } = await pg.query(`select a.action, q.completing_activity_id = a.id as linked from quest_progress q join end_user_activity a on true`)
    expect(rows).toEqual([{ action: `quest_completed:${id}`, linked: true }])
  })

  it('gives it once, however often the last step or the whole quest is done again', async () => {
    await quest()
    await act('abbbabab')
    expect([await bonuses(), await states(), webhooks.length]).toEqual([[150], ['completed'], 1])
  })

  it('gives it again when it is repeatable: only for a whole round, and once a day', async () => {
    await quest({ repeatable: true, points: 100 })
    await act('abbabb')
    expect([await bonuses(), await states(), webhooks.length, warnings]).toEqual([[100], ['completed', 'in_progress'], 1, []])
    await finishedAt("interval '-1 second'")
    await act('bb')
    expect([await bonuses(), await total(), await states()]).toEqual([[100, 100], 200, ['completed', 'completed']])
  })

  it('goes by the UTC day, whatever the time zone of the session', async () => {
    try {
      for (const zone of ['Pacific/Kiritimati', 'Etc/GMT+12']) {
        await pg.exec(`truncate reward_quests, end_user_activity cascade; set time zone '${zone}'`)
        await quest({ repeatable: true, steps: ['a'], points: 100 })
        await act('a')
        await finishedAt("interval '0'") // The first moment of today.
        await act('a')
        expect([zone, await bonuses(), await states()]).toEqual([zone, [100], ['completed', 'in_progress']])
        await finishedAt("interval '-1 second'") // The last second of yesterday.
        await act('a')
        expect([zone, await bonuses(), await states()]).toEqual([zone, [100, 100], ['completed', 'completed']])
      }
    } finally {
      await pg.exec("set time zone 'UTC'")
    }
  })

  it('works with one step, and without a bonus', async () => {
    await quest({ steps: ['a'], points: 70 })
    await quest({ steps: ['a'], points: 0 })
    await act('aa')
    expect([await bonuses(), await states(), webhooks.map((w) => w.bonus_points)]).toEqual([[70], ['completed', 'completed'], [70, 0]])
  })
})

describe('no bonus', () => {
  it("for another app's quest; a team-wide one counts in every app", async () => {
    await quest({ app: SECOND_APP, points: 1 })
    await quest({ app: null, points: 2 })
    await act('ab')
    expect(await bonuses()).toEqual([2])
  })

  it('for a person who said no, was never asked, or took the yes back before the last step', async () => {
    await quest()
    for (const answer of ["false, now(), 't1'", 'true, null, null', 'true, now(), null']) {
      await pg.exec(`update end_users set (opted_in_to_rewards, rewards_consent_at, rewards_consent_text) = (${answer})`)
      await act('ab')
    }
    expect([await bonuses(), webhooks]).toEqual([[], []])
  })

  it('after the quest has expired, or when it is switched off', async () => {
    await quest({ days: 1 })
    await act('a')
    await pg.exec(`update quest_progress set expires_at = now() - interval '1 minute'`)
    await act('b')
    expect(await states()).toEqual(['expired'])
    await pg.exec('update reward_quests set enabled = false')
    await act('ab')
    expect(await bonuses()).toEqual([])
  })
})

describe('complete_quest_once', () => {
  it('keeps neither the completion nor the bonus when one fails, and the last step can be done again', async () => {
    await quest()
    await act('a')
    await pg.exec('alter table end_user_activity add constraint broken check (points_awarded < 100)')
    await act('b')
    expect([await bonuses(), await states(), webhooks, warnings]).toEqual([[], ['in_progress'], [], ['quest_complete_failed']])
    await pg.exec('alter table end_user_activity drop constraint broken')
    await act('b')
    expect([await bonuses(), await states()]).toEqual([[150], ['completed']])
  })

  it('completes only from the last step, and a second call for the same row does nothing', async () => {
    await quest({ steps: ['a', 'b', 'c'] })
    await act('a')
    const row = (await pg.query<{ id: string }>('select id from quest_progress')).rows[0]!.id
    const call = async (step: number, app = APP) => (await client.rpc('complete_quest_once', { p_progress_id: row, p_project_id: app, p_step: step })).data
    expect(await call(1)).toMatchObject({ completed: false, reason: 'not_the_last_step' })
    expect(await call(2)).toMatchObject({ completed: false, reason: 'not_at_this_step' })
    await act('b')
    expect(await call(2, SECOND_APP)).toMatchObject({ completed: false })
    expect(await call(2)).toEqual({ completed: true, points: 150 })
    expect(await call(2)).toMatchObject({ completed: false, points: 0 })
    expect(await bonuses()).toEqual([150])
  })

  it('is for the server only', async () => {
    const can = async (role: string) => (await pg.query<{ v: boolean }>(`select has_function_privilege('${role}', 'complete_quest_once(uuid, uuid, integer)', 'execute') v`)).rows[0]!.v
    expect([await can('anon'), await can('authenticated'), await can('service_role')]).toEqual([false, false, true])
  })
})
