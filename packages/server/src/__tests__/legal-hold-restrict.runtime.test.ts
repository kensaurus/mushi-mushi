/**
 * Legal review L1, rule 4, on real Postgres (PGlite) with migration
 * 20261212600000: while a person's erasure waits for a legal hold, their
 * reports are marked restricted (reports.restricted_at), and the code that
 * runs AI or sends notifications skips them (legal-hold-restrict.test.ts).
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const MIG = resolve(__dirname, '../../supabase/migrations')
const SQL = readFileSync(resolve(MIG, '20261212600000_legal_hold_before_erasure.sql'), 'utf8')
const ERASE = readFileSync(resolve(MIG, '20261006120000_erase_subject.sql'), 'utf8')
const SCOPE = ERASE.slice(ERASE.indexOf('create or replace function public.erase_subject_scope'), ERASE.indexOf('$fn$;', ERASE.indexOf('create or replace function public.erase_subject_scope')) + 5)
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const ORG = id(1), A = id(11), B = id(12), ANNA = id(21), BEN = id(22)

let pg: PGlite
const marked = async () =>
  (await pg.query<{ who: string; app: string }>(`select coalesce(reporter_user_id, 'anon') as who, case project_id when '${A}' then 'A' else 'B' end as app
    from public.reports where restricted_at is not null order by 2, 1`)).rows.map((r) => `${r.app}:${r.who}`)
const wait = (project: string, subject: string, source = 'app_backend', status = 'waiting_legal_hold') =>
  pg.exec(`insert into public.data_subject_requests (project_id, request_type, subject_id, status, source) values ('${project}', 'deletion', '${subject}', '${status}', '${source}')`)

beforeEach(async () => {
  pg = new PGlite()
  await pg.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema private;
    create table public.organizations (id uuid primary key);
    create table public.projects (id uuid primary key, name text not null, organization_id uuid);
    create table public.project_retention_policies (project_id uuid primary key, legal_hold boolean not null default false, legal_hold_reason text);
    create table public.end_users (id uuid primary key, organization_id uuid not null, external_user_id text);
    create table public.end_user_sessions (project_id uuid, end_user_id uuid, reporter_token_hash text);
    create table public.reports (id uuid primary key default gen_random_uuid(), project_id uuid, end_user_id uuid, reporter_user_id text, reporter_token_hash text,
      status text not null default 'new', processing_attempts int default 0, created_at timestamptz not null default now());
    create table public.data_subject_requests (id uuid primary key default gen_random_uuid(), project_id uuid not null, request_type text not null,
      subject_email text not null, subject_id text, status text not null default 'pending',
      constraint data_subject_requests_status_check check (status = any (array['pending','in_progress','completed','rejected'])));
    create function public.erase_subject(p_project_id uuid, p_external_user_id text, p_erase_identity boolean default false) returns jsonb language sql as $$ select '{}'::jsonb $$;
    create function public.erase_end_user(p_end_user_id uuid) returns jsonb language sql as $$ select '{}'::jsonb $$;
    ${SCOPE}
    insert into public.organizations values ('${ORG}');
    insert into public.projects values ('${A}', 'A', '${ORG}'), ('${B}', 'B', '${ORG}');
    insert into public.end_users values ('${ANNA}', '${ORG}', 'anna'), ('${BEN}', '${ORG}', 'ben');
    insert into public.end_user_sessions values ('${A}', '${ANNA}', 'tok-anna');
    insert into public.reports (project_id, end_user_id, reporter_user_id) values ('${A}', '${ANNA}', 'anna'), ('${B}', '${ANNA}', 'anna'), ('${A}', '${BEN}', 'ben');
    insert into public.reports (project_id, reporter_token_hash) values ('${A}', 'tok-anna');
  `)
  await pg.exec(SQL)
}, 60_000)
afterEach(() => pg.close())

describe('restricted while an erasure waits', () => {
  it("marks the person's reports in that app only, the anonymous one sent from their device too", async () => {
    await wait(A, 'anna')
    expect(await marked()).toEqual(['A:anna', 'A:anon'])
  })

  it("the person's own delete, or an identity erasure, covers every app of the organization", async () => {
    await wait(A, 'anna', 'person')
    expect(await marked()).toEqual(['A:anna', 'A:anon', 'B:anna'])
  })

  it('a report the person sends meanwhile arrives marked; anybody else\u2019s does not', async () => {
    await wait(A, 'anna')
    await pg.exec(`insert into public.reports (project_id, end_user_id) values ('${A}', '${ANNA}'), ('${A}', '${BEN}')`)
    expect((await pg.query(`select count(*)::int as n from public.reports where restricted_at is not null and end_user_id = '${ANNA}' and reporter_user_id is null`)).rows).toEqual([{ n: 1 }])
    expect((await pg.query(`select count(*)::int as n from public.reports where restricted_at is not null and end_user_id = '${BEN}'`)).rows).toEqual([{ n: 0 }])
  })

  it('work on the request, or a failed erasure, keeps the mark; only rejecting or resetting it clears it', async () => {
    await wait(A, 'anna')
    await pg.exec(`update public.data_subject_requests set status = 'in_progress'`)
    expect(await marked()).toEqual(['A:anna', 'A:anon'])
    // The erasure failed: the request goes back to waiting, still marked.
    await pg.exec(`update public.data_subject_requests set status = 'waiting_legal_hold'`)
    expect(await marked()).toEqual(['A:anna', 'A:anon'])
    await pg.exec(`update public.data_subject_requests set status = 'pending'`)
    expect(await marked()).toEqual([])
  })

  it('an unclassified report is parked while marked, and at most 20 go back a run once the mark is gone', async () => {
    await pg.exec(`update public.reports set status = 'classified' where reporter_token_hash = 'tok-anna'`)
    await wait(A, 'anna')
    for (let i = 0; i < 25; i++) await pg.exec(`insert into public.reports (project_id, end_user_id) values ('${A}', '${ANNA}')`)
    const parked = async () => (await pg.query<{ n: number }>('select count(*)::int as n from public.reports where processing_attempts = 1000')).rows[0].n
    // The old unclassified one and the 25 new ones; the classified one is not parked.
    expect(await parked()).toBe(26)
    expect((await pg.query<{ n: number }>('select public.requeue_parked_reports(20) as n')).rows[0].n).toBe(0)
    await pg.exec(`update public.data_subject_requests set status = 'rejected'`)
    expect((await pg.query<{ n: number }>('select public.requeue_parked_reports(500) as n')).rows[0].n).toBe(20)
    expect(await parked()).toBe(6)
    expect((await pg.query<{ n: number }>('select public.requeue_parked_reports() as n')).rows[0].n).toBe(6)
    expect(await parked()).toBe(0)
  })

  it('a report arriving while nobody waits costs one probe of the empty index', async () => {
    await pg.exec('set enable_seqscan = off')
    const plan = (await pg.query<{ 'QUERY PLAN': string }>(`explain select 1 from public.data_subject_requests where status = 'waiting_legal_hold'`)).rows
    await pg.exec('reset enable_seqscan')
    expect(plan.map((r) => r['QUERY PLAN']).join(' ')).toMatch(/data_subject_requests_waiting_idx/)
  })

  it('a rejected request clears the mark, unless another waiting request still covers the app', async () => {
    await wait(A, 'anna')
    await wait(A, 'anna', 'console')
    await pg.exec(`update public.data_subject_requests set status = 'rejected' where source = 'console'`)
    expect(await marked()).toEqual(['A:anna', 'A:anon'])
    await pg.exec(`update public.data_subject_requests set status = 'rejected'`)
    expect(await marked()).toEqual([])
  })

  it('a request that is not an erasure, or not waiting, marks nothing', async () => {
    await wait(A, 'anna', 'console', 'pending')
    await pg.exec(`insert into public.data_subject_requests (project_id, request_type, subject_id, status) values ('${A}', 'access', 'anna', 'waiting_legal_hold')`)
    expect(await marked()).toEqual([])
  })
})
