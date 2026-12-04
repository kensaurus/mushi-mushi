/**
 * FILE: rls-enabled-no-policy-migration.runtime.test.ts
 * PURPOSE: Migration 20261204090000 closes Supabase advisor lint 0008
 *          (rls_enabled_no_policy) on public tables that have row level
 *          security on and no policy. Service-role-only tables in this
 *          repo used that shape on purpose (deny by default); the advisor
 *          still flags it. A PERMISSIVE deny-all policy silences the lint
 *          without opening a client path, and a later permissive policy
 *          can grant access. service_role keeps BYPASSRLS.
 *
 * OVERVIEW:
 * - Builds the advisor's catalog query on PGlite against a stub schema
 * - Shows the lint hits a table with RLS on and no policy
 * - Applies the migration inside a transaction and checks lock_timeout
 *   is 5s during it and back to 0 after commit
 * - Checks the deny-all policy is PERMISSIVE, skips tables that already
 *   have a policy, and is idempotent
 * - Seeds a row and queries as anon, authenticated, and service_role
 * - Adds a permissive client policy and checks that role can read and write
 * - Checks docs/stats.md moves only the migration counts
 *
 * DEPENDENCIES:
 * - @electric-sql/pglite
 * - packages/server/supabase/migrations/20261204090000_rls_enabled_no_policy.sql
 * - deploy/helm/migrations/20261204090000_rls_enabled_no_policy.sql
 *
 * USAGE:
 * - pnpm --filter @mushi-mushi/server exec vitest run src/__tests__/rls-enabled-no-policy-migration.runtime.test.ts
 *
 * NOTES:
 * - Does not replay the full migration history. The fixture is the lint
 *   condition, not Mushi's live catalog.
 * - The Postgres tests share one database and run in source order.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const REPO_ROOT = resolve(__dirname, '../../../..')
const MIGRATION_PATH = resolve(
  __dirname,
  '../../supabase/migrations/20261204090000_rls_enabled_no_policy.sql',
)
const HELM_MIGRATION_PATH = resolve(
  REPO_ROOT,
  'deploy/helm/migrations/20261204090000_rls_enabled_no_policy.sql',
)
const MIGRATION = readFileSync(MIGRATION_PATH, 'utf8')
const HELM_MIGRATION = readFileSync(HELM_MIGRATION_PATH, 'utf8')

const PERMISSIVE_DENY =
  'CREATE POLICY %I ON public.%I AS PERMISSIVE FOR ALL TO public USING (false) WITH CHECK (false)'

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

function sqlMigrationCount(dir: string): number {
  return readdirSync(dir).filter((name) => name.endsWith('.sql')).length
}

let db: PGlite

async function lockTimeout(): Promise<string> {
  const { rows } = await db.query<{ v: string }>(`select current_setting('lock_timeout') as v`)
  return rows[0]?.v ?? ''
}

async function asRole<T>(role: string, run: () => Promise<T>): Promise<T> {
  await db.exec(`set role ${role}`)
  try {
    return await run()
  } finally {
    await db.exec('reset role')
  }
}

async function selectOpenCache(): Promise<Array<{ id: number; body: string }>> {
  const { rows } = await db.query<{ id: number; body: string }>(
    `select id, body from public.open_cache order by id`,
  )
  return rows
}

/** Apply the migration in one transaction. A failed assertion rolls it back so the next test is not stuck in an aborted transaction. */
async function applyMigration(): Promise<void> {
  await db.exec('begin')
  try {
    await db.exec(MIGRATION)
    expect(await lockTimeout()).toBe('5s')
    await db.exec('commit')
  } catch (err) {
    await db.exec('rollback')
    throw err
  }
  expect(await lockTimeout()).toBe('0')
}

