/**
 * Migration 20261216232000 on real Postgres (PGlite), against the live shape
 * read on 2026-12-14: a signed-in browser cannot read byok_keys.vault_secret_id
 * (other columns stay readable), the inert release_credits public policy is
 * gone, the billing meter summary is service-role only, and vault_get_secret
 * runs with an empty search_path. Applied twice: it must converge.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const SQL = readFileSync(resolve(__dirname, '../../supabase/migrations/20261216232000_db_hygiene_secret_reads.sql'), 'utf8')

let db: PGlite
const one = async <T>(q: string): Promise<T> => (await db.query<{ v: T }>(q)).rows[0].v

beforeAll(async () => {
  db = new PGlite()
  await db.waitReady
  // The live state before the migration (pg_class / pg_policies / pg_proc, 2026-12-14).
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create table public.byok_keys (id uuid, project_id uuid, provider_slug text, vault_secret_id text, key_hint text, organization_id uuid);
    grant select on public.byok_keys to authenticated;
    create table public.release_credits (id uuid, end_user_id uuid);
    alter table public.release_credits enable row level security;
    create policy end_user_read_own_credits on public.release_credits for select using (end_user_id is not null);
    create table public.usage_events (project_id uuid, event_name text);
    create function public.billing_usage_unsynced_summary(p_event_name text) returns bigint language sql stable
      as $$ select count(*) from public.usage_events where event_name = p_event_name $$;
    grant execute on function public.billing_usage_unsynced_summary(text) to anon, authenticated, service_role;
    create function public.vault_lookup(secret_name text) returns text language sql security definer as $$ select 'v:' || secret_name $$;
    create function public.vault_get_secret(secret_id text) returns text language sql security definer
      set search_path to 'public' as $$ select vault_lookup(secret_id) $$;
    revoke execute on function public.vault_get_secret(text) from public;
    grant execute on function public.vault_get_secret(text) to service_role;
  `)
  expect(await one<boolean>(`select has_column_privilege('authenticated', 'public.byok_keys', 'vault_secret_id', 'SELECT') as v`)).toBe(true)
  await db.exec(SQL)
  await db.exec(SQL)
}, 60_000)
afterAll(() => db.close())

describe('20261216232000 database hygiene', () => {
  it('a signed-in browser reads every byok_keys column except vault_secret_id', async () => {
    expect(await one<boolean>(`select has_column_privilege('authenticated', 'public.byok_keys', 'vault_secret_id', 'SELECT') as v`)).toBe(false)
    for (const col of ['id', 'project_id', 'provider_slug', 'key_hint', 'organization_id']) {
      expect(await one<boolean>(`select has_column_privilege('authenticated', 'public.byok_keys', '${col}', 'SELECT') as v`), col).toBe(true)
    }
    expect(await one<boolean>(`select has_column_privilege('anon', 'public.byok_keys', 'key_hint', 'SELECT') as v`)).toBe(false)
  })

  it('drops the public release_credits policy', async () => {
    expect(await one<number>(`select count(*)::int as v from pg_policies where tablename = 'release_credits'`)).toBe(0)
  })

  it('only the service role may run the billing meter summary', async () => {
    for (const role of ['anon', 'authenticated']) {
      expect(await one<boolean>(`select has_function_privilege('${role}', 'public.billing_usage_unsynced_summary(text)', 'EXECUTE') as v`), role).toBe(false)
    }
    expect(await one<boolean>(`select has_function_privilege('service_role', 'public.billing_usage_unsynced_summary(text)', 'EXECUTE') as v`)).toBe(true)
  })

  it('vault_get_secret has an empty search_path, still resolves, and stays service-role only', async () => {
    expect(await one<string>(`select proconfig[1] as v from pg_proc where proname = 'vault_get_secret'`)).toBe('search_path=""')
    expect(await one<boolean>(`select prosecdef as v from pg_proc where proname = 'vault_get_secret'`)).toBe(true)
    expect(await one<string>(`select public.vault_get_secret('k') as v`)).toBe('v:k')
    expect(await one<boolean>(`select has_function_privilege('authenticated', 'public.vault_get_secret(text)', 'EXECUTE') as v`)).toBe(false)
    expect(await one<boolean>(`select has_function_privilege('service_role', 'public.vault_get_secret(text)', 'EXECUTE') as v`)).toBe(true)
  })
})
