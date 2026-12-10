/**
 * FILE: packages/server/src/__tests__/guest-app-rows-read-only.runtime.test.ts
 * PURPOSE: Migration 20261216190100 on real Postgres (PGlite), security review r5 round 5. An app
 *          row on an app of a team the person is not on reads, never writes: project_access_role
 *          (and project_access_roles), prompt_actor_role and private.is_project_manager. The app's
 *          owner and anyone on the team keep what they had. The "before" answers are production's
 *          definitions (pg_proc, 2026-12-10).
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const SQL = readFileSync(resolve(__dirname, '../../supabase/migrations/20261216190100_guest_app_rows_read_only.sql'), 'utf8')
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const TEAM = id(1), APP = id(2)
const OWNER = id(11), GUEST_ADMIN = id(12), MEMBER_APP_ADMIN = id(13), TEAM_ADMIN = id(14), TEAM_VIEWER_APP_ADMIN = id(15), STRANGER = id(16)
const OUTSIDER = id(17), TEAMMATE = id(18)
const RLS = /row-level security/

let db: PGlite
const role = async (user: string) => (await db.query<{ r: string | null }>('select public.project_access_role($1, $2) as r', [user, APP])).rows[0]!.r
const roles = async (user: string) => (await db.query<{ role: string | null }>('select role from public.project_access_roles($1, $2)', [user, [APP]])).rows[0]!.role
const prompt = async (user: string) => (await db.query<{ r: string | null }>('select public.prompt_actor_role($2, $1) as r', [user, APP])).rows[0]!.r
async function manager(user: string): Promise<boolean> {
  await db.exec('begin')
  try {
    await db.query(`select set_config('request.jwt.claim.sub', $1, true)`, [user])
    return (await db.query<{ m: boolean }>('select private.is_project_manager($1) as m', [APP])).rows[0]!.m
  } finally {
    await db.exec('rollback')
  }
}

beforeAll(async () => {
  db = new PGlite()
  await db.waitReady
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema auth; create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create schema private;
    create table public.projects (id uuid primary key, owner_id uuid, organization_id uuid not null);
    create table public.organization_members (organization_id uuid, user_id uuid, role text not null);
    create table public.project_members (project_id uuid, user_id uuid, role text not null);
    -- Production's definitions before the migration.
    create function public.project_access_role(p_user_id uuid, p_project_id uuid) returns text language sql stable set search_path to 'public' as $$
      select case when p.owner_id = p_user_id then 'owner' else coalesce(
        (select om.role from public.organization_members om where om.organization_id = p.organization_id and om.user_id = p_user_id limit 1),
        (select pm.role from public.project_members pm where pm.project_id = p.id and pm.user_id = p_user_id limit 1)) end
      from public.projects p where p.id = p_project_id $$;
    create function public.project_access_roles(p_user_id uuid, p_project_ids uuid[]) returns table(project_id uuid, role text) language sql stable set search_path to 'public' as $$
      select u.id, public.project_access_role(p_user_id, u.id) from unnest(p_project_ids) as u(id) $$;
    create function public.prompt_actor_role(p_project_id uuid, p_actor uuid) returns text language sql stable security definer set search_path to 'public' as $$
      select case when exists (select 1 from projects p where p.id = p_project_id and p.owner_id = p_actor) then 'owner' else coalesce(
        (select om.role from projects p join organization_members om on om.organization_id = p.organization_id and om.user_id = p_actor where p.id = p_project_id limit 1),
        (select pm.role from project_members pm where pm.project_id = p_project_id and pm.user_id = p_actor limit 1)) end $$;
    create function private.is_project_manager(p_project_id uuid) returns boolean language sql security definer stable set search_path to 'public', 'auth' as $$
      select exists (select 1 from public.project_members pm where pm.project_id = p_project_id and pm.user_id = (select auth.uid()) and pm.role in ('owner', 'admin')) $$;
    grant usage on schema auth, private to authenticated;
    grant execute on all functions in schema private to authenticated;
    grant select on public.projects, public.organization_members to authenticated;
    grant select, insert, update on public.project_members to authenticated;
    alter table public.project_members enable row level security;
    -- Production's policies (20261209180200), plus a test-only read policy so a manager's update
    -- reaches another person's row and its WITH CHECK is what decides.
    create policy members_read_project_members on public.project_members for select to authenticated using (user_id = (select auth.uid()));
    create policy test_managers_read on public.project_members for select to authenticated using (private.is_project_manager(project_id));
    create policy owners_insert_project_members on public.project_members for insert to authenticated with check (private.is_project_manager(project_id));
    create policy owners_update_project_members on public.project_members for update to authenticated
      using (private.is_project_manager(project_id)) with check (private.is_project_manager(project_id));

    insert into public.projects values ('${APP}', '${OWNER}', '${TEAM}');
    insert into public.organization_members values
      ('${TEAM}', '${OWNER}', 'owner'), ('${TEAM}', '${MEMBER_APP_ADMIN}', 'member'),
      ('${TEAM}', '${TEAM_ADMIN}', 'admin'), ('${TEAM}', '${TEAM_VIEWER_APP_ADMIN}', 'viewer'), ('${TEAM}', '${TEAMMATE}', 'member');
    insert into public.project_members values
      ('${APP}', '${OWNER}', 'owner'), ('${APP}', '${GUEST_ADMIN}', 'admin'),
      ('${APP}', '${MEMBER_APP_ADMIN}', 'admin'), ('${APP}', '${TEAM_VIEWER_APP_ADMIN}', 'admin');
  `)
}, 60_000)
afterAll(() => db.close())

describe('migration 20261216190100: an app row off the team reads, never writes', () => {
  it('before: the guest\'s admin app row made them admin everywhere', async () => {
    expect(await role(GUEST_ADMIN)).toBe('admin')
    expect(await prompt(GUEST_ADMIN)).toBe('admin')
    expect(await manager(GUEST_ADMIN)).toBe(true)
  })

  it('after, run twice: the guest is a viewer; owner, team member and team admin keep their role', async () => {
    await db.exec(SQL)
    await db.exec(SQL)
    // (OUTSIDER and TEAMMATE have no app row yet: the policy tests below add them.)
    for (const f of [role, roles, prompt]) {
      expect(await f(GUEST_ADMIN)).toBe('viewer')
      expect(await f(OWNER)).toBe('owner')
      expect(await f(MEMBER_APP_ADMIN)).toBe('member')
      expect(await f(TEAM_ADMIN)).toBe('admin')
      expect(await f(TEAM_VIEWER_APP_ADMIN)).toBe('viewer')
      expect(await f(STRANGER)).toBeNull()
    }
  })

  it('after: who manages app rows (RLS on project_members)', async () => {
    expect(await manager(GUEST_ADMIN)).toBe(false)
    expect(await manager(TEAM_VIEWER_APP_ADMIN)).toBe(false)
    expect(await manager(MEMBER_APP_ADMIN)).toBe(true)
    expect(await manager(OWNER)).toBe(true)
    expect(await manager(STRANGER)).toBe(false)
  })
})

/** Run `sql` as `user` (authenticated) and roll back; the error text, or null when it worked. */
async function asUser(user: string, sql: string): Promise<string | null> {
  await db.exec('begin')
  try {
    await db.query(`select set_config('request.jwt.claim.sub', $1, true)`, [user])
    await db.exec('set local role authenticated')
    await db.exec(sql)
    return null
  } catch (e) {
    return e instanceof Error ? e.message : String(e)
  } finally {
    await db.exec('rollback')
  }
}
async function rowsChanged(user: string, sql: string): Promise<number> {
  await db.exec('begin')
  try {
    await db.query(`select set_config('request.jwt.claim.sub', $1, true)`, [user])
    await db.exec('set local role authenticated')
    return (await db.query(sql)).rows.length
  } finally {
    await db.exec('rollback')
  }
}
const add = (user: string, r: string) => `insert into public.project_members values ('${APP}', '${user}', '${r}')`

