-- Review r5 (lead, on the owner's delegation, 2026-12-10): a viewer's project_members row reads,
-- never writes. Write policies that let "any project_members row" insert, update or delete now
-- require that row's role not to be 'viewer'. Reads do not change: every SELECT policy stays as
-- it is, and the two ALL policies keep their read for any member through a SELECT policy.
--
-- Why now: the viewer account of a signed-in Screens check gets a viewer row on the app it checks
-- (webCaptureAccount, work-fresh-eyes.ts). Through the user's own JWT (supabase-js in the
-- console) these policies would have let it queue fix work, file comments and votes, start QA
-- runs and skill pipelines, and change skill sources and inventory proposals. Production had no
-- viewer rows when this was written (29 owner, 1 admin), so nothing that works today stops.
--
-- Only the project_members condition changes; every other condition of each policy is kept as
-- production had it (pg_policies, 2026-12-10). Each change is guarded: some of these policies
-- exist only on hosted (20260922000011) and a self-hosted database has per-command skill_sources
-- policies instead of the ALL one. Safe to run twice.
-- Own-row policies stay: report_presence (members_upsert_own_report_presence) and support_tickets
-- (support_tickets_owner_insert) write only the caller's own row and change no app data.
-- Guarded by packages/server/src/__tests__/viewer-rows-cannot-write.test.ts.

-- report_comments: comment on a report.
do $policy$ begin if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'report_comments' and policyname = 'members_insert_report_comments') then execute $stmt$ alter policy members_insert_report_comments on public.report_comments
  with check (
    author_user_id = (select auth.uid())
    and (project_id in (select pm.project_id from public.project_members pm where pm.user_id = (select auth.uid()) and pm.role <> 'viewer')
         or private.has_project_role(project_id, array['owner'::text, 'admin'::text, 'member'::text]))
    and private.report_in_project(report_id, project_id)
  ) $stmt$; end if; end $policy$;

-- feature_request_comments / feature_request_votes: comment on and vote for a feature request.
do $policy$ begin if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'feature_request_comments' and policyname = 'members_insert_frc') then execute $stmt$ alter policy members_insert_frc on public.feature_request_comments
  with check (
    author_user_id = (select auth.uid())
    and project_id in (select pm.project_id from public.project_members pm where pm.user_id = (select auth.uid()) and pm.role <> 'viewer')
  ) $stmt$; end if; end $policy$;

do $policy$ begin if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'feature_request_votes' and policyname = 'members_vote_frv') then execute $stmt$ alter policy members_vote_frv on public.feature_request_votes
  with check (
    user_id = (select auth.uid())
    and project_id in (select pm.project_id from public.project_members pm where pm.user_id = (select auth.uid()) and pm.role <> 'viewer')
  ) $stmt$; end if; end $policy$;

-- fix_dispatch_jobs: queue fix work (paid agent runs).
do $policy$ begin if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'fix_dispatch_jobs' and policyname = 'fix_dispatch_insert_member') then execute $stmt$ alter policy fix_dispatch_insert_member on public.fix_dispatch_jobs
  with check (
    project_id in (select pm.project_id from public.project_members pm where pm.user_id = (select auth.uid()) and pm.role <> 'viewer')
  ) $stmt$; end if; end $policy$;

-- inventory_proposals: the ALL policy writes only for non-viewers; any member keeps reading.
do $policy$ begin if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'inventory_proposals' and policyname = 'inventory_proposals_admin_all') then execute $stmt$ alter policy inventory_proposals_admin_all on public.inventory_proposals
  using (
    exists (
      select 1 from public.project_members pm
       where pm.project_id = inventory_proposals.project_id
         and pm.user_id = (select auth.uid())
         and pm.role <> 'viewer'
    )
  ) $stmt$; end if; end $policy$;

do $policy$ begin if to_regclass('public.inventory_proposals') is not null and not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'inventory_proposals' and policyname = 'inventory_proposals_member_read') then execute $stmt$ create policy inventory_proposals_member_read on public.inventory_proposals
  as permissive for select to public
  using (
    exists (
      select 1 from public.project_members pm
       where pm.project_id = inventory_proposals.project_id
         and pm.user_id = (select auth.uid())
    )
  ) $stmt$; end if; end $policy$;

-- qa_story_runs: start a QA story run.
do $policy$ begin if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'qa_story_runs' and policyname = 'qa_story_runs_insert') then execute $stmt$ alter policy qa_story_runs_insert on public.qa_story_runs
  with check (
    project_id in (select project_members.project_id from public.project_members where project_members.user_id = (select auth.uid()) and project_members.role <> 'viewer')
  ) $stmt$; end if; end $policy$;

-- skill_pipeline_runs / skill_pipeline_step_runs: start and change skill pipelines.
do $policy$ begin if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'skill_pipeline_runs' and policyname = 'Members can create pipeline runs') then execute $stmt$ alter policy "Members can create pipeline runs" on public.skill_pipeline_runs
  with check (
    project_id in (select pm.project_id from public.project_members pm where pm.user_id = (select auth.uid()) and pm.role <> 'viewer')
  ) $stmt$; end if; end $policy$;

do $policy$ begin if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'skill_pipeline_runs' and policyname = 'Members can update pipeline runs they created') then execute $stmt$ alter policy "Members can update pipeline runs they created" on public.skill_pipeline_runs
  using (
    project_id in (select pm.project_id from public.project_members pm where pm.user_id = (select auth.uid()) and pm.role <> 'viewer')
  ) $stmt$; end if; end $policy$;

do $policy$ begin if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'skill_pipeline_step_runs' and policyname = 'Members can update step runs via run access') then execute $stmt$ alter policy "Members can update step runs via run access" on public.skill_pipeline_step_runs
  using (
    run_id in (
      select spr.id from public.skill_pipeline_runs spr
       where spr.project_id in (select pm.project_id from public.project_members pm where pm.user_id = (select auth.uid()) and pm.role <> 'viewer')
    )
  ) $stmt$; end if; end $policy$;

-- skill_sources: hosted has one ALL policy (its read stays in "Members can read their project
-- skill sources"); a self-hosted database has one policy per command (20260612040716).
do $policy$ begin if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'skill_sources' and policyname = 'Members can manage their project skill sources') then execute $stmt$ alter policy "Members can manage their project skill sources" on public.skill_sources
  using (
    project_id in (select pm.project_id from public.project_members pm where pm.user_id = (select auth.uid()) and pm.role <> 'viewer')
  ) $stmt$; end if; end $policy$;

do $policy$ begin if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'skill_sources' and policyname = 'Members can insert their project skill sources') then execute $stmt$ alter policy "Members can insert their project skill sources" on public.skill_sources
  with check (
    project_id in (select pm.project_id from public.project_members pm where pm.user_id = (select auth.uid()) and pm.role <> 'viewer')
  ) $stmt$; end if; end $policy$;

do $policy$ begin if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'skill_sources' and policyname = 'Members can update their project skill sources') then execute $stmt$ alter policy "Members can update their project skill sources" on public.skill_sources
  using (
    project_id in (select pm.project_id from public.project_members pm where pm.user_id = (select auth.uid()) and pm.role <> 'viewer')
  ) $stmt$; end if; end $policy$;

do $policy$ begin if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'skill_sources' and policyname = 'Members can delete their project skill sources') then execute $stmt$ alter policy "Members can delete their project skill sources" on public.skill_sources
  using (
    project_id in (select pm.project_id from public.project_members pm where pm.user_id = (select auth.uid()) and pm.role <> 'viewer')
  ) $stmt$; end if; end $policy$;
