/**
 * Migration 20261212300200 on real Postgres (PGlite): a comment or presence
 * row must name the project its report belongs to. Before it, a member of
 * one project could write into another project's report thread.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const SQL = readFileSync(resolve(__dirname, '../../supabase/migrations/20261212300200_report_thread_same_project.sql'), 'utf8')
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const ME = id(1), OTHER = id(2), MINE = id(11), THEIRS = id(12), MY_REPORT = id(21), THEIR_REPORT = id(22)
const RLS = /row-level security/

let db: PGlite
async function asMe(sql: string): Promise<string | null> {
  await db.exec('begin')
  try {
    await db.query(`select set_config('request.jwt.claim.sub', $1, true)`, [ME])
    await db.exec('set local role authenticated')
    await db.exec(sql)
    return null
  } catch (e) {
    return e instanceof Error ? e.message : String(e)
  } finally {
    await db.exec('rollback')
  }
}
const comment = (report: string, project: string) =>
  `insert into public.report_comments (report_id, project_id, author_user_id, author_kind, body, visible_to_reporter) values ('${report}', '${project}', '${ME}', 'admin', 'x', true)`
const presence = (report: string, project: string) =>
  `insert into public.report_presence (report_id, project_id, user_id) values ('${report}', '${project}', '${ME}')`

beforeAll(async () => {
  db = new PGlite()
  await db.waitReady
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema auth; create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to anon, authenticated;
    create schema private; grant usage on schema private to anon, authenticated;
    create table public.reports (id uuid primary key, project_id uuid not null);
    create table public.project_members (project_id uuid, user_id uuid, role text);
    create function private.has_project_role(p uuid, r text[]) returns boolean language sql stable as $$ select false $$;
    create function private.is_project_member(p uuid) returns boolean language sql stable as $$ select exists (select 1 from public.project_members m where m.project_id = p and m.user_id = auth.uid()) $$;
    create table public.report_comments (id bigserial primary key, report_id uuid not null, project_id uuid not null, author_user_id uuid, author_kind text, body text, visible_to_reporter boolean default false);
    create table public.report_presence (id bigserial primary key, report_id uuid not null, project_id uuid not null, user_id uuid not null, unique (report_id, user_id));
    alter table public.report_comments enable row level security; alter table public.report_presence enable row level security;
    grant select on public.reports, public.project_members to authenticated;
    grant select, insert, update on public.report_comments, public.report_presence to authenticated;
    grant usage on all sequences in schema public to authenticated;
    insert into public.reports values ('${MY_REPORT}', '${MINE}'), ('${THEIR_REPORT}', '${THEIRS}');
    insert into public.project_members values ('${MINE}', '${ME}', 'member'), ('${THEIRS}', '${OTHER}', 'owner');
    create policy members_insert_report_comments on public.report_comments for insert to authenticated
      with check (author_user_id = (select auth.uid()) and project_id in (select pm.project_id from public.project_members pm where pm.user_id = (select auth.uid())));
    create policy authors_update_own_report_comments on public.report_comments for update to authenticated
      using (author_user_id = (select auth.uid())) with check (author_user_id = (select auth.uid()));
    create policy read_all_c on public.report_comments for select to authenticated using (true);
    create policy members_upsert_own_report_presence on public.report_presence for insert to authenticated
      with check (user_id = (select auth.uid()) and private.is_project_member(project_id));
    create policy users_update_own_report_presence on public.report_presence for update to authenticated
      using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
    create policy read_all_p on public.report_presence for select to authenticated using (true);
  `)
}, 60_000)
afterAll(() => db.close())

describe('report thread rows must name their report\'s own project', () => {
  it('before: a member writes into another project\'s report', async () => {
    expect(await asMe(comment(THEIR_REPORT, MINE))).toBeNull()
    expect(await asMe(presence(THEIR_REPORT, MINE))).toBeNull()
  })

  it('after, twice: only the report\'s own project works, on insert and on update', async () => {
    await db.exec(SQL)
    await db.exec(SQL)
    expect(await asMe(comment(THEIR_REPORT, MINE))).toMatch(RLS)
    expect(await asMe(comment(MY_REPORT, THEIRS))).toMatch(RLS)
    expect(await asMe(comment(MY_REPORT, MINE))).toBeNull()
    expect(await asMe(presence(THEIR_REPORT, MINE))).toMatch(RLS)
    expect(await asMe(presence(MY_REPORT, MINE))).toBeNull()

    await db.exec(`insert into public.report_comments (report_id, project_id, author_user_id, author_kind, body) values ('${MY_REPORT}', '${MINE}', '${ME}', 'admin', 'mine')`)
    await db.exec(`insert into public.report_presence (report_id, project_id, user_id) values ('${MY_REPORT}', '${MINE}', '${ME}')`)
    expect(await asMe(`update public.report_comments set report_id = '${THEIR_REPORT}'`)).toMatch(RLS)
    expect(await asMe(`update public.report_comments set project_id = '${THEIRS}'`)).toMatch(RLS)
    expect(await asMe(`update public.report_comments set body = 'edited'`)).toBeNull()
    expect(await asMe(`update public.report_presence set report_id = '${THEIR_REPORT}'`)).toMatch(RLS)
    expect(await asMe(`update public.report_presence set intent = 'viewing'`)).toMatch(/column "intent"/)
  })

  it('the helper cannot be called by anon', async () => {
    const r = await db.query<{ p: boolean }>(`select has_function_privilege('anon', 'private.report_in_project(uuid, uuid)', 'EXECUTE') as p`)
    expect(r.rows[0].p).toBe(false)
  })
})
