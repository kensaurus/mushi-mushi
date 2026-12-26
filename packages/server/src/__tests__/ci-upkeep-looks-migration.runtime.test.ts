/**
 * Upkeep's looks at the CI (ADR 0162) on real Postgres (PGlite), migration 20261227130000: who may read, what the
 * tables refuse, that it can run twice, and the way back.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { CI_RULE_ID } from '../../supabase/functions/_shared/ci-upkeep-answers.ts'

const read = (f: string) => readFileSync(resolve(__dirname, '../../supabase', f), 'utf8')
const SQL = read('migrations/20261227130000_ci_upkeep_looks.sql')
const BACK = read('scripts/20261227130000_ci_upkeep_looks.rollback.sql')
const APP = '00000000-0000-4000-8000-000000000001'
const PERSON = '00000000-0000-4000-8000-000000000002'
const HASH = 'a'.repeat(40)
const KEY = 'b'.repeat(64)

const BASE = `
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
grant usage on schema public to authenticated, service_role, anon;
create schema auth; create table auth.users (id uuid primary key);
create function public.require_second_step(t regclass) returns void language plpgsql as $$ begin
  if exists (select 1 from pg_policy where polrelid = t and polname = 'second_step_required') then return; end if;
  execute format('create policy second_step_required on %s as restrictive for all to authenticated using (true)', t); end $$;
create table public.projects (id uuid primary key);
create table public.project_settings (project_id uuid primary key references public.projects(id) on delete cascade);
create table public.gate_runs (id uuid primary key default gen_random_uuid(), project_id uuid not null references public.projects(id) on delete cascade, gate text not null,
  constraint gate_runs_gate_check check (gate = any (array['radar', 'upkeep']::text[])));
create table public.ci_jobs (id int primary key);
insert into public.ci_jobs values (1);
insert into auth.users values ('${PERSON}');
insert into public.projects values ('${APP}');
insert into public.project_settings values ('${APP}');
insert into public.gate_runs (project_id, gate) values ('${APP}', 'radar'), ('${APP}', 'upkeep');
`
const TABLES = ['ci_commit_trees', 'ci_upkeep_answers']
let db: PGlite
const bad = (sql: string) => expect(db.exec(sql), sql).rejects.toThrow()
const tree = (sha = HASH, hash = HASH, repo = 'example/shop') => `insert into public.ci_commit_trees (project_id, repo, sha, tree) values ('${APP}', '${repo}', '${sha}', '${hash}')`
const answer = (said: string, key: string | null = KEY, rule = CI_RULE_ID.tiny_job) => `insert into public.ci_upkeep_answers (project_id, rule, finding_key, answer, answered_by) values ('${APP}', '${rule}', ${key ? `'${key}'` : 'null'}, '${said}', '${PERSON}')`
const n = async (table: string) => (await db.query<{ n: number }>(`select count(*)::int as n from ${table}`)).rows[0]!.n

beforeAll(async () => {
  db = new PGlite()
  await db.exec(BASE)
  await db.exec(`begin; ${SQL} commit;`)
  await db.exec(`begin; ${SQL} commit;`)
}, 60_000)
afterAll(() => db.close())

describe('CI upkeep looks', () => {
  it('is off for every app, and keeps the gates there were', async () => {
    expect((await db.query('select ci_upkeep_enabled from public.project_settings')).rows).toEqual([{ ci_upkeep_enabled: false }])
    for (const gate of ['radar', 'upkeep', 'ci_upkeep']) await db.exec(`insert into public.gate_runs (project_id, gate) values ('${APP}', '${gate}')`)
    await bad(`insert into public.gate_runs (project_id, gate) values ('${APP}', 'other')`)
    expect((await db.query('select conname from pg_constraint where not convalidated')).rows).toEqual([])
  })
  it('takes hashes and names only', async () => {
    await db.exec(tree())
    await bad(tree())
    await bad(tree('main'))
    await bad(tree('c'.repeat(40), 'x'))
    await bad(tree('c'.repeat(40), HASH, 'not a repository'))
  })
  it('takes every rule of the code, one answer for each find, and a switch back on without one', async () => {
    for (const rule of Object.values(CI_RULE_ID)) await db.exec(answer('useful', KEY, rule))
    await bad(answer('not_useful'))
    await bad(answer('useful', null))
    await bad(answer('rule_on'))
    await bad(answer('maybe', 'c'.repeat(64)))
    await db.exec(answer('rule_on', null))
    await db.exec(answer('rule_on', null))
  })
  it('only the server reaches the tables', async () => {
    for (const table of TABLES) {
      for (const role of ['anon', 'authenticated']) await bad(`begin; set local role ${role}; select * from public.${table};`).finally(() => db.exec('rollback'))
      await db.exec(`begin; set local role service_role; select * from public.${table}; rollback;`)
    }
  })
  it('keeps an answer when its person is gone, and nothing when the app is gone', async () => {
    await db.exec(`delete from auth.users where id = '${PERSON}'`)
    expect(await n('public.ci_upkeep_answers where answered_by is null')).toBe(6)
    await db.exec(`begin; delete from public.projects where id = '${APP}'`)
    expect(await Promise.all(TABLES.map((t) => n(`public.${t}`)))).toEqual([0, 0])
    await db.exec('rollback')
  })
  it('where a job came from is not known for the jobs from before', async () => {
    expect((await db.query('select from_fork from public.ci_jobs')).rows).toEqual([{ from_fork: null }])
  })
  it('the way back takes away what came, and the migration can run again', async () => {
    await db.exec(BACK)
    expect((await db.query<{ gate: string }>('select distinct gate from public.gate_runs order by gate')).rows.map((r) => r.gate)).toEqual(['radar', 'upkeep'])
    await bad(`insert into public.gate_runs (project_id, gate) values ('${APP}', 'ci_upkeep')`)
    await db.exec(`insert into public.gate_runs (project_id, gate) values ('${APP}', 'upkeep')`)
    for (const table of TABLES) await bad(`select * from public.${table}`)
    await bad('select ci_upkeep_enabled from public.project_settings')
    await bad('select from_fork from public.ci_jobs')
    await db.exec(`begin; ${SQL} commit;`)
  })
})
