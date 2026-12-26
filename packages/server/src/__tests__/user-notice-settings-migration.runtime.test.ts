/**
 * Runs migration 20261225120000_user_notice_settings on real Postgres (PGlite), twice. A person reads their
 * own row and writes none, the row goes with the account, and the job calls the server only while somebody
 * with settings has a device and a switch on. The undo at the top of the file leaves nothing behind.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const MIGRATION = readFileSync(resolve(__dirname, '../../supabase/migrations/20261225120000_user_notice_settings.sql'), 'utf8')
const ME = '00000000-0000-0000-0000-0000000000ff'
const MATE = '00000000-0000-0000-0000-0000000000aa'

let db: PGlite
const rows = async <T>(sql: string): Promise<T[]> => (await db.query<T>(sql)).rows

describe('migration 20261225120000_user_notice_settings on Postgres', () => {
  beforeAll(async () => {
    db = new PGlite()
    await db.waitReady
    await db.exec(`
      create role anon nologin;
      create role authenticated nologin;
      create role service_role nologin;
      create schema auth;
      create table auth.users (id uuid primary key);
      create function auth.uid() returns uuid language sql stable as $$ select '${ME}'::uuid $$;
      grant usage on schema auth to authenticated;
      -- Supabase's default: new tables are open to the client roles until a migration says otherwise.
      alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
      create table public.user_push_subscriptions (user_id uuid);
      -- The policy of the real helper (20261218350000); the session's answer is a switch here.
      create table public.second_step (ok boolean);
      insert into public.second_step values (true);
      grant select on public.second_step to authenticated;
      create function public.require_second_step(t regclass) returns void language plpgsql as $f$ begin
        if not exists (select 1 from pg_policy where polrelid = t and polname = 'second_step_required') then
          execute format('create policy second_step_required on %s as restrictive for all to authenticated using ((select ok from public.second_step))', t);
        end if;
      end $f$;
      create schema mushi;
      create table mushi.calls (fn text);
      create function mushi.cron_http_post(fn text, body jsonb) returns bigint language sql as $$ insert into mushi.calls values (fn) returning 1::bigint $$;
      create schema cron;
      create table cron.job (jobname text primary key, schedule text, command text);
      create function cron.schedule(n text, s text, c text) returns bigint language sql as $$ insert into cron.job values (n, s, c) returning 1::bigint $$;
      create function cron.unschedule(n text) returns boolean language sql as $$ delete from cron.job where jobname = n returning true $$;
      insert into auth.users values ('${ME}'), ('${MATE}');
    `)
    await db.exec(MIGRATION)
    await db.exec(MIGRATION)
    await db.exec(`insert into public.user_notice_settings (user_id, time_zone) values ('${ME}', 'Asia/Tokyo'), ('${MATE}', 'UTC')`)
  }, 60_000)
  afterAll(async () => {
    await db?.close()
  })

  it('nobody reads it before the second step, where one is asked for (ADR 0093)', async () => {
    await db.exec('update public.second_step set ok = false')
    await db.exec('set role authenticated')
    expect(await rows('select user_id from public.user_notice_settings')).toEqual([])
    await db.exec('reset role')
    await db.exec('update public.second_step set ok = true')
  })

  it('a person reads their own row only, and no client role writes or anon reads', async () => {
    await db.exec('set role authenticated')
    expect(await rows('select user_id, critical_at_night, quiet_from, quiet_to from public.user_notice_settings')).toEqual([{ user_id: ME, critical_at_night: false, quiet_from: 22, quiet_to: 8 }])
    await db.exec('reset role')
    for (const role of ['anon', 'authenticated']) {
      for (const priv of ['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) {
        expect(await rows(`select has_table_privilege('${role}', 'public.user_notice_settings', '${priv}') as v`), `${role} ${priv}`).toEqual([{ v: false }])
      }
    }
    expect(await rows(`select has_table_privilege('anon', 'public.user_notice_settings', 'SELECT') as v`)).toEqual([{ v: false }])
  })

  it('one job, which calls only while a person with settings has a device and a switch on', async () => {
    const jobs = await rows<{ jobname: string; schedule: string; command: string }>('select * from cron.job')
    expect(jobs.map((j) => [j.jobname, j.schedule])).toEqual([['mushi-phone-notices', '*/5 * * * *']])
    const calls = async () => {
      await db.exec('truncate mushi.calls')
      await db.exec(jobs[0]!.command)
      return (await rows('select fn from mushi.calls')).length
    }
    expect(await calls()).toBe(0)
    // Two devices are still one call.
    await db.exec(`insert into public.user_push_subscriptions values ('${ME}'), ('${ME}')`)
    expect(await calls()).toBe(1)
    await db.exec(`update public.user_notice_settings set serious = false, ready = false, stuck = false where user_id = '${ME}'`)
    expect(await calls()).toBe(0)
  })

  it('the row goes with the account, and the undo at the top of the file leaves nothing', async () => {
    await db.exec(`delete from auth.users where id = '${MATE}'`)
    expect(await rows('select user_id from public.user_notice_settings')).toEqual([{ user_id: ME }])
    const undo = MIGRATION.split('\n').filter((l) => /^--\s{3}(select|drop)/.test(l)).map((l) => l.replace(/^--\s+/, ''))
    expect(undo).toHaveLength(2)
    await db.exec(undo.join('\n'))
    expect(await rows('select 1 from cron.job')).toEqual([])
    expect(await rows(`select to_regclass('public.user_notice_settings')::text as t`)).toEqual([{ t: null }])
  })
})
