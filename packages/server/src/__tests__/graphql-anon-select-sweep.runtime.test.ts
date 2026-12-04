/**
 * FILE: graphql-anon-select-sweep.runtime.test.ts
 * PURPOSE: Prove Supabase lint 0026 (Public Can See Object in GraphQL Schema)
 *          on grants, then that migration 20261204010000 clears them.
 *
 * OVERVIEW:
 * - pg_graphql lists a public table, view or matview to the anon key when
 *   anon can SELECT any column (table-level, PUBLIC, or column-level).
 * - Row Level Security does not hide that listing.
 * - The sweep revokes anon SELECT (and leftover PUBLIC / column grants)
 *   so the lint has nothing to report. authenticated and service_role keep
 *   the SELECT they already had. New tables do not get anon SELECT.
 *
 * DEPENDENCIES:
 * - @electric-sql/pglite
 * - packages/server/supabase/migrations/20261204010000_graphql_anon_select_sweep.sql
 *
 * USAGE:
 * - pnpm --filter @mushi-mushi/server test src/__tests__/graphql-anon-select-sweep.runtime.test.ts
 *
 * NOTES:
 * - PGlite has no pg_graphql; the lint is the privilege check from
 *   splinter lints/0026_pg_graphql_anon_table_exposed.sql, restricted to
 *   public. That is what makes an object appear in GraphQL introspection.
 * - No live keys. Roles are nologin stubs.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const MIGRATION = readFileSync(
  resolve(__dirname, '../../supabase/migrations/20261204010000_graphql_anon_select_sweep.sql'),
  'utf8',
)

/** Same privilege predicate as splinter lint 0026, public schema only. */
const LINT_0026 = `
select c.relname as name
  from pg_catalog.pg_class c
  join pg_catalog.pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public'
   and c.relkind in ('r', 'v', 'm', 'f')
   and exists (
     select 1
       from pg_catalog.pg_attribute a
      where a.attrelid = c.oid
        and a.attnum > 0
        and not a.attisdropped
        and pg_catalog.has_column_privilege('anon', c.oid, a.attnum, 'SELECT')
   )
 order by 1
`

let db: PGlite

async function names(): Promise<string[]> {
  const { rows } = await db.query<{ name: string }>(LINT_0026)
  return rows.map((r) => r.name)
}

describe('migration 20261204010000_graphql_anon_select_sweep on Postgres', () => {
  beforeAll(async () => {
    db = new PGlite()
    await db.waitReady
    await db.exec(`
      create role anon nologin;
      create role authenticated nologin;
      create role service_role nologin;
      alter default privileges in schema public
        grant select, insert, update, delete on tables to anon, authenticated, service_role;

      create table public.secret_notes (id int, body text);
      revoke all on public.secret_notes from anon, authenticated, service_role, public;
      grant select on public.secret_notes to anon, service_role;

      create table public.member_docs (id int, title text);
      revoke all on public.member_docs from anon, authenticated, service_role, public;
      grant select on public.member_docs to anon, authenticated, service_role;

      create view public.public_board as select id, title from public.member_docs;
      revoke all on public.public_board from anon, authenticated, service_role, public;
      grant select on public.public_board to anon, authenticated;

      create table public.via_public (id int);
      revoke all on public.via_public from anon, authenticated, service_role, public;
      grant select on public.via_public to public;

      create table public.leaderboard (id int, tester_id int, score int);
      revoke all on public.leaderboard from anon, authenticated, service_role, public;
      grant select (id, score) on public.leaderboard to anon, authenticated;
      grant select on public.leaderboard to service_role;
    `)
  }, 60_000)

  afterAll(async () => {
    await db?.close()
  })

  it('lists every public object anon can SELECT, matching lint 0026', async () => {
    expect(await names()).toEqual(['leaderboard', 'member_docs', 'public_board', 'secret_notes', 'via_public'])
  })

  it('hides those objects from anon and keeps signed-in and service-role SELECT', async () => {
    await db.exec(MIGRATION)
    await db.exec(MIGRATION)
    expect(await names()).toEqual([])

    const { rows } = await db.query<{
      rel: string
      anon_sel: boolean
      auth_sel: boolean
      svc_sel: boolean
    }>(`
      select c.relname as rel,
             pg_catalog.has_any_column_privilege('anon', c.oid, 'SELECT') as anon_sel,
             pg_catalog.has_any_column_privilege('authenticated', c.oid, 'SELECT') as auth_sel,
             pg_catalog.has_any_column_privilege('service_role', c.oid, 'SELECT') as svc_sel
        from pg_catalog.pg_class c
        join pg_catalog.pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public'
         and c.relname in ('secret_notes', 'member_docs', 'public_board', 'via_public', 'leaderboard')
       order by 1
    `)
    expect(rows).toEqual([
      { rel: 'leaderboard', anon_sel: false, auth_sel: true, svc_sel: true },
      { rel: 'member_docs', anon_sel: false, auth_sel: true, svc_sel: true },
      { rel: 'public_board', anon_sel: false, auth_sel: true, svc_sel: false },
      { rel: 'secret_notes', anon_sel: false, auth_sel: false, svc_sel: true },
      { rel: 'via_public', anon_sel: false, auth_sel: true, svc_sel: true },
    ])
  })

  it('does not grant SELECT on a new public table to anon', async () => {
    await db.exec(`create table public.created_after_sweep (id int)`)
    expect(await names()).toEqual([])
    const { rows } = await db.query<{ anon_sel: boolean; auth_sel: boolean }>(`
      select pg_catalog.has_any_column_privilege('anon', 'public.created_after_sweep'::regclass, 'SELECT') as anon_sel,
             pg_catalog.has_any_column_privilege('authenticated', 'public.created_after_sweep'::regclass, 'SELECT') as auth_sel
    `)
    expect(rows[0]).toEqual({ anon_sel: false, auth_sel: true })
  })
})