describe('migration 20261204090000_rls_enabled_no_policy source', () => {
  it('sets a transaction-local lock_timeout before the permissive deny-all policy in both copies', () => {
    expect(HELM_MIGRATION).toBe(MIGRATION)
    const setAt = MIGRATION.indexOf("set local lock_timeout = '5s';")
    const policyAt = MIGRATION.indexOf(PERMISSIVE_DENY)
    expect(setAt).toBeGreaterThanOrEqual(0)
    expect(policyAt).toBeGreaterThan(setAt)
    expect(MIGRATION).not.toMatch(/AS RESTRICTIVE/)
  })

  it('keeps the migration counts in docs/stats.md and leaves the other snapshot lines', () => {
    const stats = readFileSync(resolve(REPO_ROOT, 'docs/stats.md'), 'utf8')
    const sqlCount = sqlMigrationCount(resolve(REPO_ROOT, 'packages/server/supabase/migrations'))
    const helmCount = sqlMigrationCount(resolve(REPO_ROOT, 'deploy/helm/migrations'))
    expect(stats.startsWith('# Mushi docs stats (2026-10-01)\n')).toBe(true)
    expect(stats).toContain('| TypeScript lines | ~407K (407,217) |')
    expect(stats).toContain('| TypeScript files | 1,886 |')
    expect(stats).toContain('| Workspace packages | 44 |')
    expect(stats).toContain('| Publishable @mushi-mushi/* | 36 |')
    expect(stats).toContain('| Edge functions | 59 |')
    expect(stats).not.toContain('2026-12-04')
    expect(stats).not.toContain('762,313')
    expect(stats).not.toContain('| Edge functions | 81 |')
    expect(stats).toContain(`| SQL migrations | ${sqlCount} |`)
    expect(stats).toContain(`| Helm migration mirror | ${helmCount} |`)
    expect(sqlCount).toBe(helmCount)
  })
})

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
      grant select, insert on public.open_cache to anon, authenticated, service_role;
      grant select on public.already_gated, public.rls_off to anon, authenticated, service_role;
      insert into public.open_cache (id, body) values (1, 'secret');
    `)
  }, 60_000)

  afterAll(async () => {
    await db?.close()
  })

  it('reproduces lint 0008 on a public table with RLS on and no policy', async () => {
    const { rows } = await db.query<{ relname: string }>(ADVISOR_0008)
    expect(rows.map((r) => r.relname)).toEqual(['open_cache'])
  })

  it('bounds lock_timeout to the migration transaction', async () => {
    expect(await lockTimeout()).toBe('0')
    await applyMigration()
  })

  it('adds a permissive deny-all on that table, skips tables that already have a policy, and is idempotent', async () => {
    await applyMigration()

    const { rows } = await db.query<{ relname: string }>(ADVISOR_0008)
    expect(rows).toEqual([])

    const policies = await db.query<{ tablename: string; policyname: string; cmd: string; permissive: string }>(
      `select tablename, policyname, cmd, permissive from pg_policies where schemaname = 'public' order by 1, 2`,
    )
    expect(policies.rows).toEqual([
      { tablename: 'already_gated', policyname: 'already_gated_member_select', cmd: 'SELECT', permissive: 'PERMISSIVE' },
      { tablename: 'open_cache', policyname: 'deny_all_open_cache', cmd: 'ALL', permissive: 'PERMISSIVE' },
    ])

    const off = await db.query<{ relrowsecurity: boolean }>(`select relrowsecurity from pg_class where relname = 'rls_off'`)
    expect(off.rows[0]?.relrowsecurity).toBe(false)
  })

  it('blocks anon and authenticated, keeps service_role, and lets a later permissive policy grant access', async () => {
    expect(await asRole('anon', selectOpenCache)).toEqual([])
    expect(await asRole('authenticated', selectOpenCache)).toEqual([])
    expect(await asRole('service_role', selectOpenCache)).toEqual([{ id: 1, body: 'secret' }])
    await expect(
      asRole('anon', () => db.query(`insert into public.open_cache (id, body) values (9, 'anon')`)),
    ).rejects.toThrow(/row-level security/)
    await expect(
      asRole('authenticated', () => db.query(`insert into public.open_cache (id, body) values (8, 'auth')`)),
    ).rejects.toThrow(/row-level security/)
    await asRole('service_role', () => db.query(`insert into public.open_cache (id, body) values (2, 'svc')`))
    expect(await asRole('service_role', selectOpenCache)).toEqual([
      { id: 1, body: 'secret' },
      { id: 2, body: 'svc' },
    ])

    await db.exec(`
      create policy open_cache_authenticated_all
        on public.open_cache
        for all
        to authenticated
        using (true)
        with check (true);
    `)

    expect(await asRole('authenticated', selectOpenCache)).toEqual([
      { id: 1, body: 'secret' },
      { id: 2, body: 'svc' },
    ])
    await asRole('authenticated', () => db.query(`insert into public.open_cache (id, body) values (3, 'client')`))
    expect(await asRole('authenticated', selectOpenCache)).toEqual([
      { id: 1, body: 'secret' },
      { id: 2, body: 'svc' },
      { id: 3, body: 'client' },
    ])
    expect(await asRole('anon', selectOpenCache)).toEqual([])
    await expect(
      asRole('anon', () => db.query(`insert into public.open_cache (id, body) values (7, 'anon-again')`)),
    ).rejects.toThrow(/row-level security/)
    expect(await asRole('service_role', selectOpenCache)).toEqual([
      { id: 1, body: 'secret' },
      { id: 2, body: 'svc' },
      { id: 3, body: 'client' },
    ])

    await db.exec('begin')
    await db.exec(MIGRATION)
    await db.exec('commit')
    const policies = await db.query<{ tablename: string; policyname: string; permissive: string }>(
      `select tablename, policyname, permissive from pg_policies where schemaname = 'public' and tablename = 'open_cache' order by 2`,
    )
    expect(policies.rows).toEqual([
      { tablename: 'open_cache', policyname: 'deny_all_open_cache', permissive: 'PERMISSIVE' },
      { tablename: 'open_cache', policyname: 'open_cache_authenticated_all', permissive: 'PERMISSIVE' },
    ])
    expect(await asRole('authenticated', selectOpenCache)).toEqual([
      { id: 1, body: 'secret' },
      { id: 2, body: 'svc' },
      { id: 3, body: 'client' },
    ])
  })
})
