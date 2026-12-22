/**
 * Report ec70e4b8, on real Postgres (PGlite) with the repo's own migrations: integration_health_daily
 * and project_group_members get a foreign key to projects. A project with health history must still
 * be deletable: the history's trigger used to write a row for the project that had just gone, which
 * the new key refuses. Runs supabase/tests/project_id_foreign_keys.test.sql too, so CI runs that file.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const SUPABASE = resolve(__dirname, '../../supabase')
const sql = (path: string) => readFileSync(resolve(SUPABASE, path), 'utf8')
const KEYS = sql('migrations/20261222130000_project_id_foreign_keys.sql')
const DAILY = sql('migrations/20261031061600_integration_health_daily_rollup.sql')
const CONTRACT = sql('tests/project_id_foreign_keys.test.sql')
/** One table as its migration creates it. */
const table = (path: string, name: string) => {
  const s = sql(path)
  const at = s.search(new RegExp(`create table if not exists public\\.${name} `, 'i'))
  return s.slice(at, s.indexOf('\n);', at) + 3)
}
const GROUPS = 'migrations/20261006100000_project_groups.sql'
const HISTORY = 'migrations/20260418000350_schema_drift_project_members.sql'

const P = '00000000-0000-4000-8000-000000000001'
let pg: PGlite
beforeEach(async () => {
  pg = new PGlite()
  await pg.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key, email text);
    create table public.organizations (id uuid primary key, slug text, name text, owner_id uuid, plan_id text);
    create table public.projects (id uuid primary key, name text, slug text, owner_id uuid, organization_id uuid, unique (id, organization_id));
  `)
  await pg.exec(table(HISTORY, 'integration_health_history'))
  await pg.exec(table(GROUPS, 'project_groups'))
  await pg.exec(table(GROUPS, 'project_group_members'))
  await pg.exec(DAILY)
}, 60_000)
afterEach(() => pg.close())

const seed = () =>
  pg.exec(`insert into public.projects (id, name) values ('${P}', 'App');
    insert into public.integration_health_history (project_id, kind, status) values ('${P}', 'sentry', 'ok'), ('${P}', 'sentry', 'down');`)
const count = async (from: string) => (await pg.query<{ n: number }>(`select count(*)::int as n from ${from}`)).rows[0]!.n
const keys = () => count(`pg_constraint where conname like '%\\_project\\_id\\_fkey' and convalidated and conrelid in ('public.integration_health_daily'::regclass, 'public.project_group_members'::regclass)`)

describe('foreign keys to projects', () => {
  it('passes the SQL contract: a project with history is deleted with its rows, another keeps its own', async () => {
    await pg.exec(KEYS)
    await expect(pg.exec(CONTRACT)).resolves.toBeDefined()
  })

  it('the contract fails without the migration', async () => {
    await expect(pg.exec(CONTRACT)).rejects.toThrow(/validated foreign key/)
  })

  it('the key without the new function refuses the delete: why both are in one transaction', async () => {
    await pg.exec(KEYS)
    // The function as it was before.
    await pg.exec(DAILY.slice(DAILY.indexOf('create or replace function public.integration_health_daily_apply'), DAILY.indexOf('revoke execute')))
    await seed()
    await expect(pg.exec(`delete from public.projects where id = '${P}'`)).rejects.toThrow(/foreign key/)
  })

  it('a row that names no project stops the migration, and nothing of it stays', async () => {
    await pg.exec(`insert into public.integration_health_daily (project_id, kind, day) values ('${P}', 'sentry', current_date)`)
    await expect(pg.exec(KEYS)).rejects.toThrow(/integration_health_daily has 1 rows/)
    await pg.exec('rollback')
    expect(await keys()).toBe(0)
    expect(await count('public.integration_health_daily')).toBe(1)
    const fn = await pg.query<{ d: string }>(`select pg_get_functiondef('public.integration_health_daily_apply()'::regprocedure) as d`)
    expect(fn.rows[0]!.d).not.toContain('public.projects')
  })

  it('runs twice', async () => {
    await pg.exec(KEYS)
    await pg.exec(KEYS)
    expect(await keys()).toBe(2)
  })
})
