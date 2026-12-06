/**
 * Runs migration 20261209180000_align_project_report_write_policies on real
 * Postgres (PGlite), twice (it must be idempotent), against a stub of
 * projects / reports / organization_members that carries the organization
 * policies from 20260428000300 plus the three owner-only write policies the
 * migration drops, as the hosted database had them.
 *
 * Before: a signed-in user who belongs to no organization but their own can
 * create a project in another organization, move their own project there,
 * and update a report row directly. After: the organization policies alone
 * decide; an owner or admin still creates and changes projects in their own
 * organization.
 *
 * It also guards later migrations: none may add a client write policy on
 * projects that skips the organization role check, or a client UPDATE
 * policy on reports.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const MIGRATIONS = resolve(__dirname, '../../supabase/migrations')
const CLOSING = '20261209180000_align_project_report_write_policies.sql'
const MIGRATION = readFileSync(join(MIGRATIONS, CLOSING), 'utf8')

// Two organizations. ORG_A: OWNER_A (owner), ADMIN_A (admin). ORG_B: OTHER (owner), who is in no other org.
const ORG_A = '0000000a-0000-4000-8000-000000000001'
const ORG_B = '0000000b-0000-4000-8000-000000000001'
const OWNER_A = '0000000a-0000-4000-8000-0000000000a1'
const ADMIN_A = '0000000a-0000-4000-8000-0000000000a2'
const OTHER = '0000000b-0000-4000-8000-0000000000b1'
const PROJECT_A = '0000000a-0000-4000-8000-00000000a001'
const PROJECT_B = '0000000b-0000-4000-8000-00000000b001'
const REPORT_B = '0000000b-0000-4000-8000-0000000b0001'

let db: PGlite

/** Run sql as `authenticated` with auth.uid() = user, in a transaction that always rolls back. */
async function asUser(user: string, sql: string): Promise<{ error: string | null; rows: number }> {
  await db.exec('begin')
  try {
    await db.query(`select set_config('request.jwt.claim.sub', $1, true)`, [user])
    await db.exec('set local role authenticated')
    const r = await db.query(sql)
    return { error: null, rows: r.affectedRows ?? r.rows.length }
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err), rows: 0 }
  } finally {
    await db.exec('rollback')
  }
}

const insertProject = (id: string, owner: string, org: string) =>
  `insert into public.projects (id, name, owner_id, organization_id) values ('${id}', 'p', '${owner}', '${org}')`
const moveProject = (id: string, org: string) => `update public.projects set organization_id = '${org}' where id = '${id}'`
const NEW_ID = '00000000-0000-4000-8000-00000000ffff'
const RLS = /row-level security/

