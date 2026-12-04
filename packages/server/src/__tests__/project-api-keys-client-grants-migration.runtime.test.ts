/**
 * Runs migration 20261204400000_project_api_keys_client_grants on real
 * Postgres (PGlite) against a stub of project_api_keys that carries
 * Supabase's default client grants and an owner insert policy, twice (it must
 * be idempotent). Afterwards no client role can write a key row or read
 * key_hash, the owner read policy still works for key metadata, and
 * service_role keeps full access.
 *
 * It also guards later migrations: none may hand a client role a write on
 * project_api_keys, read of key_hash, or a write policy, because a key row is
 * a working key (key_hash is a plain hash and keys match on it alone).
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const MIGRATIONS = resolve(__dirname, '../../supabase/migrations')
const CLOSING = '20261204400000_project_api_keys_client_grants.sql'
const MIGRATION = readFileSync(join(MIGRATIONS, CLOSING), 'utf8')

let db: PGlite

const one = async <T>(sql: string): Promise<T> => {
  const r = await db.query<{ v: T }>(sql)
  return r.rows[0]!.v
}
const can = (role: string, priv: string) =>
  one<boolean>(`select has_table_privilege('${role}', 'public.project_api_keys', '${priv}') as v`)
const canCol = (role: string, col: string) =>
  one<boolean>(`select has_column_privilege('${role}', 'public.project_api_keys', '${col}', 'SELECT') as v`)

describe('migration 20261204400000_project_api_keys_client_grants on Postgres', () => {
  beforeAll(async () => {
    db = new PGlite()
    await db.waitReady
    await db.exec(`
      create role anon nologin;
      create role authenticated nologin;
      create role service_role nologin;
      create schema auth;
      create function auth.uid() returns uuid language sql stable as $$ select '00000000-0000-0000-0000-0000000000ff'::uuid $$;
      grant usage on schema auth to authenticated;
      create table public.projects (id uuid primary key, owner_id uuid);
      grant select on public.projects to authenticated;
      create table public.project_api_keys (
        id uuid primary key,
        project_id uuid references public.projects(id),
        key_hash text not null,
        key_prefix text not null,
        scopes text[] not null default '{report:write}',
        is_active boolean not null default true
      );
      alter table public.project_api_keys enable row level security;
      grant all on table public.project_api_keys to anon, authenticated, service_role;
      create policy api_keys_owner_select on public.project_api_keys for select
        using (project_id in (select id from public.projects where owner_id = (select auth.uid())));
      create policy api_keys_owner_insert on public.project_api_keys for insert
        with check (project_id in (select id from public.projects where owner_id = (select auth.uid())));
    `)
    // The stub starts in the state the migration closes.
    expect(await can('authenticated', 'INSERT')).toBe(true)
    expect(await canCol('authenticated', 'key_hash')).toBe(true)
    await db.exec(MIGRATION)
    await db.exec(MIGRATION)
  }, 60_000)

  afterAll(async () => {
    await db?.close()
  })

  it('leaves no client role any write on the table', async () => {
    for (const role of ['anon', 'authenticated']) {
      for (const priv of ['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) {
        expect(await can(role, priv), `${role} ${priv}`).toBe(false)
      }
    }
  })

  it('drops the owner insert policy and keeps the owner read policy', async () => {
    const r = await db.query<{ policyname: string; cmd: string }>(
      `select policyname, cmd from pg_policies where tablename = 'project_api_keys' order by policyname`,
    )
    expect(r.rows).toEqual([{ policyname: 'api_keys_owner_select', cmd: 'SELECT' }])
  })

  it('lets authenticated read key metadata but never key_hash, and anon nothing', async () => {
    expect(await canCol('authenticated', 'key_hash')).toBe(false)
    for (const col of ['id', 'project_id', 'key_prefix', 'scopes', 'is_active']) {
      expect(await canCol('authenticated', col), col).toBe(true)
      expect(await canCol('anon', col), `anon ${col}`).toBe(false)
    }
  })

  it('keeps full access for service_role', async () => {
    for (const priv of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) expect(await can('service_role', priv), priv).toBe(true)
  })

  it('refuses an insert as authenticated, even for a project the caller owns', async () => {
    await db.exec(`insert into public.projects values ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000ff')`)
    await expect(
      db.exec(`
        set role authenticated;
        insert into public.project_api_keys (id, project_id, key_hash, key_prefix)
          values ('00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-000000000001', 'h', 'mushi_x');
      `),
    ).rejects.toThrow(/permission denied for table project_api_keys/)
    await db.exec('reset role')
  })
})

describe('later migrations keep project_api_keys closed to clients', () => {
  const later = readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith('.sql') && f > CLOSING)
    .sort()
  const strip = (sql: string) => sql.replace(/--[^\n]*/g, '')
  const grantsWrite =
    /grant\s+[^;]*\b(all|insert|update|delete|truncate)\b[^;]*\bon\s+(table\s+)?(public\.)?project_api_keys\b[^;]*\bto\s+[^;]*\b(anon|authenticated|public)\b/i
  const grantsHash = /grant\s+select\s*\([^)]*\bkey_hash\b[^)]*\)[^;]*\bon\s+(table\s+)?(public\.)?project_api_keys\b/i
  const grantsAllSelect =
    /grant\s+select\s+on\s+(table\s+)?(public\.)?project_api_keys\b[^;]*\bto\s+[^;]*\b(anon|authenticated|public)\b/i
  const blanketGrant =
    /\bgrant\s+[^;]*\bon\s+all\s+tables\s+in\s+schema\s+public\b[^;]*\bto\s+[^;]*\b(anon|authenticated|public)\b/i
  const writePolicy = /create\s+policy\s+[^;]*\bon\s+(public\.)?project_api_keys\b[^;]*\bfor\s+(all|insert|update|delete)\b/i

  it.each(later.length ? later : ['(none yet)'])('%s', (f) => {
    if (f === '(none yet)') return
    const sql = strip(readFileSync(join(MIGRATIONS, f), 'utf8'))
    expect(sql, 'grants a client role a write on project_api_keys').not.toMatch(grantsWrite)
    expect(sql, 'grants a client role key_hash').not.toMatch(grantsHash)
    expect(sql, 'grants a client role every column (incl. key_hash)').not.toMatch(grantsAllSelect)
    expect(sql, 'adds a client write policy on project_api_keys').not.toMatch(writePolicy)
    expect(sql, 'grants a client role every public table (incl. project_api_keys)').not.toMatch(blanketGrant)
  })

  it('the patterns catch what they are meant to', () => {
    expect('grant insert on table public.project_api_keys to authenticated').toMatch(grantsWrite)
    expect('grant all on project_api_keys to anon, authenticated').toMatch(grantsWrite)
    expect('grant select (id, key_hash) on public.project_api_keys to authenticated').toMatch(grantsHash)
    expect('grant select on public.project_api_keys to authenticated').toMatch(grantsAllSelect)
    expect('create policy p on public.project_api_keys for insert with check (true)').toMatch(writePolicy)
    expect('grant select (id, key_prefix) on table public.project_api_keys to authenticated').not.toMatch(grantsAllSelect)
    expect('grant select on all tables in schema public to authenticated').toMatch(blanketGrant)
    expect('revoke truncate on all tables in schema public from anon, authenticated').not.toMatch(blanketGrant)
  })
})
