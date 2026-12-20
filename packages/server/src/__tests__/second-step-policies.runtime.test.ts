/**
 * Migrations 20261218350000 to 354000 on a real Postgres (PGlite): the database asks for the second
 * step itself (ADR 0093), for what a person's own token reaches without the API. Restrictive policies
 * only take away, so each case also checks that nobody gained a row.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const DIR = resolve(__dirname, '../../supabase/migrations')
const migration = (version: string) => readFileSync(resolve(DIR, readdirSync(DIR).find((f) => f.startsWith(`${version}_`))!), 'utf8')
const NEW = ['20261218350000', '20261218351000', '20261218352000', '20261218353000', '20261218354000']
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`
const [PLAIN, VERIFIED, STARTED, IN_TEAM] = [1, 2, 3, 4].map(id) as [string, string, string, string]
const [STRICT, RELAXED] = [id(8), id(9)]

let db: PGlite
beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create type auth.factor_status as enum ('unverified', 'verified');
    create table auth.users (id uuid primary key, email text);
    create table auth.mfa_factors (id uuid primary key default gen_random_uuid(), user_id uuid not null, status auth.factor_status not null);
    alter table auth.mfa_factors enable row level security;
    create function auth.jwt() returns jsonb language sql stable as $$ select nullif(current_setting('request.jwt.claims', true), '')::jsonb $$;
    create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt() ->> 'sub')::uuid $$;
    grant usage on schema auth to service_role, authenticated, anon;
    create table public.organizations (id uuid primary key, require_mfa boolean not null default false);
    create table public.organization_members (organization_id uuid references public.organizations, user_id uuid, role text);
    create table public.invitations (id uuid, organization_id uuid, email text, token text, role text, invited_by uuid, accepted_at timestamptz, accepted_by uuid, revoked_at timestamptz, expires_at timestamptz);
    create table public.mushi_testers (id uuid, auth_user_id uuid, public_handle text, display_name text);
    create table public.sdk_versions (id int);
    create policy "public read" on public.sdk_versions for select using (true);
    create function public.project_access_role(uuid, uuid) returns text language sql stable as 'select null::text';
    create function public.user_requires_mfa(p_user_id uuid) returns boolean language sql stable as 'select false';
    -- Readable rows, a table whose only policy is a write policy, and one with no policy at all.
    create table public.notes (id int primary key, body text);
    create policy notes_all on public.notes for all to authenticated using (true) with check (true);
    create table public.locked (id int);
    alter table public.locked enable row level security;
    alter table public.notes enable row level security;
    alter table public.organizations enable row level security;
    alter table public.organization_members enable row level security;
    alter table public.invitations enable row level security;
    alter table public.mushi_testers enable row level security;
    grant select, insert, update, delete on all tables in schema public to authenticated, service_role;
    insert into public.notes values (1, 'a'), (2, 'b'); insert into public.locked values (1); insert into public.sdk_versions values (1);
    insert into auth.users values ('${PLAIN}', 'plain@example.com'), ('${VERIFIED}', 'verified@example.com');
    insert into public.organizations values ('${STRICT}', true), ('${RELAXED}', false);
    insert into public.organization_members values ('${RELAXED}', '${PLAIN}', 'owner'), ('${RELAXED}', '${VERIFIED}', 'owner'), ('${STRICT}', '${IN_TEAM}', 'member');
    insert into auth.mfa_factors (user_id, status) values ('${VERIFIED}', 'verified'), ('${STARTED}', 'unverified');
  `)
  await db.exec(migration('20261218340000'))
  for (const v of NEW) await db.exec(migration(v))
  await db.exec('reset lock_timeout')
})
afterAll(() => db.close())

type Claims = Record<string, unknown> | null
async function as<T = unknown>(claims: Claims, sql: string, role = 'authenticated'): Promise<T[]> {
  await db.exec(`select set_config('request.jwt.claims', '${claims ? JSON.stringify(claims) : ''}', false); set role ${role};`)
  try {
    return (await db.query<T>(sql)).rows
  } finally {
    await db.exec(`reset role; select set_config('request.jwt.claims', '', false);`)
  }
}
const one = (sub: string) => ({ sub, role: 'authenticated', aal: 'aal1' })
const two = (sub: string) => ({ sub, role: 'authenticated', aal: 'aal2' })
const ok = async (claims: Claims) => (await as<{ v: boolean }>(claims, 'select public.session_second_step_ok() as v'))[0]!.v
const notes = async (claims: Claims) => (await as(claims, 'select id from public.notes')).length

describe('may this session go on', () => {
  it('two steps: yes, for anybody', async () => {
    for (const who of [PLAIN, VERIFIED, IN_TEAM]) expect(await ok(two(who)), who).toBe(true)
  })
  it('one step: only a person who needs no second step', async () => {
    expect(await ok(one(PLAIN))).toBe(true)
    expect(await ok(one(STARTED))).toBe(true)
    expect(await ok(one(VERIFIED))).toBe(false)
    expect(await ok(one(IN_TEAM))).toBe(false)
  })
  it('a token that does not say how the person signed in counts as one step; nobody signed in is no', async () => {
    expect(await ok({ sub: VERIFIED, role: 'authenticated' })).toBe(false)
    expect(await ok({ sub: VERIFIED, role: 'authenticated', aal: null })).toBe(false)
    expect(await ok({ sub: VERIFIED, role: 'authenticated', aal: 'aal3' })).toBe(false)
    expect(await ok({ role: 'authenticated', aal: 'aal2' })).toBe(false)
    expect(await ok(null)).toBe(false)
  })
  it('takes no argument, so nobody can ask about somebody else; anon cannot ask at all', async () => {
    await expect(as(one(PLAIN), `select public.session_second_step_ok('${VERIFIED}')`)).rejects.toThrow(/does not exist/)
    await expect(as(one(PLAIN), `select public.user_requires_mfa('${VERIFIED}')`)).rejects.toThrow(/permission denied/)
    await expect(as(null, 'select public.session_second_step_ok()', 'anon')).rejects.toThrow(/permission denied/)
  })
})

describe('the tables', () => {
  it('a one-step session that owes the second step sees, adds, changes and removes nothing', async () => {
    for (const claims of [one(VERIFIED), one(IN_TEAM)]) {
      expect(await notes(claims)).toBe(0)
      await expect(as(claims, `insert into public.notes values (9, 'x')`)).rejects.toThrow(/row-level security/)
      expect(await as(claims, `update public.notes set body = 'x' returning id`)).toEqual([])
      expect(await as(claims, 'delete from public.notes returning id')).toEqual([])
      expect(await as(claims, 'select id from public.sdk_versions')).toEqual([])
    }
  })
  it('everybody else keeps exactly what they had', async () => {
    expect(await notes(two(VERIFIED))).toBe(2)
    expect(await notes(one(PLAIN))).toBe(2)
    expect((await as(null, 'select id from public.notes', 'service_role')).length).toBe(2)
    expect(await as(one(PLAIN), `insert into public.notes values (3, 'c') returning id`)).toEqual([{ id: 3 }])
    expect(await as(two(VERIFIED), 'delete from public.notes where id = 3 returning id')).toEqual([{ id: 3 }])
  })
  it('a table nobody may read stays closed to everybody: the policy opens nothing', async () => {
    for (const claims of [two(VERIFIED), one(PLAIN)]) expect(await as(claims, 'select id from public.locked')).toEqual([])
  })
  it('every public table has it once, restrictive, for every command; running the files again changes nothing', async () => {
    const state = async () => (await db.query<{ t: string; n: number; good: boolean }>(`
      select c.relname as t, count(p.oid)::int as n, bool_and(not p.polpermissive and p.polcmd = '*' and p.polroles = array['authenticated'::regrole::oid]) as good
        from pg_class c left join pg_policy p on p.polrelid = c.oid and p.polname = 'second_step_required'
       where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' group by 1 order by 1`)).rows
    const before = await state()
    expect(before.map((r) => r.t)).toEqual(['invitations', 'locked', 'mushi_testers', 'notes', 'organization_members', 'organizations', 'sdk_versions'])
    for (const r of before) expect(r, r.t).toMatchObject({ n: 1, good: true })
    for (const v of NEW) await db.exec(migration(v))
    await db.exec('reset lock_timeout')
    expect(await state()).toEqual(before)
  })
})

describe('require_second_step, for new tables', () => {
  it('refuses a table without row level security, and only a migration may call it', async () => {
    await db.exec('create table public.fresh (id int)')
    await expect(db.exec(`select public.require_second_step('public.fresh')`)).rejects.toThrow(/turn on row level security for (public\.)?fresh first/)
    await db.exec(`alter table public.fresh enable row level security; select public.require_second_step('public.fresh')`)
    for (const role of ['authenticated', 'anon', 'service_role']) await expect(as(two(PLAIN), `select public.require_second_step('public.fresh')`, role), role).rejects.toThrow(/permission denied/)
    await db.exec('drop table public.fresh')
  })
  it('the last migration fails while a table is left out', async () => {
    await db.exec('create table public.left_out (id int); grant select on public.left_out to authenticated')
    await expect(db.exec(migration('20261218354000'))).rejects.toThrow(/without second_step_required: left_out/)
    await db.exec('drop table public.left_out; reset lock_timeout')
  })
})

describe('functions with their owner\'s rights', () => {
  const calls = [`public.accept_invitation('t')`, `public.mushi_link_reporter_token('h')`, 'public.mushi_get_my_cross_app_reports()', 'public.mushi_get_my_reputation()']
  it('refuse a one-step session that owes the second step, before they do anything', async () => {
    for (const call of calls) await expect(as(one(VERIFIED), `select ${call}`), call).rejects.toThrow(/second_step_required/)
  })
  it('answer everybody else as before', async () => {
    for (const claims of [two(VERIFIED), one(PLAIN)]) {
      await expect(as(claims, `select ${calls[0]}`)).rejects.toThrow(/invitation_invalid_or_expired/)
      for (const call of calls.slice(1)) expect((await as<{ v: { error: string } }>(claims, `select ${call} as v`))[0]!.v.error, call).toBe('not_a_tester')
    }
    await expect(as(null, `select ${calls[0]}`)).rejects.toThrow(/unauthenticated/)
  })
  it('the audit reader rule, which other policies use, says no', async () => {
    const sees = async (claims: Claims) => (await as<{ v: boolean }>(claims, `select public.audit_reader_can_see(null, '${RELAXED}') as v`))[0]!.v
    expect(await sees(one(VERIFIED))).toBe(false)
    expect(await sees(two(VERIFIED))).toBe(true)
    expect(await sees(one(PLAIN))).toBe(true)
  })
})

describe('an owner that cannot see the factors', () => {
  it('is an error, never "not needed"', async () => {
    await db.exec(`
      create role plain_owner; grant usage on schema auth, public to plain_owner; grant select on auth.mfa_factors, public.organizations, public.organization_members to plain_owner;
      grant create on schema public to plain_owner;
      create policy plain_reads_orgs on public.organizations for select to plain_owner using (true);
      create policy plain_reads_members on public.organization_members for select to plain_owner using (true);
      alter function public.user_requires_mfa(uuid) owner to plain_owner;`)
    try {
      const ask = () => db.query<{ v: boolean }>(`select public.user_requires_mfa('${VERIFIED}') as v`)
      await expect(ask()).rejects.toThrow(/row-level security/)
      expect(await ok(two(VERIFIED))).toBe(true)
      await expect(ok(one(VERIFIED))).rejects.toThrow()
      // What the setting prevents: without it the same owner finds no factor and answers no.
      await db.exec('alter function public.user_requires_mfa(uuid) reset row_security')
      expect((await ask()).rows[0]!.v).toBe(false)
    } finally {
      await db.exec('alter function public.user_requires_mfa(uuid) owner to postgres; alter function public.user_requires_mfa(uuid) set row_security = off')
    }
    expect(await ok(one(VERIFIED))).toBe(false)
  })
})
