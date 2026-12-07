/**
 * Migration 20261212600000 on real Postgres (PGlite), run twice: a legal hold
 * wins over an erasure (legal review L1). The two erase functions are stubs
 * that record their call; the checks around them are the migration's own.
 *
 * It also guards later migrations: neither erase function may be redefined
 * without its hold check.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const MIGRATIONS = resolve(__dirname, '../../supabase/migrations')
const FILE = '20261212600000_legal_hold_before_erasure.sql'
const SQL = readFileSync(join(MIGRATIONS, FILE), 'utf8')
const ERASE_SQL = readFileSync(join(MIGRATIONS, '20261006120000_erase_subject.sql'), 'utf8')
const SCOPE = ERASE_SQL.slice(ERASE_SQL.indexOf('create or replace function public.erase_subject_scope'), ERASE_SQL.indexOf('$fn$;', ERASE_SQL.indexOf('create or replace function public.erase_subject_scope')) + 5)
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const ORG = id(1), HELD = id(11), FREE = id(12), EU = id(21)

let db: PGlite
const err = async (sql: string): Promise<string | null> => {
  try {
    await db.exec(sql)
    return null
  } catch (e) {
    return e instanceof Error ? e.message : String(e)
  }
}
const one = async <T,>(sql: string): Promise<T> => (await db.query<T>(sql)).rows[0]
const inMonths = (m: number) => `(current_date + interval '${m} months')::date`

beforeAll(async () => {
  db = new PGlite()
  await db.waitReady
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema private;
    create table public.organizations (id uuid primary key);
    create table public.projects (id uuid primary key, name text not null, organization_id uuid references public.organizations(id) on delete cascade);
    create table public.project_retention_policies (project_id uuid primary key references public.projects(id) on delete cascade,
      legal_hold boolean not null default false, legal_hold_reason text, updated_at timestamptz default now());
    create table public.end_users (id uuid primary key, organization_id uuid not null, external_user_id text);
    create table public.end_user_sessions (project_id uuid, end_user_id uuid, reporter_token_hash text);
    create table public.reports (id uuid primary key default gen_random_uuid(), project_id uuid, end_user_id uuid, reporter_user_id text, reporter_token_hash text, status text not null default 'new', processing_attempts int default 0, created_at timestamptz not null default now());
    create table public.data_subject_requests (id uuid primary key default gen_random_uuid(), project_id uuid not null,
      request_type text not null, subject_email text not null, subject_id text, status text not null default 'pending',
      constraint data_subject_requests_status_check check (status = any (array['pending','in_progress','completed','rejected'])));
    create table public.erase_calls (fn text, arg text);
    create function public.erase_subject(p_project_id uuid, p_external_user_id text, p_erase_identity boolean default false)
      returns jsonb language plpgsql security definer set search_path = public as $$
      begin insert into public.erase_calls values ('erase_subject', p_external_user_id); return '{"reports":1}'; end $$;
    create function public.erase_end_user(p_end_user_id uuid) returns jsonb language plpgsql security definer set search_path = public as $$
      begin insert into public.erase_calls values ('erase_end_user', p_end_user_id::text); return '{"users":1}'; end $$;
    grant execute on function public.erase_subject(uuid, text, boolean), public.erase_end_user(uuid) to service_role;
    ${SCOPE}
    insert into public.organizations values ('${ORG}');
    insert into public.projects values ('${HELD}', 'Held app', '${ORG}'), ('${FREE}', 'Free app', null);
    insert into public.end_users values ('${EU}', '${ORG}');
    insert into public.project_retention_policies (project_id) values ('${HELD}'), ('${FREE}');
  `)
  await db.exec(SQL)
  await db.exec(SQL)
}, 60_000)
afterAll(() => db.close())

describe('hold rules', () => {
  it('a hold needs a reason and a review date within 6 months; lifting it records the end', async () => {
    expect(await err(`update public.project_retention_policies set legal_hold = true, legal_hold_review_at = ${inMonths(1)} where project_id = '${HELD}'`)).toMatch(/LEGAL_HOLD_REASON/)
    expect(await err(`update public.project_retention_policies set legal_hold = true, legal_hold_reason = 'claim' where project_id = '${HELD}'`)).toMatch(/LEGAL_HOLD_REVIEW/)
    expect(await err(`update public.project_retention_policies set legal_hold = true, legal_hold_reason = 'claim', legal_hold_review_at = ${inMonths(7)} where project_id = '${HELD}'`)).toMatch(/LEGAL_HOLD_REVIEW/)
    expect(await err(`update public.project_retention_policies set legal_hold = true, legal_hold_reason = 'claim', legal_hold_review_at = ${inMonths(5)} where project_id = '${FREE}'`)).toBeNull()
    expect(await one<{ set: boolean }>(`select legal_hold_set_at is not null as set from public.project_retention_policies where project_id = '${FREE}'`)).toEqual({ set: true })
    await db.exec(`update public.project_retention_policies set legal_hold = false where project_id = '${FREE}'`)
    expect(await one<{ ended: boolean }>(`select legal_hold_ended_at is not null as ended from public.project_retention_policies where project_id = '${FREE}'`)).toEqual({ ended: true })
    await db.exec(`update public.project_retention_policies set legal_hold = true, legal_hold_reason = 'claim', legal_hold_review_at = ${inMonths(3)} where project_id = '${HELD}'`)
  })
})

describe('extending a hold', () => {
  const P = `project_id = '${HELD}'`
  const row = () => one<{ set_at: string; ended: string | null; review: string; held: boolean }>(
    `select legal_hold_set_at::text as set_at, legal_hold_ended_at::text as ended, legal_hold_review_at::text as review, legal_hold as held from public.project_retention_policies where ${P}`)
  // Moves the start and the review date into the past, as time would.
  const age = (set: string, review: string) => db.exec(`alter table public.project_retention_policies disable trigger user;
    update public.project_retention_policies set legal_hold_set_at = now() - interval '${set}', legal_hold_review_at = ${review} where ${P};
    alter table public.project_retention_policies enable trigger user`)
  // What the API sends: an upsert of the changed columns only.
  const extend = (date: string) => err(`insert into public.project_retention_policies (project_id, legal_hold_review_at) values ('${HELD}', ${date})
    on conflict (project_id) do update set legal_hold_review_at = excluded.legal_hold_review_at`)

  it('works at month 5 and again after the date has passed, and the hold never ends', async () => {
    await age('5 months', inMonths(1))
    const start = (await row()).set_at
    expect(await extend(inMonths(6))).toBeNull()
    expect(await row()).toMatchObject({ set_at: start, ended: null, held: true })
    await age('12 months', "current_date - 20")
    const later = (await row()).set_at
    expect(await extend(inMonths(3))).toBeNull()
    expect(await row()).toMatchObject({ set_at: later, ended: null, held: true })
  })

  it('refuses a date over 6 months out, in the past, or none', async () => {
    for (const d of [`${inMonths(6)} + 1`, 'current_date - 1', 'null']) expect(await extend(d), d).toMatch(/LEGAL_HOLD_REVIEW/)
  })

  it('another edit on an overdue hold works', async () => {
    await age('8 months', 'current_date - 60')
    const before = await row()
    expect(await err(`update public.project_retention_policies set updated_at = now() where ${P}`)).toBeNull()
    expect(await row()).toEqual(before)
  })
})

describe('erasure under a hold', () => {
  it('erase_subject refuses on a held app and runs on a free one', async () => {
    expect(await err(`select public.erase_subject('${HELD}', 'u1', false)`)).toMatch(/LEGAL_HOLD/)
    expect(await err(`select public.erase_subject('${FREE}', 'u2', false)`)).toBeNull()
    expect((await db.query(`select arg from public.erase_calls where fn = 'erase_subject'`)).rows).toEqual([{ arg: 'u2' }])
  })

  it('erase anyway needs a reason of 10 characters, then erases', async () => {
    expect(await err(`select public.erase_subject_despite_hold('${HELD}', 'u3', false, 'short')`)).toMatch(/LEGAL_HOLD_OVERRIDE_REASON/)
    expect(await err(`select public.erase_subject_despite_hold('${HELD}', 'u3', false, 'court released this person')`)).toBeNull()
    expect((await db.query(`select arg from public.erase_calls where arg = 'u3'`)).rows).toHaveLength(1)
    // The override lasts for that transaction only.
    expect(await err(`select public.erase_subject('${HELD}', 'u4', false)`)).toMatch(/LEGAL_HOLD/)
  })

  it("the person's own delete refuses when any app of their organization is held", async () => {
    expect(await err(`select public.erase_end_user('${EU}')`)).toMatch(/LEGAL_HOLD/)
  })

  it('only the service role runs the checked functions; nobody calls the unchecked ones', async () => {
    const x = async (role: string, fn: string) =>
      (await one<{ p: boolean }>(`select has_function_privilege('${role}', '${fn}', 'EXECUTE') as p`)).p
    expect(await x('service_role', 'public.erase_subject(uuid, text, boolean)')).toBe(true)
    expect(await x('service_role', 'public.erase_subject_despite_hold(uuid, text, boolean, text)')).toBe(true)
    expect(await x('authenticated', 'public.erase_subject_despite_hold(uuid, text, boolean, text)')).toBe(false)
    expect(await x('service_role', 'public.erase_subject_unchecked(uuid, text, boolean)')).toBe(false)
    expect(await x('service_role', 'public.erase_end_user_unchecked(uuid)')).toBe(false)
  })
})

describe('deleting a held app', () => {
  it('is refused directly and through its organization; a free app goes', async () => {
    expect(await err(`delete from public.projects where id = '${HELD}'`)).toMatch(/LEGAL_HOLD/)
    expect(await err(`delete from public.organizations where id = '${ORG}'`)).toMatch(/LEGAL_HOLD/)
    expect(await err(`delete from public.projects where id = '${FREE}'`)).toBeNull()
  })
})

describe('requests that wait', () => {
  it('a request from the app backend needs no email, and may wait for a hold', async () => {
    expect(await err(`insert into public.data_subject_requests (project_id, request_type, subject_id, status, source)
      values ('${HELD}', 'deletion', 'u9', 'waiting_legal_hold', 'app_backend')`)).toBeNull()
    expect(await err(`insert into public.data_subject_requests (project_id, request_type, status) values ('${HELD}', 'deletion', 'pending')`)).toMatch(/data_subject_requests_who/)
  })
})

it('no later migration redefines an erase function without its hold check', () => {
  const later = readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql') && f > FILE)
  for (const f of later) {
    const sql = readFileSync(join(MIGRATIONS, f), 'utf8')
    for (const fn of ['erase_subject', 'erase_end_user']) {
      const m = sql.match(new RegExp(`create\\s+or\\s+replace\\s+function\\s+public\\.${fn}\\s*\\(([\\s\\S]*?)\\$\\$;`, 'i'))
      if (m) expect(m[0], `${f} redefines ${fn}`).toMatch(/LEGAL_HOLD/)
    }
  }
})