describe('migration 20261216190100: who a manager may make what on an app (project_members policies)', () => {
  // The migration ran in the describe above (twice).
  it('an on-team manager adds an outsider as viewer and a team member as member or admin', async () => {
    expect(await asUser(MEMBER_APP_ADMIN, add(OUTSIDER, 'viewer'))).toBeNull()
    expect(await asUser(MEMBER_APP_ADMIN, add(TEAMMATE, 'member'))).toBeNull()
    expect(await asUser(MEMBER_APP_ADMIN, add(TEAMMATE, 'admin'))).toBeNull()
  })

  it('no manager makes an outsider an admin, member or owner of the app', async () => {
    for (const r of ['admin', 'member', 'owner']) {
      expect(await asUser(MEMBER_APP_ADMIN, add(OUTSIDER, r)), r).toMatch(RLS)
      expect(await asUser(OWNER, add(OUTSIDER, r)), `owner adds ${r}`).toMatch(RLS)
    }
  })

  it('no manager raises an outsider\'s viewer row; a team member\'s row can change', async () => {
    await db.exec(`insert into public.project_members values ('${APP}', '${OUTSIDER}', 'viewer'), ('${APP}', '${TEAMMATE}', 'viewer')`)
    expect(await asUser(MEMBER_APP_ADMIN, `update public.project_members set role = 'admin' where user_id = '${OUTSIDER}'`)).toMatch(RLS)
    expect(await rowsChanged(MEMBER_APP_ADMIN, `update public.project_members set role = 'admin' where user_id = '${TEAMMATE}' returning user_id`)).toBe(1)
  })

  it('a guest admin and a team viewer with an admin row manage nothing', async () => {
    expect(await asUser(GUEST_ADMIN, add(TEAMMATE, 'viewer'))).toMatch(RLS)
    expect(await asUser(TEAM_VIEWER_APP_ADMIN, add(TEAMMATE, 'viewer'))).toMatch(RLS)
  })
})
