/**
 * Runs migration 20261209180100_record_or_remove_live_only_objects on real
 * Postgres (PGlite), twice, against a stub that carries the objects the
 * hosted database had outside any migration. Afterwards the dead and
 * duplicate ones are gone, execute_sql(text) is gone, the member and org
 * read policies stay, and api_keys_owner_select still lets an owner read
 * their key rows. The storage policy drop is skipped, not fatal, for a role
 * that does not own storage.objects (as on hosted Supabase).
 */
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const MIGRATIONS = resolve(__dirname, '../../supabase/migrations')
const MIGRATION = readFileSync(join(MIGRATIONS, '20261209180100_record_or_remove_live_only_objects.sql'), 'utf8')
const STORAGE_BLOCK = MIGRATION.slice(MIGRATION.indexOf('-- storage-policy:begin'), MIGRATION.indexOf('-- storage-policy:end'))

const OWNER = '00000000-0000-4000-8000-0000000000a1'
const STRANGER = '00000000-0000-4000-8000-0000000000b1'
const ORG = '00000000-0000-4000-8000-000000000001'
const PROJECT = '00000000-0000-4000-8000-00000000a001'

let db: PGlite

const SERVICE_TABLES = ['fix_dispatch_jobs', 'billing_customers', 'billing_subscriptions', 'fix_coordinations', 'project_repos', 'usage_events']
const SERVICE_POLICIES: Record<string, string> = {
  fix_dispatch_jobs: 'fix_dispatch_service_role_all',
  billing_customers: 'billing_customers_service_role_all',
  billing_subscriptions: 'billing_subs_service_role_all',
  fix_coordinations: 'fix_coord_service_role_all',
  project_repos: 'project_repos_service_role_all',
  usage_events: 'usage_events_service_role_all',
}

async function policies(): Promise<string[]> {
  const r = await db.query<{ n: string }>(`select schemaname || '.' || tablename || '.' || policyname as n from pg_policies order by 1`)
  return r.rows.map((x) => x.n)
}

describe('migration 20261209180100_record_or_remove_live_only_objects on Postgres', () => {
  beforeAll(async () => {
    db = new PGlite()
    await db.waitReady
    await db.exec(`
      create role anon nologin;
      create role authenticated nologin;
      create role service_role nologin bypassrls;
      create role storage_owner nologin;
      create schema auth;
      create function auth.uid() returns uuid language sql stable
        as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      grant usage on schema auth to anon, authenticated;
      create schema private;
      grant usage on schema private to authenticated;
      create table public.organization_members (organization_id uuid, user_id uuid, role text);
      create function private.is_org_member(org_id uuid) returns boolean language sql security definer stable as $$
        select exists (select 1 from public.organization_members where organization_id = org_id and user_id = auth.uid()) $$;
      create function private.is_project_member(p uuid) returns boolean language sql stable as $$ select false $$;

      create table public.projects (id uuid primary key, owner_id uuid, organization_id uuid);
      alter table public.projects enable row level security;
      grant select on public.projects to authenticated;
      create policy projects_org_member_read on public.projects for select to authenticated using (private.is_org_member(organization_id));
      create policy projects_owner_select on public.projects for select using (owner_id = auth.uid());

      create table public.project_settings (project_id uuid);
      alter table public.project_settings enable row level security;
      create policy org_member_select on public.project_settings for select to authenticated using (private.is_project_member(project_id));
      create policy settings_owner_select on public.project_settings for select
        using (project_id in (select id from public.projects where owner_id = auth.uid()));

      create table public.project_api_keys (id uuid primary key, project_id uuid, key_prefix text, key_hash text);
      alter table public.project_api_keys enable row level security;
      grant select (id, project_id, key_prefix) on public.project_api_keys to authenticated;
      create policy api_keys_owner_select on public.project_api_keys for select
        using (project_id in (select projects.id from public.projects where projects.owner_id = (select auth.uid())));

      create function public.execute_sql(sql text) returns jsonb language plpgsql security definer as $$ begin return null; end $$;

      create schema storage;
      create table storage.objects (id uuid, bucket_id text);
      alter table storage.objects enable row level security;
      create policy screenshots_service_insert on storage.objects for insert to service_role with check (bucket_id = 'screenshots');
    `)
    for (const t of SERVICE_TABLES) {
      await db.exec(`
        create table public.${t} (project_id uuid);
        alter table public.${t} enable row level security;
        create policy ${t}_member_read on public.${t} for select to authenticated using (private.is_project_member(project_id));
        create policy ${SERVICE_POLICIES[t]} on public.${t} to service_role using (true) with check (true);
      `)
    }
    await db.exec(`
      insert into public.organization_members values ('${ORG}', '${OWNER}', 'owner');
      insert into public.projects values ('${PROJECT}', '${OWNER}', '${ORG}');
      insert into public.project_api_keys values ('00000000-0000-4000-8000-0000000000c1', '${PROJECT}', 'mushi_x', 'h');
    `)
    await db.exec(MIGRATION)
    await db.exec(MIGRATION)
  }, 60_000)

  afterAll(async () => {
    await db?.close()
  })

  it('removes the dead and duplicate policies and keeps every member and org read policy', async () => {
    const left = await policies()
    for (const t of SERVICE_TABLES) {
      expect(left).not.toContain(`public.${t}.${SERVICE_POLICIES[t]}`)
      expect(left).toContain(`public.${t}.${t}_member_read`)
    }
    for (const gone of ['public.project_settings.settings_owner_select', 'public.projects.projects_owner_select', 'storage.objects.screenshots_service_insert']) {
      expect(left).not.toContain(gone)
    }
    expect(left).toContain('public.projects.projects_org_member_read')
    expect(left).toContain('public.project_settings.org_member_select')
    expect(left).toContain('public.project_api_keys.api_keys_owner_select')
  })

  it('drops execute_sql(text)', async () => {
    const r = await db.query<{ n: number }>(`select count(*)::int as n from pg_proc where proname = 'execute_sql'`)
    expect(r.rows[0]!.n).toBe(0)
  })

  it('keeps api_keys_owner_select working for the owner, not for others, through the org read policy', async () => {
    const read = async (user: string) => {
      await db.exec('begin')
      try {
        await db.query(`select set_config('request.jwt.claim.sub', $1, true)`, [user])
        await db.exec('set local role authenticated')
        return (await db.query<{ key_prefix: string }>('select key_prefix from public.project_api_keys')).rows
      } finally {
        await db.exec('rollback')
      }
    }
    expect(await read(OWNER)).toEqual([{ key_prefix: 'mushi_x' }])
    expect(await read(STRANGER)).toEqual([])
  })

  it('skips the storage policy, without failing, for a role that does not own storage.objects', async () => {
    const fresh = new PGlite()
    try {
      await fresh.exec(`
        create role storage_owner nologin;
        create role migrator nologin;
        create schema storage;
        create table storage.objects (id uuid, bucket_id text);
        alter table storage.objects owner to storage_owner;
        alter table storage.objects enable row level security;
        create policy screenshots_service_insert on storage.objects for insert with check (true);
        grant usage on schema storage to migrator;
        set role migrator;
      `)
      await expect(fresh.exec(STORAGE_BLOCK)).resolves.toBeDefined()
      await fresh.exec('reset role')
      const r = await fresh.query<{ n: number }>(`select count(*)::int as n from pg_policies where policyname = 'screenshots_service_insert'`)
      expect(r.rows[0]!.n).toBe(1)
    } finally {
      await fresh.close()
    }
  })
})
