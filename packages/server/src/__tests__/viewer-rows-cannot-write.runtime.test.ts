/**
 * FILE: packages/server/src/__tests__/viewer-rows-cannot-write.runtime.test.ts
 * PURPOSE: Migration 20261216190000 on real Postgres (PGlite). The write policies keyed on "any
 *          project_members row" are set up as production had them (pg_policies, 2026-12-10); a
 *          viewer row can write through each of them. After the migration (run twice) a viewer
 *          row writes nothing through them and still reads everything it read; a member row still
 *          writes. Review r5: the viewer account of a signed-in Screens check holds such a row.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const SQL = readFileSync(resolve(__dirname, '../../supabase/migrations/20261216190000_viewer_rows_cannot_write.sql'), 'utf8')
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const VIEWER = id(1), MEMBER = id(2), TEAM_VIEWER = id(3), TEAM = id(81), APP = id(11), REPORT = id(21), FR = id(31), RUN = id(41), STEP = id(51), SOURCE = id(61), PROPOSAL = id(71)
const RLS = /row-level security|violates/

let db: PGlite

/** Run `sql` as `user` (authenticated) and roll back; the error text, or null when it worked. */
async function as(user: string, sql: string): Promise<string | null> {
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

/** How many rows `user` changes or sees with `sql` (an UPDATE/DELETE … RETURNING or a SELECT). */
async function rowsAs(user: string, sql: string): Promise<number> {
  await db.exec('begin')
  try {
    await db.query(`select set_config('request.jwt.claim.sub', $1, true)`, [user])
    await db.exec('set local role authenticated')
    return (await db.query(sql)).rows.length
  } finally {
    await db.exec('rollback')
  }
}

const writes = {
  comment: (u: string) => `insert into public.report_comments (report_id, project_id, author_user_id, body) values ('${REPORT}', '${APP}', '${u}', 'x')`,
  frComment: (u: string) => `insert into public.feature_request_comments (feature_request_id, project_id, author_user_id, body) values ('${FR}', '${APP}', '${u}', 'x')`,
  frVote: (u: string) => `insert into public.feature_request_votes (feature_request_id, project_id, user_id) values ('${FR}', '${APP}', '${u}')`,
  dispatch: () => `insert into public.fix_dispatch_jobs (project_id) values ('${APP}')`,
  proposalInsert: () => `insert into public.inventory_proposals (project_id) values ('${APP}')`,
  qaRun: () => `insert into public.qa_story_runs (project_id) values ('${APP}')`,
  pipelineRun: () => `insert into public.skill_pipeline_runs (project_id) values ('${APP}')`,
  sourceInsert: () => `insert into public.skill_sources (project_id, repo_slug) values ('${APP}', 'x/y')`,
}
const updates = {
  proposal: `update public.inventory_proposals set note = 'x' where id = '${PROPOSAL}' returning id`,
  pipelineRun: `update public.skill_pipeline_runs set status = 'x' where id = '${RUN}' returning id`,
  stepRun: `update public.skill_pipeline_step_runs set status = 'x' where id = '${STEP}' returning id`,
  source: `update public.skill_sources set repo_slug = 'x/z' where id = '${SOURCE}' returning id`,
  sourceDelete: `delete from public.skill_sources where id = '${SOURCE}' returning id`,
  proposalDelete: `delete from public.inventory_proposals where id = '${PROPOSAL}' returning id`,
}
const reads = {
  proposals: 'select id from public.inventory_proposals',
  sources: 'select id from public.skill_sources',
  runs: 'select id from public.skill_pipeline_runs',
  steps: 'select id from public.skill_pipeline_step_runs',
  dispatch: 'select id from public.fix_dispatch_jobs',
  comments: 'select id from public.report_comments',
}

beforeAll(async () => {
  db = new PGlite()
  await db.waitReady
  const pm = `select pm.project_id from public.project_members pm where pm.user_id = (select auth.uid())`
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema auth; create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to anon, authenticated;
    create schema private; grant usage on schema private to anon, authenticated;
    create table public.project_members (project_id uuid, user_id uuid, role text not null);
    create table public.projects (id uuid primary key, organization_id uuid);
    create table public.organization_members (organization_id uuid, user_id uuid, role text not null);
    grant select on public.projects, public.organization_members to authenticated;
    create function private.has_project_role(p uuid, r text[]) returns boolean language sql stable as $$ select false $$;
    -- As production: team membership (organization_members), whatever the role.
    create function private.is_project_member(p uuid) returns boolean language sql stable security definer as $$
      select exists (select 1 from public.projects pr join public.organization_members om on om.organization_id = pr.organization_id
                      where pr.id = p and om.user_id = auth.uid()) $$;
    create function private.report_in_project(r uuid, p uuid) returns boolean language sql stable as $$ select true $$;
    grant execute on all functions in schema private to authenticated;

    create table public.report_comments (id bigserial primary key, report_id uuid, project_id uuid, author_user_id uuid, body text);
    create table public.feature_request_comments (id bigserial primary key, feature_request_id uuid, project_id uuid, author_user_id uuid, body text);
    create table public.feature_request_votes (id bigserial primary key, feature_request_id uuid, project_id uuid, user_id uuid);
    create table public.fix_dispatch_jobs (id bigserial primary key, project_id uuid);
    create table public.inventory_proposals (id uuid primary key default gen_random_uuid(), project_id uuid, note text);
    create table public.qa_story_runs (id bigserial primary key, project_id uuid);
    create table public.skill_pipeline_runs (id uuid primary key default gen_random_uuid(), project_id uuid, status text);
    create table public.skill_pipeline_step_runs (id uuid primary key default gen_random_uuid(), run_id uuid, status text);
    create table public.skill_sources (id uuid primary key default gen_random_uuid(), project_id uuid, repo_slug text);
    do $$ declare t text; begin
      foreach t in array array['report_comments','feature_request_comments','feature_request_votes','fix_dispatch_jobs','inventory_proposals','qa_story_runs','skill_pipeline_runs','skill_pipeline_step_runs','skill_sources'] loop
        execute format('alter table public.%I enable row level security', t);
        execute format('grant select, insert, update, delete on public.%I to authenticated', t);
      end loop;
    end $$;
    grant select on public.project_members to authenticated;
    grant usage on all sequences in schema public to authenticated;

    -- As production had them (pg_policies, 2026-12-10).
    create policy members_insert_report_comments on public.report_comments for insert to authenticated
      with check (author_user_id = (select auth.uid()) and (project_id in (${pm}) or private.has_project_role(project_id, array['owner','admin','member'])) and private.report_in_project(report_id, project_id));
    create policy members_read_report_comments on public.report_comments for select to authenticated using (project_id in (${pm}));
    create policy members_insert_frc on public.feature_request_comments for insert to authenticated
      with check (author_user_id = (select auth.uid()) and project_id in (${pm}));
    create policy members_vote_frv on public.feature_request_votes for insert to authenticated
      with check (user_id = (select auth.uid()) and project_id in (${pm}));
    create policy fix_dispatch_insert_member on public.fix_dispatch_jobs for insert to authenticated with check (project_id in (${pm}));
    create policy fix_dispatch_select_member on public.fix_dispatch_jobs for select to authenticated using (project_id in (${pm}));
    create policy inventory_proposals_admin_all on public.inventory_proposals as permissive for all to public
      using (exists (select 1 from public.project_members pm where pm.project_id = inventory_proposals.project_id and pm.user_id = (select auth.uid())));
    create policy inventory_proposals_member_select on public.inventory_proposals for select to authenticated using (private.is_project_member(project_id));
    create policy qa_story_runs_insert on public.qa_story_runs for insert to public
      with check (project_id in (select project_members.project_id from public.project_members where project_members.user_id = (select auth.uid())));
    create policy "Members can create pipeline runs" on public.skill_pipeline_runs for insert to public with check (project_id in (${pm}));
    create policy "Members can read their project pipeline runs" on public.skill_pipeline_runs for select to public using (project_id in (${pm}));
    create policy "Members can update pipeline runs they created" on public.skill_pipeline_runs for update to public using (project_id in (${pm}));
    create policy "Members can read step runs via run access" on public.skill_pipeline_step_runs for select to public
      using (run_id in (select spr.id from public.skill_pipeline_runs spr where spr.project_id in (${pm})));
    create policy "Members can update step runs via run access" on public.skill_pipeline_step_runs for update to public
      using (run_id in (select spr.id from public.skill_pipeline_runs spr where spr.project_id in (${pm})));
    create policy "Members can manage their project skill sources" on public.skill_sources for all to public using (project_id in (${pm}));
    create policy "Members can read their project skill sources" on public.skill_sources for select to public using (project_id in (${pm}));

    insert into public.project_members values ('${APP}', '${VIEWER}', 'viewer'), ('${APP}', '${MEMBER}', 'member');
    insert into public.projects values ('${APP}', '${TEAM}');
    insert into public.organization_members values ('${TEAM}', '${TEAM_VIEWER}', 'viewer');
    insert into public.inventory_proposals (id, project_id) values ('${PROPOSAL}', '${APP}');
    insert into public.skill_pipeline_runs (id, project_id) values ('${RUN}', '${APP}');
    insert into public.skill_pipeline_step_runs (id, run_id) values ('${STEP}', '${RUN}');
    insert into public.skill_sources (id, project_id, repo_slug) values ('${SOURCE}', '${APP}', 'x/y');
    insert into public.fix_dispatch_jobs (project_id) values ('${APP}');
    insert into public.report_comments (report_id, project_id, author_user_id, body) values ('${REPORT}', '${APP}', '${MEMBER}', 'hi');
  `)
}, 60_000)
afterAll(() => db.close())

describe('viewer rows cannot write (migration 20261216190000)', () => {
  it('before: a viewer row writes through every one of these policies', async () => {
    for (const [name, sql] of Object.entries(writes)) expect(await as(VIEWER, sql(VIEWER)), name).toBeNull()
    for (const [name, sql] of Object.entries(updates)) expect(await rowsAs(VIEWER, sql), name).toBe(1)
  })

  it('after, run twice: a viewer row writes nothing through them', async () => {
    await db.exec(SQL)
    await db.exec(SQL)
    for (const [name, sql] of Object.entries(writes)) expect(await as(VIEWER, sql(VIEWER)), name).toMatch(RLS)
    for (const [name, sql] of Object.entries(updates)) expect(await rowsAs(VIEWER, sql), name).toBe(0)
  })

  it('after: a viewer row still reads what it read, but inventory proposals, which team members read', async () => {
    for (const [name, sql] of Object.entries(reads)) {
      if (name === 'proposals') continue
      expect(await rowsAs(VIEWER, sql), name).toBe(1)
    }
    // Inventory proposals: a team viewer reads them (inventory_proposals_member_select) and writes
    // nothing; an app row alone no longer reads the table directly (the console reads it through the API).
    expect(await rowsAs(TEAM_VIEWER, reads.proposals)).toBe(1)
    expect(await rowsAs(TEAM_VIEWER, updates.proposal)).toBe(0)
    expect(await as(TEAM_VIEWER, writes.proposalInsert())).toMatch(RLS)
    expect(await rowsAs(VIEWER, reads.proposals)).toBe(0)
  })

  it('after: a member row still writes through each of them', async () => {
    for (const [name, sql] of Object.entries(writes)) expect(await as(MEMBER, sql(MEMBER)), name).toBeNull()
    for (const [name, sql] of Object.entries(updates)) expect(await rowsAs(MEMBER, sql), name).toBe(1)
  })

  it('after: the other conditions are kept (a member still cannot comment as someone else)', async () => {
    expect(await as(MEMBER, writes.comment(VIEWER))).toMatch(RLS)
    expect(await as(MEMBER, writes.frVote(VIEWER))).toMatch(RLS)
  })
})
