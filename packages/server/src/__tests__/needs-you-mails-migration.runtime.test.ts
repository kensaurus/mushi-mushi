/**
 * Runs migration 20270101154000_needs_you_mails on real Postgres (PGlite), twice. The mails are off, the job
 * calls the server only once they are switched on, no client role reads the table, the row goes with the
 * account, and the undo at the top of the file leaves nothing behind.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const MIGRATION = readFileSync(resolve(__dirname, '../../supabase/migrations/20270101154000_needs_you_mails.sql'), 'utf8')
const ME = '00000000-0000-0000-0000-0000000000ff'
let db: PGlite
const rows = async <T>(sql: string): Promise<T[]> => (await db.query<T>(sql)).rows

describe('migration 20270101154000_needs_you_mails on Postgres', () => {
  beforeAll(async () => {
    db = new PGlite()
    await db.waitReady
    await db.exec(`
      create role anon nologin;
      create role authenticated nologin;
      create role service_role nologin;
      create function public.require_second_step(regclass) returns void language sql as $$ select $$;
      create schema auth;
      create table auth.users (id uuid primary key);
      alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
      create table public.mushi_runtime_config (key text primary key, value text, updated_at timestamptz);
      create schema mushi;
      create table mushi.calls (fn text, body jsonb);
      create function mushi.cron_http_post(fn text, body jsonb) returns bigint language sql as $$ insert into mushi.calls values (fn, body) returning 1::bigint $$;
      create schema cron;
      create table cron.job (jobname text primary key, schedule text, command text);
      create function cron.schedule(n text, s text, c text) returns bigint language sql as $$ insert into cron.job values (n, s, c) returning 1::bigint $$;
      create function cron.unschedule(n text) returns boolean language sql as $$ delete from cron.job where jobname = n returning true $$;
      insert into auth.users values ('${ME}');
    `)
    await db.exec(MIGRATION)
    await db.exec(MIGRATION)
  }, 60_000)
  afterAll(async () => {
    await db?.close()
  })

  it('no client role reads or writes it', async () => {
    for (const role of ['anon', 'authenticated']) {
      for (const priv of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
        expect(await rows(`select has_table_privilege('${role}', 'public.needs_you_mails', '${priv}') as v`), `${role} ${priv}`).toEqual([{ v: false }])
      }
    }
    expect(await rows(`select relrowsecurity as v from pg_class where oid = 'public.needs_you_mails'::regclass`)).toEqual([{ v: true }])
  })

  it('is off, calls the server once it is on, and running the file again does not switch it off', async () => {
    const jobs = await rows<{ jobname: string; schedule: string; command: string }>('select * from cron.job')
    expect(jobs.map((j) => [j.jobname, j.schedule])).toEqual([['mushi-needs-you-mails', '52 * * * *']])
    await db.exec(jobs[0]!.command)
    expect(await rows('select * from mushi.calls')).toEqual([])
    const on = MIGRATION.split('\n').find((l) => l.startsWith('--   update public.mushi_runtime_config'))!
    await db.exec(on.replace(/^--\s+/, ''))
    await db.exec(MIGRATION)
    await db.exec(jobs[0]!.command)
    expect(await rows('select * from mushi.calls')).toEqual([{ fn: 'api-repo/v1/internal/notices/tick', body: { trigger: 'cron', way: 'email' } }])
  })

  it('the row goes with the account, and the undo leaves nothing', async () => {
    await db.exec(`insert into public.needs_you_mails (user_id) values ('${ME}'); delete from auth.users`)
    expect(await rows('select 1 from public.needs_you_mails')).toEqual([])
    const undo = MIGRATION.split('\n').filter((l) => /^--\s{3}(select|drop|delete)/.test(l)).map((l) => l.replace(/^--\s+/, ''))
    expect(undo).toHaveLength(3)
    await db.exec(undo.join('\n'))
    expect(await rows('select 1 from cron.job')).toEqual([])
    expect(await rows('select 1 from public.mushi_runtime_config')).toEqual([])
    expect(await rows(`select to_regclass('public.needs_you_mails')::text as t`)).toEqual([{ t: null }])
  })
})
