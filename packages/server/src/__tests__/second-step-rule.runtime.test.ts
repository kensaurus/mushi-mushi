/**
 * Migration 20261218340000 on a real Postgres (PGlite): user_requires_mfa is true for a person with a
 * verified second factor or a team that requires one (ADR 0093), and for nobody else. The service role,
 * which cannot read auth.mfa_factors itself, is the only one who may ask.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const migration = (name: string) => readFileSync(resolve(__dirname, `../../supabase/migrations/${name}`), 'utf8')
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`
const [PLAIN, VERIFIED, STARTED, IN_TEAM, BOTH, NOBODY] = [1, 2, 3, 4, 5, 6].map(id) as [string, string, string, string, string, string]
const [STRICT, RELAXED] = [id(8), id(9)]

let db: PGlite
beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth;
    create type auth.factor_status as enum ('unverified', 'verified');
    create table auth.mfa_factors (id uuid primary key default gen_random_uuid(), user_id uuid not null, status auth.factor_status not null);
    grant usage on schema auth to service_role, authenticated, anon;
    create table public.organizations (id uuid primary key, require_mfa boolean not null default false);
    create table public.organization_members (organization_id uuid references public.organizations, user_id uuid);
    grant select on public.organizations, public.organization_members to service_role;
    insert into public.organizations values ('${STRICT}', true), ('${RELAXED}', false);
    insert into public.organization_members values ('${RELAXED}', '${PLAIN}'), ('${RELAXED}', '${VERIFIED}'), ('${STRICT}', '${IN_TEAM}'), ('${STRICT}', '${BOTH}'), ('${RELAXED}', '${STARTED}');
    insert into auth.mfa_factors (user_id, status) values ('${VERIFIED}', 'verified'), ('${VERIFIED}', 'unverified'), ('${STARTED}', 'unverified'), ('${BOTH}', 'verified');
    create function public.user_requires_mfa(p_user_id uuid) returns boolean language sql stable set search_path = public as 'select false';
    grant execute on function public.user_requires_mfa(uuid) to public;
  `)
  await db.exec(migration('20261218340000_second_step_for_people_who_have_one.sql'))
})
afterAll(() => db.close())

async function as<T>(role: string, sql: string, params: unknown[] = []): Promise<T> {
  await db.exec(`set role ${role}`)
  try {
    return (await db.query<{ v: T }>(sql, params)).rows[0]!.v
  } finally {
    await db.exec('reset role')
  }
}
const requires = (user: string | null) => as<boolean>('service_role', 'select public.user_requires_mfa($1) as v', [user])

describe('who needs the second step', () => {
  it('a person with a verified factor, whatever their team says', async () => {
    expect(await requires(VERIFIED)).toBe(true)
    expect(await requires(BOTH)).toBe(true)
  })
  it('a member of a team that requires it, with or without a factor', async () => {
    expect(await requires(IN_TEAM)).toBe(true)
  })
  it('nobody else: no factor, a factor started but never verified, an unknown user, no user', async () => {
    for (const user of [PLAIN, STARTED, NOBODY, null]) expect(await requires(user), String(user)).toBe(false)
  })
  it('follows the factor: verifying one turns it on, removing the last one turns it off', async () => {
    await db.query(`update auth.mfa_factors set status = 'verified' where user_id = $1`, [STARTED])
    expect(await requires(STARTED)).toBe(true)
    await db.query('delete from auth.mfa_factors where user_id = $1', [STARTED])
    expect(await requires(STARTED)).toBe(false)
  })
})

describe('who may ask', () => {
  it('only the service role, which still cannot read the factors themselves', async () => {
    for (const role of ['anon', 'authenticated']) {
      await expect(as(role, 'select public.user_requires_mfa($1) as v', [VERIFIED]), role).rejects.toThrow(/permission denied for function/)
    }
    await expect(as('service_role', 'select count(*) as v from auth.mfa_factors')).rejects.toThrow(/permission denied/)
  })
  it('runs as its owner with an empty search path, so no other schema can stand in', async () => {
    const r = await db.query<{ prosecdef: boolean; proconfig: string[] }>(`select prosecdef, proconfig from pg_proc where oid = 'public.user_requires_mfa(uuid)'::regprocedure`)
    expect(r.rows[0]).toMatchObject({ prosecdef: true, proconfig: ['search_path=""'] })
  })
  it('an unreadable factor table is an error, never "not needed"', async () => {
    await db.exec('alter table auth.mfa_factors rename to mfa_factors_gone')
    await expect(requires(VERIFIED)).rejects.toThrow()
    await db.exec('alter table auth.mfa_factors_gone rename to mfa_factors')
    expect(await requires(VERIFIED)).toBe(true)
  })
  it('applies twice', async () => {
    await db.exec(migration('20261218340000_second_step_for_people_who_have_one.sql'))
    expect(await requires(VERIFIED)).toBe(true)
  })
})
