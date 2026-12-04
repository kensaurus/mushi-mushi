/**
 * FILE: rls-enabled-no-policy-migration.runtime.test.ts
 * PURPOSE: Migration 20261204090000 closes Supabase advisor lint 0008
 *          (rls_enabled_no_policy) on public tables that have row level
 *          security on and no policy. Service-role-only tables in this
 *          repo used that shape on purpose (deny by default); the advisor
 *          still flags it. A RESTRICTIVE deny-all policy silences the lint
 *          without opening a client path. service_role keeps BYPASSRLS.
 *
 * OVERVIEW:
 * - Builds the advisor's catalog query on PGlite against a stub schema
 * - Shows the lint hits a table with RLS on and no policy
 * - Applies the migration twice (idempotent) and checks the lint is gone
 * - Leaves a table that already has a policy untouched
 *
 * DEPENDENCIES:
 * - @electric-sql/pglite
 * - packages/server/supabase/migrations/20261204090000_rls_enabled_no_policy.sql
 *
 * USAGE:
 * - pnpm --filter @mushi-mushi/server exec vitest run src/__tests__/rls-enabled-no-policy-migration.runtime.test.ts
 *
 * NOTES:
 * - Does not replay the full migration history. The fixture is the lint
 *   condition, not Mushi's live catalog.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const MIGRATION = readFileSync(
  resolve(__dirname, '../../supabase/migrations/20261204090000_rls_enabled_no_policy.sql'),
  'utf8',
)

/** Supabase database linter 0008: RLS enabled, no policy, public schema. */
const ADVISOR_0008 = `
select c.relname as relname
  from pg_catalog.pg_class c
  join pg_catalog.pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public'
   and c.relkind in ('r', 'p')
   and c.relrowsecurity
   and not exists (select 1 from pg_catalog.pg_policy p where p.polrelid = c.oid)
 order by 1
`

let db: PGlite

describe('migration 20261204090000_rls_enabled_no_policy on Postgres', () => {
  beforeAll(async () => {
    db = new PGlite()
    await db.waitReady
    await db.exec(`
      create role anon nologin;
      create role authenticated nologin;
      create role service_role nologin bypassrls;
      create table public.open_cache (id int primary key, body text);
      create table public.already_gated (id int primary key);
      create table public.rls_off (id int primary key);
      alter table public.open_cache enable row level security;
      alter table public.already_gated enable row level security;
      create policy already_gated_member_select on public.already_gated for select to authenticated using (true);
      grant select on public.open_cache, public.already_gated, public.rls_off to anon, authenticated, service_role;
    `)
  }, 60_000)

  afterAll(async () => {
    await db?.close()
  })

  it('reproduces lint 0008 on a public table with RLS on and no policy', async () => {
    const { rows } = await db.query<{ relname: string }>(ADVISOR_0008)
    expect(rows.map((r) => r.relname)).toEqual(['open_cache'])
  })

  it('adds a restrict deny-all on that table, skips tables that already have a policy, and is idempotent', async () => {
    await db.exec(MIGRATION)
    await db.exec(MIGRATION)
    const { rows } = await db.query<{ relname: string }>(ADVISOR_0008)
    expect(rows).toEqual([])

    const policies = await db.query<{ tablename: string; policyname: string; cmd: string; permissive: string }>(
      `select tablename, policyname, cmd, permissive from pg_policies where schemaname = 'public' order by 1, 2`,
    )
    expect(policies.rows).toEqual([
      { tablename: 'already_gated', policyname: 'already_gated_member_select', cmd: 'SELECT', permissive: 'PERMISSIVE' },
      { tablename: 'open_cache', policyname: 'deny_all_open_cache', cmd: 'ALL', permissive: 'RESTRICTIVE' },
    ])

    const off = await db.query<{ relrowsecurity: boolean }>(`select relrowsecurity from pg_class where relname = 'rls_off'`)
    expect(off.rows[0]?.relrowsecurity).toBe(false)
  })
})
