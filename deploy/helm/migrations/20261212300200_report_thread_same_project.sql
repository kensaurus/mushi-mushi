-- 20261212300200_report_thread_same_project
--
-- A comment or a presence row names a report and a project. The policies
-- checked that the signed-in user is on the named project, never that the
-- report belongs to it. So a member of one project could write into another
-- project's report thread, and a reply marked for the reporter reaches that
-- report's reporter (report_comments_fanout_to_reporter).
-- Now the report must belong to the project named on the row, on insert and
-- on update. Existing rows already match (checked on the live database).
--
-- Rollback: alter policy <name> on <table> with check (<expression before>);
-- the two expressions before are in 20261004160100 and 20261030000000.
set lock_timeout = '3s';

create or replace function private.report_in_project(p_report_id uuid, p_project_id uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $$
  select exists (select 1 from public.reports r where r.id = p_report_id and r.project_id = p_project_id);
$$;
revoke all on function private.report_in_project(uuid, uuid) from public, anon;
grant execute on function private.report_in_project(uuid, uuid) to authenticated, service_role;

alter policy members_insert_report_comments on public.report_comments
  with check (
    author_user_id = (select auth.uid())
    and (project_id in (select pm.project_id from public.project_members pm where pm.user_id = (select auth.uid()))
         or private.has_project_role(project_id, array['owner'::text, 'admin'::text, 'member'::text]))
    and private.report_in_project(report_id, project_id)
  );

alter policy authors_update_own_report_comments on public.report_comments
  with check (author_user_id = (select auth.uid()) and private.report_in_project(report_id, project_id));

alter policy members_upsert_own_report_presence on public.report_presence
  with check (
    user_id = (select auth.uid())
    and (private.is_project_member(project_id)
         or project_id in (select pm.project_id from public.project_members pm where pm.user_id = (select auth.uid())))
    and private.report_in_project(report_id, project_id)
  );

alter policy users_update_own_report_presence on public.report_presence
  with check (user_id = (select auth.uid()) and private.report_in_project(report_id, project_id));

reset lock_timeout;