describe('migration 20261209180000_align_project_report_write_policies on Postgres', () => {
  beforeAll(async () => {
    db = new PGlite()
    await db.waitReady
    await db.exec(`
      create role anon nologin;
      create role authenticated nologin;
      create role service_role nologin bypassrls;
      create schema auth;
      create function auth.uid() returns uuid language sql stable
        as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      grant usage on schema auth to anon, authenticated;
      create schema private;
      grant usage on schema private to anon, authenticated;

      create table public.organizations (id uuid primary key, name text not null);
      create table public.organization_members (
        organization_id uuid not null references public.organizations(id),
        user_id uuid not null,
        role text not null,
        primary key (organization_id, user_id)
      );
      create function private.has_org_role(org_id uuid, roles text[]) returns boolean
        language sql security definer stable set search_path = public, auth as $$
        select exists (select 1 from public.organization_members om
          where om.organization_id = org_id and om.user_id = auth.uid() and om.role = any(roles)) $$;
      create function private.is_org_member(org_id uuid) returns boolean
        language sql security definer stable set search_path = public, auth as $$
        select exists (select 1 from public.organization_members om
          where om.organization_id = org_id and om.user_id = auth.uid()) $$;

      create table public.projects (
        id uuid primary key,
        name text not null,
        owner_id uuid not null,
        organization_id uuid not null references public.organizations(id)
      );
      create table public.reports (id uuid primary key, project_id uuid not null references public.projects(id), status text not null);

      -- Supabase's default client grants.
      grant select, insert, update, delete on public.projects, public.reports to anon, authenticated, service_role;
      alter table public.projects enable row level security;
      alter table public.reports enable row level security;

      -- 20260428000300_org_access_policies
      create policy projects_org_member_read on public.projects for select to authenticated
        using (private.is_org_member(organization_id));
      create policy projects_org_admin_update on public.projects for update to authenticated
        using (private.has_org_role(organization_id, array['owner','admin']))
        with check (private.has_org_role(organization_id, array['owner','admin']));
      create policy projects_org_member_insert on public.projects for insert to authenticated
        with check (private.has_org_role(organization_id, array['owner','admin']));
      create policy reports_member_select on public.reports for select to authenticated
        using (project_id in (select id from public.projects));

      -- The hosted-only owner policies (projects_owner_select stays for now; it only reads).
      create policy projects_owner_select on public.projects for select using (owner_id = auth.uid());
      create policy projects_owner_insert on public.projects for insert with check (owner_id = auth.uid());
      create policy projects_owner_update on public.projects for update using (owner_id = auth.uid());
      create policy reports_owner_update on public.reports for update
        using (project_id in (select id from public.projects where owner_id = auth.uid()));

      insert into public.organizations values ('${ORG_A}', 'a'), ('${ORG_B}', 'b');
      insert into public.organization_members values
        ('${ORG_A}', '${OWNER_A}', 'owner'), ('${ORG_A}', '${ADMIN_A}', 'admin'), ('${ORG_B}', '${OTHER}', 'owner');
      insert into public.projects values ('${PROJECT_A}', 'a', '${OWNER_A}', '${ORG_A}'), ('${PROJECT_B}', 'b', '${OTHER}', '${ORG_B}');
      insert into public.reports values ('${REPORT_B}', '${PROJECT_B}', 'new');
    `)
  }, 60_000)

  afterAll(async () => {
    await db?.close()
  })

  it('the stub starts with the writes the migration closes', async () => {
    expect(await asUser(OTHER, insertProject(NEW_ID, OTHER, ORG_A))).toEqual({ error: null, rows: 1 })
    expect(await asUser(OTHER, moveProject(PROJECT_B, ORG_A))).toEqual({ error: null, rows: 1 })
    expect(await asUser(OTHER, `update public.reports set status = 'fixed' where id = '${REPORT_B}'`)).toEqual({ error: null, rows: 1 })
  })

  it('applies twice', async () => {
    await db.exec(MIGRATION)
    await db.exec(MIGRATION)
    const r = await db.query<{ tablename: string; policyname: string }>(
      `select tablename, policyname from pg_policies where cmd in ('INSERT', 'UPDATE', 'ALL') order by 1, 2`,
    )
    expect(r.rows).toEqual([
      { tablename: 'projects', policyname: 'projects_org_admin_update' },
      { tablename: 'projects', policyname: 'projects_org_member_insert' },
    ])
  })

  it('refuses a project created in an organization the user does not own or run', async () => {
    const out = await asUser(OTHER, insertProject(NEW_ID, OTHER, ORG_A))
    expect(out.error).toMatch(RLS)
  })

  it('refuses moving a project into an organization the user does not own or run', async () => {
    const out = await asUser(OTHER, moveProject(PROJECT_B, ORG_A))
    expect(out.error).toMatch(RLS)
  })

  it('updates no report row directly', async () => {
    expect(await asUser(OTHER, `update public.reports set status = 'fixed' where id = '${REPORT_B}'`)).toEqual({ error: null, rows: 0 })
  })

  it('still lets an owner or admin create and change projects in their own organization', async () => {
    expect(await asUser(ADMIN_A, insertProject(NEW_ID, ADMIN_A, ORG_A))).toEqual({ error: null, rows: 1 })
    expect(await asUser(OWNER_A, insertProject(NEW_ID, OWNER_A, ORG_A))).toEqual({ error: null, rows: 1 })
    expect(await asUser(ADMIN_A, `update public.projects set name = 'renamed' where id = '${PROJECT_A}'`)).toEqual({ error: null, rows: 1 })
    expect(await asUser(OTHER, `update public.projects set name = 'renamed' where id = '${PROJECT_B}'`)).toEqual({ error: null, rows: 1 })
  })

  it('still lets someone who runs both organizations move a project between them', async () => {
    await db.exec(`insert into public.organization_members values ('${ORG_B}', '${OWNER_A}', 'admin')`)
    try {
      expect(await asUser(OWNER_A, moveProject(PROJECT_A, ORG_B))).toEqual({ error: null, rows: 1 })
      expect((await asUser(ADMIN_A, moveProject(PROJECT_A, ORG_B))).error).toMatch(RLS)
    } finally {
      await db.exec(`delete from public.organization_members where organization_id = '${ORG_B}' and user_id = '${OWNER_A}'`)
    }
  })

  it('keeps the API path: the service role creates and renames projects and changes report status', async () => {
    await db.exec('begin')
    try {
      await db.exec('set local role service_role')
      expect((await db.query(insertProject(NEW_ID, OWNER_A, ORG_A))).affectedRows).toBe(1)
      expect((await db.query(`update public.projects set name = 'renamed' where id = '${NEW_ID}'`)).affectedRows).toBe(1)
      expect((await db.query(`update public.reports set status = 'fixed' where id = '${REPORT_B}'`)).affectedRows).toBe(1)
    } finally {
      await db.exec('rollback')
    }
  })

  it('leaves anon no write', async () => {
    const out = await (async () => {
      await db.exec('begin')
      try {
        await db.exec('set local role anon')
        await db.query(insertProject(NEW_ID, OTHER, ORG_B))
        return null
      } catch (err) {
        return err instanceof Error ? err.message : String(err)
      } finally {
        await db.exec('rollback')
      }
    })()
    expect(out).toMatch(RLS)
  })
})

describe('later migrations keep project and report writes on the organization policies', () => {
  const later = readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith('.sql') && f > CLOSING)
    .sort()
  const strip = (sql: string) => sql.replace(/--[^\n]*/g, '')
  const policies = (sql: string, table: string) =>
    [...sql.matchAll(new RegExp(String.raw`create\s+policy\s+[^;]*?\bon\s+(?:public\.)?${table}\b[^;]*;`, 'gi'))].map((m) => m[0])
  const writes = /\bfor\s+(all|insert|update)\b/i
  const clientRole = (p: string) => !/\bto\s+service_role\b/i.test(p)
  const projectWriteWithoutOrgRole = (sql: string) =>
    policies(strip(sql), 'projects').filter((p) => writes.test(p) && clientRole(p) && !/private\.has_org_role\s*\(/i.test(p))
  const reportClientUpdate = (sql: string) =>
    policies(strip(sql), 'reports').filter((p) => /\bfor\s+(all|update)\b/i.test(p) && clientRole(p))

  it.each(later.length ? later : ['(none yet)'])('%s', (f) => {
    if (f === '(none yet)') return
    const sql = readFileSync(join(MIGRATIONS, f), 'utf8')
    expect(projectWriteWithoutOrgRole(sql), 'a client write policy on projects without the org role check').toEqual([])
    expect(reportClientUpdate(sql), 'a client UPDATE policy on reports').toEqual([])
  })

  it('the patterns catch what they are meant to', () => {
    expect(projectWriteWithoutOrgRole('create policy x on public.projects for insert with check (owner_id = auth.uid());')).toHaveLength(1)
    expect(projectWriteWithoutOrgRole('create policy x on projects for update using (owner_id = auth.uid());')).toHaveLength(1)
    expect(projectWriteWithoutOrgRole("create policy x on public.projects for insert to authenticated with check (private.has_org_role(organization_id, array['owner']));")).toEqual([])
    expect(projectWriteWithoutOrgRole('create policy x on public.projects for select using (true);')).toEqual([])
    expect(projectWriteWithoutOrgRole('create policy x on public.projects for all to service_role using (true);')).toEqual([])
    expect(reportClientUpdate('create policy x on public.reports for update using (true);')).toHaveLength(1)
    expect(reportClientUpdate('create policy x on public.reports for all to authenticated using (true);')).toHaveLength(1)
    expect(reportClientUpdate('create policy x on public.reports for select to authenticated using (true);')).toEqual([])
    expect(reportClientUpdate('create policy x on public.report_comments for update using (true);')).toEqual([])
  })
})
